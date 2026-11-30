import { CONTENT_PLATFORMS, publicContentUrl } from '../../../shared/published-content-policy'
import { useEffect, useRef, useState } from 'react'
import { call, isPreviewMode, type Account, type PublishedContentItem, type PublishedContentList, type PublishedContentSync } from '../lib/api'
import Icon from '../lib/Icon'
import { readCachedPrefix } from '../lib/published-content-cache'

const SUPPORTED = new Set<string>(CONTENT_PLATFORMS)
const PAGE_SIZE = 50
const pendingLists = new Map<string, Promise<PublishedContentList>>()

// Share an initial request across effect remounts (including React StrictMode).
function listContent(account: Account, offset = 0): Promise<PublishedContentList> {
  const key = `${account.id}:${offset}`
  const pending = pendingLists.get(key)
  if (pending) return pending
  const request = call<PublishedContentList>('content:list', account.id, offset).then(data => {
    if (data.items.some(item => item.accountId !== account.id || item.platform !== account.platform)) {
      throw new Error('内容账号与当前账号不一致，请返回后重试')
    }
    return data
  }).finally(() => { if (pendingLists.get(key) === request) pendingLists.delete(key) })
  pendingLists.set(key, request)
  return request
}

const originalUrl = publicContentUrl

function timeLabel(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '未提供'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '未提供' : date.toLocaleString('zh-CN', { hour12: false })
}

