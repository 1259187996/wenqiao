export const CONTENT_PLATFORMS = ['toutiaohao', 'baijiahao', 'csdn', 'zhihu', 'gongzhonghao', 'cnblogs', 'juejin', 'sohu', 'netease', 'xiaohongshu', 'douyin', 'weixin_channels'] as const

/** Only exact official public-content routes; never creator, login, or redirect pages. */
export function publicContentUrl(value: unknown, platform?: string): string | null {
  if (typeof value !== 'string' || value.length > 8192) return null
  try {
    const u = new URL(value)
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null
    const matches: Record<string, boolean> = {
      csdn: u.hostname === 'blog.csdn.net' && /^\/[^/]+\/article\/details\/\d+\/?$/.test(u.pathname),
      toutiaohao: ['www.toutiao.com', 'toutiao.com'].includes(u.hostname) && /^\/(?:(?:article|item)\/\d+|i\d+)\/?$/.test(u.pathname),
      baijiahao: u.hostname === 'baijiahao.baidu.com' && u.pathname === '/s' && /^\d+$/.test(u.searchParams.get('id') ?? ''),
      zhihu: (u.hostname === 'zhuanlan.zhihu.com' && /^\/p\/\d+\/?$/.test(u.pathname)) || (u.hostname === 'www.zhihu.com' && /^\/question\/\d+\/answer\/\d+\/?$/.test(u.pathname)),
      gongzhonghao: u.hostname === 'mp.weixin.qq.com' && (/^\/s\/[\w-]+\/?$/.test(u.pathname) || (u.pathname === '/s' && !!u.searchParams.get('__biz') && /^\d+$/.test(u.searchParams.get('mid') ?? '') && /^\d+$/.test(u.searchParams.get('idx') ?? '') && !!u.searchParams.get('sn'))),
      cnblogs: u.hostname === 'www.cnblogs.com' && /^\/[^/]+\/(?:p|articles)\/\d+(?:\.html)?\/?$/.test(u.pathname),
      juejin: u.hostname === 'juejin.cn' && /^\/post\/\d+\/?$/.test(u.pathname),
      sohu: u.hostname === 'www.sohu.com' && /^\/a\/\d+_\d+\/?$/.test(u.pathname),
      netease: (['www.163.com', '163.com'].includes(u.hostname) && /^\/dy\/article\/[A-Za-z0-9]+\.html\/?$/.test(u.pathname)) || (u.hostname === 'c.m.163.com' && /^\/news\/a\/[A-Za-z0-9]+\.html\/?$/.test(u.pathname)),
      xiaohongshu: u.hostname === 'www.xiaohongshu.com' && /^\/(?:explore|discovery\/item)\/[a-f\d]{24}\/?$/i.test(u.pathname),
      douyin: (u.hostname === 'www.douyin.com' && /^\/(?:video|note|article)\/\d+\/?$/.test(u.pathname)) || (u.hostname === 'www.iesdouyin.com' && /^\/share\/(?:video|note|article)\/\d+\/?$/.test(u.pathname)),
      // The creator list supplies no stable public URL; do not invent one.
      weixin_channels: false,
    }
    return (platform ? matches[platform] : Object.values(matches).some(Boolean)) ? u.href : null
  } catch { return null }
}
