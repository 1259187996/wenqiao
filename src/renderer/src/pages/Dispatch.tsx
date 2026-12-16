import {
  IconArrowLeft,
  IconExternalLink,
  IconPlayerPlay,
  IconPlus,
  IconRefresh,
  IconSend,
} from '@tabler/icons-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Dialog, Empty, MessagePlugin, Skeleton, Tag } from 'tdesign-react'
import { ContentCard, ContentPageHeader } from '../components/ContentUI'
import { PlatformMark } from '../components/PlatformMark'
import {
  call,
  type Account,
  type Article,
  type ContentCarrier,
  type Distribution,
  type ManualConfirmation,
  type ManualVerificationResult,
  type PlatformMeta,
} from '../lib/api'
import '../resource-pages.css'

const DISPATCH_CARRIER_META: Record<ContentCarrier, { label: string; hint: string }> = {
  article: {
    label: '图文长文',
    hint: '文字为主、支持段落间正文插图（图文混排），适配公众号、知乎专栏、头条、百家号、搜狐、网易号、CSDN、博客园、稀土掘金、抖音文章',
  },
  image_text: {
    label: '图集图文',
    hint: '图文分离：一组有序图片 + 配文，适配小红书图文、抖音图文、公众号图片消息',
  },
  video: {
    label: '短视频',
    hint: '视频文件 + 简介，适配抖音视频、视频号、小红书视频',
  },
  answer: {
    label: '问答回答',
    hint: '适配知乎回答（支持指定链接或自动搜题）',
  },
}

function carrierOfArticle(a: Pick<Article, 'format' | 'form' | 'videoPath' | 'imagesJson'>): ContentCarrier {
  if (a.format === 'article' || a.format === 'image_text' || a.format === 'video' || a.format === 'answer') {
    return a.format
  }
  if (a.form === 'article') return 'article'
  if (a.form === 'video' || a.videoPath) return 'video'
  if (a.form === 'image' || (a.imagesJson && a.imagesJson !== '[]')) return 'image_text'
  return 'article'
}

