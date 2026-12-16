import { IconArrowLeft, IconExternalLink, IconRefresh } from '@tabler/icons-react'
import { CONTENT_PLATFORMS, publicContentUrl } from '../../../shared/published-content-policy'
import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Empty, Skeleton, Tag } from 'tdesign-react'
import { ContentCard, ContentPageHeader } from '../components/ContentUI'
import { PlatformAccountAvatar } from '../components/AccountAvatar'
import {
  call,
  isPreviewMode,
  type Account,
  type PublishedContentItem,
  type PublishedContentList,
  type PublishedContentSync,
} from '../lib/api'
import { readCachedPrefix } from '../lib/published-content-cache'

const SUPPORTED = new Set<string>(CONTENT_PLATFORMS)
const PAGE_SIZE = 50
const pendingLists = new Map<string, Promise<PublishedContentList>>()

// Share an initial request across effect remounts (including React StrictMode).
function listContent(account: Account, offset = 0): Promise<PublishedContentList> {
  const key = `${account.id}:${offset}`
  const pending = pendingLists.get(key)
  if (pending) return pending
  const request = call<PublishedContentList>('content:list', account.id, offset)
    .then((data) => {
      if (data.items.some((item) => item.accountId !== account.id || item.platform !== account.platform)) {
        throw new Error('内容账号与当前账号不一致，请返回后重试')
      }
      return data
    })
    .finally(() => {
      if (pendingLists.get(key) === request) pendingLists.delete(key)
    })
  pendingLists.set(key, request)
  return request
}

const originalUrl = publicContentUrl

function timeLabel(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '未提供'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '未提供' : date.toLocaleString('zh-CN', { hour12: false })
}

