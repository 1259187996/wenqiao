import type { PublishedItem, PublishedPage } from './published-content-types'

/** Initial authenticated creator homes; the parent owns the hidden BrowserWindow. */
export const ARTICLE_CONTENT_HOMES: Readonly<Record<string, string>> = Object.freeze({
  zhihu: 'https://www.zhihu.com/creator',
  cnblogs: 'https://i.cnblogs.com/posts',
  sohu: 'https://mp.sohu.com/home',
})

const MAX_ITEMS = 50
const MAX_PAGE = 1000
const ERROR_PREFIX = 'metadata-only article reader'
type ArticleCursor = { section: 'posts' | 'articles'; page: number }

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}
function fail(message: string): never { throw new Error(`${ERROR_PREFIX}: ${message}`) }
function supported(platform: string): void {
  if (!Object.prototype.hasOwnProperty.call(ARTICLE_CONTENT_HOMES, platform)) fail(`unsupported platform ${platform}`)
}
function string(value: unknown, name: string): string {
  if (typeof value !== 'string') fail(`malformed ${name}`)
  return value.trim()
}
function id(value: unknown): string {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 1) fail('unsafe numeric id')
    return String(value)
  }
  const result = string(value, 'article id')
  if (!/^\d+(?:_\d+)?$/.test(result)) fail('malformed article id')
  return result
}
function parseCursor(platform: string, cursor?: string): ArticleCursor {
  const raw = cursor === undefined ? (platform === 'cnblogs' ? 'posts:1' : '1') : cursor
  const match = platform === 'cnblogs' ? /^(?:(posts|articles):)?([1-9]\d*)$/.exec(raw) : /^([1-9]\d*)$/.exec(raw)
  if (!match) fail('invalid pagination cursor')
  const page = Number(platform === 'cnblogs' ? match[2] : match[1])
  if (!Number.isSafeInteger(page) || page > MAX_PAGE) fail('invalid pagination cursor')
  return { section: platform === 'cnblogs' && match[1] === 'articles' ? 'articles' : 'posts', page }
}

/** DOM dates on these verified Chinese creator lists are local China time. */
export function normalizeArticleDate(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0 || value > 8640000000000000) fail('invalid publication time')
    return value
  }
  const raw = string(value, 'publication time')
  if (!raw) return null
  const local = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw)
  if (local) {
    const parts = local.slice(1).map(x => Number(x || '0'))
    const [year, month, day, hour, minute, second] = parts
    const stamp = Date.UTC(year, month - 1, day, hour, minute, second)
    const check = new Date(stamp)
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second) fail('invalid publication time')
    return stamp - 8 * 60 * 60 * 1000
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) fail('invalid publication time')
  const result = Date.parse(raw)
  if (!Number.isFinite(result)) fail('invalid publication time')
  return result
}

export function normalizeArticleUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  const raw = string(value, 'article URL')
  if (!raw) return null
  let result: URL
  try { result = new URL(raw) } catch { return fail('malformed article URL') }
  if (!/^https?:$/.test(result.protocol) || result.username || result.password || result.port) fail('malformed article URL')
  return result.toString()
}

export function normalizeArticleItem(platform: string, input: unknown): PublishedItem {
  supported(platform)
  const row = object(input)
  if (!row) fail('malformed article row')
  const title = string(row.title, 'article title')
  if (!title) fail('article title is missing')
  const externalId = id(row.id)
  const url = normalizeArticleUrl(row.url)
  if (url) {
    const parsed = new URL(url)
    const matchedId = platform === 'cnblogs' && /^(?:www\.)?cnblogs\.com$/.test(parsed.hostname)
      ? /^\/[^/]+\/(?:p|articles)\/(\d+)(?:\.html)?\/?$/.exec(parsed.pathname)?.[1]
      : platform === 'sohu' && /^(?:www\.)?sohu\.com$/.test(parsed.hostname)
        ? /^\/a\/(\d+(?:_\d+)?)\/?$/.exec(parsed.pathname)?.[1]
        : platform === 'zhihu' && parsed.hostname === 'zhuanlan.zhihu.com'
          ? /^\/p\/(\d+)\/?$/.exec(parsed.pathname)?.[1]
          : platform === 'zhihu' && parsed.hostname === 'www.zhihu.com'
            ? /^\/question\/\d+\/answer\/(\d+)\/?$/.exec(parsed.pathname)?.[1] : null
    if (!matchedId || matchedId !== externalId) fail('article URL does not match platform/id')
  }
  const contentType = string(row.type, 'article type')
  const platformStatus = row.status === undefined || row.status === null || string(row.status, 'article status') === '' ? '未标明状态' : string(row.status, 'article status')
  if (!contentType) fail('article type is missing')
  return { externalId, title, url, coverUrl: null, publishedAt: normalizeArticleDate(row.publishedAt), contentType, platformStatus }
}

