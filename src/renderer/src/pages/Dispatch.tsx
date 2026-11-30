import { useEffect, useRef, useState } from 'react'
import { call, type Article, type Account, type Distribution, type PlatformMeta, type ManualConfirmation, type ManualVerificationResult } from '../lib/api'
import Icon from '../lib/Icon'
import '../resource-pages.css'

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

/**
 * `<input type="datetime-local">` 要的是「本地时区、不带时区后缀」的字符串。
 *
 * `toISOString()` 给的是 UTC，直接塞进去会让时间偏掉 8 小时，所以这里手工拼。
 */
function nowLocalInput(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

type ActionDialog = { kind: 'stop' | 'retry' | 'manual'; row: Distribution }

type ManualVerificationTone = 'ok' | 'warn' | 'err'

function isValidManualUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function verificationTone(kind: ManualVerificationResult['kind']): ManualVerificationTone {
  if (kind === 'found') return 'ok'
  if (kind === 'unavailable') return 'err'
  return 'warn'
}

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  pending: { text: '待执行', cls: 'mute' },
  running: { text: '执行中', cls: 'warn' },
  awaiting_manual: { text: '待人工完成', cls: 'warn' },
  needs_review: { text: '结果待核对', cls: 'warn' },
  success: { text: '成功', cls: 'ok' },
  failed: { text: '失败', cls: 'err' },
  canceled: { text: '已取消', cls: 'mute' },
}

