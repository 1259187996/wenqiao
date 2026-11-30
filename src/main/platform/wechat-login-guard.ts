import type { Session } from 'electron'

/**
 * 微信公众平台登录页在渲染二维码之前，会先探测「本机是否装了微信客户端」：
 * 依次请求 `https://localhost.weixin.qq.com:<port>/api/check-login`（13013–13015、14013–14015 共 6 个端口，还会重试几轮）。
 *
 * 这个域名本应解析到 127.0.0.1 并立刻被系统拒绝，但本机装了代理类软件，
 * DNS 被接管成 fake-IP（实测 `localhost.weixin.qq.com` → 198.18.0.13），
 * 于是每次“连接本机端口”都变成一次真实的外网连接尝试，要挂几秒才以
 * `net::ERR_CONNECTION_CLOSED` 结束。页面在所有探测结束前一直停在「转圈」状态：
 *
 *   Chrome 打开同一页面：约 2 秒出码
 *   我们的内置窗口（Electron，同样域名、同样 UA）：实测 39083ms / 39567ms 才出码
 *
 * 用户看到的「打开很慢、二维码加载不出来」就是这个 40 秒；等到二维码出来时
 * 授权码往往已经快过期，扫码后也更容易失败。
 *
 * 处理办法：在会话层直接拒掉这些探测请求（ERR_BLOCKED_BY_CLIENT），
 * 页面立刻走扫码分支。实测出码时间 39083ms → 2052ms。
 *
 * 只拦这一个域名、以及本机地址上的 `/api/check-login` 路径，
 * 不影响页面其它任何请求，也不碰登录/发布状态。
 */
export const WECHAT_LOCAL_PROBE_HOST = 'localhost.weixin.qq.com'
export const WECHAT_LOCAL_PROBE_PATH = '/api/check-login'

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/** 判断某个 URL 是不是微信登录页对本机微信客户端的探测请求。 */
export function isWechatLocalClientProbe(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  const host = parsed.hostname.toLowerCase()
  if (host === WECHAT_LOCAL_PROBE_HOST) return true
  return LOCAL_HOSTS.has(host) && parsed.pathname.endsWith(WECHAT_LOCAL_PROBE_PATH)
}

const guarded = new WeakSet<Session>()

/**
 * 给会话装上探测拦截。同一个 session 重复调用只装一次。
 * 返回解除函数，便于测试与窗口销毁时回收。
 */
export function blockWechatLocalClientProbe(ses: Session | undefined, log: (message: string) => void = () => {}): () => void {
  // 纯 Node 冒烟夹具里的假窗口没有 session，此时什么都不装。
  if (!ses || !ses.webRequest) return () => {}
  if (guarded.has(ses)) return () => {}
  guarded.add(ses)
  let blocked = 0
  const listener = (details: { url: string }, callback: (response: { cancel?: boolean }) => void): void => {
    if (isWechatLocalClientProbe(details.url)) {
      blocked += 1
      if (blocked === 1) log('已拦截微信登录页的本机客户端探测，二维码不再等它超时')
      callback({ cancel: true })
      return
    }
    callback({})
  }
  ses.webRequest.onBeforeRequest(listener)
  return () => {
    guarded.delete(ses)
    ses.webRequest.onBeforeRequest(null)
  }
}
