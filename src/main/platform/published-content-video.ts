import type { PublishedItem, PublishedPage } from './published-content-types'

/** Weixin's /micro/content/post/list is an iframe-only virtual route, not a loadable URL. */
export const VIDEO_CONTENT_HOMES: Record<string, string> = {
  douyin: 'https://creator.douyin.com/creator-micro/content/manage',
  weixin_channels: 'https://channels.weixin.qq.com/',
}

type RecordValue = Record<string, unknown>
type VideoCursor = { position: number; previousId: string | null }
function record(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('视频列表结构已变化')
  return value as RecordValue
}
function text(value: unknown): string { return typeof value === 'string' ? value.trim() : '' }
function identifier(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : ''
}

/** Cursor positions are bounded; previous IDs detect shifted lists after an isolated-window reload. */
export function parseVideoContentCursor(platform: string, cursor?: string): VideoCursor {
  if (!Object.hasOwn(VIDEO_CONTENT_HOMES, platform)) throw new Error('该平台暂不支持视频内容同步')
  if (cursor === undefined) return { position: platform === 'douyin' ? 0 : 1, previousId: null }
  const match = /^(dy|wx):([1-9]\d{0,3}):(.{1,600})$/.exec(cursor)
  if (!match || match[1] !== (platform === 'douyin' ? 'dy' : 'wx')) throw new Error('无效视频分页游标')
  const position = Number(match[2])
  if ((platform === 'douyin' && (position % 50 !== 0 || position >= 5000)) || (platform === 'weixin_channels' && (position < 2 || position > 1000))) throw new Error('无效视频分页游标')
  let previousId: string
  try { previousId = decodeURIComponent(match[3]) } catch { throw new Error('无效视频分页游标') }
  if (!previousId.trim() || previousId.length > 300 || /[\u0000-\u001f\u007f]/.test(previousId)) throw new Error('无效视频分页游标')
  return { position, previousId }
}

function publicLink(platform: string, value: unknown): string | null {
  try {
    const u = new URL(text(value))
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash) return null
    if (platform === 'douyin' && ['www.iesdouyin.com', 'www.douyin.com'].includes(u.hostname) && /^\/(?:share\/(?:note|video|article)|video|note|article)\/\d+\/?$/.test(u.pathname)) return u.href
    // A Channels URL is optional: never manufacture a URL from its opaque export ID.
    if (platform === 'weixin_channels' && u.hostname === 'channels.weixin.qq.com' && /^\/s\/[A-Za-z0-9_-]+$/.test(u.pathname)) return u.href
  } catch { /* No safe original public link is available. */ }
  return null
}
function timestamp(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  const milliseconds = value < 1e12 ? value * 1000 : value
  return Number.isSafeInteger(milliseconds) && milliseconds <= 8640000000000000 ? milliseconds : null
}

/** Only allowlisted metadata crosses the page boundary; numeric status codes are never inferred. */
export function normalizeVideoContentPage(platform: string, raw: unknown, cursor?: string): PublishedPage {
  const position = parseVideoContentCursor(platform, cursor).position
  const snapshot = record(raw)
  if (snapshot.kind === 'auth') throw new Error('登录已失效，请重新登录后同步')
  if (snapshot.kind === 'unavailable') throw new Error('视频号暂时无法使用该功能，请在平台检查账号权限')
  if (snapshot.kind !== 'ready' || !Array.isArray(snapshot.items) || typeof snapshot.hasMore !== 'boolean') throw new Error('视频列表结构已变化，未保存本页')
  if (snapshot.items.length > 50) throw new Error('视频列表超出单页限制')
  if (!snapshot.items.length && (snapshot.empty !== true || snapshot.hasMore)) throw new Error('无法确认视频空列表或分页状态')
  const items: PublishedItem[] = snapshot.items.map(value => {
    const row = record(value)
    const externalId = identifier(row.externalId)
    const title = text(row.title)
    if (!externalId || externalId.length > 300 || /[\u0000-\u001f\u007f]/.test(externalId) || encodeURIComponent(externalId).length > 600) throw new Error('视频内容缺少安全标识，未保存本页')
    if (!title) throw new Error('视频内容缺少标题，未保存本页')
    return { externalId, title, url: publicLink(platform, row.url), coverUrl: null, publishedAt: timestamp(row.publishedAt), contentType: text(row.contentType) || '未知', platformStatus: text(row.platformStatus) || (typeof row.platformStatus === 'number' && Number.isFinite(row.platformStatus) ? String(row.platformStatus) : '未知') }
  })
  if (new Set(items.map(item => item.externalId)).size !== items.length) throw new Error('视频列表标识重复，未保存本页')
  const nextPosition = platform === 'douyin' ? position + items.length : position + 1
  if (snapshot.hasMore && ((platform === 'douyin' && (items.length !== 50 || nextPosition >= 5000)) || (platform === 'weixin_channels' && nextPosition > 1000))) throw new Error('视频分页超出安全限制，未保存本页')
  return { items, nextCursor: snapshot.hasMore ? `${platform === 'douyin' ? 'dy' : 'wx'}:${nextPosition}:${encodeURIComponent(items[items.length - 1].externalId)}` : null }
}

