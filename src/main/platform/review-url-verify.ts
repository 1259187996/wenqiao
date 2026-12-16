/**
 * 纯函数 / 无 Electron 与数据库依赖的公开链接可达性校验与审核状态归类。
 * 供 `executor.ts`、`review-check.ts` 与冒烟单测直接复用。
 */

export type PublicUrlVerdict = 'live' | 'not_live' | 'inconclusive'

export type ReviewStatusClass = 'approved' | 'pending' | 'rejected' | 'unknown'

const REJECTED_RE =
  /审核未通过|审核不通过|审核失败|未通过|不通过|未过审|违规|已下架|已屏蔽|已删除|发表失败|发布失败|被退回|已退回|退回修改|reject|refuse|audit.?fail|banned|deleted/i

const PENDING_RE =
  /正在审核|审核中|待审核|机审中|复审中|发布中|发表中|处理中|转码中|排队中|待发布|等待审核|提交审核|audit|reviewing|pending|checking/i

const APPROVED_RE =
  /已发布|已发表|发表成功|发布成功|已群发|群发成功|已推荐|推荐|展示|公开|正常|publish|online|pass|approved/i

const NOT_LIVE_TITLE_RE =
  /404|页面不存在|文章不存在|内容不存在|找不到该页面|该文章正在审核|审核未通过|已删除|已下架/i

const NOT_LIVE_BODY_RE =
  /很抱歉，您访问的页面不存在|文章正在审核中|该文章正在审核|文章审核未通过|该内容已被删除|该文章已设为私密|该文章仅作者可见|您访问的文章不存在|404\s*Not\s*Found/i

/** 统一归类各平台内容管理页上的文章状态文案。 */
export function classifyPlatformReviewStatus(rawStatus: string | null | undefined): ReviewStatusClass {
  const s = (rawStatus ?? '').trim()
  if (!s) return 'unknown'
  // 必须先判驳回（如「审核未通过」里也含「审核」二字），再判审核中，最后判通过
  if (REJECTED_RE.test(s)) return 'rejected'
  if (PENDING_RE.test(s)) return 'pending'
  if (APPROVED_RE.test(s)) return 'approved'
  return 'unknown'
}

/** 从 CSDN 成功页或文章页 URL 提取数字文章 ID。 */
export function extractCsdnArticleId(url: string | null | undefined): string | null {
  if (!url) return null
  const m = /(?:\/article\/details\/|\/creation\/success\/)(\d+)/.exec(url)
  return m?.[1] ?? null
}

/**
 * 匿名（无 Cookie）探测公开文章链接是否真实对外可访问。
 *
 * - HTTP 404 / 410 或页面正文/标题明确提示「不存在 / 正在审核 / 审核未通过 / 已删除」→ `not_live`
 * - HTTP 2xx 且未命中失效文案 → `live`
 * - HTTP 403 / 429 / 503 或网络超时（知乎 / 头条 / 小红书等反爬 WAF）→ `inconclusive`（不误杀）
 */
export async function verifyPublicArticleUrl(
  platformKey: string,
  rawUrl: string | null | undefined,
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<PublicUrlVerdict> {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return 'not_live'
  const fetchFn = opts.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== 'function') return 'inconclusive'

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8_000)
  try {
    const res = await fetchFn(rawUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
    })

    if (res.status === 404 || res.status === 410) {
      return 'not_live'
    }
    if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
      return 'inconclusive'
    }
    if (!res.ok) {
      return 'inconclusive'
    }

    // 检查是否被 302 重定向到 404 / 登录页 / 首页
    const finalUrl = res.url || rawUrl
    if (/\/404(?:[/?#.]|$)|\/notfound|\/login|\/signin|\/passport/i.test(finalUrl)) {
      return 'not_live'
    }
    if (platformKey === 'csdn' && !/blog\.csdn\.net\/[^/]+\/article\/details\/\d+/i.test(finalUrl)) {
      return 'not_live'
    }

    const html = (await res.text()).slice(0, 64_000)
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
    const title = (titleMatch?.[1] ?? '').replace(/\s+/g, ' ').trim()
    if (title && NOT_LIVE_TITLE_RE.test(title)) {
      return 'not_live'
    }
    const visibleText = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
    if (NOT_LIVE_BODY_RE.test(visibleText)) {
      return 'not_live'
    }
    return 'live'
  } catch {
    return 'inconclusive'
  } finally {
    clearTimeout(timer)
  }
}
