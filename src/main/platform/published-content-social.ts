import type { PublishedItem, PublishedPage } from './published-content-types'

export const SOCIAL_CONTENT_HOMES: Record<string, string> = {
  gongzhonghao: 'https://mp.weixin.qq.com/',
  xiaohongshu: 'https://creator.xiaohongshu.com/new/note-manager',
}
type Obj = Record<string, unknown>
function object(value: unknown): Obj {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('社交平台列表结构已变化')
  return value as Obj
}
function text(value: unknown): string { return typeof value === 'string' ? value.trim() : '' }
function identity(value: unknown): string { return typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : '' }
function integer(value: unknown): number { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('平台列表总数结构已变化'); return value }
function seconds(value: unknown): number | null { return typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1e11 ? value * 1000 : null }
function url(value: unknown): string | null {
  try {
    const u = new URL(text(value))
    // 微信公众号后台经常返回 http://mp.weixin.qq.com/s?...，统一升为 https 避免丢链和匹配失败。
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.port) return null
    u.protocol = 'https:'
    return u.href
  } catch { return null }
}
function boundary(value: string): string {
  let id: string
  try { id = decodeURIComponent(value) } catch { throw new Error('无效分页游标') }
  if (!id.trim() || id.length > 300 || /[\u0000-\u001f\u007f]/.test(id)) throw new Error('无效分页游标')
  return id
}
function wechatCursor(cursor: string): [number, number, string | null] {
  if (cursor === '0:0') return [0, 0, null]
  const match = /^(\d{1,5}):(0|50):(.{1,600})$/.exec(cursor)
  if (!match) throw new Error('无效公众号分页游标')
  const begin = Number(match[1]), slice = Number(match[2])
  if (String(begin) !== match[1] || begin % 10 || begin > 10000 || (begin === 0 && slice === 0)) throw new Error('无效公众号分页游标')
  return [begin, slice, boundary(match[3])]
}
function xhsCursor(cursor: string): [number, string | null] {
  if (cursor === '0') return [0, null]
  const match = /^([1-9]\d{0,3}):([a-f\d]{24})$/i.exec(cursor)
  if (!match || Number(match[1]) % 50 || Number(match[1]) > 5000) throw new Error('无效小红书分页游标')
  return [Number(match[1]), match[2]]
}
function unique(items: PublishedItem[]): void {
  if (items.some(x => !x.externalId || !x.title)) throw new Error('平台内容缺少标识或标题，未保存本页')
  if (new Set(items.map(x => x.externalId)).size !== items.length) throw new Error('平台内容标识重复，未保存本页')
}

/** Observed appmsgpublish envelope; only explicit sent_info.time is a publication timestamp. */
function wechatBatch(raw: unknown, begin: number): { items: PublishedItem[]; total: number; count: number } {
  const d = object(raw)
  if (object(d.base_resp).ret !== 0) throw new Error('公众号读取失败或登录已失效')
  let page: Obj
  try { page = object(typeof d.publish_page === 'string' ? JSON.parse(d.publish_page) : d.publish_page) } catch { throw new Error('公众号列表结构已变化') }
  const total = integer(page.total_count)
  if (!Array.isArray(page.publish_list) || page.publish_list.length > 10 || !Array.isArray(d.visible)) throw new Error('公众号列表结构已变化')
  if (begin > total || (begin === total && total !== 0) || page.publish_list.length !== Math.min(10, total - begin)) throw new Error('公众号列表分页不完整，未保存本页')
  const visible = d.visible.map(object)
  const matched = new Set<Obj>()
  const fallbackTitles = new Set<string>()
  const items: PublishedItem[] = page.publish_list.flatMap(row => {
    let info: Obj
    try { const r = object(row); info = object(typeof r.publish_info === 'string' ? JSON.parse(r.publish_info) : r.publish_info) } catch { throw new Error('公众号发表记录结构已变化') }
    if (!Array.isArray(info.appmsgex) || !info.appmsgex.length || info.appmsgex.length > 8) throw new Error('公众号文章列表结构已变化')
    return info.appmsgex.map(article => {
      const a = object(article); const link = url(a.link)
      const externalId = identity(a.aid) || (identity(a.appmsgid) && identity(a.itemidx) ? identity(a.appmsgid) + '_' + identity(a.itemidx) : '')
      let candidates = link ? visible.filter(x => url(x.url) === link) : visible.filter(x => externalId && identity(x.aid) === externalId)
      if (!link && candidates.length === 0 && text(a.title)) {
        if (fallbackTitles.has(text(a.title))) throw new Error('公众号原始状态未能与当前列表匹配，未保存本页')
        fallbackTitles.add(text(a.title))
        candidates = visible.filter(x => text(x.title) === text(a.title))
      }
      const v = candidates.length === 1 ? candidates[0] : undefined
      if (!v || matched.has(v) || !text(v.status)) throw new Error('公众号原始状态未能与当前列表匹配，未保存本页')
      matched.add(v)
      return { externalId, title: text(a.title), url: link, coverUrl: null, publishedAt: info.sent_info ? seconds(object(info.sent_info).time) : null, contentType: text(v.contentType) || '公众号内容', platformStatus: text(v.status) }
    })
  })
  unique(items)
  return { items, total, count: page.publish_list.length }
}

