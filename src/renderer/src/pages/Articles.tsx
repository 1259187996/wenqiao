import {
  IconArrowDown,
  IconArrowLeft,
  IconArrowUp,
  IconDeviceFloppy,
  IconFileText,
  IconPencil,
  IconPhoto,
  IconPlus,
  IconSearch,
  IconSend,
  IconTrash,
  IconVideo,
  IconX,
} from '@tabler/icons-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Dialog, Empty, Input, MessagePlugin, Select, Skeleton, Tag, Textarea } from 'tdesign-react'
import { ContentCard, ContentPageHeader } from '../components/ContentUI'
import {
  call,
  CARRIER_META,
  parseArticleImages,
  resolveArticleCarrier,
  type Article,
  type ContentCarrier,
  type ZhihuQuestionCandidate,
} from '../lib/api'
import { useUnsavedChanges } from '../lib/navigation'
import '../resource-pages.css'

const CARRIER_OPTIONS: Array<{ label: string; value: ContentCarrier }> = [
  { label: '图文长文（纯文 / 图文混排）', value: 'article' },
  { label: '图集图文（多图分离，小红书 / 抖音图文）', value: 'image_text' },
  { label: '短视频（抖音 / 视频号 / 小红书）', value: 'video' },
  { label: '问答回答（知乎回答，支持自动搜题）', value: 'answer' },
]

function basenameOf(filePath: string): string {
  const parts = filePath.split(/[/\\]/)
  return parts[parts.length - 1] || filePath
}

function countInlineImages(md: string): number {
  return (md.match(/!\[[^\]]*\]\([^)\s]+/g) ?? []).length
}

const STATUS_META: Record<string, { label: string; theme: 'default' | 'success' | 'warning' }> = {
  draft: { label: '草稿', theme: 'default' },
  published: { label: '已发布', theme: 'success' },
  archived: { label: '已归档', theme: 'warning' },
}

