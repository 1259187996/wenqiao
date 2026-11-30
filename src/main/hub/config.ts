/**
 * hub 的部署参数。
 *
 * hub 是「网页工作台 ↔ 本机客户端」的通道，属于可选能力：
 * 独立使用时（本地建文章、本地发布、MCP/CLI 驱动）完全不需要它。
 *
 * 因此这里**不内置任何站点地址**。没有配置 `HUB_ISSUER`（环境变量或本地
 * settings 表）时，`registerHubRoutes` 会整体跳过——什么都不监听，也就没有
 * 任何人能通过浏览器驱动这台机器上的发布动作。
 *
 * 部署方想接入自己的网页工作台时，把站点基址配进来即可，同时它就成为
 * JWT 的 iss/aud 与唯一被信任的 Origin。
 */
import { eq } from 'drizzle-orm'
import { getDb } from '../db'
import { settings } from '../db/schema'

/**
 * 允许调用本机 hub 的额外 Origin。
 *
 * ⚠️ 绝不写成 `*`：本机端口一旦允许任意来源，任何网页都能借用户的浏览器
 *    直接驱动他电脑上的发布动作。生产只放站点自己，开发端口单列。
 */
const DEV_ORIGINS = ['http://localhost:3000', 'http://127.0.0.1:3000']

export interface HubConfig {
  /** 站点基址，同时用作 JWT 的 iss 与默认 aud。为空表示 hub 未启用。 */
  issuer: string
  jwksUrl: string
  allowedOrigins: string[]
  /** SSE 心跳间隔，防中间代理掐连接 */
  heartbeatMs: number
}

function readEnv(key: string): string | null {
  const value = process.env[key]
  return value && value.trim() ? value.trim() : null
}

function normalizeOrigin(value: string): string {
  return value.trim().replace(/\/+$/, '')
}

/** 站点基址：环境变量 → 本地 settings 表。都没有就返回空串（hub 不启用）。 */
export function hubIssuer(): string {
  const fromEnv = readEnv('HUB_ISSUER')
  if (fromEnv) return normalizeOrigin(fromEnv)
  try {
    const row = getDb().select().from(settings).where(eq(settings.key, 'hub.issuer')).get()
    if (row?.value) return normalizeOrigin(row.value)
  } catch {
    /* 数据库尚未就绪（独立冒烟）时视为未配置 */
  }
  return ''
}

/** hub 是否已配置。路由注册与冒烟都先问这个。 */
export function hubEnabled(): boolean {
  return hubIssuer() !== ''
}

export function hubConfig(): HubConfig {
  const issuer = hubIssuer()
  const origins = readEnv('HUB_ALLOWED_ORIGINS')
  const extra = origins ? origins.split(',').map(normalizeOrigin).filter(Boolean) : DEV_ORIGINS
  return {
    issuer,
    jwksUrl: issuer ? `${issuer}/api/auth/jwks` : '',
    // 站点基址自己也必须在白名单里，否则它连不上自己的客户端。
    allowedOrigins: [...new Set([issuer, ...extra].filter(Boolean))],
    heartbeatMs: 25_000,
  }
}

export function isAllowedOrigin(origin: string | undefined, allowed = hubConfig().allowedOrigins): boolean {
  if (!origin) return false
  return allowed.includes(normalizeOrigin(origin))
}