/** Self-contained page code: authenticated rendered metadata and UI pagination, never signed fetches. */
export function videoContentScript(platform: string, cursor?: string): string {
  const requested = parseVideoContentCursor(platform, cursor)
  return `(async () => {
    const platform = ${JSON.stringify(platform)};
    const requested = ${JSON.stringify(requested)};
    const deadline = Date.now() + 20000;
    const pause = () => new Promise(resolve => setTimeout(resolve, 200));
    const fail = message => { throw Error(message); };
    const visible = node => !!node && !!node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
    const clean = value => typeof value === 'string' ? value.trim() : '';
    const listTitle = value => clean(value).split(/\\r?\\n/)[0].slice(0, 160);
    const origin = platform === 'douyin' ? 'https://creator.douyin.com' : 'https://channels.weixin.qq.com';
    const guard = () => {
      if (location.origin !== origin || /(?:login|signin|passport)/i.test(location.pathname)) return false;
      return ![...document.querySelectorAll('body *')].some(n => n.children.length === 0 && visible(n) && /^(?:扫码登录|微信扫码登录|请先登录|登录已过期)$/.test(clean(n.textContent)));
    };
    const safeId = value => typeof value === 'string' ? value : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : '';
    const douyinSnapshot = () => {
      const titleSel = '[class*="info-title-text-"], [class*="creator-work-card__title-"]';
      const statusSel = '[class*="info-status-"], [class*="creator-work-card__status"], [class*="audit-status"]';
      const badgeSel = '[class*="badge-"], [class*="creator-work-card__labels-"]';
      const cards = [...document.querySelectorAll('[class*="video-card-"], [class*="creator-work-card-"]')].filter(n => (/(?:^|\\s)(?:video-card|creator-work-card)-[^\\s]+/.test(n.className)) && n.querySelector(titleSel));
      // Only outer card roots, not their cover/content/info descendants.
      const roots = cards.filter(n => !cards.some(p => p !== n && p.contains(n)));
      let hasMore;
      const items = roots.map(n => {
        let fiber = n[Object.keys(n).find(k => k.startsWith('__reactFiber'))], data;
        for (let i = 0; fiber && i < 25; i++, fiber = fiber.return) {
          const props = fiber.memoizedProps;
          if (!data && props && props.data && props.data.aweme_id) data = props.data;
          if (props && typeof props.hasMore === 'boolean') hasMore = props.hasMore;
        }
        if (!data) fail('抖音作品标识结构已变化');
        let url = null, contentType = '';
        try {
          const u = new URL(data.share_url);
          if (u.protocol === 'https:' && ['www.iesdouyin.com', 'www.douyin.com'].includes(u.hostname) && /^\\/(?:share\\/(?:note|video|article)|video|note|article)\\/\\d+\\/?$/.test(u.pathname)) {
            url = u.origin + u.pathname;
            contentType = u.pathname.includes('/note/') ? '图文' : u.pathname.includes('/article/') ? '文章' : '视频';
          }
        } catch {}
        const badge = clean(n.querySelector(badgeSel)?.textContent);
        if (!contentType) contentType = /^\\d+张$/.test(badge) ? '图文' : /^\\d+:\\d+/.test(badge) ? '视频' : String(data.aweme_type ?? '未知');
        return { externalId: safeId(data.aweme_id), title: listTitle(data.item_title || n.querySelector(titleSel)?.textContent), url, publishedAt: typeof data.create_time === 'number' ? data.create_time : null, contentType, platformStatus: clean(n.querySelector(statusSel)?.textContent) || data.status_value };
      });
      const body = document.body.innerText;
      const ended = body.includes('没有更多作品');
      const empty = !items.length && !!document.querySelector('[class*="list-scroll-"]') && [...document.querySelectorAll('body *')].some(n => n.children.length === 0 && visible(n) && /^(?:暂无作品|还没有发布过作品)$/.test(clean(n.textContent)));
      return {items,hasMore:hasMore === undefined ? (ended || empty ? false : undefined) : hasMore,empty};
    };
    if (platform === 'douyin') {
      let previousCount = -1, stable = 0, scrolls = 0;
      while (Date.now() < deadline) {
        if (!guard()) return {kind:'auth'};
        if (location.pathname !== '/creator-micro/content/manage') fail('抖音未进入作品列表');
        const s = douyinSnapshot();
        if (s.items.length === previousCount) stable++; else { stable = 0; previousCount = s.items.length; }
        if (typeof s.hasMore === 'boolean' && (s.items.length >= requested.position + 50 || !s.hasMore) && stable >= 1) {
          if (requested.position && (s.items[requested.position - 1]?.externalId !== requested.previousId || s.items.length <= requested.position)) fail('抖音列表已变化，请从首页重新同步');
          if (!guard()) return {kind:'auth'};
          return {kind:'ready',items:s.items.slice(requested.position,requested.position + 50),empty:s.empty,hasMore:s.hasMore || s.items.length > requested.position + 50};
        }
        if (s.hasMore && stable >= 1) {
          const scroller = document.querySelector('[class*="list-scroll-"]');
          if (!scroller || scrolls++ >= 100) fail('抖音列表分页不可用');
          scroller.scrollTop = scroller.scrollHeight;
          scroller.dispatchEvent(new Event('scroll', {bubbles:true}));
        }
        await pause();
      }
      fail('抖音作品列表加载超时，未保存本页');
    }
    // Weixin renders its real list in a same-origin micro-frontend iframe.
    const findList = () => {
      const docs = [document];
      for (const frame of document.querySelectorAll('iframe')) {
        try { if (frame.contentDocument && frame.contentDocument.location.origin === origin) docs.push(frame.contentDocument); } catch {}
      }
      for (const doc of docs) {
        // Homepage .post-list is a five-item card summary; it is not the pageable list.
        if (doc.location.pathname !== '/micro/content/post/list') continue;
        const node = doc.querySelector('.post-list');
        if (node?.__vue__) return {doc, vm:node.__vue__};
      }
      return null;
    };
    let navigated = false, changed = false, lastPage = null, previousSignature = null;
    while (Date.now() < deadline) {
      if (!guard()) return {kind:'auth'};
      let found
      try { found = findList() } catch (error) {
        if (error?.message !== '此报错可以忽略，iframe主动中断主应用代码在子应用运行') throw error
        await pause()
        continue
      }
      if (!found) {
        if (!navigated) {
          const menu = [...document.querySelectorAll('a.finder-ui-desktop-menu__link')].find(n => clean(n.textContent) === '视频');
          if (menu) {
            navigated = true;
            try { menu.click(); } catch (error) {
              if (error?.message !== '此报错可以忽略，iframe主动中断主应用代码在子应用运行') throw error;
            }
          }
        }
        await pause(); continue;
      }
      const {doc,vm} = found, store = vm.postStore;
      if (!store || !vm.isPageReady || vm.listLoading || store.moreLoading) { await pause(); continue; }
      if (vm.isDraftMode || !vm.isPageMode) fail('视频号列表模式已变化');
      const page = Number(vm.curPage), size = Number(store.pageSize), total = Number(vm.totalNum);
      if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(size) || size < 1 || size > 50 || !Number.isSafeInteger(total) || total < 0) fail('视频号分页结构已变化');
      const nodes = [...doc.querySelectorAll('.post-feed-item')];
      const ids = nodes.map(n => safeId(n.__vue__?.$props?.post?.objectId));
      const signature = JSON.stringify(ids);
      if (changed && (page === lastPage || signature === previousSignature)) { await pause(); continue; }
      if (page === requested.position - 1 && requested.previousId !== null && ids[ids.length - 1] !== requested.previousId) fail('视频号列表已变化，请从首页重新同步');
      if (page < requested.position) {
        if (page * size >= total || typeof vm.handlePageChange !== 'function') fail('视频号分页不可用，请重新同步');
        // Existing read-only pagination event handler, observed live: handlePageChange(t){this.postStore.changePage(t.currentPage)}.
        lastPage = page; previousSignature = signature; changed = true;
        vm.handlePageChange({currentPage:page + 1});
        await pause(); continue;
      }
      if (page !== requested.position || nodes.length !== Math.min(size, Math.max(0, total - (page - 1) * size))) fail('视频号列表分页未完成');
      const items = nodes.map(n => {
        const component = n.__vue__, post = component?.$props?.post;
        if (!post) fail('视频号作品标识结构已变化');
        const type = post.mediaType === component.MediaType?.video ? '视频' : post.mediaType === component.MediaType?.image ? '图文' : String(post.mediaType ?? '未知');
        let url = null;
        try { const u = new URL(component.shortLink); if (u.protocol === 'https:' && u.hostname === 'channels.weixin.qq.com' && /^\\/s\\/[A-Za-z0-9_-]+$/.test(u.pathname) && !u.search && !u.hash) url = u.href; } catch {}
        return {externalId:safeId(post.objectId),title:listTitle(n.querySelector('.post-title')?.textContent),url,publishedAt:typeof post.createTime === 'number' ? post.createTime : null,contentType:type,platformStatus:clean(n.querySelector('.bandage-list')?.textContent) || post.status};
      });
      if (!guard()) return {kind:'auth'};
      return {kind:'ready',items,empty:total === 0 && nodes.length === 0,hasMore:page * size < total};
    }
    const unavailable = [...document.querySelectorAll('.weui-desktop-dialog')].some(n => visible(n) && n.textContent.includes('暂时无法使用该功能'));
    if (unavailable) return {kind:'unavailable'};
    fail('视频号作品列表加载超时，未保存本页');
  })()`
}

/** Parent owns account isolation, initial navigation and cleanup. */
export async function readVideoContentPage(platform: string, cursor: string | undefined, execute: (code: string) => Promise<unknown>): Promise<PublishedPage> {
  const raw = await execute(videoContentScript(platform, cursor))
  return normalizeVideoContentPage(platform, raw, cursor)
}