export function normalizeWechatContentPage(raw: unknown, cursor: string, previousRaw?: unknown): PublishedPage {
  const [begin, slice, previousId] = wechatCursor(cursor)
  const { items, total, count } = wechatBatch(raw, begin)
  if (previousId !== null) {
    const previous = slice ? items[slice - 1] : wechatBatch(previousRaw, begin - 10).items.at(-1)
    if (previous?.externalId !== previousId) throw new Error('公众号列表已变化，请从首页重新同步')
  }
  if (slice && items.length <= slice) throw new Error('公众号分页游标已过期，请重新同步')
  const result = items.slice(slice, slice + 50)
  const next = items.length > slice + 50 ? `${begin}:50` : begin + count < total ? `${begin + count}:0` : null
  return { items: result, nextCursor: next ? `${next}:${encodeURIComponent(result[result.length - 1].externalId)}` : null }
}

/** The card's unlabelled timestamp is not asserted to be publication time. */
export function normalizeXhsContentPage(raw: unknown, cursor: string): PublishedPage {
  const [offset, previousId] = xhsCursor(cursor); const d = object(raw); const total = integer(d.total)
  if (total === 0) throw new Error('无法确认小红书空列表，未保存本页')
  if (!Array.isArray(d.items) || d.items.length > total || d.items.length < Math.min(total, offset + 50) || (offset >= total && total !== 0)) throw new Error('小红书列表未完整加载，未保存本页')
  const rows: PublishedItem[] = d.items.map(row => {
    const r = object(row)
    if (typeof r.externalId !== 'string' || !/^[a-f\d]{24}$/i.test(r.externalId)) throw new Error('小红书内容标识无效')
    return { externalId: r.externalId, title: text(r.title), url: url(r.url), coverUrl: null, publishedAt: null, contentType: r.video === true ? '视频' : '笔记', platformStatus: text(r.status) || '未标明状态' }
  })
  unique(rows)
  if (previousId !== null && rows[offset - 1]?.externalId !== previousId) throw new Error('小红书列表已变化，请从首页重新同步')
  return { items: rows.slice(offset, offset + 50), nextCursor: offset + 50 < total ? `${offset + 50}:${rows[offset + 49].externalId}` : null }
}

const delay = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 350))
const wechatSnapshot = `(async()=>{
  if(location.origin!=='https://mp.weixin.qq.com'||/bizlogin|\\/login/.test(location.pathname))throw Error('公众号登录已失效');
  if(location.pathname!=='/cgi-bin/appmsgpublish')return null;
  const bootstrap=window.wx?.cgiData;if(!bootstrap||bootstrap.begin!==BEGIN||!Array.isArray(bootstrap.publish_list))return null;
  const p=bootstrap;
  const normUrl=u=>typeof u==='string'?u.trim().replace(/^http:/i,'https:'):'';
  const visible=[...document.querySelectorAll('a.weui-desktop-mass-appmsg__title')].map(a=>{const item=a.closest('.weui-desktop-mass-media');const group=a.closest('.publish_hover_content');const lines=(item?.innerText||'').split('\\n').map(x=>x.trim());const statuses=lines.filter(x=>/^(仅自己可见|仅我可见|已删除|已屏蔽|审核中|审核不通过|未通过|审核通过|原创|发表成功|群发成功|群发中|已群发)$/.test(x));const groupStatus=(group?.innerText||'').split('\\n').map(x=>x.trim()).find(x=>/^(已发表|发表中|发表失败|定时发表|发表成功|群发成功|群发中|已群发|审核中|待发表)$/.test(x));const merged=[groupStatus,...statuses].filter(Boolean).join(' · ');const fallbackStatus=merged||(a.href&&/mp\\.weixin\\.qq\\.com\\/s[/?]/.test(a.href)?'已发表':'状态同步中');return {url:normUrl(a.href),title:a.querySelector('span')?.textContent?.trim(),status:fallbackStatus,contentType:item?.classList.contains('weui-desktop-mass-appmsg')?'图文':'公众号内容'}});
  if(p.publish_list.length&&visible.length===0)return null;
  return {base_resp:{ret:0},publish_page:JSON.stringify({total_count:p.total_count,publish_list:p.publish_list.map(i=>({publish_info:JSON.stringify({sent_info:i.sent_info?{time:i.sent_info.time}:undefined,appmsgex:(i.appmsg_info?.length?i.appmsg_info:i.appmsgex)?.map(a=>({aid:a.aid,appmsgid:a.appmsgid,itemidx:a.itemidx,title:visible.find(v=>v.url&&v.url===normUrl(a.content_url||a.link))?.title||a.title,link:normUrl(a.content_url||a.link)||undefined}))})}))}),visible};
})()`
const xhsSnapshot = `(()=>{
  if(location.origin!=='https://creator.xiaohongshu.com'||/\\/login/.test(location.pathname)||/扫码登录|手机号登录/.test(document.body.innerText))throw Error('小红书登录已失效');
  if(location.pathname!=='/new/note-manager')throw Error('小红书内容管理页面不可用');
  const text=document.body.innerText;const totalMatch=text.match(/全部\\s*(\\d+)/)||text.match(/共\\s*(\\d+)\\s*篇笔记/);if(!totalMatch)return null;
  const items=[...document.querySelectorAll('.note-card')].map(n=>{let impression;try{impression=JSON.parse(n.getAttribute('data-impression'))}catch{throw Error('小红书笔记标识结构已变化')}
    const link=[...n.querySelectorAll('a[href]')].find(a=>{try{const u=new URL(a.href);return u.origin==='https://www.xiaohongshu.com'&&/^\\/(explore|discovery\\/item)\\//.test(u.pathname)}catch{return false}});
    return {externalId:impression?.noteTarget?.value?.noteId,title:n.querySelector('.note-card__title')?.textContent?.trim(),status:[...n.querySelectorAll('.note-card__tag')].map(x=>x.textContent?.trim()).filter(Boolean).join(' · '),video:!!n.querySelector('.play_time'),url:link?.href||null}});
  return {total:Number(totalMatch[1]),items};
})()`

