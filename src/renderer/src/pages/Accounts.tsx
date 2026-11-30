import { useCallback, useEffect, useRef, useState } from 'react'
import { useUnsavedChanges } from '../lib/navigation'
import { call, isPreviewMode, type Account, type PlatformMeta } from '../lib/api'
import { useToast } from '../App'
import Icon from '../lib/Icon'
import PublishedContent from './PublishedContent'
import '../resource-pages.css'

interface CheckResult {
  ok: boolean
  status: string
  message?: string
  url?: string
  title?: string
  loginWindowOpened?: boolean
  loginError?: string
}

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  online: { text: '已登录', cls: 'ok' },
  offline: { text: '未登录', cls: 'mute' },
  checking: { text: '校验中', cls: 'warn' },
  expired: { text: '已失效', cls: 'err' },
}

function fmtTime(ts: number | null | undefined): string {
  if (!ts) return '—'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function AccountAvatar({ account, name }: { account: Account; name: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  return <span className="account-avatar">{account.avatarUrl && failedUrl !== account.avatarUrl
    ? <img src={account.avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setFailedUrl(account.avatarUrl)} style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }} />
    : name.slice(0, 1)}</span>
}

export default function Accounts() {
  const [pendingCreated, setPendingCreated] = useState<CheckResult & { id: number } | null>(null)
  const generation = useRef(0)
  const [list, setList] = useState<Account[]>([])
  const [contentAccount, setContentAccount] = useState<Account | null>(null)
  const [platforms, setPlatforms] = useState<PlatformMeta[]>([])
  const [adding, setAdding] = useState(false)
  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useState('')
  const [platformFilter, setPlatformFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [selected, setSelected] = useState<number[]>([])
  const [draftTags, setDraftTags] = useState('')
  const [sort, setSort] = useState<'name' | 'checked'>('name')
  const [pick, setPick] = useState('zhihu')
  const [note, setNote] = useState('')
  const [newTags, setNewTags] = useState('')
  const [busy, setBusy] = useState<number | null>(null)
  const [checkingAll, setCheckingAll] = useState(false)
  const [editing, setEditing] = useState<number | null>(null)
  const [draftNote, setDraftNote] = useState('')
  const [editBaseline, setEditBaseline] = useState({ note: '', tags: '' })
  const [pendingWrites, setPendingWrites] = useState(0)
  const dirty = pendingCreated !== null || (adding && (note !== '' || newTags !== '' || pick !== 'zhihu')) ||
    (editing !== null && (draftNote !== editBaseline.note || draftTags !== editBaseline.tags))
  useUnsavedChanges(dirty, creating || pendingWrites > 0 || busy !== null || checkingAll)
  const toast = useToast()

  const refresh = useCallback(async () => {
    if (isPreviewMode) return
    const request = ++generation.current
    try {
      const accounts = await call<Account[]>('accounts:list')
      if (generation.current !== request) return
      setList(accounts)
    } catch (e) {
      if (generation.current === request) toast(`读取账号失败：${e instanceof Error ? e.message : e}`)
    }
  }, [toast])

  useEffect(() => {
    if (isPreviewMode) return
    void refresh()
    let active = true
    call<PlatformMeta[]>('meta:platforms')
      .then(items => { if (active) setPlatforms(items) })
      .catch((e) => { if (active) toast(`读取平台列表失败：${e instanceof Error ? e.message : e}`) })
    const timer = window.setInterval(() => {
      call<Account[]>('accounts:list').then(items => { if (active) setList(items) }).catch(() => {})
    }, 3000)
    return () => { active = false; generation.current++; window.clearInterval(timer) }
  }, [refresh, toast])

  const add = async () => {
    if (creating) return
    setCreating(true)
    try {
      const r = pendingCreated ?? await call<CheckResult & { id: number }>('accounts:create', pick, note.trim() || undefined, newTags.trim() || undefined)
      setPendingCreated(r)
      setPendingCreated(null)
      if (r?.loginWindowOpened === false) {
        toast(`账号已创建，但登录窗口没弹出：${r.loginError ?? '未知原因'}`, 'err')
      } else {
        toast('已打开登录窗口，读取到名称和头像后将自动关闭', 'ok')
      }
      setNote('')
      setNewTags('')
      setAdding(false)
      await refresh()
    } catch (e) {
      toast(`新增失败：${e instanceof Error ? e.message : e}；若原账号已创建，重试只会补登录窗口，不会重复创建。`)
    } finally { setCreating(false) }
  }

  const relogin = async (id: number) => {
    setPendingWrites(count => count + 1)
    try {
      const r = await call<CheckResult>('accounts:login', id)
      if (r?.ok === false) toast(`打开登录窗失败：${r.message ?? '未知原因'}`, 'err')
      else toast('已打开登录窗口，读取到账号名称和头像后将自动关闭', 'ok')
    } catch (e) {
      toast(`打开登录窗失败：${e instanceof Error ? e.message : e}`)
    } finally { setPendingWrites(count => count - 1) }
  }

  const check = async (id: number) => {
    setPendingWrites(count => count + 1)
    setBusy(id)
    try {
      const r = await call<CheckResult>('accounts:check', id)
      await refresh()
      toast(r?.message ?? (r?.ok ? '已登录' : '未登录'), r?.ok ? 'ok' : 'err')
    } catch (e) {
      await refresh()
      toast(`校验失败：${e instanceof Error ? e.message : e}`)
    } finally {
      setPendingWrites(count => count - 1)
      setBusy(null)
    }
  }

  const checkAll = async () => {
    setPendingWrites(count => count + 1)
    setCheckingAll(true)
    try {
      const chosen = visible.filter(a => selected.includes(a.id))
      const targets = chosen.length ? chosen : visible
      let online = 0
      let failed = 0
      for (const account of targets) {
        try {
          const result = await call<CheckResult>('accounts:check', account.id)
          if (result.ok) online++
        } catch { failed++ }
      }
      await refresh()
      toast(`已校验 ${targets.length} 个账号：${online} 个在线${failed ? `，${failed} 个校验失败` : ''}`, failed ? 'err' : 'ok')
    } catch (e) {
      toast(`全部校验失败：${e instanceof Error ? e.message : e}`)
    } finally {
      setPendingWrites(count => count - 1)
      setCheckingAll(false)
    }
  }

  const startEdit = (a: Account) => {
    setEditing(a.id)
    setEditBaseline({ note: a.note ?? '', tags: a.tags ?? '' })
    setDraftNote(a.note ?? '')
    setDraftTags(a.tags ?? '')
  }

  const saveEdit = async (id: number) => {
    if (pendingWrites > 0) return
    setPendingWrites(count => count + 1)
    try {
      await call('accounts:update', id, { note: draftNote.trim() || null, tags: draftTags.trim() || null })
      setEditing(null)
      await refresh()
      toast('账号信息已保存', 'ok')
    } catch (e) {
      toast(`保存失败：${e instanceof Error ? e.message : e}`)
    } finally { setPendingWrites(count => count - 1) }
  }

  const remove = async (id: number) => {
    setPendingWrites(count => count + 1)
    try {
      await call('accounts:remove', id)
      await refresh()
    } catch (e) {
      toast(`删除失败：${e instanceof Error ? e.message : e}`)
    } finally { setPendingWrites(count => count - 1) }
  }

  const nameOf = (key: string) => platforms.find((p) => p.key === key)?.name ?? key

  const tagsOf = (a: Account) => [...new Set((a.tags ?? '').split(',').map(t => t.trim()).filter(Boolean))]
  const allTags = [...new Set(list.flatMap(tagsOf))]
  const visible = list.filter(a => (!platformFilter || a.platform === platformFilter) && (!statusFilter || a.status === statusFilter) && (!tagFilter || tagsOf(a).includes(tagFilter)) && `${a.nickname ?? ''} ${a.note ?? ''} ${nameOf(a.platform)} ${a.tags ?? ''}`.toLowerCase().includes(query.toLowerCase())).sort((a, b) => sort === 'checked' ? (b.lastCheckedAt ?? 0) - (a.lastCheckedAt ?? 0) : (a.nickname || a.note || nameOf(a.platform)).localeCompare(b.nickname || b.note || nameOf(b.platform), 'zh-CN'))
  const toggle = (id: number) => setSelected(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  const allSelected = visible.length > 0 && visible.every(a => selected.includes(a.id))

  if (contentAccount) return <PublishedContent key={contentAccount.id} account={contentAccount} platformName={nameOf(contentAccount.platform)} onBack={() => setContentAccount(null)} />

  return <div className="page accounts-page">
    <div className="account-topbar resource-page-heading"><div className="grow"><h1>平台账号</h1><p>管理本机的登录身份与标签。<span className="resource-count">{list.length} 个账号</span></p></div><div className="resource-heading-actions"><button onClick={refresh}><Icon name="refresh" size={15} />刷新</button><button className="primary" onClick={() => setAdding(true)}><Icon name="plus" size={16} />添加账号</button></div></div>
    <section className="card account-library"><div className="filter-bar"><div className="search-field"><Icon name="search" size={16} /><input aria-label="搜索账号" placeholder="搜索账号名称、备注或标签…" value={query} onChange={e => setQuery(e.target.value)} /></div>
      <select aria-label="平台筛选" value={platformFilter} onChange={e => setPlatformFilter(e.target.value)}><option value="">全部平台</option>{platforms.map(p => <option key={p.key} value={p.key}>{p.name}</option>)}</select>
      <select aria-label="登录状态筛选" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}><option value="">全部状态</option>{Object.entries(STATUS_LABEL).map(([key, s]) => <option key={key} value={key}>{s.text}</option>)}</select>
      <select aria-label="标签筛选" value={tagFilter} onChange={e => setTagFilter(e.target.value)}><option value="">全部标签</option>{allTags.map(t => <option key={t}>{t}</option>)}</select>
      {(query || platformFilter || statusFilter || tagFilter) && <button className="text-button" onClick={() => { setQuery(''); setPlatformFilter(''); setStatusFilter(''); setTagFilter('') }}>重置</button>}
      <div className="grow" /><button disabled={checkingAll || !visible.length} onClick={checkAll}><Icon name="refresh" size={15} />{checkingAll ? '校验中…' : visible.some(a => selected.includes(a.id)) ? '校验所选账号' : '校验全部账号'}</button>
    </div>
    <div className="table-wrap account-table"><table><colgroup><col style={{width:44}} /><col /><col style={{width:115}} /><col style={{width:150}} /><col style={{width:100}} /><col style={{width:125}} /><col style={{width:285}} /></colgroup><thead><tr>
      <th><input type="checkbox" aria-label="选择当前筛选的全部账号" checked={allSelected} onChange={() => setSelected(prev => allSelected ? prev.filter(id => !visible.some(a => a.id === id)) : [...new Set([...prev, ...visible.map(a => a.id)])])} /></th>
      <th><button className="sort-button" onClick={() => setSort('name')}>账号名称 {sort === 'name' && '↓'}</button></th><th>平台</th><th>标签</th><th>登录状态</th><th><button className="sort-button" onClick={() => setSort('checked')}>最近校验 {sort === 'checked' && '↓'}</button></th><th>操作</th>
    </tr></thead><tbody>{visible.map(a => { const status = STATUS_LABEL[a.status] ?? { text: a.status, cls: 'mute' }; return <tr key={a.id} className={selected.includes(a.id) ? 'selected-row' : ''}>
      <td><input type="checkbox" aria-label={`选择账号 ${a.nickname || a.note || a.id}`} checked={selected.includes(a.id)} onChange={() => toggle(a.id)} /></td>
      <td><div className="account-identity"><AccountAvatar key={a.id} account={a} name={a.nickname || a.note || nameOf(a.platform)} /><div className="identity-copy"><strong>{a.nickname || a.note || nameOf(a.platform)}</strong><small>{a.nickname && a.note ? a.note : `本地账号 #${a.id}`}</small></div></div></td>
      <td>{nameOf(a.platform)}</td><td><div className="tag-list">{tagsOf(a).length ? tagsOf(a).map(t => <span className="account-tag" key={t}>{t}</span>) : <span className="muted">未设置</span>}</div></td><td><span className={`status-label ${status.cls}`}><i />{status.text}</span></td><td className="muted">{fmtTime(a.lastCheckedAt)}</td>
      <td><div className="cell-actions"><button className="text-button" onClick={() => setContentAccount(a)}>已发布内容</button><button className="text-button" onClick={() => relogin(a.id)}>登录</button><button className="text-button" disabled={busy === a.id} onClick={() => check(a.id)}>{busy === a.id ? '校验中…' : '校验'}</button><button className="text-button" onClick={() => startEdit(a)}>编辑</button><button className="text-button danger" onClick={() => { if (window.confirm('删除该本地账号及登录信息？不会影响平台上的账号。')) remove(a.id) }}>删除</button></div></td>
    </tr>})}</tbody></table>{!visible.length && <div className="account-empty"><div className="empty-icon"><Icon name={list.length ? 'search' : 'accounts'} size={30} /></div><h3>{list.length ? '未找到匹配的账号' : '暂无账号'}</h3><p>{list.length ? '尝试调整搜索关键词或筛选条件' : '添加你的第一个平台账号，开始管理和发布内容'}</p>{!list.length && <button className="primary" onClick={() => setAdding(true)}><Icon name="plus" size={16} />添加账号</button>}</div>}</div>
    <div className="table-footer"><span>已选择 {visible.filter(a => selected.includes(a.id)).length} / {visible.length} 个账号</span><span>共 {visible.length} 个账号</span></div></section>
    {adding && <div className="modal-backdrop" onClick={e => { if(e.target === e.currentTarget && !creating) setAdding(false) }}><section className="modal bind-modal" role="dialog" aria-modal="true" aria-labelledby="bind-title"><button className="modal-close icon-button" aria-label="关闭添加账号" disabled={creating} onClick={() => setAdding(false)}><Icon name="close" /></button><h2 id="bind-title">添加账号</h2><p className="muted">选择平台，在独立窗口中完成登录</p><div className="platform-picker">{platforms.map(p => <button key={p.key} className={pick === p.key ? 'chosen' : ''} onClick={() => setPick(p.key)}><span className="platform-monogram">{p.name.slice(0, 1)}</span>{p.name}{pick === p.key && <Icon name="check" size={14} />}</button>)}</div><label className="field-label">账号备注<input autoFocus placeholder="如：主号、品牌账号（选填）" value={note} maxLength={200} onChange={e => setNote(e.target.value)} /></label><label className="field-label">账号标签<input placeholder="多个标签用英文逗号分隔（选填）" value={newTags} maxLength={500} onChange={e => setNewTags(e.target.value)} /></label><div className="login-notice">{isPreviewMode ? '浏览器仅支持查看和管理账号，请在桌面客户端添加账号并扫码登录。' : '登录信息仅保存在本机。每个账号使用独立会话，支持同一平台绑定多个账号。'}</div><div className="modal-actions"><button disabled={creating} onClick={() => setAdding(false)}>取消</button><button className="primary" disabled={creating || !platforms.length || isPreviewMode} onClick={add}>{creating ? '正在打开…' : '添加并登录'}</button></div></section></div>}
    {editing !== null && <div className="modal-backdrop"><form className="modal" role="dialog" aria-modal="true" aria-labelledby="edit-title" onSubmit={e => { e.preventDefault(); saveEdit(editing) }}><h2 id="edit-title">编辑账号</h2><label className="field-label">备注<input autoFocus value={draftNote} onChange={e => setDraftNote(e.target.value)} maxLength={200} /></label><label className="field-label">标签<input placeholder="多个标签用英文逗号分隔" value={draftTags} onChange={e => setDraftTags(e.target.value)} maxLength={500} /></label><p className="muted">标签用于归类和筛选本地账号。</p><div className="modal-actions"><button type="button" disabled={pendingWrites > 0} onClick={() => setEditing(null)}>取消</button><button type="submit" className="primary" disabled={pendingWrites > 0}>保存</button></div></form></div>}
  </div>
}
