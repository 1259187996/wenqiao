// eslint-disable-next-line @typescript-eslint/no-explicit-any
const bridge = (window as any).api

/**
 * 双通道：
 *  - Electron 内：走 preload 的 IPC 通用转发桥（window.api）
 *  - 浏览器预览：走本地 HTTP API（经 vite 代理，同源无需跨域）
 * 这样同一份 UI 代码既能打包进客户端，也能在浏览器里预览/联调。
 */
const HAS_IPC = !!bridge?.forward

async function http<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body == null ? undefined : { 'Content-Type': 'application/json' },
    body: body == null ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    data = text
  }
  if (!res.ok) {
    throw new Error(typeof data === 'string' ? data : JSON.stringify(data))
  }
  return data as T
}

/** channel → HTTP 映射（仅浏览器预览模式使用） */
const ROUTES: Record<string, (args: unknown[]) => Promise<unknown>> = {
  'meta:platforms': () => http('GET', '/api/platforms'),
  // 浏览器预览时端口等于当前页面所在的本地服务端口
  'meta:port': async () => ((await http<{ port: number }>('GET', '/api/health')).port),

  'articles:list': ([status]) => http('GET', `/api/articles${status ? `?status=${status}` : ''}`),
  'articles:get': ([id]) => http('GET', `/api/articles/${id}`),
  'articles:create': ([data]) => http('POST', '/api/articles', data),
  'articles:update': ([id, patch]) => http('PATCH', `/api/articles/${id}`, patch),
  'articles:remove': ([id]) => http('DELETE', `/api/articles/${id}`),
  // 浏览器预览模式没有系统文件选择框，只能提示用户回客户端
  'articles:pickCover': () =>
    Promise.reject(new Error('浏览器预览模式无法打开文件选择框，请用桌面客户端选封面')),

  'accounts:list': () => http('GET', '/api/accounts'),
  'content:list': ([id, offset = 0]) => http('GET', `/api/accounts/${id}/content?offset=${offset}`),
  'content:sync': ([id, more = false]) => http('POST', `/api/accounts/${id}/content/sync`, { more }),
  'content:open': ([url]) => http('POST', '/api/content/open', { url }),
  'accounts:create': ([platform, note, tags]) => http('POST', '/api/accounts', { platform, note, tags }),
  'accounts:update': ([id, patch]) => http('PATCH', `/api/accounts/${id}`, patch),
  'accounts:checkAll': ([reason]) => http('POST', '/api/accounts/check-all', { reason }),
  'settings:loginWatch': ([intervalMin]) =>
    intervalMin === undefined
      ? http('GET', '/api/settings/login-watch')
      : http('POST', '/api/settings/login-watch', { intervalMin }),
  'accounts:login': ([id]) => http('POST', `/api/accounts/${id}/login`),
  'accounts:check': ([id]) => http('POST', `/api/accounts/${id}/check`),
  'accounts:remove': ([id]) => http('DELETE', `/api/accounts/${id}`),

  'dispatch:create': ([articleId, accountIds, scheduledAt]) =>
    http('POST', '/api/distributions', { articleId, accountIds, scheduledAt }),
  'dispatch:list': ([filter]) => {
    const f = (filter ?? {}) as { articleId?: number; status?: string }
    const qs = new URLSearchParams()
    if (f.articleId != null) qs.set('articleId', String(f.articleId))
    if (f.status) qs.set('status', f.status)
    const s = qs.toString()
    return http('GET', `/api/distributions${s ? `?${s}` : ''}`)
  },
  'dispatch:run': ([id]) => http('POST', `/api/distributions/${id}/run`),
  'dispatch:cancel': ([id]) => http('POST', `/api/distributions/${id}/cancel`),
  'dispatch:retry': ([id, options]) => http('POST', `/api/distributions/${id}/retry`, options),
  'dispatch:confirmManual': ([id, confirmation]) =>
    http('POST', `/api/distributions/${id}/confirm-manual`, confirmation),
  'dispatch:verifyManual': ([id, attemptId]) =>
    http('POST', `/api/distributions/${id}/verify-manual`, { attemptId }),
  'dispatch:reopenManual': ([id, attemptId]) =>
    http('POST', `/api/distributions/${id}/reopen-manual`, { attemptId }),
  'dispatch:fill': ([id]) => http('POST', `/api/distributions/${id}/fill`),
  'dispatch:runDue': () => http('POST', '/api/distributions/run-due'),
}

export function call<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  if (HAS_IPC) return bridge.forward(channel, ...args) as Promise<T>
  const route = ROUTES[channel]
  if (!route) return Promise.reject(new Error(`预览模式不支持通道：${channel}`))
  return route(args) as Promise<T>
}

/** 是否在浏览器预览模式（用于提示「扫码登录需客户端」） */
export const isPreviewMode = !HAS_IPC

export interface Article {
  id: number
  title: string
  content: string
  summary: string | null
  tags: string | null
  /** 封面图本地绝对路径；百家号/公众号等必填封面的平台靠它上传 */
  coverPath: string | null
  status: string
  createdAt: number
  updatedAt: number
}

export interface Account {
  id: number
  platform: string
  nickname: string | null
  avatarUrl: string | null
  status: string
  lastCheckedAt: number | null
  note: string | null
  tags: string | null
}

export interface PublishedContentItem {
  id: number
  accountId: number
  platform: string
  externalId: string
  title: string
  url: string | null
  coverUrl: string | null
  publishedAt: number | null
  contentType: string
  platformStatus: string
  lastSeenAt: number
}

export interface PublishedContentList {
  supported: boolean
  items: PublishedContentItem[]
  total: number
  lastSyncedAt: number | null
  lastError: string | null
  nextCursor: string | null
}

export interface PublishedContentSync extends PublishedContentList {
  syncedCount: number
}

export type DistributionStatus = 'pending' | 'running' | 'awaiting_manual' | 'needs_review' | 'success' | 'failed' | 'canceled'

export interface ManualConfirmation {
  attemptId: string
  confirmed: true
  outcome: 'success' | 'failed' | 'canceled'
  url?: string
  publishedAt?: number
  error?: string
}

export interface ManualVerificationResult {
  kind: 'found' | 'not_found' | 'ambiguous' | 'unavailable'
  message: string
  url?: string
  publishedAt?: number
}

export interface Distribution {
  id: number
  articleId: number
  accountId: number
  platform: string
  status: DistributionStatus
  accountNickname: string | null
  accountNote: string | null
  attemptId: string | null
  mode: 'auto' | 'manual_prepare' | 'probe'
  phase: string | null
  startedAt: number | null
  finishedAt: number | null
  deadlineAt: number | null
  submissionDisposition: 'not_sent' | 'possibly_sent'
  resultSource: 'automatic' | 'manual_confirmed' | null
  confirmedAt: number | null
  handedOffAt: number | null
  instruction: string | null
  errorCode: string | null
  ownerPid: number | null
  scheduledAt: number | null
  publishedAt: number | null
  url: string | null
  error: string | null
}

export interface PlatformMeta {
  key: string
  name: string
  rules: {
    titleMax: number
    titleMin: number
    contentMin: number
    tagMax: number
    requireCover: boolean
    needSummary: boolean
  }
}