export async function readSocialContentPage(platform: string, cursor: string | undefined, execute: (code: string) => Promise<unknown>): Promise<PublishedPage> {
  if (!(platform in SOCIAL_CONTENT_HOMES)) throw new Error('该平台不支持社交内容同步')
  if (platform === 'gongzhonghao') {
    const page = cursor ?? '0:0'; const [begin, slice, previousId] = wechatCursor(page)
    let currentBegin = previousId !== null && slice === 0 ? begin - 10 : begin
    let previousRaw: unknown
    let navigated = false
    for (let attempt = 0; attempt < 65; attempt++) {
      if (!navigated) {
        navigated = await execute(`(()=>{if(location.origin!=='https://mp.weixin.qq.com'||/bizlogin|\\/login/.test(location.pathname))throw Error('公众号登录已失效');const a=[...document.querySelectorAll('a[href]')].find(a=>{try{return new URL(a.href).origin===location.origin&&new URL(a.href).pathname==='/cgi-bin/appmsgpublish'}catch{return false}});if(!a)return false;const u=new URL(a.href);u.searchParams.set('begin',${currentBegin});u.searchParams.set('count','10');setTimeout(()=>location.assign(u.href),0);return true})()`) === true
      } else {
        const raw = await execute(wechatSnapshot.replace(/BEGIN/g, String(currentBegin)))
        if (raw) {
          if (currentBegin !== begin) {
            if (wechatBatch(raw, currentBegin).items.at(-1)?.externalId !== previousId) throw new Error('公众号列表已变化，请从首页重新同步')
            previousRaw = raw; currentBegin = begin; navigated = false
          } else return normalizeWechatContentPage(raw, page, previousRaw)
        }
      }
      await delay()
    }
    throw new Error('公众号发表列表加载超时，请检查登录状态后重试')
  }
  const page = cursor ?? '0'; const [offset] = xhsCursor(page)
  let unconfirmedEmpty = false
  for (let attempt = 0; attempt < 65; attempt++) {
    const raw = await execute(xhsSnapshot) as { total: number; items: unknown[] } | null
    unconfirmedEmpty = raw?.total === 0
    if (raw && raw.total > 0 && Array.isArray(raw.items) && raw.items.length >= Math.min(raw.total, offset + 50)) return normalizeXhsContentPage(raw, page)
    if (raw && raw.total > 0) await execute(`(()=>{const n=document.querySelector('.note-card:last-of-type');if(n){n.scrollIntoView({block:'end'});let p=n.parentElement;while(p){if(p.scrollHeight>p.clientHeight&&p.clientHeight>0)p.scrollTop=p.scrollHeight;p=p.parentElement}}window.scrollTo(0,document.documentElement.scrollHeight);return true})()`)
    await delay()
  }
  if (unconfirmedEmpty) throw new Error('无法确认小红书空列表，未保存本页')
  throw new Error('小红书列表分页未完整加载，未保存本页')
}