/** Pure, strict fixture normalization. Empty lists need a verified list AND an explicit zero count. */
export function normalizeArticleContentPage(platform: string, input: unknown, cursor?: string): PublishedPage {
  supported(platform)
  const current = parseCursor(platform, cursor)
  const shape = object(input)
  if (!shape || !Array.isArray(shape.rows) || shape.rows.length > MAX_ITEMS) fail('malformed article list')
  if (shape.listKnown !== true) fail('list structure is not verified')
  if (typeof shape.total !== 'number' || !Number.isSafeInteger(shape.total) || shape.total < 0) fail('malformed total count')
  if (shape.page !== current.page) fail('rendered page does not match pagination cursor')
  if (typeof shape.hasMore !== 'boolean') fail('malformed pagination state')
  if (shape.rows.length === 0 && (shape.total !== 0 || shape.hasMore)) fail('empty list has no explicit zero-count proof')
  if (shape.rows.length > shape.total) fail('row count exceeds total count')
  const items = shape.rows.map(row => normalizeArticleItem(platform, row))
  if (new Set(items.map(item => item.externalId)).size !== items.length) fail('duplicate article ids')
  let nextCursor: string | null = null
  if (shape.hasMore) {
    if (current.page >= MAX_PAGE) fail('pagination limit reached')
    nextCursor = platform === 'cnblogs' ? `${current.section}:${current.page + 1}` : String(current.page + 1)
  } else if (platform === 'cnblogs' && current.section === 'posts') nextCursor = 'articles:1'
  return { items, nextCursor }
}

