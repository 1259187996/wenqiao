import type { Account } from '../db/schema'
import type { PublishedItem, PublishedPage } from './published-content-types'
import { sessionManager } from './session-manager'
import { safeLoadURL } from './safe-load'
import { CONTENT_PLATFORMS } from '../../shared/published-content-policy'
import { ARTICLE_CONTENT_HOMES, readArticleContentPage } from './published-content-articles'
import { SOCIAL_CONTENT_HOMES, readSocialContentPage } from './published-content-social'
import { VIDEO_CONTENT_HOMES, readVideoContentPage } from './published-content-video'

export const SUPPORTED_CONTENT_PLATFORMS = CONTENT_PLATFORMS
const homes: Record<string, string> = {
  ...ARTICLE_CONTENT_HOMES,
  ...SOCIAL_CONTENT_HOMES,
  ...VIDEO_CONTENT_HOMES,
  toutiaohao: 'https://mp.toutiao.com/profile_v4/manage/content/all',
  baijiahao: 'https://baijiahao.baidu.com/builder/rc/content?type=news',
  csdn: 'https://mp.csdn.net/mp_blog/manage/article',
}
type Obj = Record<string, unknown>
function obj(value: unknown): Obj { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('平台返回结构已变化'); return value as Obj }
function text(value: unknown): string { return typeof value === 'string' ? value.trim() : '' }
function id(value: unknown): string { return typeof value === 'string' ? value : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : '' }
function date(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? (value < 1e12 ? value * 1000 : value) : null
  const s = text(value); if (!s) return null
  const n = Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(s) ? s.replace(' ', 'T') + '+08:00' : s)
  return Number.isFinite(n) ? n : null
}
function web(value: unknown): string | null {
  try { const u = new URL(text(value)); if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.port) return null; u.protocol = 'https:'; return u.href } catch { return null }
}
function toutiaoCanonicalUrl(rawUrl: string | null): string | null {
  if (!rawUrl) return null
  try {
    const u = new URL(rawUrl)
    if (!/(^|\.)toutiao\.com$/i.test(u.hostname)) return rawUrl
    if (/^\/(?:article\/|item\/|i|a)\d+/.test(u.pathname)) return rawUrl
    const pid = u.searchParams.get('pgc_id') ?? u.searchParams.get('item_id') ?? u.searchParams.get('article_id') ?? ''
    if (/^\d{10,}$/.test(pid)) return `https://www.toutiao.com/article/${pid}/`
  } catch { /* ignore */ }
  return rawUrl
}
export function normalizePublishedPage(platform: string, raw: unknown, cursor: string): PublishedPage {
  const d = obj(raw)
  let rows: unknown[]; let nextCursor: string | null = null
  if (platform === 'baijiahao') {
    if (d.errno !== 0) throw new Error('百家号读取失败，请检查登录状态')
    const data = obj(d.data); if (!Array.isArray(data.list)) throw new Error('百家号列表结构已变化')
    rows = data.list
    const page = obj(data.page)
    if (typeof page.currentPage !== 'number' || typeof page.totalPage !== 'number' || !Number.isSafeInteger(page.currentPage) || !Number.isSafeInteger(page.totalPage) || page.currentPage !== Number(cursor) || page.currentPage < 1 || page.totalPage < 0 || (page.totalPage === 0 ? rows.length !== 0 || page.currentPage !== 1 : page.currentPage > page.totalPage)) throw new Error('百家号分页结构已变化')
    if (page.currentPage < page.totalPage) nextCursor = String(page.currentPage + 1)
  } else if (platform === 'toutiaohao') {
    if ((d.errno !== 0 && d.errno !== 20100) || d.message !== 'success' || d.login_status !== 1 || !Array.isArray(d.data) || typeof d.has_more !== 'boolean') throw new Error('头条号读取失败或登录已失效')
    rows = d.data
    if (d.has_more) { nextCursor = id(d.offset); if (!nextCursor || nextCursor === cursor) throw new Error('头条号分页游标无效') }
  } else if (platform === 'csdn') {
    if (!Array.isArray(d.items) || typeof d.hasMore !== 'boolean') throw new Error('CSDN 列表未加载，请检查登录状态')
    rows = d.items
    if (d.hasMore) nextCursor = String(Number(cursor) + 1)
  } else throw new Error('该平台暂不支持内容同步')
  if (rows.length > 50) throw new Error('平台列表超出单页限制')
  const items: PublishedItem[] = rows.map(row => {
    let r = obj(row)
    if (platform === 'toutiaohao') {
      const origin = obj(obj(obj(r.assembleCell).itemCell).extra).origin_content
      r = obj(obj(JSON.parse(text(origin))).ArticleAttr)
      const actions = r.ActionUrls ? obj(r.ActionUrls) : {}
      const desktop = actions['2'] ? obj(actions['2']) : {}
      const gid = id(r.Gid)
      const statusDesc = text(r.StatusDesc) || '未知'
      const rawShare = web(desktop.Share)
      const shareUrl = toutiaoCanonicalUrl(rawShare)
      // 头条号审核通过/已展示但 Share 暂时为空时，用 Gid 拼出公开文章页地址
      const fallbackUrl = !shareUrl && /^\d{10,}$/.test(gid) && /已发布|推荐|展示/.test(statusDesc)
        ? `https://www.toutiao.com/article/${gid}/`
        : null
      return { externalId: gid, title: text(r.Title), url: shareUrl ?? fallbackUrl, coverUrl: r.CoverImage ? web(obj(r.CoverImage).ImageURL) : null, publishedAt: date(r.ShowTime), contentType: text(r.TypeDesc) || '文章', platformStatus: statusDesc }
    }
    if (platform === 'csdn') return { externalId: id(r.externalId), title: text(r.title), url: web(r.url), coverUrl: null, publishedAt: date(r.publishedAt), contentType: '文章', platformStatus: text(r.platformStatus) || '已发布' }
    return { externalId: id(r.id) || id(r.article_id), title: text(r.title), url: web(r.url), coverUrl: null, publishedAt: date(r.publish_at || r.publish_time), contentType: text(r.type) || '文章', platformStatus: text(r.status) || '未知' }
  })
  if (items.some(item => !item.externalId || !item.title)) throw new Error('平台内容缺少标识或标题，未保存本页')
  return { items, nextCursor }
}