/** 发布页始终在全局范围内工作：所有本机文章与账号都可分发。 */
export default function Dispatch() {
  const [articles, setArticles] = useState<Article[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [platforms, setPlatforms] = useState<PlatformMeta[]>([])
  const [dist, setDist] = useState<Distribution[]>([])
  const [loaded, setLoaded] = useState(false)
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
  const messageOf = (e: unknown) => e instanceof Error ? e.message : String(e)

  const refresh = async () => {
    try {
      setDist(await call<Distribution[]>('dispatch:list'))
    } catch (e) {
      setError(messageOf(e))
    }
  }

  useEffect(() => {
    call<Article[]>('articles:list').then((a) => {
      setArticles(a)
      if (a.length) setArticleId(a[0].id)
    }).catch(e => setError(messageOf(e)))
    call<Account[]>('accounts:list').then(setAccounts).catch(e => setError(messageOf(e)))
    call<PlatformMeta[]>('meta:platforms').then(setPlatforms).catch(e => setError(messageOf(e)))
    void refresh().finally(() => setLoaded(true))
    const t = setInterval(() => { void refresh() }, 5000)
    return () => clearInterval(t)
  }, [])

  const rowBusy = (id: number) => inFlight.has(`${id}:action`) || inFlight.has(`${id}:stop`)
  const perform = async (d: Distribution, channel: string, args: unknown[] = [], stop = false) => {
    // A running operation can remain pending while cancel is requested through a separate channel.
    const key = `${d.id}:${stop ? 'stop' : 'action'}`
    if (locks.current.has(key) || (!stop && locks.current.has(`${d.id}:stop`))) return false
    locks.current.add(key)
    setInFlight(new Set(locks.current))
    setRowErrors(previous => ({ ...previous, [d.id]: '' }))
    try {
      const result = await call<Distribution>(channel, d.id, ...args)
      // Cancellation may authoritatively become needs_review; never assume a successful request means canceled.
      if (result && result.id === d.id && result.status) setDist(rows => rows.map(row => row.id === result.id ? result : row))
      await refresh()
      return true
    } catch (e) {
      setRowErrors(previous => ({ ...previous, [d.id]: messageOf(e) }))
      return false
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
    // 发布时间默认就用此刻：发完马上核对是最常见的情况，让人再抄一遍日期没有意义。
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
      if (result.kind === 'found' && result.publishedAt != null && Number.isFinite(result.publishedAt) && !completedAtEdited.current) {
        const date = new Date(result.publishedAt)
        const pad = (value: number) => String(value).padStart(2, '0')
        setCompletedAt(`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`)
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
      /**
       * 时间没填就按现在算，不再拦着不让提交。
       *
       * 默认值已经预填了当前时刻，人只有在页面停留很久时才需要改它；把它变回必填只会
       * 让「明明发成功了却保存不了」重新出现。真要改的人手上有输入框。
       */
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
    try { await call('dispatch:runDue'); await refresh() }
    catch (e) { setError(messageOf(e)) }
    finally { setDueBusy(false) }
  }

  const visible = dist
  const composingGlobal = composing
  const historyTitle = '发布记录'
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

  return (
    <div className="page dispatch-page">
      <div className="resource-page-heading">
        <div className="grow">
          <h1>{composingGlobal ? '发布新文章' : historyTitle}</h1>
          <p>
            {composingGlobal
              ? '选择已保存的文章与目标账号。'
              : <>
                  追踪每一条分发任务的执行结果。
                  <span className="resource-count">{visible.length} 条记录</span>
                </>}
          </p>
        </div>
        <div className="resource-heading-actions">
          {composingGlobal
            ? <button disabled={busy} onClick={() => { setComposing(false); setError('') }}>返回发布记录</button>
            : <button className="primary" onClick={() => { setChecked([]); setComposing(true); setError('') }}>发布新文章</button>}
        </div>
      </div>
      {error && <p role="alert" className="err-text">{error}</p>}
      {composingGlobal ? <div className="card">
        <h2>选择文章</h2>
        {articles.length === 0 && <p className="muted">还没有可发布的文章，请先在「文章」中新建并保存。</p>}
        <div className="row" style={{ marginBottom: 12 }}>
          <select
            value={articleId ?? ''}
            aria-label="选择发布文章"
            disabled={busy || articles.length === 0}
            onChange={(e) => setArticleId(e.target.value ? Number(e.target.value) : null)}
            style={{ minWidth: 280 }}
          >
            {articles.length === 0 && <option value="">暂无文章</option>}
            {articles.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
          </select>
          <div className="grow" />
          <button className="primary" onClick={submit} disabled={busy || articleId == null || checked.length === 0}>
            分发到 {checked.length} 个账号
          </button>
        </div>

        <h3>选择目标账号</h3>
        <div className="dispatch-targets">
          {accounts.length === 0 && (
            <div className="empty">
              <div className="empty-icon"><Icon name="accounts" size={28} /></div>
              <h3>还没有平台账号</h3>
              <p>先到「平台账号」页绑定一个账号，才能选择分发目标。</p>
            </div>
          )}
          {accounts.map((a) => {
            const selected = checked.includes(a.id)
            return (
              <label key={a.id} className={`dispatch-target ${selected ? 'selected' : ''}`}>
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={() => toggle(a.id)}
                />
                <span className="dispatch-target-body">
                  <span className="dispatch-target-name">{a.nickname || nameOf(a.platform)}</span>
                  <span className="dispatch-target-meta">
                    {nameOf(a.platform)}{a.note ? ` · ${a.note}` : ''}
                  </span>
                </span>
                <span className={`badge ${a.status === 'online' ? 'ok' : 'mute'}`}>
                  {a.status === 'online' ? '已登录' : '未登录'}
                </span>
              </label>
            )
          })}
        </div>
        <div className="muted" style={{ marginTop: 10 }}>
          任务进入队列后，客户端每 60 秒自动扫描执行一次；串行发布，同一时刻只跑一个账号。
        </div>
      </div> : <div className="card">
        <div className="row" style={{ marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>{historyTitle}</h3>
          <div className="grow" />
          <button className="sm" onClick={refresh}>
            刷新
          </button>
          <button className="sm" disabled={dueBusy} onClick={runDue}>
            立即执行到期任务
          </button>
        </div>
        {visible.length === 0 ? (
          !loaded
            ? <div className="skeleton" aria-label="正在读取发布记录">
                <div className="skeleton-row" /><div className="skeleton-row" />
                <div className="skeleton-row short" />
              </div>
            : <div className="empty">
                <div className="empty-icon"><Icon name="send" size={28} /></div>
                <h3>还没有发布记录</h3>
                <p>点击「发布新文章」，把保存好的文章分发到平台账号。</p>
                <button className="primary" onClick={() => { setChecked([]); setComposing(true); setError('') }}>
                  <Icon name="plus" size={16} />发布新文章
                </button>
              </div>
        ) : (
        <div className="table-wrap">
        <table>
          <colgroup>
            <col style={{ width: 64 }} />
            <col />
            <col style={{ width: 100 }} />
            <col style={{ width: 170 }} />
            <col style={{ width: 180 }} />
            <col style={{ width: 170 }} />
            <col style={{ width: 250 }} />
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
              const s = STATUS_LABEL[d.status] ?? { text: d.status, cls: 'mute' }
              const account = accounts.find(a => a.id === d.accountId)
              const nickname = d.accountNickname ?? account?.nickname
              const note = d.accountNote ?? account?.note
              const uncertain = d.status === 'needs_review' || d.submissionDisposition === 'possibly_sent'
              return (
                <tr key={d.id}>
                  <td className="muted">#{d.id}</td>
                  <td>
                    <span className="ellipsis" title={titleOf(d.articleId)}>
                      {titleOf(d.articleId)}
                    </span>
                  </td>
                  <td>{nameOf(d.platform)}</td>
                  <td>
                    <div>{nickname || (account ? '未命名账号' : '账号已删除')}</div>
                    {note && <div className="muted">{note}</div>}
                    <div className="muted">#{d.accountId}{!account && nickname ? ' · 账号已删除' : ''}</div>
                  </td>
                  <td>
                    <span className={`badge ${s.cls}`}>{s.text}</span>
                    {d.resultSource === 'manual_confirmed' && <div className="muted">人工确认 · {fmtTime(d.confirmedAt)}</div>}
                    {d.resultSource === 'automatic' && <div className="muted">自动执行结果</div>}
                    {d.phase && <div className="muted">{d.phase}</div>}
                    {d.instruction && <div>{d.instruction}</div>}
                    {d.error && (
                      <span className="ellipsis err-text" title={d.error} style={{ display: 'block' }}>
                        {d.error}
                      </span>
                    )}
                  </td>
                  <td className="muted">
                    <div>开始 {fmtTime(d.startedAt)}</div>
                    <div>耗时 {fmtDuration(d)}</div>
                    {d.finishedAt != null && <div>结束 {fmtTime(d.finishedAt)}</div>}
                    {d.status === 'running' && d.deadlineAt != null && <div>截止 {fmtTime(d.deadlineAt)}</div>}
                    {d.handedOffAt != null && <div>交接 {fmtTime(d.handedOffAt)}</div>}
                    {d.publishedAt != null && <div>发布 {fmtTime(d.publishedAt)}</div>}
                    {d.scheduledAt != null && <div>计划 {fmtTime(d.scheduledAt)}</div>}
                  </td>
                  <td>
                    <div className="cell-actions">
                      {d.url && (
                        <a
                          href={d.url}
                          target="_blank"
                          rel="noreferrer"
                          style={{ fontSize: 12, color: '#2563eb' }}
                        >
                          查看
                        </a>
                      )}
                      {d.status === 'pending' && <>
                        <button className="sm" disabled={rowBusy(d.id)} onClick={() => { void perform(d, 'dispatch:run') }}>执行</button>
                        <button className="sm" disabled={rowBusy(d.id)} onClick={() => { void perform(d, 'dispatch:cancel', [], true) }}>取消</button>
                      </>}
                      {['running', 'awaiting_manual', 'needs_review'].includes(d.status) && <button
                        className="sm"
                        disabled={inFlight.has(`${d.id}:stop`)}
                        onClick={() => openDialog('stop', d)}
                      >停止</button>}
                      {['failed', 'canceled', 'needs_review'].includes(d.status) && <button
                        className="sm" disabled={rowBusy(d.id)} onClick={() => retry(d)}
                      >重试</button>}
                      {['pending', 'failed', 'canceled'].includes(d.status) && !uncertain && <button
                        className="sm" disabled={rowBusy(d.id)}
                        title="只填充内容并交给你操作；填充完成不代表发布成功"
                        onClick={() => { void perform(d, 'dispatch:fill') }}
                      >填充后人工发</button>}
                      {['awaiting_manual', 'needs_review'].includes(d.status) && <>
                        <button className="sm" disabled={rowBusy(d.id) || !d.attemptId}
                          title="只显示原人工窗口，不重新导航或填充；窗口丢失将报错"
                          onClick={() => { void perform(d, 'dispatch:reopenManual', [d.attemptId]) }}
                        >打开人工窗口</button>
                        <button className="sm" disabled={rowBusy(d.id) || !d.attemptId} onClick={() => openDialog('manual', d)}>确认结果</button>
                        {!d.attemptId && <span className="muted">缺少执行令牌，请刷新后核对</span>}
                      </>}
                    </div>
                    {rowErrors[d.id] && <p role="alert" className="err-text">{rowErrors[d.id]}</p>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        </div>
        )}
      </div>}
      {dialog && <div className="modal-backdrop">
        <div className="modal" role="dialog" aria-modal="true" aria-labelledby="dispatch-dialog-title"
          onKeyDown={e => { if (e.key === 'Escape' && !inFlight.has(`${dialog.row.id}:stop`) && !(dialog.kind !== 'stop' && rowBusy(dialog.row.id))) closeDialog() }}>
          <h2 id="dispatch-dialog-title">{dialog.kind === 'stop' ? '停止本地执行' : dialog.kind === 'retry' ? '核对重复发布风险' : '确认人工处理结果'}</h2>
          <p className="muted">任务 #{dialog.row.id} · 账号 #{dialog.row.accountId}</p>
          {dialog.kind === 'stop' && <p>停止会终止本地操作并关闭现有人工窗口，不会撤回已提交到平台的内容。结束待人工完成的交接后，任务进入「结果待核对」；停止待核对任务可记为已取消，请仍核对平台记录，避免重复发布。</p>}
          {dialog.kind === 'retry' && <>
            <p>这次执行可能已在平台生效。请先核对平台发布记录；再次执行可能造成重复发布，系统不会自动重试。</p>
            <label className="field-label" style={{ display: 'flex', alignItems: 'flex-start' }}>
              <input name="duplicateRiskAcknowledged" type="checkbox" checked={acknowledged} style={{ width: 'auto' }} onChange={e => setAcknowledged(e.target.checked)} />
              我已核对平台记录，并明确接受重复发布风险
            </label>
          </>}
          {dialog.kind === 'manual' && <>
            <p className="muted">填充或打开窗口不代表发布成功。请以平台上的实际结果为准；确认只记录结果，不会再次发布。</p>
            <div className="dispatch-verification-panel">
              <button className="sm" type="button" disabled={manualVerificationBusy || !dialog.row.attemptId} onClick={() => { void verifyManual() }}>
                {manualVerificationBusy ? '正在检查平台发布结果…' : '检查平台发布结果'}
              </button>
              {manualVerification && <div className={`dispatch-verification-result ${verificationTone(manualVerification.kind)}`} role="status">
                <div>{manualVerification.message}</div>
                {manualVerification.kind === 'found' && manualVerification.publishedAt != null && <div className="muted">平台发布时间：{fmtTime(manualVerification.publishedAt)}</div>}
                {manualVerification.kind === 'found' && manualVerification.url && isValidManualUrl(manualVerification.url.trim()) && <a href={manualVerification.url.trim()} target="_blank" rel="noreferrer">查看平台文章</a>}
                {manualVerification.kind === 'found' && <div className="muted">已将有效文章链接预填到下方，请核对后自行选择结果并确认。</div>}
              </div>}
            </div>
            <label className="field-label">实际结果
              <select name="outcome" value={outcome} onChange={e => setOutcome(e.target.value as ManualConfirmation['outcome'] | '')}>
                <option value="">请选择核对后的结果</option>
                <option value="success">已在平台发布成功</option>
                <option value="failed">确认发布失败</option>
                <option value="canceled">确认未发布并取消</option>
              </select>
            </label>
            {outcome === 'success' && <>
              <label className="field-label">真实文章链接（可选，不要填编辑器或占位链接）
                <input name="url" type="url" value={manualUrl} placeholder="https://" onChange={e => { manualUrlEdited.current = true; setManualUrl(e.target.value) }} />
              </label>
              <label className="field-label">实际发布时间（默认现在，审核期没生成的链接会稍后自动补上）
                <input name="publishedAt" type="datetime-local" value={completedAt} onChange={e => { completedAtEdited.current = true; setCompletedAt(e.target.value) }} />
              </label>
            </>}
          </>}
          {rowErrors[dialog.row.id] && <p role="alert" className="err-text">{rowErrors[dialog.row.id]}</p>}
          <div className="modal-actions">
            <button autoFocus disabled={dialog.kind === 'stop' ? inFlight.has(`${dialog.row.id}:stop`) : rowBusy(dialog.row.id)} onClick={closeDialog}>返回</button>
            <button className="primary"
              disabled={dialog.kind === 'stop' ? inFlight.has(`${dialog.row.id}:stop`) : rowBusy(dialog.row.id) || (dialog.kind === 'retry' ? !acknowledged : !outcome || !dialog.row.attemptId)}
              onClick={() => { void submitDialog() }}
            >{dialog.kind === 'stop' ? '确认停止' : dialog.kind === 'retry' ? '确认重试' : '保存确认结果'}</button>
          </div>
        </div>
      </div>}
    </div>
  )
}
