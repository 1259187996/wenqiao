/**
 * 各平台「一篇文章」的公开链接判定。
 *
 * 发布流程结束时停在的页面经常不是文章页（发布引导页、编辑器、后台列表），
 * 这类 URL 不能当成回执里的公开链接。集中在这里判定，避免执行器和回执逻辑各写一套。
 */
const ARTICLE_PATTERNS: Record<string, RegExp> = {
  zhihu: /zhuanlan\.zhihu\.com\/p\/\d+(?:[?#]|$)|zhihu\.com\/question\/\d+\/answer\/\d+/,
  baijiahao: /baijiahao\.baidu\.com\/s\?id=\d+/,
  // ⚠️ 公开文章页有三种写法，都要认：`/article/<id>/`（现行）、`/item/<id>/`、
  //    以及老的正题页 `/i<id>/`、`/a<id>/`。以前只写了 `(article|a)\d+`，
  //    结果 `/article/7712…/` 中间那个斜杠让它一条都匹配不上——判定「不是文章页」，
  //    最后把创作者后台的预览链接当成回执存了下来（2026-11-26 的 502 反馈）。
  toutiaohao: /toutiao\.com\/(?:article\/|item\/|i|a)\d+/,
  gongzhonghao: /mp\.weixin\.qq\.com\/s[/?]/,
  // CSDN 公开详情页需要用户名，形如 blog.csdn.net/<user>/article/details/<id>。
  // ⚠️ 不要把 mp_blog/creation/success/<id> 也算进来（2026-11-21 实测）：
  //    那是发布成功后的引导页，对用户没有价值，且它带同一篇的 id，
  //    一旦被当成文章页，finish() 就直接返回它、不再去内容列表回抓真实链接。
  csdn: /blog\.csdn\.net\/[^/]+\/article\/details\/\d+/,
  // 博客园现行公开链接普遍省略 `.html`（形如 www.cnblogs.com/<blog>/p/<id>），
  // 同时兼容老式 `.html` 后缀和 `/articles/<id>` 文章路径。
  cnblogs: /cnblogs\.com\/[^/]+\/(?:p|articles)\/\d+(?:\.html)?(?:[?#]|$)/,
  // 稀土掘金公开文章页形如 https://juejin.cn/post/7412345678901234567
  // （发布成功后跳转的 /published?id=... 不是公开页，由 canonicalArticleUrl 归一成 /post/<id>）
  juejin: /juejin\.cn\/post\/\d+(?:[?#]|$)/,
  sohu: /sohu\.com\/a\/\d+/,
  // 网易号公开文章页形如 https://www.163.com/dy/article/JXXXXXXXXXXXXXXX.html
  // 或移动端 https://c.m.163.com/news/a/JXXXXXXXXXXXXXXX.html
  netease: /(?:www\.)?163\.com\/dy\/article\/[A-Za-z0-9]+\.html(?:[?#]|$)|c\.m\.163\.com\/news\/a\/[A-Za-z0-9]+\.html(?:[?#]|$)/,
  xiaohongshu: /xiaohongshu\.com\/(?:explore|discovery\/item)\/[0-9a-z]+/,
  douyin: /(?:douyin\.com\/(?:video|note|article)\/\d+|iesdouyin\.com\/share\/(?:video|note|article)\/\d+)/,
  weixin_channels: /channels\.weixin\.qq\.com\/platform\/post\/\d+/,
}

export function isArticleUrl(platformKey: string, url: string | null | undefined): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false
  const pattern = ARTICLE_PATTERNS[platformKey]
  // 未登记的平台没有可靠判据，接受任何公网地址
  if (!pattern) return true
  return pattern.test(url)
}

/** 列表页里挑文章链接用的同款正则（用于按标题找刚发出去的那一篇） */
export function articleUrlPattern(platformKey: string): RegExp | null {
  return ARTICLE_PATTERNS[platformKey] ?? null
}

/**
 * 创作者后台里的「只有自己能看」的链接 → 平台对外公开的文章页。
 *
 * 背景（2026-11-26 用户反馈）：头条号发完之后停在预览态，URL 是
 *   https://mp.toutiao.com/preview_article/?pgc_id=7712377325874102822&...
 * 这条链接受登录态保护，别人打开（甚至自己换个浏览器）都是 **502**，
 * 但它带着真正的文章 id（pgc_id 就是公开页里的那个 id），
 * 而公开页 https://www.toutiao.com/article/<id>/ 实测 200。
 *
 * 所以「抓到链接」之后先过这一层：能改写成公开页就改，改不出来返回 null，
 * 交给调用方按「不确定」处理——绝不把预览链接当回执存进库里。
 */
export function canonicalArticleUrl(platformKey: string, url: string | null | undefined): string | null {
  if (!url) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (platformKey === 'csdn') {
    const m = /^\/([^/]+)\/article\/details\/(\d+)/.exec(parsed.pathname)
    if (/(^|\.)blog\.csdn\.net$/i.test(parsed.hostname) && m) {
      const clean = `https://blog.csdn.net/${m[1]}/article/details/${m[2]}`
      return clean !== url ? clean : null
    }
    return null
  }
  if (platformKey === 'juejin') {
    if (!/(^|\.)juejin\.cn$/i.test(parsed.hostname)) return null
    const postMatch = /^\/post\/(\d+)/.exec(parsed.pathname)
    if (postMatch) {
      const clean = `https://juejin.cn/post/${postMatch[1]}`
      return clean !== url ? clean : null
    }
    // 掘金发布成功后会跳到 https://juejin.cn/published?id=<articleId>&...
    const publishedId = parsed.searchParams.get('id') ?? parsed.searchParams.get('article_id') ?? ''
    if (/^\d{10,}$/.test(publishedId)) {
      return `https://juejin.cn/post/${publishedId}`
    }
    return null
  }
  if (platformKey === 'netease') {
    if (!/(^|\.)163\.com$/i.test(parsed.hostname)) return null
    const m = /^\/(?:dy\/article|news\/a)\/([A-Za-z0-9]+)\.html/.exec(parsed.pathname)
    if (m) {
      const clean = `https://www.163.com/dy/article/${m[1]}.html`
      return clean !== url ? clean : null
    }
    return null
  }
  if (platformKey !== 'toutiaohao') return null
  if (!/(^|\.)toutiao\.com$/i.test(parsed.hostname)) return null
  // 已经是公开页但带有创作者后台追踪参数（enter_from / gd_ext_json 等）时，剥离 query 保留干净公开链接
  if (isArticleUrl(platformKey, parsed.href)) {
    const cleanMatch = /^\/(?:article\/|item\/|i|a)(\d+)/.exec(parsed.pathname)
    if (cleanMatch && (parsed.search || parsed.hash)) {
      return `https://www.toutiao.com/article/${cleanMatch[1]}/`
    }
    return null
  }
  const id =
    parsed.searchParams.get('pgc_id') ??
    parsed.searchParams.get('item_id') ??
    parsed.searchParams.get('article_id') ??
    ''
  // 文章 id 是 19 位左右的数字；短的不认，避免把分页/分类参数拼成假链接
  if (!/^\d{10,}$/.test(id)) return null
  return `https://www.toutiao.com/article/${id}/`
}
