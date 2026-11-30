/**
 * 网页 ↔ 本地客户端 的身份验证。
 *
 * 设计要点：
 *   - 客户端**不自己登录**。网页已登录，向自己的后端要一枚短效 JWT，
 *     客户端拿服务端公开的 JWKS **离线验签**——不需要把用户密码或
 *     长期凭据交给客户端。
 *   - JWKS 与 better-auth 的 MCP 共用同一套密钥（用户指定的方案），
 *     靠 `aud` 区分用途：MCP 是 `<origin>/api/mcp`，hub 是站点 origin。
 *     同一把私钥签出的两枚 token 互相不能顶替。
 *   - 只用 `node:crypto`，不引 `jose`：Ed25519/RSA 直接 `verify`，
 *     EC 需要把 JWS 的 r||s 转成 DER——这三十行比一个依赖划算。
 */
import { createPublicKey, verify as cryptoVerify, type KeyObject } from 'node:crypto'

export interface Jwk {
  kty: string
  kid?: string
  alg?: string
  crv?: string
  n?: string
  e?: string
  x?: string
  y?: string
  use?: string
}

export interface JwtClaims {
  sub?: string
  iss?: string
  aud?: string | string[]
  exp?: number
  iat?: number
  nbf?: number
  jti?: string
  email?: string
  name?: string
  [claim: string]: unknown
}

export class JwtError extends Error {
  constructor(
    readonly code:
      | 'malformed'
      | 'unsupported_alg'
      | 'unknown_key'
      | 'bad_signature'
      | 'expired'
      | 'not_yet_valid'
      | 'bad_issuer'
      | 'bad_audience'
      | 'jwks_unavailable',
    message: string,
  ) {
    super(message)
    this.name = 'JwtError'
  }
}

/** JWKS 缓存时间：密钥轮换有 30 天宽限期，10 分钟足够跟上。 */
const JWKS_TTL_MS = 10 * 60 * 1000

interface CacheEntry {
  keys: Jwk[]
  fetchedAt: number
}

const cache = new Map<string, CacheEntry>()
const inflight = new Map<string, Promise<Jwk[]>>()

/**
 * 取 JWKS。失败时**回落到上一次成功的缓存**——离线或网络抖动不该让
 * 已经握过手的网页被踢掉。
 */
