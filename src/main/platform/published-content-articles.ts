import type { PublishedItem, PublishedPage } from './published-content-types'

/** Initial authenticated creator homes; the parent owns the hidden BrowserWindow. */
export const ARTICLE_CONTENT_HOMES: Readonly<Record<string, string>> = Object.freeze({
  zhihu: 'https://www.zhihu.com/creator',
  cnblogs: 'https://i.cnblogs.com/posts',
  sohu: 'https://mp.sohu.com/home',
  juejin: 'https://juejin.cn/creator/content/article/essays',
  netease: 'https://mp.163.com/#/content-manage',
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
function id(value: unknown, platform?: string): string {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 1) fail('unsafe numeric id')
    return String(value)
  }
  const result = string(value, 'article id')
  if (platform === 'netease') {
    if (!/^[A-Za-z0-9]{6,40}$/.test(result)) fail('malformed article id')
    return result
  }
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
  const externalId = id(row.id, platform)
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
            ? /^\/question\/\d+\/answer\/(\d+)\/?$/.exec(parsed.pathname)?.[1]
            : platform === 'juejin' && parsed.hostname === 'juejin.cn'
              ? /^\/post\/(\d+)\/?$/.exec(parsed.pathname)?.[1]
              : platform === 'netease' && /^(?:www\.)?163\.com$/.test(parsed.hostname)
                ? /^\/dy\/article\/([A-Za-z0-9]+)\.html\/?$/.exec(parsed.pathname)?.[1] : null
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
      const a = wrap.querySelector<HTMLAnchorElement>('.article-content-info h3.title a') || wrap.querySelector<HTMLAnchorElement>('a[href*="/a/"]')
      const href = a?.href || null
      const match = href ? new URL(href).pathname.match(/^\/a\/(\d+(?:_\d+)?)\/?$/) : null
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

/**
 * 知乎已发布文章/回答列表抓取（在已登录的 www.zhihu.com 同源上下文内调用官方列表接口）。
 * 优先走 `/api/v4/me` + `/api/v4/members/{url_token}/articles`，即使未开通创作中心的账号也能读取；
 * 若为空再尝试 `/api/v4/creators/creations/v2/all` 兜底，最后兜底读取 DOM 里的专栏链接。
 */
async function readZhihuContentPage(
  page: number,
  cursor: string | undefined,
  execute: (code: string) => Promise<unknown>,
): Promise<PublishedPage> {
  const offset = (page - 1) * 20
  const script = `(async () => {
    try {
      const host = location.hostname;
      if (host !== 'www.zhihu.com' || /\\/(?:signin|signup)(?:\\/|$)/.test(location.pathname)) {
        return { state: 'error', message: '知乎登录已失效，请先登录账号' };
      }
      const rows = [];
      const seen = new Set();
      let total = 0;
      let hasMore = false;
      const pushRow = (id, title, url, publishedAt, type, status) => {
        const sid = String(id || '').trim();
        const stitle = String(title || '').trim();
        if (!sid || !stitle || seen.has(sid)) return;
        seen.add(sid);
        rows.push({ id: sid, title: stitle, url: url || null, publishedAt: publishedAt ?? null, type: type || '文章', status: status || '已发布' });
      };

      // 1) 通过 /api/v4/me 获取 url_token 再查当前账号专栏文章列表
      const meRes = await fetch('/api/v4/me?include=url_token', { credentials: 'include', signal: AbortSignal.timeout(10000) }).catch(() => null);
      if (meRes && meRes.ok) {
        const me = await meRes.json().catch(() => null);
        const token = me && typeof me.url_token === 'string' ? me.url_token.trim() : '';
        if (token) {
          const artRes = await fetch('/api/v4/members/' + encodeURIComponent(token) + '/articles?limit=20&offset=${offset}&sort_by=created', {
            credentials: 'include',
            signal: AbortSignal.timeout(12000),
          }).catch(() => null);
          if (artRes && artRes.ok) {
            const payload = await artRes.json().catch(() => null);
            const data = Array.isArray(payload && payload.data) ? payload.data : [];
            for (const item of data) {
              const id = item && (item.id || item.article_id);
              const title = item && item.title;
              if (!id || !title) continue;
              const ts = Number(item.created || item.updated || 0);
              const publishedAt = Number.isFinite(ts) && ts > 0 ? (ts < 1e12 ? ts * 1000 : ts) : null;
              pushRow(id, title, 'https://zhuanlan.zhihu.com/p/' + String(id), publishedAt, '文章', '已发布');
            }
            const paging = payload && payload.paging;
            if (paging && typeof paging.totals === 'number' && Number.isSafeInteger(paging.totals)) {
              total = Math.max(total, paging.totals);
            }
            if (paging && paging.is_end === false) hasMore = true;
          }
        }
      }

      // 2) 补查创作中心综合内容接口（覆盖文章与回答）
      if (rows.length === 0) {
        const crRes = await fetch('/api/v4/creators/creations/v2/all?start=0&end=0&limit=20&offset=${offset}&need_co_creation=1&sort_type=created', {
          credentials: 'include',
          signal: AbortSignal.timeout(12000),
        }).catch(() => null);
        if (crRes && crRes.ok) {
          const payload = await crRes.json().catch(() => null);
          const data = Array.isArray(payload && payload.data) ? payload.data : [];
          for (const entry of data) {
            const item = (entry && entry.data) || entry || {};
            const kind = String(item.type || entry.type || '').toLowerCase();
            if (kind === 'article') {
              const id = item.id;
              const title = item.title;
              const ts = Number(item.created || item.created_time || item.updated_time || 0);
              const publishedAt = Number.isFinite(ts) && ts > 0 ? (ts < 1e12 ? ts * 1000 : ts) : null;
              pushRow(id, title, id ? 'https://zhuanlan.zhihu.com/p/' + String(id) : null, publishedAt, '文章', '已发布');
            } else if (kind === 'answer' && item.question && item.question.id && item.id) {
              const ts = Number(item.created_time || item.updated_time || 0);
              const publishedAt = Number.isFinite(ts) && ts > 0 ? (ts < 1e12 ? ts * 1000 : ts) : null;
              pushRow(item.id, item.question.title || ('回答 ' + item.id), 'https://www.zhihu.com/question/' + String(item.question.id) + '/answer/' + String(item.id), publishedAt, '回答', '已发布');
            }
          }
          const paging = payload && payload.paging;
          if (paging && typeof paging.totals === 'number' && Number.isSafeInteger(paging.totals)) {
            total = Math.max(total, paging.totals);
          }
          if (paging && paging.is_end === false) hasMore = true;
        }
      }

      // 3) 兜底：从当前页面 DOM 读取专栏链接
      if (rows.length === 0) {
        for (const a of Array.from(document.querySelectorAll('a[href*="zhuanlan.zhihu.com/p/"]'))) {
          const href = a.href || '';
          const m = /zhuanlan\\.zhihu\\.com\\/p\\/(\\d+)/.exec(href);
          const title = (a.innerText || a.textContent || '').trim();
          if (m && title) pushRow(m[1], title, 'https://zhuanlan.zhihu.com/p/' + m[1], null, '文章', '已发布');
        }
      }

      total = Math.max(total, rows.length);
      return { state: 'ready', listKnown: true, page: ${page}, rows: rows.slice(0, 50), total, hasMore };
    } catch (e) {
      return { state: 'error', message: (e && e.message) ? String(e.message) : '知乎列表读取异常' };
    }
  })()`
  const raw = await executeBounded(execute, script, 20000)
  const response = object(raw)
  if (!response || typeof response.state !== 'string') fail('malformed zhihu execution result')
  if (response.state === 'error') fail(string(response.message, 'zhihu reader error'))
  if (response.state !== 'ready') fail('unexpected zhihu reader state')
  return normalizeArticleContentPage('zhihu', response, cursor)
}

/**
 * 稀土掘金文章列表抓取（在已登录的 juejin.cn 创作者中心上下文内调用官方接口 + 列表 DOM 补充）。
 *
 * 1) `GET https://api.juejin.cn/user_api/v1/user/get` 校验登录态并获取 `user_id`；
 * 2) `POST https://api.juejin.cn/content_api/v1/article/query_list` 拉取已发布文章列表（含精确 article_id、标题、ctime、audit_status）；
 * 3) 第 1 页同时补充扫描创作者中心 DOM（覆盖尚未出现在公开列表的「审核中 / 未通过」条目，供审核巡检感知）。
 */
async function readJuejinContentPage(
  page: number,
  cursor: string | undefined,
  execute: (code: string) => Promise<unknown>,
): Promise<PublishedPage> {
  const apiCursor = String((page - 1) * 10)
  const script = `(async () => {
    try {
      const host = location.hostname;
      if (host !== 'juejin.cn' || /\\/(?:login|signin)(?:\\/|$)/i.test(location.pathname)) {
        return { state: 'error', message: '稀土掘金登录已失效，请先登录账号' };
      }

      const meRes = await fetch('https://api.juejin.cn/user_api/v1/user/get', {
        credentials: 'include',
        signal: AbortSignal.timeout(10000),
      }).catch(() => null);
      if (!meRes || !meRes.ok) {
        return { state: 'error', message: '稀土掘金用户信息接口请求失败' };
      }
      const me = await meRes.json().catch(() => null);
      if (!me || me.err_no !== 0 || !me.data || !me.data.user_id) {
        return { state: 'error', message: '稀土掘金登录已失效，请重新登录账号' };
      }
      const userId = String(me.data.user_id).trim();

      const rows = [];
      const seen = new Set();
      let total = 0;
      let hasMore = false;
      const pushRow = (id, title, url, publishedAt, type, status) => {
        const sid = String(id || '').trim();
        const stitle = String(title || '').trim();
        if (!/^\\d+$/.test(sid) || !stitle || seen.has(sid)) return;
        seen.add(sid);
        rows.push({
          id: sid,
          title: stitle,
          url: url || null,
          publishedAt: publishedAt ?? null,
          type: type || '文章',
          status: status || '已发布',
        });
      };

      const listRes = await fetch('https://api.juejin.cn/content_api/v1/article/query_list', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ user_id: userId, sort_type: 2, cursor: ${JSON.stringify(apiCursor)} }),
        signal: AbortSignal.timeout(12000),
      }).catch(() => null);

      if (listRes && listRes.ok) {
        const payload = await listRes.json().catch(() => null);
        if (payload && payload.err_no === 0) {
          const data = Array.isArray(payload.data) ? payload.data : [];
          for (const entry of data) {
            const info = (entry && entry.article_info) || entry || {};
            const aid = String((entry && entry.article_id) || info.article_id || '').trim();
            const title = String(info.title || '').trim();
            if (!aid || !title) continue;
            const audit = Number(info.audit_status);
            const verify = Number(info.verify_status);
            let statusText = '已发布';
            let url = 'https://juejin.cn/post/' + aid;
            if (audit === 3) {
              statusText = '审核未通过';
              url = null;
            } else if (audit === 1 || audit === 0 || (verify === 0 && audit !== 2)) {
              statusText = '审核中';
              url = null;
            }
            const ts = Number(info.ctime || info.mtime || 0);
            const publishedAt = Number.isFinite(ts) && ts > 0 ? (ts < 1e12 ? ts * 1000 : ts) : null;
            pushRow(aid, title, url, publishedAt, '文章', statusText);
          }
          if (typeof payload.count === 'number' && Number.isSafeInteger(payload.count) && payload.count >= 0) {
            total = Math.max(total, payload.count);
          }
          if (payload.has_more === true) hasMore = true;
        }
      }

      // 第 1 页补充扫描创作者中心渲染列表：覆盖尚未进入公开接口的「审核中 / 未通过」条目
      if (${page} === 1) {
        for (const a of Array.from(document.querySelectorAll('a[href*="/post/"]'))) {
          const href = a.href || '';
          const m = /juejin\\.cn\\/post\\/(\\d+)/.exec(href);
          if (!m) continue;
          const aid = m[1];
          const title = (a.innerText || a.textContent || '').trim();
          if (!title) continue;
          const card = a.closest('li, .essay-list .item, [class*="article-item"], [class*="essay-item"], [class*="item"]');
          const cardText = card ? (card.innerText || '') : '';
          let statusText = '已发布';
          let url = 'https://juejin.cn/post/' + aid;
          if (/未通过|不通过|已下架|违规/.test(cardText)) {
            statusText = '审核未通过';
            url = null;
          } else if (/审核中|待审核/.test(cardText)) {
            statusText = '审核中';
            url = null;
          }
          pushRow(aid, title, url, null, '文章', statusText);
        }
      }

      total = Math.max(total, rows.length);
      return { state: 'ready', listKnown: true, page: ${page}, rows: rows.slice(0, 50), total, hasMore };
    } catch (e) {
      return { state: 'error', message: (e && e.message) ? String(e.message) : '稀土掘金列表读取异常' };
    }
  })()`
  const raw = await executeBounded(execute, script, 20000)
  const response = object(raw)
  if (!response || typeof response.state !== 'string') fail('malformed juejin execution result')
  if (response.state === 'error') fail(string(response.message, 'juejin reader error'))
  if (response.state !== 'ready') fail('unexpected juejin reader state')
  return normalizeArticleContentPage('juejin', response, cursor)
}

/**
 * 网易号内容管理列表抓取（https://mp.163.com/#/content-manage）。
 * 从已渲染的卡片 DOM 中提取公开文章链接（https://www.163.com/dy/article/<docId>.html）、
 * 标题、发布状态（已发布/审核中/未通过/待发布/处理失败）与创建时间。
 */
async function readNeteaseContentPage(
  page: number,
  cursor: string | undefined,
  execute: (code: string) => Promise<unknown>,
): Promise<PublishedPage> {
  const script = `(async () => {
    try {
      const host = location.hostname;
      if (host !== 'mp.163.com' || /\\/(?:login|signin)/i.test(location.pathname)) {
        return { state: 'error', message: 'netease login required（请重新登录）' };
      }
      const startedAt = Date.now();
      const deadline = startedAt + 10000;
      while (Date.now() < deadline) {
        if (document.querySelector('a[href*="163.com/dy/article/"]')) {
          await new Promise(r => setTimeout(r, 300));
          break;
        }
        const bodyText = (document.body && document.body.innerText) || '';
        // 网易号内容管理页在 list.do 返回前会先闪现「0条内容 / 暂无数据」，需等至少 3 秒再接受空态
        if (Date.now() - startedAt >= 3000 && (bodyText.includes('条内容') || bodyText.includes('暂无数据'))) {
          break;
        }
        await new Promise(r => setTimeout(r, 350));
      }
      const bodyText = (document.body && document.body.innerText) || '';
      if (/网易号登录|手机号登录/.test(bodyText) && !bodyText.includes('内容管理')) {
        return { state: 'error', message: 'netease login required（请重新登录）' };
      }
      const countMatch = /(\\d+)\\s*条内容/.exec(bodyText);
      const listKnown = Boolean(countMatch || bodyText.includes('暂无数据') || document.querySelector('a[href*="163.com/dy/article/"]'));
      if (!listKnown) {
        return { state: 'error', message: 'netease content list not ready' };
      }
      const seen = new Set();
      const rows = [];
      const pad = (n) => String(n).padStart(2, '0');
      const now = new Date(Date.now() + 8 * 3600 * 1000);
      const todayStr = now.getUTCFullYear() + '-' + pad(now.getUTCMonth() + 1) + '-' + pad(now.getUTCDate());
      const links = Array.from(document.querySelectorAll('a[href*="163.com/dy/article/"]'));
      for (const a of links) {
        const href = String(a.href || '').trim();
        const m = /163\\.com\\/dy\\/article\\/([A-Za-z0-9]+)\\.html/i.exec(href);
        if (!m) continue;
        const docId = m[1];
        if (seen.has(docId)) continue;
        seen.add(docId);
        const title = String(a.textContent || '').replace(/\\s+/g, ' ').trim();
        if (!title) continue;
        let card = a;
        for (let i = 0; i < 8 && card && card.parentElement; i++) {
          card = card.parentElement;
          const t = card.innerText || '';
          if (t.includes('已发布') || t.includes('审核中') || t.includes('未通过') || t.includes('待发布') || t.includes('处理失败') || t.includes('创建于')) {
            break;
          }
        }
        const cardText = (card && card.innerText) || '';
        let status = '已发布';
        if (cardText.includes('未通过')) status = '未通过';
        else if (cardText.includes('审核中')) status = '审核中';
        else if (cardText.includes('待发布')) status = '待发布';
        else if (cardText.includes('处理失败')) status = '处理失败';
        else if (cardText.includes('已发布')) status = '已发布';
        let publishedAt = null;
        const fullTime = /(\\d{4}-\\d{2}-\\d{2}[ T]\\d{2}:\\d{2}(?::\\d{2})?)/.exec(cardText);
        if (fullTime) {
          publishedAt = fullTime[1];
        } else {
          const hm = /创建于\\s*(\\d{2}:\\d{2})/.exec(cardText);
          if (hm) publishedAt = todayStr + ' ' + hm[1];
        }
        rows.push({
          id: docId,
          title,
          url: 'https://www.163.com/dy/article/' + docId + '.html',
          publishedAt,
          type: '文章',
          status,
        });
        if (rows.length >= 50) break;
      }
      const total = countMatch ? Number(countMatch[1]) : rows.length;
      return {
        state: 'ready',
        listKnown: true,
        page: ${page},
        total,
        hasMore: false,
        rows,
      };
    } catch (e) {
      return { state: 'error', message: String(e && e.message ? e.message : e) };
    }
  })()`
  const raw = await executeBounded(execute, script, 15000)
  const response = object(raw)
  if (!response || typeof response.state !== 'string') fail('malformed netease execution result')
  if (response.state === 'error') fail(string(response.message, 'netease reader error'))
  if (response.state !== 'ready') fail('unexpected netease reader state')
  return normalizeArticleContentPage('netease', response, cursor)
}

/** One bounded page, with opaque cursors. Blog园 enumerates 随笔 then 文章; Sohu uses rendered published-only pagination. */
export async function readArticleContentPage(platform: string, cursor: string | undefined, execute: (code: string) => Promise<unknown>): Promise<PublishedPage> {
  supported(platform)
  const requested = parseCursor(platform, cursor)
  if (platform === 'zhihu') {
    return readZhihuContentPage(requested.page, cursor, execute)
  }
  if (platform === 'juejin') {
    return readJuejinContentPage(requested.page, cursor, execute)
  }
  if (platform === 'netease') {
    return readNeteaseContentPage(requested.page, cursor, execute)
  }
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
