/**
 * 知乎问答（`answer` 载体）：自动搜索匹配问题 + 进入问题页写回答并发布。
 *
 * 设计要点：
 *  1. 支持两种问题来源：
 *     - 手动指定 `targetUrl`（例如 `https://www.zhihu.com/question/123456`）；
 *     - 留空时自动在已登录的知乎窗口中按 `targetQuery || title` 搜索问题，
 *       优先选择相关性最高且当前账号尚未回答的问题。
 *  2. 复用已登录账号的 BrowserWindow session，不需要额外第三方爬虫或 Cookie 导出。
 */
import type { BrowserWindow } from 'electron'
import { safeLoadURL } from './safe-load'

export interface ZhihuQuestionCandidate {
  questionId: string
  url: string
  title: string
  answerCount?: number
  followerCount?: number
  excerpt?: string
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 提取并规范化知乎问题 URL，形如 `https://www.zhihu.com/question/123456`。 */
export function normalizeZhihuQuestionUrl(raw: string | null | undefined): string | null {
  const s = (raw || '').trim()
  if (!s) return null
  const m = s.match(/zhihu\.com\/question\/(\d+)/i)
  if (!m?.[1]) return null
  return `https://www.zhihu.com/question/${m[1]}`
}

/** 去除 HTML 标签（知乎 search_v3 返回的标题常带 `<em>` 高亮标签）。 */
export function stripHtmlTags(raw: string): string {
  return raw.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
}

/**
 * 纯函数：按关键词重合度与去重规则对候选知乎问题排序。
 * 同样用于单测验证搜题排序稳定性。
 */
export function rankZhihuQuestions(
  query: string,
  candidates: ZhihuQuestionCandidate[],
): ZhihuQuestionCandidate[] {
  const seen = new Set<string>()
  const unique: ZhihuQuestionCandidate[] = []
  for (const item of candidates) {
    const normalized = normalizeZhihuQuestionUrl(item.url)
    const id = item.questionId || normalized?.match(/question\/(\d+)/)?.[1] || ''
    if (!id || !normalized || seen.has(id)) continue
    const title = stripHtmlTags(item.title || '')
    if (!title || title.length < 3) continue
    seen.add(id)
    unique.push({
      ...item,
      questionId: id,
      url: normalized,
      title,
    })
  }

  const cleanQuery = (query || '').trim().toLowerCase()
  const tokens = cleanQuery
    .split(/[\s,，。？！?!、/|：:()（）【】[\]]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)

  // 中文连续词组没有空格时，拆出 2-gram 作为补充匹配特征
  const bigrams: string[] = []
  const compact = cleanQuery.replace(/\s+/g, '')
  if (tokens.length <= 1 && compact.length >= 4) {
    for (let i = 0; i < compact.length - 1; i += 1) {
      bigrams.push(compact.slice(i, i + 2))
    }
  }

  const scoreOf = (q: ZhihuQuestionCandidate): number => {
    const lower = q.title.toLowerCase()
    let score = 0
    if (cleanQuery && lower.includes(cleanQuery)) score += 40
    for (const tk of tokens) {
      if (lower.includes(tk)) score += 12
    }
    for (const bg of bigrams) {
      if (lower.includes(bg)) score += 2
    }
    // 适度加权有讨论热度的问题（避免选到 0 关注的死问题，也不被超大热门问题完全垄断）
    if (typeof q.followerCount === 'number' && q.followerCount > 0) {
      score += Math.min(8, Math.log10(q.followerCount + 1) * 2)
    }
    if (typeof q.answerCount === 'number' && q.answerCount > 0) {
      score += Math.min(5, Math.log10(q.answerCount + 1) * 1.5)
    }
    return score
  }

  return unique.sort((a, b) => scoreOf(b) - scoreOf(a))
}

/**
 * 在已登录的知乎窗口中搜索相关问题。
 *
 * 策略：
 *  1. 打开 `https://www.zhihu.com/search?type=content&q=...`
 *  2. 优先从页面已渲染的 DOM 中提取问题链接与标题（最抗接口鉴权变化）；
 *  3. 同时尝试同源 `fetch('/api/v4/search_v3?...')` 补充关注数/回答数与更多候选。
 */
export async function searchZhihuQuestionsOnWindow(
  win: BrowserWindow,
  query: string,
  opts: { limit?: number; log?: (m: string) => void } = {},
): Promise<ZhihuQuestionCandidate[]> {
  const q = (query || '').trim()
  if (!q) return []
  const limit = Math.max(1, Math.min(opts.limit ?? 10, 20))
  const log = opts.log ?? (() => {})
  const searchUrl = `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(q)}`

  log(`正在知乎搜索问题：${q}`)
  await safeLoadURL(win, searchUrl)
  await sleep(2500)

  const extracted = (await win.webContents
    .executeJavaScript(
      `(async () => {
        const out = [];
        const add = (id, title, answerCount, followerCount, excerpt) => {
          if (!id || !title) return;
          out.push({
            questionId: String(id),
            url: 'https://www.zhihu.com/question/' + String(id),
            title: String(title),
            answerCount: typeof answerCount === 'number' ? answerCount : undefined,
            followerCount: typeof followerCount === 'number' ? followerCount : undefined,
            excerpt: excerpt ? String(excerpt).slice(0, 160) : undefined,
          });
        };

        // 1. DOM 提取（兼容未开放或带签名的 search_v3）
        const anchors = Array.from(document.querySelectorAll('a[href*="/question/"]'));
        for (const a of anchors) {
          const href = a.getAttribute('href') || '';
          const m = href.match(/\\/question\\/(\\d+)/);
          if (!m) continue;
          const text = (a.innerText || a.textContent || '').replace(/\\s+/g, ' ').trim();
          if (text.length >= 4 && !/^\\d+\\s*个回答/.test(text) && !/^写回答$/.test(text)) {
            add(m[1], text);
          }
        }

        // 2. 同源 API 补充（登录态 cookie 下通常直接返回结构化问题列表）
        try {
          const apiUrl = '/api/v4/search_v3?gk_version=gz-gaokao&t=general&q=' +
            encodeURIComponent(${JSON.stringify(q)}) + '&correction=1&offset=0&limit=${limit}';
          const res = await fetch(apiUrl, { credentials: 'include' });
          if (res.ok) {
            const json = await res.json();
            const items = Array.isArray(json && json.data) ? json.data : [];
            for (const row of items) {
              const obj = row && row.object;
              if (!obj) continue;
              const question = obj.question || (obj.type === 'question' ? obj : null);
              if (question && question.id) {
                add(
                  question.id,
                  question.name || question.title || obj.title || '',
                  question.answer_count,
                  question.follower_count,
                  obj.excerpt || '',
                );
              }
            }
          }
        } catch (e) {}

        return out;
      })()`,
      true,
    )
    .catch(() => [])) as ZhihuQuestionCandidate[]

  const ranked = rankZhihuQuestions(q, Array.isArray(extracted) ? extracted : []).slice(0, limit)
  log(`知乎搜题完成，找到 ${ranked.length} 个候选问题`)
  return ranked
}

/**
 * 面向桌面端 UI / HTTP API / Hub 命令的独立知乎搜题入口：
 * 自动挑一个已登录的知乎账号会话（或指定 `accountId`）在独立窗口里搜索知乎问题并返回候选列表。
 */
export async function searchZhihuQuestionsWithAccount(
  query: string,
  opts: { accountId?: number; limit?: number } = {},
): Promise<{ accountId: number; questions: ZhihuQuestionCandidate[] }> {
  const q = (query || '').trim()
  if (!q) throw new Error('请输入要搜索的知乎问题关键词')

  // 惰性引入避免循环依赖（Node16/CommonJS 下使用显式 .js 后缀）
  const { accountService } = await import('../services/account-service.js')
  const { sessionManager } = await import('./session-manager.js')
  const { SPECS } = await import('./specs.js')
  const { checkLogin } = await import('./executor.js')

  const accounts = accountService.list().filter((a) => a.platform === 'zhihu')
  const target =
    (opts.accountId ? accounts.find((a) => a.id === opts.accountId) : null) ??
    accounts.find((a) => a.status === 'online') ??
    accounts[0]

  if (!target) {
    throw new Error('本机还没有知乎账号，请先在「账号托管池」添加并扫码登录一个知乎账号')
  }

  const attemptId = `zhihu-search-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const win = sessionManager.createAttemptWindow(target, attemptId)
  try {
    await safeLoadURL(win, 'https://www.zhihu.com/creator')
    await sleep(1500)
    const login = await checkLogin(win, SPECS.zhihu)
    if (!login.online) {
      throw new Error('知乎账号登录已失效，请先重新扫码登录知乎账号后再搜题')
    }
    const questions = await searchZhihuQuestionsOnWindow(win, q, { limit: opts.limit ?? 10 })
    return { accountId: target.id, questions }
  } finally {
    try {
      sessionManager.closeAttemptWindow(attemptId, win)
    } catch {
      /* ignore */
    }
  }
}