export default function PublishedContent({ account, platformName, onBack }: { account: Account; platformName: string; onBack: () => void }) {
  const [data, setData] = useState<PublishedContentList | null>(null)
  const [busy, setBusy] = useState<'initial' | 'refresh' | 'more' | null>('initial')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [opening, setOpening] = useState<number | null>(null)
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null)
  const active = useRef(false)
  const requestLock = useRef(false)
  const openLock = useRef(false)
  const supported = SUPPORTED.has(account.platform) && data?.supported !== false
  const name = account.nickname || account.note || platformName

  useEffect(() => {
    active.current = true
    let disposed = false
    requestLock.current = true
    setBusy('initial')
    listContent(account).then(result => {
      if (!disposed) setData(result)
    }).catch(e => {
      if (!disposed) setError(`读取缓存失败：${e instanceof Error ? e.message : String(e)}`)
    }).finally(() => {
      if (!disposed) { requestLock.current = false; setBusy(null) }
    })
    return () => { disposed = true; active.current = false }
  }, [account.id, account.platform])

  const load = async (more: boolean) => {
    if (requestLock.current || !supported) return
    requestLock.current = true
    setBusy(more ? 'more' : 'refresh')
    setError(null)
    setNotice(null)
    try {
      const target = more ? (data?.items.length ?? 0) + PAGE_SIZE : PAGE_SIZE
      if (more && data && data.items.length < data.total) {
        const next = await readCachedPrefix(offset => listContent(account, offset), target)
        if (!active.current) return
        setData(next)
      } else {
        const synced = await call<PublishedContentSync>('content:sync', account.id, more)
        if (!active.current) return
        // Reload a fresh ordered prefix after synchronization; concurrent inserts may
        // move existing rows, so displayed unique count is not a safe cache offset.
        const result = await readCachedPrefix(offset => listContent(account, offset), target)
        if (!active.current) return
        setData(result)
        setNotice(`同步完成，本次读取 ${synced.syncedCount} 条内容`)
      }
    } catch (e) {
      if (!active.current) return
      setError(`${more ? '加载更多失败' : '刷新失败'}：${e instanceof Error ? e.message : String(e)}`)
      // Recover persisted sync error/metadata while keeping already displayed cached rows.
      try {
        const latest = await listContent(account)
        if (active.current) setData(previous => previous ? { ...latest, items: previous.items } : latest)
      } catch { /* Keep the actionable request error and the existing cache. */ }
    } finally {
      if (active.current) { requestLock.current = false; setBusy(null) }
    }
  }

  const retryList = async () => {
    if (requestLock.current) return
    requestLock.current = true
    setBusy('initial')
    setError(null)
    try {
      const result = await listContent(account)
      if (active.current) setData(result)
    } catch (e) {
      if (active.current) setError(`读取缓存失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      if (active.current) { requestLock.current = false; setBusy(null) }
    }
  }

  const openOriginal = async (item: PublishedContentItem) => {
    const url = originalUrl(item.url, account.platform)
    if (!url || openLock.current) return
    openLock.current = true
    setOpening(item.id)
    try {
      await call('content:open', url)
    } catch (e) {
      if (active.current) setError(`打开原文失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      openLock.current = false
      if (active.current) setOpening(null)
    }
  }

  return <section className="page published-page" aria-label={`${name}的已发布内容`}>
    <button className="text-button published-back" onClick={onBack}><Icon name="chevron" size={15} style={{ transform: 'rotate(180deg)' }} />返回平台账号</button>
    <div className="published-heading">
      <div><h1>已发布内容</h1><div className="account-identity">
        <span className="account-avatar">{account.avatarUrl && failedAvatar !== account.avatarUrl
          ? <img src={account.avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setFailedAvatar(account.avatarUrl)} />
          : name.slice(0, 1)}</span>
        <div className="identity-copy"><strong>{name}</strong><small>{platformName} · 本地账号 #{account.id}{account.nickname && account.note ? ` · ${account.note}` : ''}</small></div>
      </div></div>
      {supported && <button className="primary" disabled={busy !== null} onClick={() => load(false)}><Icon name="refresh" size={15} />{busy === 'refresh' ? '刷新中…' : '刷新最新'}</button>}
    </div>
    {!supported ? <div className="account-empty published-state"><div className="empty-icon"><Icon name="article" size={30} /></div><h3>暂不支持读取此平台内容</h3><p>当前平台暂未接入内容列表读取；请前往平台查看。</p></div> : <>
      <div className="published-summary"><span>{data ? `已显示 ${data.items.length} / ${data.total} 条缓存内容` : '本地内容缓存'}</span><span>上次同步：{data?.lastSyncedAt != null ? timeLabel(data.lastSyncedAt) : '尚未同步'}</span></div>
      {(error || data?.lastError) && <div className="settings-read-error published-error" role="alert"><div><strong>{error || '上次同步失败'}</strong>{data?.lastError && data.lastError !== error && <p>{data.lastError}</p>}<p>已缓存的内容会保留；请确认账号登录状态后重试。</p></div>{!data && <button disabled={busy !== null} onClick={retryList}>重试读取</button>}</div>}
      {notice && <p className="published-notice" role="status">{notice}</p>}
      <div className="table-wrap published-table" aria-busy={busy !== null}><table><colgroup><col /><col style={{ width: 100 }} /><col style={{ width: 150 }} /><col style={{ width: 180 }} /><col style={{ width: 145 }} /></colgroup><thead><tr><th>标题</th><th>内容类型</th><th>平台状态</th><th>发布时间</th><th>原文</th></tr></thead><tbody>{data?.items.map(item => {
        const url = originalUrl(item.url, account.platform)
        return <tr key={item.id}><td className="published-title">{item.title || '平台未提供标题'}</td><td>{item.contentType || '未提供'}</td><td className="published-platform-status"><span>{item.platformStatus || '未提供'}</span></td><td className="muted">{timeLabel(item.publishedAt)}</td><td>{url ? isPreviewMode
          ? <a className="published-original" href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">打开原文<Icon name="log" size={13} /></a>
          : <button className="text-button" disabled={opening !== null} onClick={() => openOriginal(item)}>{opening === item.id ? '打开中…' : '打开原文'}<Icon name="log" size={13} /></button>
          : <span className="muted">暂无原文链接</span>}</td></tr>
      })}</tbody></table>
        {!data?.items.length && <div className="account-empty published-state" role="status">{busy === 'initial' ? <><h3>正在读取缓存…</h3><p>首次打开仅加载本地已缓存的内容</p></> : error || data?.lastError ? <><h3>暂时无法显示内容</h3><p>请根据上方错误提示重试。</p></> : data ? <><div className="empty-icon"><Icon name="article" size={30} /></div><h3>{data.lastSyncedAt === null ? '尚未同步内容' : '暂无已发布内容'}</h3><p>{data.lastSyncedAt === null ? '点击“刷新最新”，读取该账号在平台上的内容。' : '本次同步未获取到内容，可稍后刷新。'}</p></> : null}</div>}
      </div>
      {data && <div className="published-pagination"><span className="muted">每页最多 {PAGE_SIZE} 条 · 平台原始状态</span>{(data.items.length < data.total || data.nextCursor !== null) ? <button disabled={busy !== null} onClick={() => load(true)}>{busy === 'more' ? '加载中…' : '加载更多'}</button> : data.lastSyncedAt !== null && <span className="muted">已加载全部已获取内容</span>}</div>}
    </>}
  </section>
}