function fmtTime(ts: number | null | undefined): string {
  if (!ts) return '—'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

function fmtDuration(d: Distribution): string {
  if (d.startedAt == null) return '—'
  const seconds = Math.max(0, Math.floor(((d.finishedAt ?? Date.now()) - d.startedAt) / 1000))
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
}

function nowLocalInput(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

type ActionDialog = { kind: 'stop' | 'retry' | 'manual'; row: Distribution }
type StatusTab = 'all' | 'active' | 'manual' | 'success' | 'failed'

function isValidManualUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function verificationTheme(kind: ManualVerificationResult['kind']): 'success' | 'warning' | 'error' {
  if (kind === 'found') return 'success'
  if (kind === 'unavailable') return 'error'
  return 'warning'
}

const STATUS_LABEL: Record<
  string,
  { text: string; theme: 'default' | 'primary' | 'success' | 'warning' | 'danger' }
> = {
  pending: { text: '待执行', theme: 'default' },
  running: { text: '执行中', theme: 'primary' },
  pending_review: { text: '平台审核中', theme: 'warning' },
  awaiting_manual: { text: '待人工完成', theme: 'warning' },
  needs_review: { text: '结果待核对', theme: 'warning' },
  success: { text: '成功', theme: 'success' },
  failed: { text: '失败', theme: 'danger' },
  canceled: { text: '已取消', theme: 'default' },
}

/** 发布页始终在全局范围内工作：所有本机文章与账号都可分发。 */
export default function Dispatch({
  localOnly = false,
  initialArticleId = null,
  onConsumeInitialArticle,
  modeSwitch,
}: {
  /** 为 true 时过滤掉云端队列拉下来的文章与分发记录，避免与云端任务页重复。 */
  localOnly?: boolean
  /** 从「文章管理」点击「去发布」跳转进来时自动打开新建分发并预选该文章。 */
  initialArticleId?: number | null
  onConsumeInitialArticle?: () => void
  /** 可选顶部模式切换条（发布中心在云端在线时用于切换「云端任务 / 本地分发」）。 */
  modeSwitch?: React.ReactNode
} = {}) {
  const [articles, setArticles] = useState<Article[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [platforms, setPlatforms] = useState<PlatformMeta[]>([])
  const [dist, setDist] = useState<Distribution[]>([])
  const [loaded, setLoaded] = useState(false)
  const [statusTab, setStatusTab] = useState<StatusTab>('all')
  const [articleId, setArticleId] = useState<number | null>(null)
  const [checked, setChecked] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const [composing, setComposing] = useState(false)
  const [error, setError] = useState('')
  const [rowErrors, setRowErrors] = useState<Record<number, string>>({})
  const locks = useRef(new Set<string>())
  const [inFlight, setInFlight] = useState<Set<string>>(new Set())
  const [dueBusy, setDueBusy] = useState(false)
  const [dialog, setDialog] = useState<ActionDialog | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [outcome, setOutcome] = useState<ManualConfirmation['outcome'] | ''>('')
  const [manualUrl, setManualUrl] = useState('')
  const [completedAt, setCompletedAt] = useState('')
  const [manualVerification, setManualVerification] = useState<ManualVerificationResult | null>(null)
  const [manualVerificationBusy, setManualVerificationBusy] = useState(false)
  const manualUrlEdited = useRef(false)
  const completedAtEdited = useRef(false)
  const verificationRequest = useRef(0)
  const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

  const localOnlyRef = useRef(localOnly)
  localOnlyRef.current = localOnly

  const refresh = async () => {
    try {
      const list = await call<Distribution[]>('dispatch:list')
      setDist(localOnlyRef.current ? list.filter((d) => !d.remoteTaskId) : list)
    } catch (e) {
      setError(messageOf(e))
    }
  }

  useEffect(() => {
    call<Article[]>('articles:list')
      .then((raw) => {
        const a = localOnly ? raw.filter((item) => !item.remoteArticleId) : raw
        setArticles(a)
        if (initialArticleId != null && a.some((item) => item.id === initialArticleId)) {
          setArticleId(initialArticleId)
          setChecked([])
          setComposing(true)
          onConsumeInitialArticle?.()
        } else if (a.length) {
          setArticleId((prev) => (prev != null && a.some((item) => item.id === prev) ? prev : a[0].id))
        }
      })
      .catch((e) => setError(messageOf(e)))
    call<Account[]>('accounts:list').then(setAccounts).catch((e) => setError(messageOf(e)))
    call<PlatformMeta[]>('meta:platforms').then(setPlatforms).catch((e) => setError(messageOf(e)))
    void refresh().finally(() => setLoaded(true))
    const t = setInterval(() => {
      void refresh()
    }, 5000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (initialArticleId == null) return
    if (articles.some((item) => item.id === initialArticleId)) {
      setArticleId(initialArticleId)
      setChecked([])
      setComposing(true)
      setError('')
      onConsumeInitialArticle?.()
    }
  }, [initialArticleId, articles, onConsumeInitialArticle])

  const rowBusy = (id: number) => inFlight.has(`${id}:action`) || inFlight.has(`${id}:stop`)
  const perform = async (d: Distribution, channel: string, args: unknown[] = [], stop = false) => {
    const key = `${d.id}:${stop ? 'stop' : 'action'}`
    if (locks.current.has(key) || (!stop && locks.current.has(`${d.id}:stop`))) return false
    locks.current.add(key)
    setInFlight(new Set(locks.current))
    setRowErrors((previous) => ({ ...previous, [d.id]: '' }))
    try {
      const result = await call<Distribution>(channel, d.id, ...args)
      if (result && result.id === d.id && result.status) {
        setDist((rows) => rows.map((row) => (row.id === result.id ? result : row)))
      }
      await refresh()
      return true
    } catch (e) {
      setRowErrors((previous) => ({ ...previous, [d.id]: messageOf(e) }))
      return false
    } finally {
      locks.current.delete(key)
      setInFlight(new Set(locks.current))
    }
  }

  const autoVerifyRow = async (d: Distribution) => {
    const key = `${d.id}:dispatch:autoVerify`
    if (locks.current.has(key)) return
    locks.current.add(key)
    setInFlight(new Set(locks.current))
    setRowErrors((previous) => ({ ...previous, [d.id]: '' }))
    try {
      const res = await call<{
        outcome: 'published' | 'not_found'
        url: string | null
        message: string
        distribution: Distribution
      }>('dispatch:autoVerify', d.id)
      if (res?.distribution?.id === d.id) {
        setDist((rows) => rows.map((row) => (row.id === d.id ? res.distribution : row)))
      }
      if (res?.outcome === 'published') {
        MessagePlugin.success(res.message || '自动核实成功：已查到发布记录并回填链接')
      } else {
        MessagePlugin.info(res?.message || '自动核实未查到发布记录，请稍后再核实或安全重试')
      }
      await refresh()
    } catch (e) {
      setRowErrors((previous) => ({ ...previous, [d.id]: messageOf(e) }))
    } finally {
      locks.current.delete(key)
      setInFlight(new Set(locks.current))
    }
  }

  const openDialog = (kind: ActionDialog['kind'], row: Distribution) => {
    verificationRequest.current += 1
    setDialog({ kind, row })
    setAcknowledged(false)
    setOutcome('')
    setManualUrl('')
    setCompletedAt(nowLocalInput())
    manualUrlEdited.current = false
    completedAtEdited.current = false
    setManualVerification(null)
    setManualVerificationBusy(false)
  }

  const closeDialog = () => {
    verificationRequest.current += 1
    setDialog(null)
    setManualVerification(null)
    setManualVerificationBusy(false)
  }

  const verifyManual = async () => {
    if (!dialog || dialog.kind !== 'manual' || !dialog.row.attemptId) return
    const targetId = dialog.row.id
    const targetAttemptId = dialog.row.attemptId
    const requestId = ++verificationRequest.current
    setManualVerification(null)
    setManualVerificationBusy(true)
    try {
      const result = await call<ManualVerificationResult>('dispatch:verifyManual', targetId, targetAttemptId)
      if (verificationRequest.current !== requestId) return
      setManualVerification(result)
      if (result.kind === 'found' && result.url && isValidManualUrl(result.url.trim()) && !manualUrlEdited.current) {
        setManualUrl(result.url.trim())
      }
      if (
        result.kind === 'found' &&
        result.publishedAt != null &&
        Number.isFinite(result.publishedAt) &&
        !completedAtEdited.current
      ) {
        const date = new Date(result.publishedAt)
        const pad = (value: number) => String(value).padStart(2, '0')
        setCompletedAt(
          `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`,
        )
      }
    } catch (e) {
      if (verificationRequest.current !== requestId) return
      setManualVerification({ kind: 'unavailable', message: messageOf(e) })
    } finally {
      if (verificationRequest.current === requestId) setManualVerificationBusy(false)
    }
  }

  const retry = (d: Distribution) => {
    if (d.status === 'needs_review' || d.submissionDisposition === 'possibly_sent') openDialog('retry', d)
    else void perform(d, 'dispatch:retry')
  }

  const submitDialog = async () => {
    if (!dialog) return
    const { row, kind } = dialog
    let done = false
    if (kind === 'stop') done = await perform(row, 'dispatch:cancel', [], true)
    if (kind === 'retry' && acknowledged) done = await perform(row, 'dispatch:retry', [{ duplicateRiskAcknowledged: true }])
    if (kind === 'manual' && outcome && row.attemptId) {
      const typed = completedAt ? new Date(completedAt).getTime() : NaN
      const publishedAt = Number.isFinite(typed) ? typed : Date.now()
      const confirmation: ManualConfirmation = { attemptId: row.attemptId, confirmed: true, outcome }
      if (outcome === 'success') {
        if (manualUrl.trim()) confirmation.url = manualUrl.trim()
        confirmation.publishedAt = Math.min(publishedAt, Date.now())
      }
      done = await perform(row, 'dispatch:confirmManual', [confirmation])
    }
    if (done) closeDialog()
  }

  const runDue = async () => {
    if (dueBusy) return
    setDueBusy(true)
    setError('')
    try {
      await call('dispatch:runDue')
      await refresh()
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setDueBusy(false)
    }
  }

  const counts = useMemo(
    () => ({
      all: dist.length,
      active: dist.filter((d) => d.status === 'pending' || d.status === 'running').length,
      manual: dist.filter((d) => d.status === 'awaiting_manual' || d.status === 'needs_review').length,
      success: dist.filter((d) => d.status === 'success').length,
      failed: dist.filter((d) => d.status === 'failed' || d.status === 'canceled').length,
    }),
    [dist],
  )

  const visible = useMemo(() => {
    if (statusTab === 'all') return dist
    if (statusTab === 'active') return dist.filter((d) => d.status === 'pending' || d.status === 'running')
    if (statusTab === 'manual') return dist.filter((d) => d.status === 'awaiting_manual' || d.status === 'needs_review')
    if (statusTab === 'success') return dist.filter((d) => d.status === 'success')
    return dist.filter((d) => d.status === 'failed' || d.status === 'canceled')
  }, [dist, statusTab])

  const nameOf = (key: string) => platforms.find((p) => p.key === key)?.name ?? key
  const titleOf = (id: number) => articles.find((a) => a.id === id)?.title ?? `#${id}`

  const toggle = (id: number) =>
    setChecked((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))

  const submit = async () => {
    if (articleId == null || checked.length === 0) return
    setBusy(true)
    try {
      await call('dispatch:create', articleId, checked)
      setChecked([])
      await refresh()
      setComposing(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const dialogBusy = dialog
    ? dialog.kind === 'stop'
      ? inFlight.has(`${dialog.row.id}:stop`)
      : rowBusy(dialog.row.id)
    : false

  const selectedArticle = useMemo(
    () => articles.find((a) => a.id === articleId) ?? null,
    [articles, articleId],
  )
  const selectedCarrier: ContentCarrier = selectedArticle ? carrierOfArticle(selectedArticle) : 'article'
  const platformSupported = (platformKey: string): boolean => {
    const meta = platforms.find((p) => p.key === platformKey)
    if (!meta?.supportedFormats?.length) return true
    return meta.supportedFormats.includes(selectedCarrier)
  }

  const dialogConfirmDisabled = !dialog
    ? true
    : dialog.kind === 'stop'
      ? inFlight.has(`${dialog.row.id}:stop`)
      : rowBusy(dialog.row.id) ||
        (dialog.kind === 'retry' ? !acknowledged : !outcome || !dialog.row.attemptId)

  return (
    <div className="wq-page dispatch-page">
      <ContentPageHeader
        title={composing ? '发布新文章' : '发布记录'}
        subtitle={
          composing
            ? '选择已保存的本地文章与目标平台账号，支持串行队列执行与微信公众号半自动扫码发表。'
            : '实时追踪每一条分发任务的执行阶段、审核链接回填与人工确认结果。'
        }
        actions={
          composing ? (
            <Button
              variant="outline"
              disabled={busy}
              icon={<IconArrowLeft size={16} />}
              onClick={() => {
                setComposing(false)
                setError('')
              }}
            >
              返回发布记录
            </Button>
          ) : (
            <div className="wq-header-actions">
              <Button variant="outline" icon={<IconRefresh size={15} />} onClick={() => void refresh()}>
                刷新
              </Button>
              <Button
                variant="outline"
                disabled={dueBusy}
                loading={dueBusy}
                icon={<IconPlayerPlay size={15} />}
                onClick={() => void runDue()}
              >
                立即执行到期任务
              </Button>
              <Button
                theme="primary"
                icon={<IconPlus size={16} />}
                onClick={() => {
                  setChecked([])
                  setComposing(true)
                  setError('')
                }}
              >
                发布新文章
              </Button>
            </div>
          )
        }
        leading={modeSwitch}
        metrics={
          composing
            ? [
                { label: '可选文章', value: `${articles.length} 篇`, accent: 'brand' },
                { label: '已选目标账号', value: `${checked.length} 个`, accent: checked.length > 0 ? 'success' : undefined },
              ]
            : [
                { label: '任务总数', value: `${counts.all} 条`, accent: 'brand' },
                { label: '进行中', value: `${counts.active} 条` },
                {
                  label: '待人工/核对',
                  value: `${counts.manual} 条`,
                  accent: counts.manual > 0 ? 'warning' : undefined,
                },
                { label: '发布成功', value: `${counts.success} 条`, accent: counts.success > 0 ? 'success' : undefined },
              ]
        }
      />

      {error && (
        <div role="alert">
          <Alert theme="error" message={error} />
        </div>
      )}

      {composing ? (
        <ContentCard
          title="创建分发任务"
          subtitle="任务入队后串行执行，同一时刻仅运行一个浏览器窗口，降低平台风控风险。"
          extra={
            <Button
              theme="primary"
              loading={busy}
              disabled={busy || articleId == null || checked.length === 0}
              icon={<IconSend size={15} />}
              onClick={() => void submit()}
            >
              分发到 {checked.length} 个账号
            </Button>
          }
        >
          <div className="wq-form-stack">
            <div className="wq-field">
              <label className="wq-field-label" htmlFor="dispatch-article-select">
                <span>1. 选择文章</span>
              </label>
              {articles.length === 0 && (
                <Alert theme="warning" message="还没有可发布的本地文章，请先在「文章管理」中新建并保存。" />
              )}
              <select
                id="dispatch-article-select"
                className="wq-native-select"
                value={articleId ?? ''}
                aria-label="选择发布文章"
                disabled={busy || articles.length === 0}
                onChange={(e) => {
                  setArticleId(e.target.value ? Number(e.target.value) : null)
                  setChecked([])
                }}
                style={{ maxWidth: 560 }}
              >
                {articles.length === 0 && <option value="">暂无文章</option>}
                {articles.map((a) => (
                  <option key={a.id} value={a.id}>
                    [{DISPATCH_CARRIER_META[carrierOfArticle(a)].label}] {a.title}
                  </option>
                ))}
              </select>
              {selectedArticle && (
                <p className="wq-field-hint">
                  当前载体：<strong>{DISPATCH_CARRIER_META[selectedCarrier].label}</strong> —{' '}
                  {DISPATCH_CARRIER_META[selectedCarrier].hint}
                </p>
              )}
            </div>

            <div className="wq-field">
              <span className="wq-field-label">
                <span>2. 选择目标账号</span>
                <span className="wq-muted">
                  已按「{DISPATCH_CARRIER_META[selectedCarrier].label}」载体过滤平台能力，不支持的账号已置灰
                </span>
              </span>

              {accounts.length === 0 ? (
                <div className="wq-empty-box">
                  <Empty description="还没有平台账号，请先前往「账号管理」页扫码登录。" />
                </div>
              ) : (
                <div className="wq-dispatch-targets">
                  {accounts.map((a) => {
                    const supported = platformSupported(a.platform)
                    const selected = supported && checked.includes(a.id)
                    return (
                      <label
                        key={a.id}
                        className={`wq-dispatch-target ${selected ? 'is-selected' : ''}`}
                        style={!supported ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
                      >
                        <input
                          type="checkbox"
                          disabled={!supported}
                          checked={selected}
                          onChange={() => supported && toggle(a.id)}
                        />
                        <PlatformMark platform={a.platform} size={20} />
                        <span className="wq-dispatch-target-body">
                          <span className="wq-dispatch-target-name">{a.nickname || nameOf(a.platform)}</span>
                          <span className="wq-dispatch-target-meta">
                            {nameOf(a.platform)}
                            {a.note ? ` · ${a.note}` : ''}
                            {!supported ? ` · 不支持${DISPATCH_CARRIER_META[selectedCarrier].label}` : ''}
                          </span>
                        </span>
                        <Tag
                          size="small"
                          variant="light"
                          theme={!supported ? 'default' : a.status === 'online' ? 'success' : 'default'}
                          shape="round"
                        >
                          {!supported ? '不支持' : a.status === 'online' ? '已登录' : '未登录'}
                        </Tag>
                      </label>
                    )
                  })}
                </div>
              )}
            </div>

            <Alert
              theme="info"
              message="任务进入队列后，客户端每 60 秒自动扫描执行一次；串行发布，同一时刻只跑一个账号。微信公众号填完正文后会自动置顶窗口等待微信扫码发表。"
            />
          </div>
        </ContentCard>
      ) : (
        <ContentCard flush>
          <div className="wq-toolbar">
            <div className="wq-filter-pills" role="tablist" aria-label="按任务状态筛选">
              {(
                [
                  { key: 'all', label: '全部', count: counts.all },
                  { key: 'active', label: '进行中', count: counts.active },
                  { key: 'manual', label: '待人工/核对', count: counts.manual },
                  { key: 'success', label: '已成功', count: counts.success },
                  { key: 'failed', label: '失败/取消', count: counts.failed },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={statusTab === tab.key}
                  className={`wq-filter-pill ${statusTab === tab.key ? 'is-active' : ''}`}
                  onClick={() => setStatusTab(tab.key)}
                >
                  <span>{tab.label}</span>
                  <span className="wq-filter-pill-count">{tab.count}</span>
                </button>
              ))}
            </div>
            <div className="wq-toolbar-spacer" />
            <span className="wq-muted">共 {visible.length} 条记录</span>
          </div>

          {!loaded && visible.length === 0 ? (
            <div className="wq-skeleton-box" aria-label="正在读取发布记录">
              <Skeleton theme="article" animation="gradient" />
            </div>
          ) : visible.length === 0 ? (
            <div className="wq-empty-box">
              <Empty
                description={
                  dist.length === 0
                    ? '还没有发布记录。点击「发布新文章」，把保存好的文章分发到平台账号。'
                    : '当前筛选状态下暂无发布记录。'
                }
                action={
                  dist.length === 0 ? (
                    <Button
                      theme="primary"
                      icon={<IconPlus size={16} />}
                      onClick={() => {
                        setChecked([])
                        setComposing(true)
                        setError('')
                      }}
                    >
                      发布新文章
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div className="wq-table-wrap">
              <table className="wq-table wq-dispatch-table">
                <colgroup>
                  <col style={{ width: 64 }} />
                  <col />
                  <col style={{ width: 120 }} />
                  <col style={{ width: 168 }} />
                  <col style={{ width: 215 }} />
                  <col style={{ width: 165 }} />
                  <col style={{ width: 240 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>文章</th>
                    <th>平台</th>
                    <th>账号</th>
                    <th>状态 / 阶段</th>
                    <th>执行时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((d) => {
                    const s = STATUS_LABEL[d.status] ?? { text: d.status, theme: 'default' as const }
                    const account = accounts.find((a) => a.id === d.accountId)
                    const nickname = d.accountNickname ?? account?.nickname
                    const note = d.accountNote ?? account?.note
                    const uncertain = d.status === 'needs_review' || d.submissionDisposition === 'possibly_sent'
                    return (
                      <tr key={d.id}>
                        <td className="wq-muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
                          #{d.id}
                        </td>
                        <td>
                          <span className="wq-ellipsis" style={{ fontWeight: 600 }} title={titleOf(d.articleId)}>
                            {titleOf(d.articleId)}
                          </span>
                        </td>
                        <td>
                          <span className="wq-platform-cell">
                            <PlatformMark platform={d.platform} size={16} />
                            <span>{nameOf(d.platform)}</span>
                          </span>
                        </td>
                        <td>
                          <div style={{ fontWeight: 500 }}>{nickname || (account ? '未命名账号' : '账号已删除')}</div>
                          {note && <div className="wq-muted">{note}</div>}
                          <div className="wq-muted">
                            #{d.accountId}
                            {!account && nickname ? ' · 账号已删除' : ''}
                          </div>
                        </td>
                        <td>
                          <div className="wq-dispatch-status-col">
                            <Tag size="small" variant="light" theme={s.theme} shape="round">
                              {s.text}
                            </Tag>
                            {d.resultSource === 'manual_confirmed' && (
                              <div className="wq-muted">人工确认 · {fmtTime(d.confirmedAt)}</div>
                            )}
                            {d.resultSource === 'automatic' && <div className="wq-muted">自动执行结果</div>}
                            {d.phase && <div className="wq-muted">{d.phase}</div>}
                            {d.instruction && <div className="wq-dispatch-instruction">{d.instruction}</div>}
                            {d.error && (
                              <span className="wq-err-text" title={d.error}>
                                {d.error}
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="wq-dispatch-time">
                            <div>开始 {fmtTime(d.startedAt)}</div>
                            <div>耗时 {fmtDuration(d)}</div>
                            {d.finishedAt != null && <div>结束 {fmtTime(d.finishedAt)}</div>}
                            {d.status === 'running' && d.deadlineAt != null && <div>截止 {fmtTime(d.deadlineAt)}</div>}
                            {d.handedOffAt != null && <div>交接 {fmtTime(d.handedOffAt)}</div>}
                            {d.publishedAt != null && <div>发布 {fmtTime(d.publishedAt)}</div>}
                            {d.scheduledAt != null && <div>计划 {fmtTime(d.scheduledAt)}</div>}
                          </div>
                        </td>
                        <td>
                          <div className="wq-cell-actions">
                            {d.url && (
                              <a className="wq-published-link" href={d.url} target="_blank" rel="noreferrer">
                                查看
                                <IconExternalLink size={12} />
                              </a>
                            )}
                            {d.status === 'pending' && (
                              <>
                                <Button
                                  size="small"
                                  theme="primary"
                                  variant="outline"
                                  disabled={rowBusy(d.id)}
                                  onClick={() => {
                                    void perform(d, 'dispatch:run')
                                  }}
                                >
                                  执行
                                </Button>
                                <Button
                                  size="small"
                                  variant="outline"
                                  disabled={rowBusy(d.id)}
                                  onClick={() => {
                                    void perform(d, 'dispatch:cancel', [], true)
                                  }}
                                >
                                  取消
                                </Button>
                              </>
                            )}
                            {['failed', 'canceled', 'needs_review'].includes(d.status) && (
                              <Button size="small" variant="outline" disabled={rowBusy(d.id)} onClick={() => retry(d)}>
                                重试
                              </Button>
                            )}
                            {['pending', 'failed', 'canceled'].includes(d.status) && !uncertain && (
                              <Button
                                size="small"
                                variant="text"
                                theme="primary"
                                disabled={rowBusy(d.id)}
                                title="只填充内容并交给你操作；填充完成不代表发布成功"
                                onClick={() => {
                                  void perform(d, 'dispatch:fill')
                                }}
                              >
                                填充后人工发
                              </Button>
                            )}
                            {['awaiting_manual', 'needs_review'].includes(d.status) && (
                              <>
                                {d.status === 'needs_review' && (
                                  <Button
                                    size="small"
                                    theme="primary"
                                    variant="outline"
                                    loading={inFlight.has(`${d.id}:dispatch:autoVerify`)}
                                    disabled={rowBusy(d.id)}
                                    title="使用该账号独立会话自动查询平台已发布列表，无需手动切换登录"
                                    onClick={() => {
                                      void autoVerifyRow(d)
                                    }}
                                  >
                                    自动核实
                                  </Button>
                                )}
                                <Button
                                  size="small"
                                  variant="outline"
                                  theme="primary"
                                  disabled={rowBusy(d.id) || !d.attemptId}
                                  title="只显示原人工窗口，不重新导航或填充；窗口丢失将报错"
                                  onClick={() => {
                                    void perform(d, 'dispatch:reopenManual', [d.attemptId])
                                  }}
                                >
                                  打开人工窗口
                                </Button>
                                <Button
                                  size="small"
                                  theme="primary"
                                  disabled={rowBusy(d.id) || !d.attemptId}
                                  onClick={() => openDialog('manual', d)}
                                >
                                  确认结果
                                </Button>
                                {!d.attemptId && <span className="wq-muted">缺少执行令牌，请刷新后核对</span>}
                              </>
                            )}
                          </div>
                          {rowErrors[d.id] && (
                            <p role="alert" className="wq-err-text" style={{ margin: '6px 0 0' }}>
                              {rowErrors[d.id]}
                            </p>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </ContentCard>
      )}

      <Dialog
        visible={Boolean(dialog)}
        width={560}
        header={
          dialog?.kind === 'stop'
            ? '停止本地执行'
            : dialog?.kind === 'retry'
              ? '核对重复发布风险'
              : '确认人工处理结果'
        }
        footer={
          dialog ? (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button variant="outline" disabled={dialogBusy} onClick={closeDialog}>
                返回
              </Button>
              <Button
                theme={dialog.kind === 'stop' ? 'danger' : 'primary'}
                disabled={dialogConfirmDisabled}
                onClick={() => {
                  void submitDialog()
                }}
              >
                {dialog.kind === 'stop' ? '确认停止' : dialog.kind === 'retry' ? '确认重试' : '保存确认结果'}
              </Button>
            </div>
          ) : null
        }
        onClose={() => {
          if (!dialogBusy) closeDialog()
        }}
      >
        {dialog && (
          <div className="wq-form-stack">
            <div className="wq-muted">
              任务 #{dialog.row.id} · 账号 #{dialog.row.accountId}
            </div>

            {dialog.kind === 'stop' && (
              <Alert
                theme="warning"
                message="停止会终止本地操作并关闭现有人工窗口，不会撤回已提交到平台的内容。结束待人工完成的交接后，任务进入「结果待核对」；停止待核对任务可记为已取消，请仍核对平台记录，避免重复发布。"
              />
            )}

            {dialog.kind === 'retry' && (
              <>
                <Alert
                  theme="warning"
                  message="这次执行可能已在平台生效。请先核对平台发布记录；再次执行可能造成重复发布，系统不会自动重试。"
                />
                <label className="wq-checkbox-card">
                  <input
                    name="duplicateRiskAcknowledged"
                    type="checkbox"
                    checked={acknowledged}
                    onChange={(e) => setAcknowledged(e.target.checked)}
                  />
                  <span>我已核对平台记录，并明确接受重复发布风险</span>
                </label>
              </>
            )}

            {dialog.kind === 'manual' && (
              <>
                <p className="wq-field-hint">
                  填充或打开窗口不代表发布成功。请以平台上的实际结果为准；确认只记录结果，不会再次发布。
                </p>

                <div className="wq-verify-box">
                  <div>
                    <Button
                      size="small"
                      variant="outline"
                      theme="primary"
                      loading={manualVerificationBusy}
                      disabled={manualVerificationBusy || !dialog.row.attemptId}
                      onClick={() => {
                        void verifyManual()
                      }}
                    >
                      {manualVerificationBusy ? '正在检查平台发布结果…' : '检查平台发布结果'}
                    </Button>
                  </div>
                  {manualVerification && (
                    <Alert
                      theme={verificationTheme(manualVerification.kind)}
                      message={
                        <div role="status" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div>{manualVerification.message}</div>
                          {manualVerification.kind === 'found' && manualVerification.publishedAt != null && (
                            <div className="wq-muted">平台发布时间：{fmtTime(manualVerification.publishedAt)}</div>
                          )}
                          {manualVerification.kind === 'found' &&
                            manualVerification.url &&
                            isValidManualUrl(manualVerification.url.trim()) && (
                              <a href={manualVerification.url.trim()} target="_blank" rel="noreferrer">
                                查看平台文章
                              </a>
                            )}
                          {manualVerification.kind === 'found' && (
                            <div className="wq-muted">已将有效文章链接预填到下方，请核对后自行选择结果并确认。</div>
                          )}
                        </div>
                      }
                    />
                  )}
                </div>

                <label className="wq-field">
                  <span className="wq-field-label">实际结果</span>
                  <select
                    className="wq-native-select"
                    name="outcome"
                    value={outcome}
                    onChange={(e) => setOutcome(e.target.value as ManualConfirmation['outcome'] | '')}
                  >
                    <option value="">请选择核对后的结果</option>
                    <option value="success">已在平台发布成功</option>
                    <option value="failed">确认发布失败</option>
                    <option value="canceled">确认未发布并取消</option>
                  </select>
                </label>

                {outcome === 'success' && (
                  <>
                    <label className="wq-field">
                      <span className="wq-field-label">真实文章链接（可选，不要填编辑器或占位链接）</span>
                      <input
                        className="wq-native-input"
                        name="url"
                        type="url"
                        value={manualUrl}
                        placeholder="https://"
                        onChange={(e) => {
                          manualUrlEdited.current = true
                          setManualUrl(e.target.value)
                        }}
                      />
                    </label>
                    <label className="wq-field">
                      <span className="wq-field-label">实际发布时间（默认现在，审核期没生成的链接会稍后自动补上）</span>
                      <input
                        className="wq-native-input"
                        name="publishedAt"
                        type="datetime-local"
                        value={completedAt}
                        onChange={(e) => {
                          completedAtEdited.current = true
                          setCompletedAt(e.target.value)
                        }}
                      />
                    </label>
                  </>
                )}
              </>
            )}

            {rowErrors[dialog.row.id] && (
              <p role="alert" className="wq-err-text" style={{ margin: 0 }}>
                {rowErrors[dialog.row.id]}
              </p>
            )}
          </div>
        )}
      </Dialog>
    </div>
  )
}