export default function PublishedContent({
  account,
  platformName,
  onBack,
}: {
  account: Account
  platformName: string
  onBack: () => void
}) {
  const [data, setData] = useState<PublishedContentList | null>(null)
  const [busy, setBusy] = useState<'initial' | 'refresh' | 'more' | null>('initial')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [opening, setOpening] = useState<number | null>(null)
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
    listContent(account)
      .then((result) => {
        if (!disposed) setData(result)
      })
      .catch((e) => {
        if (!disposed) setError(`读取缓存失败：${e instanceof Error ? e.message : String(e)}`)
      })
      .finally(() => {
        if (!disposed) {
          requestLock.current = false
          setBusy(null)
        }
      })
    return () => {
      disposed = true
      active.current = false
    }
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
        const next = await readCachedPrefix((offset) => listContent(account, offset), target)
        if (!active.current) return
        setData(next)
      } else {
        const synced = await call<PublishedContentSync>('content:sync', account.id, more)
        if (!active.current) return
        const result = await readCachedPrefix((offset) => listContent(account, offset), target)
        if (!active.current) return
        setData(result)
        setNotice(`同步完成，本次读取 ${synced.syncedCount} 条内容`)
      }
    } catch (e) {
      if (!active.current) return
      setError(`${more ? '加载更多失败' : '刷新失败'}：${e instanceof Error ? e.message : String(e)}`)
      try {
        const latest = await listContent(account)
        if (active.current) setData((previous) => (previous ? { ...latest, items: previous.items } : latest))
      } catch {
        /* Keep the actionable request error and the existing cache. */
      }
    } finally {
      if (active.current) {
        requestLock.current = false
        setBusy(null)
      }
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
      if (active.current) {
        requestLock.current = false
        setBusy(null)
      }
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

  return (
    <section className="wq-page published-page" aria-label={`${name}的已发布内容`}>
      <ContentPageHeader
        leading={
          <Button variant="text" theme="primary" icon={<IconArrowLeft size={15} />} onClick={onBack}>
            返回账号管理
          </Button>
        }
        title="已发布内容"
        subtitle={
          <span className="wq-identity" style={{ marginTop: 6 }}>
            <PlatformAccountAvatar
              platform={account.platform}
              avatarUrl={account.avatarUrl}
              name={name}
              size={32}
            />
            <span className="wq-platform-cell">
              <strong>{name}</strong>
              <span className="wq-muted">
                · {platformName} · 本地账号 #{account.id}
                {account.nickname && account.note ? ` · ${account.note}` : ''}
              </span>
            </span>
          </span>
        }
        actions={
          supported ? (
            <Button
              theme="primary"
              loading={busy === 'refresh'}
              disabled={busy !== null}
              icon={<IconRefresh size={15} />}
              onClick={() => void load(false)}
            >
              刷新最新
            </Button>
          ) : undefined
        }
        metrics={
          supported
            ? [
                {
                  label: '缓存内容',
                  value: data ? `${data.items.length} / ${data.total} 条` : '读取中',
                  accent: 'brand',
                },
                {
                  label: '上次同步',
                  value: data?.lastSyncedAt != null ? timeLabel(data.lastSyncedAt) : '尚未同步',
                },
              ]
            : undefined
        }
      />

      {!supported ? (
        <ContentCard>
          <div className="wq-empty-box">
            <Empty description="当前平台暂未接入内容列表读取，请前往平台后台查看。" />
          </div>
        </ContentCard>
      ) : (
        <>
          {(error || data?.lastError) && (
            <Alert
              theme="error"
              title={error || '上次同步失败'}
              message={
                <>
                  {data?.lastError && data.lastError !== error && <div>{data.lastError}</div>}
                  <div>已缓存的内容会保留；请确认账号登录状态后重试。</div>
                </>
              }
              operation={
                !data ? (
                  <Button size="small" variant="outline" disabled={busy !== null} onClick={() => void retryList()}>
                    重试读取
                  </Button>
                ) : undefined
              }
            />
          )}

          {notice && <Alert theme="success" message={notice} />}

          <ContentCard flush>
            <div className="wq-table-wrap" aria-busy={busy !== null}>
              <table className="wq-table wq-cloud-table wq-published-table">
                <colgroup>
                  <col />
                  <col style={{ width: 100 }} />
                  <col style={{ width: 150 }} />
                  <col style={{ width: 185 }} />
                  <col style={{ width: 130 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>标题</th>
                    <th>内容类型</th>
                    <th>平台状态</th>
                    <th>发布时间</th>
                    <th>原文</th>
                  </tr>
                </thead>
                <tbody>
                  {data?.items.map((item) => {
                    const url = originalUrl(item.url, account.platform)
                    return (
                      <tr key={item.id}>
                        <td className="wq-published-title">{item.title || '平台未提供标题'}</td>
                        <td>
                          <Tag size="small" variant="light">
                            {item.contentType || '未提供'}
                          </Tag>
                        </td>
                        <td>
                          <span>{item.platformStatus || '未提供'}</span>
                        </td>
                        <td className="wq-muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
                          {timeLabel(item.publishedAt)}
                        </td>
                        <td>
                          {url ? (
                            isPreviewMode ? (
                              <a
                                className="wq-published-link"
                                href={url}
                                target="_blank"
                                rel="noopener noreferrer"
                                referrerPolicy="no-referrer"
                              >
                                打开原文
                                <IconExternalLink size={13} />
                              </a>
                            ) : (
                              <Button
                                size="small"
                                variant="text"
                                theme="primary"
                                loading={opening === item.id}
                                disabled={opening !== null}
                                suffix={<IconExternalLink size={13} />}
                                onClick={() => void openOriginal(item)}
                              >
                                打开原文
                              </Button>
                            )
                          ) : (
                            <span className="wq-muted">暂无原文链接</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>

              {!data?.items.length && (
                <div className="wq-empty-box" role="status">
                  {busy === 'initial' ? (
                    <div style={{ width: '100%' }}>
                      <Skeleton theme="article" animation="gradient" />
                    </div>
                  ) : error || data?.lastError ? (
                    <Empty description="暂时无法显示内容，请根据上方错误提示重试。" />
                  ) : data ? (
                    <Empty
                      description={
                        data.lastSyncedAt === null
                          ? '尚未同步内容。点击右上角「刷新最新」，读取该账号在平台上的内容。'
                          : '本次同步未获取到内容，可稍后刷新。'
                      }
                    />
                  ) : null}
                </div>
              )}
            </div>

            {data && (
              <div className="wq-table-footer">
                <span>每页最多 {PAGE_SIZE} 条 · 展示平台原始状态</span>
                {data.items.length < data.total || data.nextCursor !== null ? (
                  <Button variant="outline" loading={busy === 'more'} disabled={busy !== null} onClick={() => void load(true)}>
                    加载更多
                  </Button>
                ) : (
                  data.lastSyncedAt !== null && <span>已加载全部已获取内容</span>
                )}
              </div>
            )}
          </ContentCard>
        </>
      )}
    </section>
  )
}
