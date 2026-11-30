import { useCallback, useEffect, useState } from 'react'
import { call } from '../lib/api'
import Icon from '../lib/Icon'

/**
 * 设置页：当前只有一条只读的本地服务信息。
 *
 * 连接网页不再需要在客户端「配对」——网页开在浏览器里，它自己找到这台机器、
 * 自己带服务端签发的令牌来。所以这里没有输入框，只有「现在是什么状态」。
 */

type HubInfo = {
  port: number
  app: string
  subscribers?: number
  issuer?: string
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export default function Settings() {
  const [info, setInfo] = useState<HubInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    try {
      const port = await call<number>('meta:port')
      // 本机自查：不经过 hub 鉴权，只确认服务在跑
      const res = await fetch(`http://127.0.0.1:${port}/api/hub/health`)
      if (!res.ok) throw new Error(`本地服务返回 ${res.status}`)
      setInfo((await res.json()) as HubInfo)
      setError(null)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const connected = (info?.subscribers ?? 0) > 0
  const statusLabel = loading ? '正在读取' : error ? '状态未知' : connected ? '网页已连接' : '等待网页连接'

  return (
    <div className="connection-settings">
      <div className="settings-intro">
        <div>
          <span className="settings-kicker">本地服务</span>
          <h1>本地服务</h1>
          <p>网页端通过这台机器上的本地服务管理账号与发布，无需在客户端登录或配对。</p>
        </div>
        <span className={`settings-status ${connected ? 'connected' : 'offline'}`}>
          <i />
          {statusLabel}
        </span>
      </div>

      {error && (
        <div className="settings-read-error">
          <div>
            <strong>读取本地服务状态失败</strong>
            <p>{error}</p>
          </div>
          <button onClick={() => void refresh()}>
            <Icon name="refresh" size={14} />
            重试
          </button>
        </div>
      )}

      <section className="settings-card">
        <div className="settings-card-heading">
          <div>
            <h2>连接状态</h2>
            <p>网页打开时会自己找到本地服务；这里显示当前是否连着。</p>
          </div>
          <span className={`badge ${connected ? 'ok' : 'mute'}`}>
            {loading ? '正在读取' : error ? '状态未知' : connected ? '已连接' : '未连接'}
          </span>
        </div>
        <dl className="settings-details">
          <div>
            <dt>本地端口</dt>
            <dd>{info?.port ?? '—'}</dd>
          </div>
          <div>
            <dt>网页会话</dt>
            <dd>{connected ? `${info?.subscribers} 个` : '无'}</dd>
          </div>
          <div>
            <dt>服务来源</dt>
            <dd>{info?.issuer ?? '—'}</dd>
          </div>
        </dl>
        <div className="settings-actions">
          <button disabled={loading} onClick={() => void refresh()}>
            <Icon name="refresh" size={14} />
            刷新
          </button>
        </div>
      </section>

      <section className="settings-card">
        <div className="settings-card-heading">
          <div>
            <h2>关于连接</h2>
            <p>网页保持打开时，账号状态与发布进度会实时同步回网页。</p>
          </div>
          <Icon name="settings" size={20} />
        </div>
        <ul className="settings-notes">
          <li>网页关闭后不再接收新任务，但已排入本机的定时任务仍会按时间执行。</li>
          <li>网页的身份由服务端签发，客户端只负责验签，不保存你的登录凭据。</li>
          <li>本地服务只监听 127.0.0.1，仅接受来自工作台域名的请求。</li>
        </ul>
      </section>
    </div>
  )
}