/** Read-only, isolated window: never navigate the publishing/status worker. */
export async function readPublishedPage(account: Account, cursor?: string): Promise<PublishedPage> {
  const home = homes[account.platform]
  if (!home) throw new Error('该平台暂不支持内容同步')
  const legacy = ['toutiaohao', 'baijiahao', 'csdn'].includes(account.platform)
  const page = cursor || (account.platform === 'toutiaohao' ? '0' : '1')
  if (legacy && (!/^\d{1,16}$/.test(page) || (account.platform !== 'toutiaohao' && (Number(page) < 1 || Number(page) > 1000)))) throw new Error('无效分页游标')
  const { BrowserWindow } = require('electron') as typeof import('electron')
  const win = new BrowserWindow({ show: false, width: 1440, height: 900, webPreferences: { partition: sessionManager.partitionOf(account.id), contextIsolation: true, nodeIntegration: false, sandbox: true } })
  win.webContents.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36')
  const navigationTimer = setTimeout(() => { if (!win.isDestroyed()) win.destroy() }, 45000)
  try {
    try { await safeLoadURL(win, home) } catch (error) {
      const detail = error instanceof Error ? error.message : typeof error === 'string' && error ? error : '未知页面错误'
      throw new Error(`内容页导航失败：${detail}`)
    }
    const execute = async (code: string): Promise<unknown> => {
      try { return await win.webContents.mainFrame.executeJavaScript(code) } catch (error) {
        if (account.platform !== 'weixin_channels' || error === undefined) throw error
        const detail = error instanceof Error ? error.message : typeof error === 'string' && error ? error : '未知页面错误'
        throw new Error(`视频号页面执行失败：${detail}`)
      }
    }
    const origin = new URL(home).origin
    if (!legacy) {
      const read = Object.hasOwn(ARTICLE_CONTENT_HOMES, account.platform) ? readArticleContentPage
        : Object.hasOwn(SOCIAL_CONTENT_HOMES, account.platform) ? readSocialContentPage : readVideoContentPage
      const result = await read(account.platform, cursor, execute)
      const finalUrl = new URL(win.webContents.getURL())
      if (finalUrl.origin !== origin || /signin|passport|\/login/.test(finalUrl.pathname)) throw new Error('读取期间登录跳转，未保存本页')
      return result
    }
    for (let attempt = 0; attempt < 20; attempt++) {
      if (new URL(win.webContents.getURL()).origin !== origin || /signin|passport|\/login/.test(win.webContents.getURL())) throw new Error('登录已失效，请重新登录后同步')
      const ready = await execute(account.platform === 'toutiaohao'
        ? `performance.getEntriesByType('resource').some(x=>x.name.includes('/api/feed/mp_provider'))`
        : account.platform === 'csdn' ? `!!document.querySelector('.article-list-item-txt, [class*="empty"]') || /已发布\\(0\\)/.test(document.body.innerText)` : `document.readyState === 'complete'`)
      if (ready) break
      if (attempt === 19) throw new Error('平台列表加载超时，请稍后重试')
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    let raw: unknown
    if (account.platform === 'baijiahao') {
      const endpoint = '/pcui/article/lists?currentPage=' + page + '&pageSize=20&search=&type=news&collection=&startDate=&endDate=&clearBeforeFetch=false'
      raw = await execute(`(async()=>{const r=await fetch(${JSON.stringify(endpoint)},{credentials:'same-origin',signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('HTTP '+r.status);return r.json()})()`)
    } else if (account.platform === 'toutiaohao') {
      raw = await execute(`(async()=>{const s=performance.getEntriesByType('resource').map(x=>x.name).find(x=>x.includes('/api/feed/mp_provider'));if(!s)throw Error('列表接口未就绪');const u=new URL(s);if(u.origin!==location.origin)throw Error('非法接口来源');u.searchParams.set('offset',${JSON.stringify(page)});const r=await fetch(u.href,{credentials:'same-origin',signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('HTTP '+r.status);return r.json()})()`)
    } else {
      // The CSDN API requires per-request signatures; use the authenticated rendered list.
      const snapshot = `(()=>{const tab=[...document.querySelectorAll('[role="tab"]')].find(n=>(n.textContent||'').trim().startsWith('已发布('));const active=document.querySelector('.el-pager .number.active,.el_mcm-pager .number.is-active,.el-pager .number.is-active,.el-pagination [aria-current="page"],.el_mcm-pagination [aria-current="page"]');const rows=[...document.querySelectorAll('.article-list-item-txt')].map(n=>n.textContent?.trim());const busy=[...document.querySelectorAll('.el-loading-mask,.el_mcm-loading-mask')].some(n=>getComputedStyle(n).display!=='none');const responses=performance.getEntriesByType('resource').filter(x=>{const u=new URL(x.name);return u.origin==='https://bizapi.csdn.net'&&u.pathname==='/blog/phoenix/console/v1/article/list'}).map(x=>({start:x.startTime,end:x.responseEnd}));return {selected:!!tab?.classList.contains('active'),page:active?Number(active.textContent):1,signature:JSON.stringify(rows),count:rows.length,busy,empty:/已发布[(]0[)]/.test(tab?.textContent||''),responses}})()`
      const waitPage = async (expected: number, previous?: string, selectedAfter: number | null = null): Promise<string> => {
        for (let attempt = 0; attempt < 30; attempt++) {
          const s = await execute(snapshot) as { selected: boolean; page: number; signature: string; count: number; busy: boolean; empty: boolean; responses: { start: number; end: number }[] }
          const responseReady = selectedAfter === null || s.responses.some(r => r.start >= selectedAfter && r.end > r.start)
          if (responseReady && s.selected && s.page === expected && !s.busy && (s.count > 0 || s.empty) && (previous === undefined || previous !== s.signature)) return s.signature
          await new Promise(resolve => setTimeout(resolve, 500))
        }
        throw new Error('CSDN 列表分页未完成，未保存本页')
      }
      // Selecting the tab can update its active class before replacing the all-list rows.
      // The result may be identical, so wait for a new completed list request, not a row change.
      const selectedAfter = await execute(`(()=>{const tab=[...document.querySelectorAll('[role="tab"]')].find(n=>(n.textContent||'').trim().startsWith('已发布('));if(!tab)throw Error('CSDN 已发布列表入口未找到');if(tab.classList.contains('active'))return null;const marker=performance.now();tab.click();return marker})()`) as number | null
      let signature = await waitPage(1, undefined, selectedAfter)
      for (let n = 1; n < Number(page); n++) {
        const clicked = await execute(`(()=>{const b=document.querySelector('.btn-next');if(!b||b.disabled||b.getAttribute('aria-disabled')==='true')return false;b.click();return true})()`)
        if (!clicked) throw new Error('CSDN 分页不可用，请重新同步最新内容')
        signature = await waitPage(n + 1, signature)
      }
      raw = await execute(`(()=>{const links=[...document.querySelectorAll('a[href*="blog.csdn.net/"][href*="/article/details/"]')];const items=links.map(a=>{const r=a.closest('.list-item-mp-right');if(!r)throw Error('CSDN 列表结构已变化');return {externalId:new URL(a.href).pathname.split('/').pop(),title:r.querySelector('.article-list-item-txt')?.innerText?.trim(),url:a.href,publishedAt:r.querySelector('.article-list-item-time')?.innerText?.trim(),platformStatus:'已发布'}});if(!items.length&&!/已发布\\(0\\)|暂无文章|暂无内容/.test(document.body.innerText))throw Error('无法确认CSDN空列表');const b=document.querySelector('.btn-next');return {items,hasMore:!!b&&!b.disabled&&b.getAttribute('aria-disabled')!=='true'}})()`)
    }
    const finalUrl = new URL(win.webContents.getURL())
    if (finalUrl.origin !== origin || /signin|passport|\/login/.test(finalUrl.pathname)) throw new Error('读取期间登录跳转，未保存本页')
    return normalizePublishedPage(account.platform, raw, page)
  } finally { clearTimeout(navigationTimer); if (!win.isDestroyed()) win.destroy() }
}