/** Serialized into the page: do not reference any module-scope helpers/constants here. */
function articlePageProbe(args: { platform: string; section: string; page: number }): unknown {
  const { platform, section, page } = args
  const text = (node: any): string => (node ? (node.innerText || node.textContent || '') : '').trim()
  const error = (message: string): any => ({ state: 'error', message })
  const loading = (): any => ({ state: 'loading' })
  const host = location.hostname
  const body = document.body
  if (!body || document.readyState === 'loading') return loading()
  // No cookies/tokens/storage, post bodies, media, or arbitrary response payloads are read.
  if (platform === 'zhihu') {
    if (host !== 'www.zhihu.com' || /\/(?:signin|signup)(?:\/|$)/.test(location.pathname)) return error('知乎登录已失效，请先登录账号')
    if (location.pathname !== '/creator') return error('知乎创作中心页面无效')
    // Only an observed unavailable state is recognized. No unverified list selectors/API fallback.
    if (text(body).includes('该账号类型无法开通创作中心')) return error('该账号类型无法开通创作中心')
    if (document.readyState === 'complete') return error('知乎创作中心列表结构尚未验证；当前账号需先开通创作中心')
    return loading()
  }
  // 登录域已从 passport.cnblogs.com 迁到 account.cnblogs.com（2026-11-21 实测旧域 502），两个都认。
  if (platform === 'cnblogs' && ((host === 'passport.cnblogs.com' || host === 'account.cnblogs.com') || /\/(?:signin|login)(?:\/|$)/i.test(location.pathname))) return error('cnblogs login required（请重新登录）')
  if (platform === 'sohu' && (host !== 'mp.sohu.com' || /\/(?:login|signin)(?:\/|$)/i.test(location.pathname) || body.querySelector('input[type=password]'))) return error('sohu login required（请重新登录）')
  const expectedHost = platform === 'cnblogs' ? 'i.cnblogs.com' : 'mp.sohu.com'
  if (host !== expectedHost || location.protocol !== 'https:') return error('creator list origin is invalid')
  const target = platform === 'cnblogs' ? `/${section}` : '/mpfe/v4/contentManagement/first/page?newsType=1'
  const url = new URL(location.href)
  if (platform === 'cnblogs') {
    const sectionLink = Array.from(body.querySelectorAll<HTMLAnchorElement>('a[href]')).find(a => a.getAttribute('href') === `/${section}`)
    const sectionMatches = url.pathname === `/${section}`
    if (!sectionMatches) {
      if (!sectionLink) return error('cnblogs article list navigation link is unavailable')
      sectionLink.click()
      return loading()
    }
    const currentPage = Number(url.searchParams.get('page') || 1)
    if (currentPage !== page) {
      const pager = body.querySelector('.cnb-pager-position')
      const links = Array.from(pager?.querySelectorAll<HTMLAnchorElement>('a[href]') || []).filter(a => {
        try { const link = new URL(a.href); return link.origin === location.origin && link.pathname === `/${section}` } catch { return false }
      })
      const pageLink = links.find(a => {
        try { return new URL(a.href).searchParams.get('page') === String(page) } catch { return false }
      }) || links.find(a => {
        try {
          const candidate = Number(new URL(a.href).searchParams.get('page') || 1)
          return currentPage < page ? candidate === currentPage + 1 : candidate === currentPage - 1
        } catch { return false }
      })
      if (!pageLink) return error('cnblogs requested page is not present in rendered pager')
      pageLink.click()
      return loading()
    }
  } else if (url.pathname !== '/mpfe/v4/contentManagement/first/page' || url.searchParams.get('newsType') !== '1') {
    // This exact Sohu list route was discovered in its authenticated creator dashboard.
    location.assign(`${location.origin}${target}`)
    return loading()
  }
  type ProbeState = { key: string; fingerprint?: string; stableSince?: number; pending?: { at: number; page: number; kind: string } }
  const win = window as unknown as { __articleMetadataProbeV1?: ProbeState }
  const key = `${platform}:${section}:${page}`
  let state = win.__articleMetadataProbeV1
  if (!state || state.key !== key) state = win.__articleMetadataProbeV1 = { key }
  const now = Date.now()
  let rows: unknown[]
  let total: number
  let hasMore: boolean
  if (platform === 'cnblogs') {
    const table = body.querySelector('table')
    const head = table?.querySelector('thead')
    if (!head || !table || !/发布时间/.test(text(head)) || !/发布状态/.test(text(head))) return loading()
    const nodes = Array.from(table.querySelectorAll('tr.post-list-item'))
    if (nodes.length > 50) return error('cnblogs list exceeds 50 items per page')
    const pager = body.querySelector('.cnb-pager-position')
    const count = text(pager?.querySelector('.post-list-pager-total-count') || null).match(/共\s*(\d+)\s*篇/)
    if (!pager || !count) return loading()
    total = Number(count[1])
    const active = pager.querySelector('cnb-pager a.current')
    if (total > 0 && text(active) !== String(page)) return loading()
    const range = text(pager.querySelector('.post-list-pager-total-count')).match(/第\s*(\d+)(?:\s*-\s*(\d+))?\s*篇/)
    if (total > 0 && !range) return error('cnblogs pagination range is unrecognized')
    const begin = range ? Number(range[1]) : 0
    const end = range ? Number(range[2] ?? range[1]) : 0
    if (total > 0 && (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 1 || end < begin || end > total)) return error('cnblogs pagination range is invalid')
    hasMore = end < total
    rows = nodes.map(row => {
      const a = row.querySelector<HTMLAnchorElement>('a.entry.post-title-appendix')
      const cells = Array.from(row.querySelectorAll('td'))
      const href = a?.href || null
      const match = href ? new URL(href).pathname.match(/\/(?:p|articles)\/(\d+)(?:\.html)?$/) : null
      return { id: match?.[1], title: text(row.querySelector('.post-title-content')), url: href, publishedAt: text(cells[1] || null) || null, status: text(cells[2] || null), type: section === 'articles' ? '文章' : '随笔' }
    })
  } else {
    const published = body.querySelector<HTMLElement>('.status-control.published')
    if (!published) return loading()
    const status = text(published.querySelector('span'))
    if (status !== '已发布') return error('sohu published filter label changed')
    if (!published.classList.contains('status-active')) {
      if (!state.pending) { state.pending = { at: performance.now(), page: 1, kind: 'filter' }; published.click() }
      return loading()
    }
    const pager = body.querySelector('.mt-pagination')
    const count = text(pager?.querySelector('.mt-pagination__total') || null).match(/^共\s*(\d+)\s*条$/)
    const active = pager?.querySelector('.mt-pager li.number.active')
    if (!pager || !count || !active) return loading()
    total = Number(count[1])
    const current = Number(text(active))
    // Require the observed list request to finish after our filter/page action.
    if (state.pending) {
      const pending = state.pending
      const completed = performance.getEntriesByType('resource').some(entry => {
        const resource = entry as PerformanceResourceTiming
        try { return new URL(resource.name).pathname === '/mpbp/bp/news/v4/users/news' && resource.startTime >= pending.at && resource.responseEnd > 0 } catch { return false }
      })
      if (current !== pending.page || !completed) return loading()
      state.pending = undefined
      state.fingerprint = undefined
    }
    if (current !== page) {
      const button = pager.querySelector<HTMLButtonElement>(current < page ? '.btn-next' : '.btn-prev')
      if (!button || button.disabled) return error('sohu pagination cursor is out of range')
      state.pending = { at: performance.now(), page: current + (current < page ? 1 : -1), kind: 'page' }
      button.click()
      return loading()
    }
    const next = pager.querySelector<HTMLButtonElement>('.btn-next')
    if (!next) return loading()
    hasMore = !next.disabled
    const nodes = Array.from(body.querySelectorAll('.article-content-wrap'))
    if (nodes.length > 50) return error('sohu list exceeds 50 items per page')
    rows = nodes.map(wrap => {
      const a = wrap.querySelector<HTMLAnchorElement>('.article-content-info h3.title a')
      const href = a?.href || null
      const match = href ? new URL(href).pathname.match(/^\/a\/(\d+(?:_\d+)?)$/) : null
      return { id: match?.[1], title: text(a), url: href, publishedAt: text(wrap.querySelector('.date-common')) || null, status, type: '文章' }
    })
  }
  if (!Number.isSafeInteger(total) || total < 0) return error('creator list total is invalid')
  if (!rows.length && total !== 0) return loading()
  const result = { state: 'ready', listKnown: true, page, rows, total, hasMore }
  const fingerprint = JSON.stringify(result)
  if (state.fingerprint !== fingerprint) { state.fingerprint = fingerprint; state.stableSince = now; return loading() }
  if (now - (state.stableSince || now) < 450) return loading()
  return result
}

