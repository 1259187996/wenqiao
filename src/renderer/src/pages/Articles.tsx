import { useEffect, useRef, useState } from 'react'
import { call, type Article } from '../lib/api'
import { useUnsavedChanges } from '../lib/navigation'
import '../resource-pages.css'

/** 状态展示文案：分发成功会把文章从 draft 提升为 published */
const STATUS_TEXT: Record<string, string> = {
  draft: '草稿',
  published: '已发布',
  archived: '已归档',
}

export default function Articles() {
  const generation = useRef(0)
  const [list, setList] = useState<Article[]>([])
  const [loaded, setLoaded] = useState(false)
  const [current, setCurrent] = useState<Article | null>(null)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [summary, setSummary] = useState('')
  const [tags, setTags] = useState('')
  const [coverPath, setCoverPath] = useState('')
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')
  const dirty = editing && (title !== (current?.title ?? '') || content !== (current?.content ?? '') || summary !== (current?.summary ?? '') || tags !== (current?.tags ?? '') || coverPath !== (current?.coverPath ?? ''))
  useUnsavedChanges(dirty, saving)

  const refresh = async () => {
    const request = ++generation.current
    const articles = await call<Article[]>('articles:list')
    if (generation.current !== request) return
    setList(articles)
    setLoaded(true)
  }

  useEffect(() => {
    refresh().catch(error => setError(error instanceof Error ? error.message : String(error)))
    return () => { generation.current++ }
  }, [])

  const openDoc = (a: Article) => {
    setEditing(true)
    setError('')
    setCurrent(a)
    setTitle(a.title)
    setContent(a.content)
    setSummary(a.summary ?? '')
    setTags(a.tags ?? '')
    setCoverPath(a.coverPath ?? '')
  }

  const newDoc = () => {
    setEditing(true)
    setError('')
    setCurrent(null)
    setTitle('')
    setContent('')
    setSummary('')
    setTags('')
    setCoverPath('')
  }

  const pickCover = async () => {
    try {
      const picked = await call<string | null>('articles:pickCover')
      if (picked) setCoverPath(picked)
    } catch (e) {
      // 浏览器预览模式没有系统文件选择框，明确告诉用户回客户端
      window.alert(e instanceof Error ? e.message : String(e))
    }
  }

  const save = async () => {
    if (!title.trim() || saving) return
    setSaving(true)
    try {
      const base = { title, content, summary, tags }
      const cover = coverPath.trim()
      if (current) {
        // 更新时用 null 表示清空封面；create 的 schema 不接受 null，只在有值时传
        await call('articles:update', current.id, { ...base, coverPath: cover || null })
      } else {
        const created = await call<Article>(
          'articles:create',
          cover ? { ...base, coverPath: cover } : base,
        )
        setCurrent(created)
      }
      await refresh()
      setEditing(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const remove = async (id: number) => {
    if (!window.confirm('确定删除这篇文章吗？')) return
    try {
      await call('articles:remove', id)
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const back = () => {
    const dirty = title !== (current?.title ?? '') || content !== (current?.content ?? '') ||
      summary !== (current?.summary ?? '') || tags !== (current?.tags ?? '') || coverPath !== (current?.coverPath ?? '')
    if (!dirty || window.confirm('有尚未保存的修改，确定返回文章列表吗？')) {
      setEditing(false)
      setError('')
    }
  }

  return (
    <div className="page articles-page">
      <div className="row page-heading resource-page-heading">
        <div className="grow"><h1>{editing ? current ? '编辑文章' : '新建文章' : '文章列表'}</h1><p>{editing ? '编辑正文与封面，保存后返回文章列表。' : `共 ${list.length} 篇文章`}</p></div>
        <div className="resource-heading-actions">{editing ? <button onClick={back} disabled={saving}>返回文章列表</button> : <button className="primary" onClick={newDoc}>新建文章</button>}</div>
      </div>
      {error && <p role="alert" className="err-text resource-alert">{error}</p>}
      {editing ? <div className="article-editor-layout">
        <section className="card article-editor-main">
          <div className="resource-panel-heading"><div><h2>文章内容</h2><p className="muted">正文支持 Markdown 格式</p></div><button className="primary" onClick={save} disabled={saving || !title.trim()}>{saving ? '保存中…' : '保存文章'}</button></div>
          <label className="field-label article-title-field">标题<input placeholder="标题" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label className="field-label article-content-field">正文<textarea placeholder="正文（Markdown）" value={content} onChange={(e) => setContent(e.target.value)} /></label>
        </section>
        <aside className="card article-editor-details">
          <div className="resource-panel-heading"><h2>文章资料</h2></div>
          <label className="field-label">摘要 / 导语<input placeholder="摘要 / 导语（可选）" value={summary} onChange={(e) => setSummary(e.target.value)} /></label>
          <label className="field-label">标签<input placeholder="标签，逗号分隔" value={tags} onChange={(e) => setTags(e.target.value)} /></label>
          <div className="article-cover-field"><label className="field-label">封面图<input placeholder="封面图（百家号 / 公众号等必填，点右侧按钮选择本地图片）" value={coverPath} onChange={(e) => setCoverPath(e.target.value)} /></label><div className="article-cover-actions"><button className="sm" onClick={() => pickCover()}>选择文件</button>{coverPath && <button className="sm" onClick={() => setCoverPath('')}>清除</button>}</div></div>
          <p className="muted article-cover-hint">封面支持 jpg / png / webp / gif，不超过 10MB。分发时按平台情况自动上传；未校准封面上传的平台会提示人工设置。</p>
        </aside>
      </div> : <section className="card article-library">
        <div className="resource-panel-heading"><h2>文章列表<span className="resource-count">{list.length}</span></h2><span className="muted">原文保存在本机</span></div>
        <div className="list article-list">
          {list.length === 0 && (!loaded
            ? <div className="skeleton" aria-label="正在读取文章列表">
                <div className="skeleton-row" /><div className="skeleton-row" />
                <div className="skeleton-row short" />
              </div>
            : <div className="empty resource-empty"><h3>暂无文章</h3><p>新建文章并保存后，即可在「发布」中选择分发。</p></div>)}
          {list.map((a) => (
            <div key={a.id} className={`item article-list-row ${current?.id === a.id ? 'selected' : ''}`}>
              <div className="grow article-list-copy"><button className="text-button article-title" onClick={() => openDoc(a)}>{a.title}</button><div className="muted article-list-meta"><span>{a.content.length} 字</span><span className={`resource-status article-status-${a.status}`}>{STATUS_TEXT[a.status] ?? a.status}</span>{a.coverPath && <span>有封面</span>}</div></div>
              <div className="article-row-actions"><button className="sm" onClick={() => openDoc(a)}>编辑</button><button className="sm danger" onClick={(e) => { e.stopPropagation(); remove(a.id) }}>删除</button></div>
            </div>
          ))}
        </div>
      </section>}
    </div>
  )
}
