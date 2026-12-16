import type { BrowserWindow } from 'electron'
import type { PlatformKey, PlatformSpec } from './types'

export interface AccountProfile {
  nickname: string
  avatarUrl: string
}

/** Evidence-based, authenticated profile pages for platforms whose editor omits identity fields. */
export const PROFILE_FALLBACK_URLS: Partial<Record<PlatformKey, string>> = {
  baijiahao: 'https://baijiahao.baidu.com/builder/rc/home',
  douyin: 'https://creator.douyin.com/creator-micro/home',
  /**
   * 博客园：扫码/密码登录成功后停在 www.cnblogs.com 首页，那里的头部跟后台不是一套 DOM，
   * PROFILE_SELECTORS 的选择器读不到昵称和头像（2026-11-21 实测：登录后 nickname 为空，
   * 走一次巡检就正常读到 yangyuyu）。后台编辑页有这个头部，用它补齐。
   */
  cnblogs: 'https://i.cnblogs.com/posts/edit',
  /** 稀土掘金：扫码/验证码登录后常停在首页，跳创作者首页可通过 DOM + user_api/v1/user/get 稳定取到昵称和头像。 */
  juejin: 'https://juejin.cn/creator/home',
  netease: 'https://mp.163.com/#/home',
}

/** Account header selectors only: never fall back to arbitrary text/images in a feed. */
const PROFILE_SELECTORS: Record<PlatformKey, { nickname: string[]; avatar: string[] }> = {
  zhihu: { nickname: ['.AppHeader-profile .AppHeader-profileEntry', '.CreatorHeader-userName', '.CreatorEntrance-name', '.AppHeader-profile img.Avatar[alt]'], avatar: ['.AppHeader-profile .Avatar', '.CreatorHeader-avatar img', '.CreatorEntrance-avatar img'] },
  baijiahao: { nickname: ['.mp-header-user [class*="-name"]'], avatar: ['.mp-header-user img[class*="portrait"]', '.user-avatar img.portrait'] },
  toutiaohao: { nickname: ['.shead_user .shead_user_name', '.user-info .user-name', '.auth-avator-name'], avatar: ['.shead_user img', '.user-info img.avatar', '.auth-avator img'] },
  /**
   * 公众号（2026-11-27 真机取证）：登录后页面停在 /cgi-bin/home，昵称在
   * `span.acount_box-nickname`（站方自己的拼写，少个 c），外面的三个老选择器
   * `.appmsg_account_name` / `.weui-desktop-account__nickname` / `.account_nickname`
   * 在这个页面上**一个都不存在**；头像反而还在 `img.weui-desktop-account__thumb`。
   * 昵称读不到 → readAccountProfile 整体返回 null → 头像也一起丢掉，
   * 于是新扫码的公众号账号只能等到下一次巡检（还得先取到 token）才有资料，
   * 中途掉线就永远是「皮小裤」这种只有首字母的占位头像。
   */
  gongzhonghao: {
    nickname: ['.appmsg_account_name', '.weui-desktop-account__nickname', '.account_nickname', '.acount_box-nickname', '.mp_account_box .acount_box-nickname'],
    avatar: ['.appmsg_account_img', '.weui-desktop-account__thumb img', 'img.weui-desktop-account__thumb', '.account_thumb img', '.account_box-body img'],
  },
  csdn: { nickname: ['#csdn-toolbar-profile-new .csdn-profile-nickName', '.user-profile .user-name'], avatar: ['#csdn-toolbar .toolbar-btn-avatar img', '#csdn-toolbar-profile-new .csdn-profile-avatar img', '.hasAvatar img', '.user-profile img.avatar'] },
  cnblogs: { nickname: ['#header_user_right .dropdown-toggle span', '.navbar-user-info .display-name'], avatar: ['#header_user_right img.avatar', '.navbar-user-info img.avatar'] },
  juejin: {
    nickname: ['.creator-header .user-name', '.user-info .username', '.user-card .user-name', '.main-header .avatar img[alt]'],
    avatar: ['.creator-header img.avatar', '.main-header .avatar img', '.avatar-wrapper img.avatar', '.user-info img.avatar'],
  },
  sohu: { nickname: ['.user-info-wrap .user-name'], avatar: ['.user-info-wrap img.user-pic'] },
  netease: {
    nickname: ['.homeV4__userInfo__tname .ellipse-1', '.homeV4__userInfo__tname', '.topBar__user > span'],
    avatar: ['.topBar__user .avatar img', '.avatar.avatar__circle img', '.topBar__user img'],
  },
  xiaohongshu: { nickname: ['.user-info .name-box', '.user-info .user-name', '.user-info .name'], avatar: ['.user-info img.user_avatar', '.user-info .avatar img'] },
  douyin: { nickname: ['#header-avatar .name-_lSSDc', '#header-avatar [class^="name-"]'], avatar: ['#header-avatar [class^="avatar-"]', '#header-avatar [style*="background-image"]'] },
  weixin_channels: { nickname: ['.finder-nickname', '.account-info .nickname', '.user-info .nickname'], avatar: ['img.finder-avatar', '.account-info img.avatar', '.user-info img.avatar'] },
}