function executeBounded(execute: (code: string) => Promise<unknown>, code: string, milliseconds: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${ERROR_PREFIX}: page execution timeout`)), milliseconds)
    Promise.resolve().then(() => execute(code)).then(value => { clearTimeout(timer); resolve(value) }, error => { clearTimeout(timer); reject(error) })
  })
}

/** One bounded page, with opaque cursors. Blog园 enumerates 随笔 then 文章; Sohu uses rendered published-only pagination. */
export async function readArticleContentPage(platform: string, cursor: string | undefined, execute: (code: string) => Promise<unknown>): Promise<PublishedPage> {
  supported(platform)
  const requested = parseCursor(platform, cursor)
  const code = `(${articlePageProbe.toString()})(${JSON.stringify({ platform, ...requested })})`
  const deadline = Date.now() + 30000
  let lastNavigationError = ''
  for (let attempt = 0; attempt < 60 && Date.now() < deadline; attempt++) {
    let result: unknown
    try { result = await executeBounded(execute, code, Math.min(5000, deadline - Date.now())) } catch (error) {
      // A known list navigation can destroy the previous execution context. Other failures are terminal.
      const message = error instanceof Error ? error.message : String(error)
      if (!/context.*destroyed|navigation|navigating|frame.*disposed|Script failed to execute|page execution timeout/i.test(message)) throw error
      lastNavigationError = message
      await new Promise(resolve => setTimeout(resolve, 500))
      continue
    }
    const response = object(result)
    // The desktop eval bridge may return an empty object while Chromium is replacing the main frame.
    if (response && Object.keys(response).length === 0) {
      await new Promise(resolve => setTimeout(resolve, 500))
      continue
    }
    if (!response || typeof response.state !== 'string') fail('malformed page execution result')
    if (response.state === 'error') fail(string(response.message, 'reader error'))
    if (response.state === 'ready') return normalizeArticleContentPage(platform, response, cursor)
    if (response.state !== 'loading') fail('unrecognized page execution state')
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  fail(lastNavigationError ? 'creator list did not become ready after navigation' : 'creator list readiness timeout')
}
