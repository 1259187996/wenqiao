import {
  IconArrowDown,
  IconCheck,
  IconDots,
  IconFileText,
  IconLogin2,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconShieldCheck,
  IconTrash,
} from '@tabler/icons-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Dialog, Dropdown, Empty, Input, Select, Skeleton, Tag } from 'tdesign-react'
import { ContentCard, ContentPageHeader } from '../components/ContentUI'
import { PlatformMark } from '../components/PlatformMark'
import { useUnsavedChanges } from '../lib/navigation'
import { call, isPreviewMode, type Account, type PlatformMeta } from '../lib/api'
import { useToast } from '../App'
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

const STATUS_META: Record<string, { text: string; theme: 'success' | 'default' | 'warning' | 'danger' }> = {
  online: { text: '已登录', theme: 'success' },
  offline: { text: '未登录', theme: 'default' },
  checking: { text: '校验中', theme: 'warning' },
  expired: { text: '已失效', theme: 'danger' },
}

function fmtTime(ts: number | null | undefined): string {
  if (!ts) return '—'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function AccountAvatar({ account, name }: { account: Account; name: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  return (
    <span className="wq-avatar">
      {account.avatarUrl && failedUrl !== account.avatarUrl ? (
        <img
          src={account.avatarUrl}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(account.avatarUrl)}
        />
      ) : (
        name.slice(0, 1)
      )}
    </span>
  )
}

export default function Accounts() {
  const [pendingCreated, setPendingCreated] = useState<(CheckResult & { id: number }) | null>(null)
  const generation = useRef(0)
  const [list, setList] = useState<Account[]>([])
  const [loaded, setLoaded] = useState(false)
  const [contentAccount, setContentAccount] = useState<Account | null>(null)
  const [platforms, setPlatforms] = useState<PlatformMeta[]>([])
  const [adding, setAdding] = useState(false)
  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useState('')
  const [platformFilter, setPlatformFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [tagFilter, setTagFilter] = useState('all')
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
  const [deletingAccount, setDeletingAccount] = useState<Account | null>(null)

  const dirty =
    pendingCreated !== null ||
    (adding && (note !== '' || newTags !== '' || pick !== 'zhihu')) ||
    (editing !== null && (draftNote !== editBaseline.note || draftTags !== editBaseline.tags))
  useUnsavedChanges(dirty, creating || pendingWrites > 0 || busy !== null || checkingAll)
  const toast = useToast()

  const refresh = useCallback(async () => {
    if (isPreviewMode) {
      setLoaded(true)
      return
    }
    const request = ++generation.current
    try {
      const accounts = await call<Account[]>('accounts:list')
      if (generation.current !== request) return
      setList(accounts)
    } catch (e) {
      if (generation.current === request) toast(`读取账号失败：${e instanceof Error ? e.message : e}`)
    } finally {
      if (generation.current === request) setLoaded(true)
    }
  }, [toast])

  useEffect(() => {
    if (isPreviewMode) {
      setLoaded(true)
      return
    }
    void refresh()
    let active = true
    call<PlatformMeta[]>('meta:platforms')
      .then((items) => {
        if (active) setPlatforms(items)
      })
      .catch((e) => {
        if (active) toast(`读取平台列表失败：${e instanceof Error ? e.message : e}`)
      })
    const timer = window.setInterval(() => {
      call<Account[]>('accounts:list')
        .then((items) => {
          if (active) setList(items)
        })
        .catch(() => {})
    }, 3000)
    return () => {
      active = false
      generation.current++
      window.clearInterval(timer)
    }
  }, [refresh, toast])

  const add = async () => {
    if (creating) return
    setCreating(true)
    try {
      const r =
        pendingCreated ??
        (await call<CheckResult & { id: number }>(
          'accounts:create',
          pick,
          note.trim() || undefined,
          newTags.trim() || undefined,
        ))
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
    } finally {
      setCreating(false)
    }
  }

  const relogin = async (id: number) => {
    setPendingWrites((c) => c + 1)
    try {
      const r = await call<CheckResult>('accounts:login', id)
      if (r?.ok === false) toast(`打开登录窗失败：${r.message ?? '未知原因'}`, 'err')
      else toast('已打开登录窗口，读取到账号名称和头像后将自动关闭', 'ok')
    } catch (e) {
      toast(`打开登录窗失败：${e instanceof Error ? e.message : e}`)
    } finally {
      setPendingWrites((c) => c - 1)
    }
  }

  const check = async (id: number) => {
    setPendingWrites((c) => c + 1)
    setBusy(id)
    try {
      const r = await call<CheckResult>('accounts:check', id)
      await refresh()
      toast(r?.message ?? (r?.ok ? '已登录' : '未登录'), r?.ok ? 'ok' : 'err')
    } catch (e) {
      await refresh()
      toast(`校验失败：${e instanceof Error ? e.message : e}`)
    } finally {
      setPendingWrites((c) => c - 1)
      setBusy(null)
    }
  }

  const checkAll = async () => {
    setPendingWrites((c) => c + 1)
    setCheckingAll(true)
    try {
      const chosen = visible.filter((a) => selected.includes(a.id))
      const targets = chosen.length ? chosen : visible
      let online = 0
      let failed = 0
      for (const account of targets) {
        try {
          const result = await call<CheckResult>('accounts:check', account.id)
          if (result.ok) online++
        } catch {
          failed++
        }
      }
      await refresh()
      toast(
        `已校验 ${targets.length} 个账号：${online} 个在线${failed ? `，${failed} 个校验失败` : ''}`,
        failed ? 'err' : 'ok',
      )
    } catch (e) {
      toast(`全部校验失败：${e instanceof Error ? e.message : e}`)
    } finally {
      setPendingWrites((c) => c - 1)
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
    setPendingWrites((c) => c + 1)
    try {
      await call('accounts:update', id, { note: draftNote.trim() || null, tags: draftTags.trim() || null })
      setEditing(null)
      await refresh()
      toast('账号信息已保存', 'ok')
    } catch (e) {
      toast(`保存失败：${e instanceof Error ? e.message : e}`)
    } finally {
      setPendingWrites((c) => c - 1)
    }
  }

  const remove = async (id: number) => {
    setPendingWrites((c) => c + 1)
    try {
      await call('accounts:remove', id)
      setDeletingAccount(null)
      await refresh()
      toast('本地账号已删除', 'ok')
    } catch (e) {
      toast(`删除失败：${e instanceof Error ? e.message : e}`)
    } finally {
      setPendingWrites((c) => c - 1)
    }
  }

  const nameOf = useCallback((key: string) => platforms.find((p) => p.key === key)?.name ?? key, [platforms])
  const tagsOf = (a: Account) => [...new Set((a.tags ?? '').split(',').map((t) => t.trim()).filter(Boolean))]
  const allTags = useMemo(() => [...new Set(list.flatMap(tagsOf))], [list])

  const visible = useMemo(
    () =>
      list
        .filter(
          (a) =>
            (platformFilter === 'all' || a.platform === platformFilter) &&
            (statusFilter === 'all' || a.status === statusFilter) &&
            (tagFilter === 'all' || tagsOf(a).includes(tagFilter)) &&
            `${a.nickname ?? ''} ${a.note ?? ''} ${nameOf(a.platform)} ${a.tags ?? ''}`
              .toLowerCase()
              .includes(query.toLowerCase()),
        )
        .sort((a, b) =>
          sort === 'checked'
            ? (b.lastCheckedAt ?? 0) - (a.lastCheckedAt ?? 0)
            : (a.nickname || a.note || nameOf(a.platform)).localeCompare(
                b.nickname || b.note || nameOf(b.platform),
                'zh-CN',
              ),
        ),
    [list, platformFilter, statusFilter, tagFilter, query, sort, nameOf],
  )

  const toggle = (id: number) => setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  const allSelected = visible.length > 0 && visible.every((a) => selected.includes(a.id))
  const someSelected = visible.some((a) => selected.includes(a.id))

  const onlineCount = list.filter((a) => a.status === 'online').length
  const issueCount = list.filter((a) => a.status === 'expired' || a.status === 'offline').length
  const hasFilters = query !== '' || platformFilter !== 'all' || statusFilter !== 'all' || tagFilter !== 'all'

  if (contentAccount) {
    return (
      <PublishedContent
        key={contentAccount.id}
        account={contentAccount}
        platformName={nameOf(contentAccount.platform)}
        onBack={() => setContentAccount(null)}
      />
    )
  }

  return (
    <div className="wq-page accounts-page">
      <ContentPageHeader
        title="平台账号"
        subtitle="管理本机各内容平台的独立登录会话与标签，支持同一平台绑定多个账号。"
        actions={
          <>
            <Button variant="outline" icon={<IconRefresh size={15} />} onClick={() => void refresh()}>
              刷新
            </Button>
            <Button theme="primary" icon={<IconPlus size={16} />} onClick={() => setAdding(true)}>
              添加账号
            </Button>
          </>
        }
        metrics={[
          { label: '账号总数', value: `${list.length} 个`, accent: 'brand' },
          { label: '在线可用', value: `${onlineCount} 个`, accent: onlineCount > 0 ? 'success' : undefined },
          { label: '待重新登录', value: `${issueCount} 个`, accent: issueCount > 0 ? 'warning' : undefined },
        ]}
      />

      <ContentCard flush>
        <div className="wq-toolbar">
          <div style={{ width: 260, maxWidth: '100%' }}>
            <Input
              value={query}
              clearable
              prefixIcon={<IconSearch size={15} style={{ color: '#94a3b8' }} />}
              placeholder="搜索账号名称、备注或标签…"
              onChange={(v) => setQuery(String(v ?? ''))}
            />
          </div>

          <div style={{ width: 152 }}>
            <Select
              value={platformFilter}
              prefixIcon={platformFilter !== 'all' ? <PlatformMark platform={platformFilter} size={15} /> : undefined}
              onChange={(v) => setPlatformFilter(String(v ?? 'all'))}
            >
              <Select.Option value="all" label="全部平台">
                全部平台
              </Select.Option>
              {platforms.map((p) => (
                <Select.Option key={p.key} value={p.key} label={p.name}>
                  <span className="wq-platform-cell">
                    <PlatformMark platform={p.key} size={15} />
                    <span>{p.name}</span>
                  </span>
                </Select.Option>
              ))}
            </Select>
          </div>

          <div style={{ width: 128 }}>
            <Select
              value={statusFilter}
              onChange={(v) => setStatusFilter(String(v ?? 'all'))}
              options={[
                { label: '全部状态', value: 'all' },
                ...Object.entries(STATUS_META).map(([key, s]) => ({ label: s.text, value: key })),
              ]}
            />
          </div>

          {allTags.length > 0 && (
            <div style={{ width: 128 }}>
              <Select
                value={tagFilter}
                onChange={(v) => setTagFilter(String(v ?? 'all'))}
                options={[{ label: '全部标签', value: 'all' }, ...allTags.map((t) => ({ label: t, value: t }))]}
              />
            </div>
          )}

          {hasFilters && (
            <Button
              size="small"
              variant="text"
              theme="primary"
              onClick={() => {
                setQuery('')
                setPlatformFilter('all')
                setStatusFilter('all')
                setTagFilter('all')
              }}
            >
              重置筛选
            </Button>
          )}

          <div className="wq-toolbar-spacer" />

          <Button
            variant="outline"
            loading={checkingAll}
            disabled={!visible.length}
            icon={<IconShieldCheck size={15} />}
            onClick={checkAll}
          >
            {someSelected ? '校验所选账号' : '校验全部账号'}
          </Button>
        </div>

        {!loaded ? (
          <div className="wq-skeleton-box">
            <Skeleton theme="article" animation="gradient" />
          </div>
        ) : !visible.length ? (
          <div className="wq-empty-box">
            <Empty
              description={
                list.length
                  ? '未找到匹配的账号，请尝试调整搜索关键词或筛选条件。'
                  : '还没有绑定平台账号。点击「添加账号」选择平台，扫码登录后即可一键分发内容。'
              }
              action={
                !list.length ? (
                  <Button theme="primary" icon={<IconPlus size={16} />} onClick={() => setAdding(true)}>
                    添加第一个账号
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <div className="wq-table-wrap">
            <table className="wq-table wq-account-table">
              <colgroup>
                <col style={{ width: 48 }} />
                <col />
                <col style={{ width: 136 }} />
                <col style={{ width: 160 }} />
                <col style={{ width: 108 }} />
                <col style={{ width: 132 }} />
                <col style={{ width: 220 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>
                    <Checkbox
                      checked={allSelected}
                      indeterminate={someSelected && !allSelected}
                      onChange={() =>
                        setSelected((prev) =>
                          allSelected
                            ? prev.filter((id) => !visible.some((a) => a.id === id))
                            : [...new Set([...prev, ...visible.map((a) => a.id)])],
                        )
                      }
                    />
                  </th>
                  <th>
                    <button type="button" className="wq-sort-btn" onClick={() => setSort('name')}>
                      <span>账号名称</span>
                      {sort === 'name' && <IconArrowDown size={13} />}
                    </button>
                  </th>
                  <th>平台</th>
                  <th>标签</th>
                  <th>登录状态</th>
                  <th>
                    <button type="button" className="wq-sort-btn" onClick={() => setSort('checked')}>
                      <span>最近校验</span>
                      {sort === 'checked' && <IconArrowDown size={13} />}
                    </button>
                  </th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((a) => {
                  const status = STATUS_META[a.status] ?? { text: a.status, theme: 'default' as const }
                  const displayName = a.nickname || a.note || nameOf(a.platform)
                  const accountTags = tagsOf(a)
                  return (
                    <tr key={a.id} className={selected.includes(a.id) ? 'is-selected' : ''}>
                      <td>
                        <Checkbox checked={selected.includes(a.id)} onChange={() => toggle(a.id)} />
                      </td>
                      <td>
                        <div className="wq-identity">
                          <AccountAvatar key={a.id} account={a} name={displayName} />
                          <div className="wq-identity-copy">
                            <strong>{displayName}</strong>
                            <small>{a.nickname && a.note ? a.note : `本地账号 #${a.id}`}</small>
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className="wq-platform-cell">
                          <PlatformMark platform={a.platform} size={17} />
                          <span>{nameOf(a.platform)}</span>
                        </span>
                      </td>
                      <td>
                        <div className="wq-tag-group">
                          {accountTags.length ? (
                            accountTags.map((t) => (
                              <Tag key={t} size="small" variant="light">
                                {t}
                              </Tag>
                            ))
                          ) : (
                            <span className="wq-muted">未设置</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <Tag size="small" variant="light" theme={status.theme} shape="round">
                          {status.text}
                        </Tag>
                      </td>
                      <td className="wq-muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {fmtTime(a.lastCheckedAt)}
                      </td>
                      <td>
                        <div className="wq-cell-actions">
                          <Button
                            size="small"
                            variant="outline"
                            icon={<IconLogin2 size={14} />}
                            onClick={() => void relogin(a.id)}
                          >
                            登录
                          </Button>
                          <Button
                            size="small"
                            variant="text"
                            theme="primary"
                            loading={busy === a.id}
                            onClick={() => void check(a.id)}
                          >
                            校验
                          </Button>
                          <Dropdown
                            placement="bottom-right"
                            options={[
                              { content: '已发布内容', value: 'content', prefixIcon: <IconFileText size={14} /> },
                              { content: '编辑备注与标签', value: 'edit', prefixIcon: <IconPencil size={14} /> },
                              {
                                content: '删除本地账号',
                                value: 'delete',
                                theme: 'error',
                                prefixIcon: <IconTrash size={14} />,
                              },
                            ]}
                            onClick={(item) => {
                              if (item.value === 'content') setContentAccount(a)
                              if (item.value === 'edit') startEdit(a)
                              if (item.value === 'delete') setDeletingAccount(a)
                            }}
                          >
                            <Button size="small" variant="text" shape="square" aria-label="更多操作">
                              <IconDots size={16} />
                            </Button>
                          </Dropdown>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="wq-table-footer">
          <span>
            已选择 {visible.filter((a) => selected.includes(a.id)).length} / {visible.length} 个账号
          </span>
          <span>共 {visible.length} 个账号</span>
        </div>
      </ContentCard>

      <Dialog
        visible={adding}
        header="添加平台账号"
        width={600}
        confirmBtn={{
          content: creating ? '正在打开…' : '添加并登录',
          theme: 'primary',
          loading: creating,
          disabled: !platforms.length || isPreviewMode,
        }}
        cancelBtn={{ content: '取消', disabled: creating }}
        onConfirm={add}
        onClose={() => {
          if (!creating) setAdding(false)
        }}
      >
        <div className="wq-form-stack">
          <div className="wq-field">
            <span className="wq-field-label">选择平台</span>
            <div className="wq-platform-grid">
              {platforms.map((p) => {
                const chosen = pick === p.key
                return (
                  <button
                    key={p.key}
                    type="button"
                    className={`wq-platform-option ${chosen ? 'is-chosen' : ''}`}
                    onClick={() => setPick(p.key)}
                  >
                    <PlatformMark platform={p.key} size={18} />
                    <span>{p.name}</span>
                    {chosen && <IconCheck size={15} className="wq-platform-option-check" />}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="wq-field">
            <label className="wq-field-label">账号备注（选填）</label>
            <Input
              placeholder="如：主号、品牌官方号"
              value={note}
              maxlength={200}
              onChange={(v) => setNote(String(v ?? ''))}
            />
          </div>

          <div className="wq-field">
            <label className="wq-field-label">账号标签（选填）</label>
            <Input
              placeholder="多个标签用英文逗号分隔"
              value={newTags}
              maxlength={500}
              onChange={(v) => setNewTags(String(v ?? ''))}
            />
          </div>

          <Alert
            theme={isPreviewMode ? 'warning' : 'info'}
            message={
              isPreviewMode
                ? '浏览器仅支持查看和管理账号，请在桌面客户端添加账号并扫码登录。'
                : '登录信息仅保存在本机。每个账号使用独立会话分区，支持同一平台绑定多个账号。'
            }
          />
        </div>
      </Dialog>

      <Dialog
        visible={editing !== null}
        header="编辑账号"
        width={480}
        confirmBtn={{ content: '保存', theme: 'primary', loading: pendingWrites > 0 }}
        cancelBtn={{ content: '取消', disabled: pendingWrites > 0 }}
        onConfirm={() => {
          if (editing !== null) void saveEdit(editing)
        }}
        onClose={() => {
          if (pendingWrites === 0) setEditing(null)
        }}
      >
        <div className="wq-form-stack">
          <div className="wq-field">
            <label className="wq-field-label">备注</label>
            <Input value={draftNote} maxlength={200} onChange={(v) => setDraftNote(String(v ?? ''))} />
          </div>
          <div className="wq-field">
            <label className="wq-field-label">标签</label>
            <Input
              placeholder="多个标签用英文逗号分隔"
              value={draftTags}
              maxlength={500}
              onChange={(v) => setDraftTags(String(v ?? ''))}
            />
            <p className="wq-field-hint">标签用于归类和筛选本地账号。</p>
          </div>
        </div>
      </Dialog>

      <Dialog
        visible={Boolean(deletingAccount)}
        header="删除本地账号"
        theme="danger"
        confirmBtn={{ content: '确认删除', theme: 'danger', loading: pendingWrites > 0 }}
        cancelBtn={{ content: '取消', disabled: pendingWrites > 0 }}
        onConfirm={() => {
          if (deletingAccount) void remove(deletingAccount.id)
        }}
        onClose={() => {
          if (pendingWrites === 0) setDeletingAccount(null)
        }}
      >
        <p style={{ margin: 0, color: '#475569' }}>
          确定删除本地账号「
          <strong>
            {deletingAccount ? deletingAccount.nickname || deletingAccount.note || nameOf(deletingAccount.platform) : ''}
          </strong>
          」及其登录信息吗？这不会影响平台上的原账号。
        </p>
      </Dialog>
    </div>
  )
}