/** A fresh complete pair from the same page. Stored/partial fields never complete this result. */
export async function readAccountProfile(win: BrowserWindow, spec: PlatformSpec): Promise<AccountProfile | null> {
  if (win.isDestroyed() || (win.webContents.isLoadingMainFrame?.() ?? win.webContents.isLoading?.())) return null
  const url = win.webContents.getURL()
  let page: URL
  try { page = new URL(url) } catch { return null }
  // Restrict extraction to this platform, and reject login redirects even with stale header DOM.
  const hosts = [spec.loginUrl, spec.editorUrl, spec.tokenUrl].filter(Boolean).map((value) => new URL(value!).hostname)
  if (!hosts.includes(page.hostname)) return null
  const bareUrl = `${page.origin}${page.pathname}`
  if ((spec.selectors.loginHint ?? []).filter((hint) => hint.startsWith('url:')).some((hint) => bareUrl.includes(hint.slice(4)))) return null
  const selectors = PROFILE_SELECTORS[spec.key]
  const code = `(async () => {
    const selectors = ${JSON.stringify(selectors)};
    const visible = el => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
    for (const hint of ${JSON.stringify(spec.selectors.loginHint ?? [])}) {
      if (hint.startsWith('url:')) continue;
      if (hint.startsWith('text:')) { if ((document.body?.innerText || '').includes(hint.slice(5))) return null; }
      else { try { if ([...document.querySelectorAll(hint)].some(visible)) return null; } catch {} }
    }
    let nickname = '';
    for (const selector of selectors.nickname) {
      for (const el of document.querySelectorAll(selector)) {
        if (!visible(el)) continue;
        let text = (el.textContent || el.getAttribute('title') || el.getAttribute('aria-label') || el.getAttribute('alt') || '').replace(/\\s+/g, ' ').trim();
        if (${JSON.stringify(spec.key)} === 'zhihu') text = text.replace(/^点击打开(.+)的主页$/, '$1');
        if (text && text.length <= 100 && !/^(登录|注册|扫码登录|立即登录|未登录|退出登录|个人中心|创作中心|用户中心|互动消息|站内信|--|login|sign in)$/i.test(text)) { nickname = text; break; }
      }
      if (nickname) break;
    }
    let avatarUrl = '';
    for (const selector of selectors.avatar) {
      for (const el of document.querySelectorAll(selector)) {
        if (!visible(el)) continue;
        const background = getComputedStyle(el).backgroundImage || el.style?.backgroundImage || '';
        const backgroundUrl = background.match(/url\\([\\\"']?(.*?)[\\\"']?\\)/)?.[1]?.replace(/[\\\"']/g, '');
        const src = el.currentSrc || el.getAttribute('src') || el.getAttribute('data-src') || backgroundUrl;
        if (!src) continue;
        try { const parsed = new URL(src, location.href); if (/^https?:$/.test(parsed.protocol) && !/(?:default[-_]?avatar|avatar[-_]?default|placeholder|qrcode|qr-code|mosaic-legacy)/i.test(parsed.pathname)) { avatarUrl = parsed.href; break; } } catch {}
      }
      if (avatarUrl) break;
    }
    // 昵称读到了、头像还没加载出来（懒加载/异步渲染很常见）就先返回昵称：
    // 以前要求两者齐全才返回，于是「缺头像」把昵称一起丢掉，账号列表只能显示
    // 备注或「平台 #id」——抖音、公众号都栽在这里。
    //
    // 反过来不提前返回：只有头像没有昵称时继续往下找更可靠的来源（页面状态、
    // 身份接口）。CSDN 的占位名会被上面的黑名单滤掉，此时头像单独出现
    // 并不代表拿到了身份。
    if (nickname) return { nickname, avatarUrl: avatarUrl || '' };
    // Verified current-account state, not arbitrary embedded users or feed authors.
    let stateName;
    let stateAvatar;
    let avatarHosts = [];
    if (${JSON.stringify(spec.key)} === 'baijiahao' && location.hostname === 'baijiahao.baidu.com') {
      const author = document.querySelector('.mp-header-user [class*="-author"]');
      const fiberKey = author && Object.keys(author).find(key => key.startsWith('__reactFiber'));
      const user = fiberKey ? author[fiberKey]?.return?.memoizedProps?.user : null;
      stateName = user?.name;
      stateAvatar = user?.avatar;
      avatarHosts = ['pic.rmb.bdstatic.com'];
    }
    if (${JSON.stringify(spec.key)} === 'csdn' && location.hostname === 'mp.csdn.net') {
      const user = document.querySelector('#appMain')?.__vue_app__?.config?.globalProperties?.$pinia?.state?.value?.user?.userInfo;
      stateName = user?.nickName;
      stateAvatar = user?.avatar;
      avatarHosts = ['profile-avatar.csdnimg.cn', 'i-avatar.csdnimg.cn'];
    }
    if (${JSON.stringify(spec.key)} === 'weixin_channels' && location.hostname === 'channels.weixin.qq.com') {
      const userStore = window._store?.userStore;
      if (userStore?.isExpired) return null;
      stateName = userStore?.finder?.nickname;
      stateAvatar = userStore?.finder?.headImgUrl;
      avatarHosts = ['wx.qlogo.cn'];
    }
    try {
      const name = typeof stateName === 'string' ? stateName.trim() : '';
      const avatar = typeof stateAvatar === 'string' ? new URL(stateAvatar, location.href) : null;
      if (name && name.length <= 100 && name !== '--' && avatar && /^https?:$/.test(avatar.protocol) && avatarHosts.includes(avatar.hostname)) return { nickname: name, avatarUrl: avatar.href };
    } catch {}
    // Verified identity endpoints observed in the platform frontend, with bounded reads only.
    const platform = ${JSON.stringify(spec.key)};
    const identityEndpoint = platform === 'zhihu' ? 'https://www.zhihu.com/api/v4/me?include=email%2Caccount_status%2Cis_bind_phone%2Cis_destroy_waiting'
      : platform === 'toutiaohao' ? '/mp/agw/creator_center/user_info?app_id=1231'
      : platform === 'douyin' ? '/web/api/media/user/info/'
      : platform === 'juejin' ? 'https://api.juejin.cn/user_api/v1/user/get'
      : platform === 'cnblogs' && location.hostname === 'i.cnblogs.com' ? '/api/user' : null;
    if (identityEndpoint) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      try {
        const response = await fetch(identityEndpoint, { credentials: (platform === 'zhihu' || platform === 'juejin') ? 'include' : 'same-origin', signal: controller.signal });
        if (!response.ok) return null;
        const user = await response.json();
        if (platform === 'toutiaohao' && user.code !== 0) return null;
        if (platform === 'douyin' && user.status_code !== 0) return null;
        if (platform === 'juejin' && user.err_no !== 0) return null;
        const rawName = platform === 'cnblogs' ? user.displayName : platform === 'douyin' ? user.user?.nickname : platform === 'juejin' ? user.data?.user_name : user.name;
        const rawAvatar = platform === 'cnblogs' ? user.avatarName : platform === 'douyin' ? user.user?.avatar_larger?.url_list?.[0] : platform === 'juejin' ? user.data?.avatar_large : user.avatar_url;
        const name = typeof rawName === 'string' ? rawName.trim() : '';
        const avatar = typeof rawAvatar === 'string' ? new URL(rawAvatar, location.href) : null;
        const allowedAvatar = avatar && (platform === 'cnblogs' ? avatar.hostname === 'pic.cnblogs.com' : platform === 'zhihu' ? /(^|\\.)zhimg\\.com$/.test(avatar.hostname) : platform === 'douyin' ? /(^|\\.)douyinpic\\.com$/.test(avatar.hostname) : platform === 'juejin' ? /(^|\\.)(byteacctimg|byteimg|ibytedapm|pstatp|snssdk)\\.com$|(^|\\.)juejin\\.cn$/.test(avatar.hostname) : /(^|\\.)toutiaostatic\\.com$/.test(avatar.hostname));
        if (name && name.length <= 100 && name !== '--' && avatar && /^https?:$/.test(avatar.protocol) && allowedAvatar) return { nickname: name, avatarUrl: avatar.href };
      } catch {} finally { clearTimeout(timer); }
    }
    return null;
  })()`
  try {
    const profile = await win.webContents.mainFrame.executeJavaScript(code) as AccountProfile | null
    if (win.isDestroyed() || win.webContents.getURL() !== url || (win.webContents.isLoadingMainFrame?.() ?? win.webContents.isLoading?.())) return null
    return profile
  } catch { return null }
}