function fmtDate(ts: number | undefined): string {
  if (!ts) return '—'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

interface ArticlesProps {
  /** 保存或点击「去发布」后，带入该文章直达发布中心的新建本地分发页。 */
  onPublishArticle?: (articleId: number) => void
}

export default function Articles({ onPublishArticle }: ArticlesProps) {
  const toast = (text: string, type: 'ok' | 'err' = 'ok') => {
    if (type === 'err') void MessagePlugin.error(text)
    else void MessagePlugin.success(text)
  }
  const generation = useRef(0)
  const [list, setList] = useState<Article[]>([])
  const [loaded, setLoaded] = useState(false)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [formatFilter, setFormatFilter] = useState<'all' | ContentCarrier>('all')
  const [current, setCurrent] = useState<Article | null>(null)
  const [format, setFormat] = useState<ContentCarrier>('article')
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [summary, setSummary] = useState('')
  const [tags, setTags] = useState('')
  const [coverPath, setCoverPath] = useState('')
  const [imagePaths, setImagePaths] = useState<string[]>([])
  const [videoPath, setVideoPath] = useState('')
  const [targetUrl, setTargetUrl] = useState('')
  const [targetQuery, setTargetQuery] = useState('')
  const [searchingZhihu, setSearchingZhihu] = useState(false)
  const [zhihuCandidates, setZhihuCandidates] = useState<ZhihuQuestionCandidate[]>([])
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState<Article | null>(null)
  const [leaveConfirm, setLeaveConfirm] = useState(false)

  const currentCarrier: ContentCarrier = current ? resolveArticleCarrier(current) : 'article'
  const currentImagesStr = JSON.stringify(current ? parseArticleImages(current.imagesJson) : [])
  const dirty =
    editing &&
    (format !== currentCarrier ||
      title !== (current?.title ?? '') ||
      content !== (current?.content ?? '') ||
      summary !== (current?.summary ?? '') ||
      tags !== (current?.tags ?? '') ||
      coverPath !== (current?.coverPath ?? '') ||
      JSON.stringify(imagePaths) !== currentImagesStr ||
      videoPath !== (current?.videoPath ?? '') ||
      targetUrl !== (current?.targetUrl ?? '') ||
      targetQuery !== (current?.targetQuery ?? ''))
  useUnsavedChanges(dirty, saving)

  const refresh = async () => {
    const request = ++generation.current
    const articles = await call<Article[]>('articles:list')
    if (generation.current !== request) return
    // 仅展示本地自建文章，隐藏云端任务自动落库的远端缓存副本，保持本地稿库干净
    setList(articles.filter((a) => !a.remoteArticleId))
  }

  useEffect(() => {
    refresh()
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoaded(true))
    return () => {
      generation.current++
    }
  }, [])

  const openDoc = (a: Article) => {
    setEditing(true)
    setError('')
    setCurrent(a)
    setFormat(resolveArticleCarrier(a))
    setTitle(a.title)
    setContent(a.content)
    setSummary(a.summary ?? '')
    setTags(a.tags ?? '')
    setCoverPath(a.coverPath ?? '')
    setImagePaths(parseArticleImages(a.imagesJson))
    setVideoPath(a.videoPath ?? '')
    setTargetUrl(a.targetUrl ?? '')
    setTargetQuery(a.targetQuery ?? '')
    setZhihuCandidates([])
  }

  const newDoc = () => {
    setEditing(true)
    setError('')
    setCurrent(null)
    setFormat('article')
    setTitle('')
    setContent('')
    setSummary('')
    setTags('')
    setCoverPath('')
    setImagePaths([])
    setVideoPath('')
    setTargetUrl('')
    setTargetQuery('')
    setZhihuCandidates([])
  }

  const pickCover = async () => {
    try {
      const picked = await call<string | null>('articles:pickCover')
      if (picked) setCoverPath(picked)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err')
    }
  }

  const pickImages = async () => {
    try {
      const picked = await call<string[]>('articles:pickImages')
      if (Array.isArray(picked) && picked.length > 0) {
        setImagePaths((prev) => [...prev, ...picked.filter((p) => !prev.includes(p))].slice(0, 18))
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err')
    }
  }

  const moveImage = (index: number, delta: -1 | 1) => {
    setImagePaths((prev) => {
      const next = [...prev]
      const target = index + delta
      if (target < 0 || target >= next.length) return prev
      const [moved] = next.splice(index, 1)
      next.splice(target, 0, moved)
      return next
    })
  }

  const pickInlineImage = async () => {
    try {
      const picked = await call<{ path: string; fileUrl: string; name: string } | null>('articles:pickInlineImage')
      if (!picked) return
      const alt = picked.name.replace(/\.[^.]+$/, '').replace(/[\[\]]/g, '') || '插图'
      setContent((prev) => `${prev.trimEnd()}\n\n![${alt}](${picked.fileUrl})\n\n`)
      toast('已将图片插入正文（图文混排）', 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err')
    }
  }

  const pickVideo = async () => {
    try {
      const picked = await call<string | null>('articles:pickVideo')
      if (picked) setVideoPath(picked)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err')
    }
  }

  const searchZhihu = async () => {
    const kw = (targetQuery || title).trim()
    if (!kw) {
      toast('请先填写搜索关键词或标题', 'err')
      return
    }
    setSearchingZhihu(true)
    try {
      const res = await call<{ accountId: number; questions: ZhihuQuestionCandidate[] }>('zhihu:searchQuestions', kw)
      setZhihuCandidates(res.questions ?? [])
      if (!res.questions?.length) {
        toast('未在知乎搜索到相关问题，可尝试更换关键词', 'err')
      } else {
        toast(`已找到 ${res.questions.length} 个知乎问题，点击即可选中`, 'ok')
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err')
    } finally {
      setSearchingZhihu(false)
    }
  }

  const save = async (andPublish = false) => {
    if (!title.trim() || saving) return
    setSaving(true)
    setError('')
    try {
      const imagesJson = imagePaths.length > 0 ? JSON.stringify(imagePaths) : null
      const base = {
        title: title.trim(),
        content,
        summary: summary.trim() || null,
        tags: tags.trim() || null,
        format,
        imagesJson,
        videoPath: videoPath.trim() || null,
        targetUrl: targetUrl.trim() || null,
        targetQuery: targetQuery.trim() || null,
      }
      const cover = coverPath.trim()
      let savedId: number
      if (current) {
        await call('articles:update', current.id, { ...base, coverPath: cover || null })
        savedId = current.id
      } else {
        const created = await call<Article>('articles:create', {
          ...base,
          ...(cover ? { coverPath: cover } : {}),
        })
        setCurrent(created)
        savedId = created.id
      }
      await refresh()
      setEditing(false)
      toast(andPublish ? '内容已保存，请选择要发布的平台账号' : '内容已保存到本机', 'ok')
      if (andPublish && onPublishArticle) {
        onPublishArticle(savedId)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const confirmDelete = async () => {
    if (!deleting) return
    try {
      await call('articles:remove', deleting.id)
      setDeleting(null)
      await refresh()
      toast('文章已删除', 'ok')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const back = () => {
    if (dirty) {
      setLeaveConfirm(true)
      return
    }
    setEditing(false)
    setError('')
  }

  const publishedCount = useMemo(() => list.filter((a) => a.status === 'published').length, [list])
  const draftCount = useMemo(() => list.filter((a) => a.status === 'draft').length, [list])
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return list.filter((a) => {
      if (statusFilter !== 'all' && a.status !== statusFilter) return false
      if (formatFilter !== 'all' && resolveArticleCarrier(a) !== formatFilter) return false
      if (!q) return true
      return (
        a.title.toLowerCase().includes(q) ||
        (a.summary ?? '').toLowerCase().includes(q) ||
        (a.tags ?? '').toLowerCase().includes(q)
      )
    })
  }, [list, query, statusFilter, formatFilter])

  if (editing) {
    return (
      <div className="wq-page articles-page">
        <ContentPageHeader
          title={current ? '编辑本地文章' : '新建本地文章'}
          subtitle="支持 Markdown 格式，保存后可直接在本机一键分发到已登录的平台账号。"
          badge={dirty ? '未保存' : current ? '本地文章' : '新建'}
          actions={
            <div className="wq-header-actions">
              <Button variant="outline" disabled={saving} icon={<IconArrowLeft size={16} />} onClick={back}>
                返回列表
              </Button>
              <Button
                variant="outline"
                loading={saving}
                disabled={!title.trim()}
                icon={<IconDeviceFloppy size={16} />}
                onClick={() => void save(false)}
              >
                仅保存
              </Button>
              {onPublishArticle && (
                <Button
                  theme="primary"
                  loading={saving}
                  disabled={!title.trim()}
                  icon={<IconSend size={16} />}
                  onClick={() => void save(true)}
                >
                  保存并去发布
                </Button>
              )}
            </div>
          }
        />

        {error && <Alert theme="error" message={error} />}

        <div className="wq-editor-grid">
          <ContentCard
            title="文章正文"
            subtitle={`Markdown 排版 · 当前 ${content.length} 字`}
            extra={
              dirty ? (
                <Tag theme="warning" variant="light" shape="round" size="small">
                  有未保存修改
                </Tag>
              ) : null
            }
          >
            <div className="wq-form-stack">
              <div className="wq-field">
                <label className="wq-field-label">
                  <span>标题</span>
                  <span className="wq-muted">{title.length} 字</span>
                </label>
                <Input
                  name="title"
                  size="large"
                  placeholder="请输入文章标题"
                  value={title}
                  onChange={(v) => setTitle(String(v ?? ''))}
                />
              </div>
              <div className="wq-field wq-editor-textarea">
                <label className="wq-field-label" htmlFor="article-content-input">
                  <span>
                    {format === 'image_text'
                      ? '图集配文（Markdown / 纯文本）'
                      : format === 'video'
                        ? '视频简介 / 话题文案'
                        : format === 'answer'
                          ? '回答正文（支持插入图片实现图文混排）'
                          : '正文（Markdown，支持插入图片实现图文混排）'}
                  </span>
                  {(format === 'article' || format === 'answer') && (
                    <Button
                      size="small"
                      variant="outline"
                      icon={<IconPhoto size={14} />}
                      onClick={() => void pickInlineImage()}
                    >
                      插入正文图片
                    </Button>
                  )}
                </label>
                <Textarea
                  id="article-content-input"
                  placeholder={
                    format === 'image_text'
                      ? '输入小红书/抖音图文的配文与话题（图片请在右侧「图集图片」中选择多张）…'
                      : format === 'video'
                        ? '输入短视频简介与话题标签（视频请在右侧选择本地 MP4 / MOV）…'
                        : '在此编写或粘贴 Markdown 正文，可随时点击右上角「插入正文图片」进行图文混排…'
                  }
                  value={content}
                  autosize={{ minRows: 16, maxRows: 32 }}
                  onChange={(v) => setContent(String(v ?? ''))}
                />
                {(format === 'article' || format === 'answer') && countInlineImages(content) > 0 && (
                  <p className="wq-field-hint">
                    当前正文包含 {countInlineImages(content)} 张内嵌插图，发布时将按块级图文混排依次写入各平台编辑器。
                  </p>
                )}
              </div>
            </div>
          </ContentCard>

          <ContentCard title="载体与分发配置" subtitle="按载体自动匹配平台并执行对应发布方式">
            <div className="wq-form-stack">
              <div className="wq-field">
                <label className="wq-field-label">
                  <span>内容载体</span>
                  <Tag size="small" variant="light" theme={CARRIER_META[format].theme}>
                    {CARRIER_META[format].label}
                  </Tag>
                </label>
                <Select
                  value={format}
                  options={CARRIER_OPTIONS}
                  onChange={(v) => setFormat((String(v ?? 'article') as ContentCarrier) || 'article')}
                />
                <p className="wq-field-hint">{CARRIER_META[format].hint}</p>
              </div>

              {format === 'answer' && (
                <div className="wq-field">
                  <label className="wq-field-label">
                    <span>知乎目标问题</span>
                    <span className="wq-muted">自动搜题 / 手动链接</span>
                  </label>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    <Input
                      placeholder="搜题关键词（留空默认用标题）"
                      value={targetQuery}
                      onChange={(v) => setTargetQuery(String(v ?? ''))}
                    />
                    <Button
                      variant="outline"
                      loading={searchingZhihu}
                      icon={<IconSearch size={14} />}
                      onClick={() => void searchZhihu()}
                    >
                      搜知乎问题
                    </Button>
                  </div>
                  <Input
                    name="targetUrl"
                    placeholder="https://www.zhihu.com/question/...（留空则发布时自动搜题）"
                    value={targetUrl}
                    onChange={(v) => setTargetUrl(String(v ?? ''))}
                  />
                  {zhihuCandidates.length > 0 && (
                    <div
                      style={{
                        marginTop: 8,
                        border: '1px solid #e2e8f0',
                        borderRadius: 8,
                        maxHeight: 200,
                        overflowY: 'auto',
                        padding: 6,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      {zhihuCandidates.map((q) => (
                        <button
                          key={q.questionId}
                          type="button"
                          onClick={() => {
                            setTargetUrl(q.url)
                            toast(`已选中知乎问题：${q.title}`, 'ok')
                          }}
                          style={{
                            textAlign: 'left',
                            padding: '6px 8px',
                            borderRadius: 6,
                            border: targetUrl === q.url ? '1px solid #2468F2' : '1px solid transparent',
                            background: targetUrl === q.url ? '#f0f6ff' : '#f8fafc',
                            cursor: 'pointer',
                            fontSize: 12,
                          }}
                        >
                          <div style={{ fontWeight: 500, color: '#0f172a' }}>{q.title}</div>
                          <div style={{ color: '#64748b', marginTop: 2 }}>
                            {q.url}
                            {typeof q.answerCount === 'number' ? ` · ${q.answerCount} 回答` : ''}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                  <p className="wq-field-hint">
                    留空问题链接时，发布到知乎会自动按关键词搜索并跳过已回答过的问题。
                  </p>
                </div>
              )}

              {format === 'image_text' && (
                <div className="wq-field">
                  <label className="wq-field-label">
                    <span>图集图片（有序，最多 18 张）</span>
                    <Tag size="small" theme={imagePaths.length > 0 ? 'success' : 'warning'} variant="light">
                      {imagePaths.length} 张
                    </Tag>
                  </label>
                  <div className="wq-cover-actions" style={{ marginBottom: 8 }}>
                    <Button variant="outline" icon={<IconPhoto size={15} />} onClick={() => void pickImages()}>
                      添加图集图片（可多选）
                    </Button>
                    {imagePaths.length > 0 && (
                      <Button variant="text" theme="danger" onClick={() => setImagePaths([])}>
                        清空图集
                      </Button>
                    )}
                  </div>
                  {imagePaths.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {imagePaths.map((p, idx) => (
                        <div
                          key={`${p}-${idx}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '5px 8px',
                            borderRadius: 6,
                            border: '1px solid #e2e8f0',
                            fontSize: 12,
                          }}
                        >
                          <Tag size="small" variant="light">
                            #{idx + 1}
                          </Tag>
                          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p}>
                            {basenameOf(p)}
                          </span>
                          <Button
                            size="small"
                            variant="text"
                            disabled={idx === 0}
                            icon={<IconArrowUp size={13} />}
                            onClick={() => moveImage(idx, -1)}
                          />
                          <Button
                            size="small"
                            variant="text"
                            disabled={idx === imagePaths.length - 1}
                            icon={<IconArrowDown size={13} />}
                            onClick={() => moveImage(idx, 1)}
                          />
                          <Button
                            size="small"
                            variant="text"
                            theme="danger"
                            icon={<IconX size={13} />}
                            onClick={() => setImagePaths((prev) => prev.filter((_, i) => i !== idx))}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                  <p className="wq-field-hint">
                    用于小红书图文、抖音图文、公众号图片消息（图文分离），将按上方顺序批量上传。
                  </p>
                </div>
              )}

              {format === 'video' && (
                <div className="wq-field">
                  <label className="wq-field-label">
                    <span>视频文件</span>
                    {videoPath && (
                      <Tag size="small" theme="success" variant="light">
                        已选择
                      </Tag>
                    )}
                  </label>
                  <div className="wq-cover-preview">
                    <Input
                      name="videoPath"
                      placeholder="选择本地 MP4 / MOV 视频文件"
                      value={videoPath}
                      onChange={(v) => setVideoPath(String(v ?? ''))}
                    />
                    <div className="wq-cover-actions">
                      <Button variant="outline" icon={<IconVideo size={15} />} onClick={() => void pickVideo()}>
                        选择本地视频
                      </Button>
                      {videoPath && (
                        <Button
                          variant="text"
                          theme="danger"
                          icon={<IconX size={15} />}
                          onClick={() => setVideoPath('')}
                        >
                          清除
                        </Button>
                      )}
                    </div>
                  </div>
                  <p className="wq-field-hint">支持 MP4 / MOV / M4V，不超过 500MB，适配抖音视频、视频号、小红书视频。</p>
                </div>
              )}

              <div className="wq-field">
                <label className="wq-field-label" htmlFor="article-summary-input">
                  <span>摘要 / 导语</span>
                  <span className="wq-muted">选填</span>
                </label>
                <Textarea
                  id="article-summary-input"
                  placeholder="简要概括核心观点，公众号/搜狐号会自动回填"
                  value={summary}
                  autosize={{ minRows: 3, maxRows: 5 }}
                  onChange={(v) => setSummary(String(v ?? ''))}
                />
              </div>

              <div className="wq-field">
                <label className="wq-field-label">
                  <span>标签 / 话题</span>
                  <span className="wq-muted">逗号分隔</span>
                </label>
                <Input
                  name="tags"
                  placeholder="如：AI, GEO, 行业观察"
                  value={tags}
                  onChange={(v) => setTags(String(v ?? ''))}
                />
              </div>

              {format !== 'answer' && (
                <div className="wq-field">
                  <label className="wq-field-label">
                    <span>封面图</span>
                    {coverPath && (
                      <Tag size="small" theme="success" variant="light">
                        已设置
                      </Tag>
                    )}
                  </label>
                  <div className="wq-cover-preview">
                    <Input
                      name="coverPath"
                      placeholder="选择本地图片路径（头条号/百家号推荐填写）"
                      value={coverPath}
                      onChange={(v) => setCoverPath(String(v ?? ''))}
                    />
                    <div className="wq-cover-actions">
                      <Button variant="outline" icon={<IconPhoto size={15} />} onClick={pickCover}>
                        选择本地图片
                      </Button>
                      {coverPath && (
                        <Button
                          variant="text"
                          theme="danger"
                          icon={<IconX size={15} />}
                          onClick={() => setCoverPath('')}
                        >
                          清除
                        </Button>
                      )}
                    </div>
                  </div>
                  <p className="wq-field-hint">
                    支持 jpg / png / webp / gif，不超过 10MB。未设置时，头条号等长文平台会自动生成标题封面。
                  </p>
                </div>
              )}
            </div>
          </ContentCard>
        </div>

        <Dialog
          visible={leaveConfirm}
          header="放弃未保存修改"
          theme="warning"
          confirmBtn={{ content: '放弃并返回', theme: 'warning' }}
          cancelBtn="继续编辑"
          onConfirm={() => {
            setLeaveConfirm(false)
            setEditing(false)
            setError('')
          }}
          onClose={() => setLeaveConfirm(false)}
        >
          <p style={{ margin: 0, color: '#475569' }}>当前文章有尚未保存的内容，确认放弃修改并返回列表吗？</p>
        </Dialog>
      </div>
    )
  }

  return (
    <div className="wq-page articles-page">
      <ContentPageHeader
        title="文章管理"
        subtitle="撰写与管理保存在本机的独立文章，无需依赖云端即可一键分发到多个自媒体平台。"
        actions={
          <div className="wq-header-actions">
            <Button theme="primary" icon={<IconPlus size={16} />} onClick={newDoc}>
              新建文章
            </Button>
          </div>
        }
        metrics={[
          { label: '本地文章', value: `${list.length} 篇`, tone: 'primary' },
          { label: '已发布', value: `${publishedCount} 篇`, tone: publishedCount > 0 ? 'success' : 'default' },
          { label: '草稿箱', value: `${draftCount} 篇`, tone: 'default' },
        ]}
      />

      {error && <Alert theme="error" message={error} />}

      <ContentCard>
        <div className="wq-filter-bar">
          <Input
            style={{ width: 280 }}
            value={query}
            clearable
            prefixIcon={<IconSearch size={15} />}
            placeholder="搜索文章标题、摘要或标签…"
            onChange={(v) => setQuery(String(v ?? ''))}
          />
          <Select
            style={{ width: 140 }}
            value={formatFilter}
            onChange={(v) => setFormatFilter((String(v ?? 'all') as 'all' | ContentCarrier) || 'all')}
            options={[
              { label: '全部载体', value: 'all' },
              { label: '图文长文', value: 'article' },
              { label: '图集图文', value: 'image_text' },
              { label: '短视频', value: 'video' },
              { label: '问答回答', value: 'answer' },
            ]}
          />
          <Select
            style={{ width: 140 }}
            value={statusFilter}
            onChange={(v) => setStatusFilter(String(v ?? 'all'))}
            options={[
              { label: '全部状态', value: 'all' },
              { label: '草稿', value: 'draft' },
              { label: '已发布', value: 'published' },
              { label: '已归档', value: 'archived' },
            ]}
          />
          <span className="wq-filter-bar-meta">
            {filtered.length === list.length ? `共 ${list.length} 篇文章` : `匹配 ${filtered.length} / ${list.length} 篇`}
          </span>
        </div>

        {!loaded ? (
          <div className="wq-skeleton-box">
            <Skeleton theme="article" animation="gradient" />
          </div>
        ) : list.length === 0 ? (
          <div className="wq-empty-box">
            <Empty
              title="还没有本地文章"
              description="新建并保存文章后，可直接在本机一键分发到已登录的平台账号。"
              action={
                <Button theme="primary" icon={<IconPlus size={16} />} onClick={newDoc}>
                  新建第一篇文章
                </Button>
              }
            />
          </div>
        ) : filtered.length === 0 ? (
          <div className="wq-empty-box">
            <Empty description="没有符合筛选条件的文章。" />
          </div>
        ) : (
          <div className="wq-article-list">
            {filtered.map((a) => {
              const meta = STATUS_META[a.status] ?? { label: a.status, theme: 'default' as const }
              const carrier = resolveArticleCarrier(a)
              const carrierMeta = CARRIER_META[carrier]
              const galleryCount = parseArticleImages(a.imagesJson).length
              const inlineCount = countInlineImages(a.content)
              const tagList = (a.tags ?? '')
                .split(/[,，]/)
                .map((s) => s.trim())
                .filter(Boolean)
              return (
                <div key={a.id} className={`wq-article-row ${current?.id === a.id ? 'is-selected' : ''}`}>
                  <div className="wq-article-main">
                    <button type="button" className="wq-article-title-btn" onClick={() => openDoc(a)}>
                      {a.title}
                    </button>
                    {a.summary && <p className="wq-article-excerpt">{a.summary}</p>}
                    <div className="wq-article-meta">
                      <Tag size="small" variant="light" theme={carrierMeta.theme} shape="round">
                        {carrierMeta.label}
                      </Tag>
                      <Tag size="small" variant="light" theme={meta.theme} shape="round">
                        {meta.label}
                      </Tag>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <IconFileText size={13} />
                        {a.content.length} 字
                      </span>
                      {inlineCount > 0 && (
                        <Tag size="small" variant="outline" theme="primary">
                          混排 {inlineCount} 图
                        </Tag>
                      )}
                      {galleryCount > 0 && (
                        <Tag size="small" variant="outline" theme="success">
                          图集 {galleryCount} 张
                        </Tag>
                      )}
                      {a.videoPath && (
                        <Tag size="small" variant="outline" theme="warning">
                          含视频
                        </Tag>
                      )}
                      {a.coverPath && (
                        <Tag size="small" variant="outline" theme="primary">
                          有封面
                        </Tag>
                      )}
                      {tagList.slice(0, 3).map((t) => (
                        <Tag key={t} size="small" variant="light">
                          {t}
                        </Tag>
                      ))}
                      <span>更新于 {fmtDate(a.updatedAt)}</span>
                    </div>
                  </div>
                  <div className="wq-article-actions">
                    {onPublishArticle && (
                      <Button
                        theme="primary"
                        variant="outline"
                        icon={<IconSend size={14} />}
                        onClick={() => onPublishArticle(a.id)}
                      >
                        去发布
                      </Button>
                    )}
                    <Button variant="outline" icon={<IconPencil size={14} />} onClick={() => openDoc(a)}>
                      编辑
                    </Button>
                    <Button
                      variant="text"
                      theme="danger"
                      icon={<IconTrash size={14} />}
                      onClick={() => setDeleting(a)}
                    >
                      删除
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </ContentCard>

      <Dialog
        visible={Boolean(deleting)}
        header="删除文章"
        theme="danger"
        confirmBtn={{ content: '确认删除', theme: 'danger' }}
        cancelBtn="取消"
        onConfirm={confirmDelete}
        onClose={() => setDeleting(null)}
      >
        <p style={{ margin: 0, color: '#475569' }}>
          确定删除文章「<strong>{deleting?.title}</strong>」吗？删除后本地正文将无法恢复，历史发布记录仍会保留。
        </p>
      </Dialog>
    </div>
  )
}