export async function fetchJwks(url: string, timeoutMs = 8000): Promise<Jwk[]> {
  const hit = cache.get(url)
  if (hit && Date.now() - hit.fetchedAt < JWKS_TTL_MS) return hit.keys
  const pending = inflight.get(url)
  if (pending) return pending

  const task = (async () => {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) throw new Error(`JWKS ${res.status}`)
      const body = (await res.json()) as { keys?: Jwk[] }
      if (!Array.isArray(body.keys) || !body.keys.length) throw new Error('JWKS 没有可用密钥')
      cache.set(url, { keys: body.keys, fetchedAt: Date.now() })
      return body.keys
    } catch (e) {
      if (hit) return hit.keys
      throw new JwtError('jwks_unavailable', `无法获取验签公钥：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      inflight.delete(url)
    }
  })()

  inflight.set(url, task)
  return task
}

/** 仅测试用：清空缓存。 */
export function clearJwksCache(): void {
  cache.clear()
  inflight.clear()
}

function b64urlToBuffer(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/')
  return Buffer.from(padded, 'base64')
}

/**
 * JWS 的 ECDSA 签名是 r‖s 定长拼接，node 要的是 DER(SEQUENCE{r,s})。
 * 长度按曲线推：P-256 → 32 字节，P-384 → 48，P-521 → 66。
 */
function ecdsaRawToDer(raw: Buffer, partBytes: number): Buffer {
  const toInt = (slice: Buffer): Buffer => {
    let start = 0
    while (start < slice.length - 1 && slice[start] === 0) start++
    const body = slice.subarray(start)
    const pad = body[0] & 0x80 ? Buffer.from([0x00]) : Buffer.alloc(0)
    return Buffer.concat([Buffer.from([0x02, body.length + pad.length]), pad, body])
  }
  const r = toInt(raw.subarray(0, partBytes))
  const s = toInt(raw.subarray(partBytes))
  return Buffer.concat([Buffer.from([0x30, r.length + s.length]), r, s])
}

interface AlgProfile {
  hash: 'sha256' | 'sha384' | 'sha512' | null
  ecParts?: number
}

const ALGS: Record<string, AlgProfile> = {
  EdDSA: { hash: null },
  RS256: { hash: 'sha256' },
  RS384: { hash: 'sha384' },
  RS512: { hash: 'sha512' },
  PS256: { hash: 'sha256' },
  PS384: { hash: 'sha384' },
  PS512: { hash: 'sha512' },
  ES256: { hash: 'sha256', ecParts: 32 },
  ES384: { hash: 'sha384', ecParts: 48 },
  ES512: { hash: 'sha512', ecParts: 66 },
}

function publicKeyOf(jwk: Jwk): KeyObject {
  return createPublicKey({ key: jwk as unknown as JsonWebKey, format: 'jwk' })
}

export interface VerifyOptions {
  /** JWKS 地址 */
  jwksUrl: string
  /** 期望的 iss（站点 baseURL） */
  issuer: string
  /** 期望的 aud；默认与 iss 相同（better-auth 的默认行为） */
  audience?: string
  /** 允许的时钟偏移（秒） */
  clockToleranceSec?: number
}

/**
 * 校验一枚 JWT。任何一步不通过都抛 `JwtError`，调用方据此回 401，
 * 并把 `code` 原样返回给网页——排查时要能分清「过期」和「签名不对」。
 */
export async function verifyJwt(token: string, opts: VerifyOptions): Promise<JwtClaims> {
  const parts = token.split('.')
  if (parts.length !== 3) throw new JwtError('malformed', '不是一个 JWS compact 串')
  const [rawHeader, rawPayload, rawSig] = parts

  let header: { alg?: string; kid?: string; typ?: string }
  let claims: JwtClaims
  try {
    header = JSON.parse(b64urlToBuffer(rawHeader).toString('utf8'))
    claims = JSON.parse(b64urlToBuffer(rawPayload).toString('utf8'))
  } catch {
    throw new JwtError('malformed', '头部或载荷不是合法 JSON')
  }

  const alg = header.alg ?? ''
  const profile = ALGS[alg]
  if (!profile) throw new JwtError('unsupported_alg', `不支持的签名算法 ${alg || '(空)'}`)
  if (!header.kid) throw new JwtError('unknown_key', '缺少 kid，无法定位公钥')

  const keys = await fetchJwks(opts.jwksUrl)
  const jwk = keys.find((k) => k.kid === header.kid)
  if (!jwk) throw new JwtError('unknown_key', `JWKS 里没有 kid=${header.kid}`)

  const signingInput = Buffer.from(`${rawHeader}.${rawPayload}`)
  let signature = b64urlToBuffer(rawSig)
  if (profile.ecParts) {
    if (signature.length !== profile.ecParts * 2) throw new JwtError('bad_signature', 'ECDSA 签名长度不对')
    signature = ecdsaRawToDer(signature, profile.ecParts)
  }

  let ok = false
  try {
    ok = cryptoVerify(
      profile.hash,
      signingInput,
      profile.ecParts ? { key: publicKeyOf(jwk), dsaEncoding: 'der' } : publicKeyOf(jwk),
      signature,
    )
  } catch (e) {
    throw new JwtError('bad_signature', `验签异常：${e instanceof Error ? e.message : String(e)}`)
  }
  if (!ok) throw new JwtError('bad_signature', '签名不匹配')

  const now = Math.floor(Date.now() / 1000)
  const skew = opts.clockToleranceSec ?? 60
  if (typeof claims.exp === 'number' && now > claims.exp + skew) {
    throw new JwtError('expired', 'token 已过期')
  }
  if (typeof claims.nbf === 'number' && now + skew < claims.nbf) {
    throw new JwtError('not_yet_valid', 'token 还没生效')
  }
  if (claims.iss !== opts.issuer) {
    throw new JwtError('bad_issuer', `iss 不匹配（收到 ${String(claims.iss)}）`)
  }
  const audience = opts.audience ?? opts.issuer
  const auds = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : []
  if (!auds.includes(audience)) {
    throw new JwtError('bad_audience', `aud 不匹配（收到 ${auds.join(',') || '(空)'}）`)
  }
  return claims
}
