#!/usr/bin/env node
/**
 * WorkBuddy → 文章分发机 的 MCP 桥。
 *
 * 纯 ESM，无需编译。客户端启动后本机 API 跑在 127.0.0.1:17890，
 * 本进程只做「MCP 协议 ←→ HTTP」转发。
 *
 * WorkBuddy 配置（~/.workbuddy/mcp.json）：
 * {
 *   "mcpServers": {
 *     "wenqiao-dispatch": {
 *       "command": "node",
 *       "args": ["D:/workspace/wenqiao/muyu-dispatch/mcp/server.mjs"]
 *     }
 *   }
 * }
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const APP_NAME = 'wenqiao-dispatch'
const DATA_DIR_NAME = 'muyu-dispatch' // 与现有客户端的数据目录保持兼容
const DEFAULT_PORT = Number(process.env.MUYU_PORT || 17890)
const PORT_FILE = 'muyu-port.json'

/** 与客户端主进程 paths.ts 的回落规则保持一致 */
function userDataDir() {
  if (process.platform === 'win32') {
    return process.env.APPDATA
      ? path.join(process.env.APPDATA, DATA_DIR_NAME)
      : path.join(os.homedir(), 'AppData', 'Roaming', DATA_DIR_NAME)
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', DATA_DIR_NAME)
  }
  return process.env.XDG_DATA_HOME
    ? path.join(process.env.XDG_DATA_HOME, DATA_DIR_NAME)
    : path.join(os.homedir(), '.local', 'share', DATA_DIR_NAME)
}

/** 读客户端落盘的端口（客户端可能因为端口占用而顺延） */
function portFromFile() {
  const candidates = [path.join(userDataDir(), PORT_FILE), path.join(process.cwd(), '.runtime', PORT_FILE)]
  for (const f of candidates) {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'))
      if (Number.isInteger(j.port)) return j.port
    } catch {}
  }
  return null
}

/** 兜底：在默认端口附近扫一圈 */
async function probePort(start, tries = 20) {
  for (let i = 0; i < tries; i++) {
    const p = start + i
    try {
      const r = await fetch(`http://127.0.0.1:${p}/api/health`, { signal: AbortSignal.timeout(400) })
      if (r.ok) return p
    } catch {}
  }
  return null
}

let resolvedBase = process.env.MUYU_API || `http://127.0.0.1:${portFromFile() ?? DEFAULT_PORT}`
let baseChecked = false

async function ensureBase() {
  if (baseChecked) return resolvedBase
  baseChecked = true
  if (!process.env.MUYU_API) {
    try {
      await fetch(`${resolvedBase}/api/health`, { signal: AbortSignal.timeout(600) })
    } catch {
      const p = await probePort(DEFAULT_PORT)
      if (p) resolvedBase = `http://127.0.0.1:${p}`
    }
  }
  return resolvedBase
}

async function base() {
  return ensureBase()
}

async function api(pathname, init) {
  // 无 body 的请求不能带 content-type: application/json，
  // 否则 Fastify 会以 FST_ERR_CTP_EMPTY_JSON_BODY 直接 400（POST /run、DELETE 都会踩到）。
  const hasBody = init?.body != null
  const headers = { ...(init?.headers || {}) }
  if (hasBody) headers['content-type'] = 'application/json'

  const b = await base()
  const res = await fetch(b + pathname, { ...init, headers })
  const text = await res.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    body = text
  }
  if (!res.ok) {
    throw new Error(typeof body === 'string' ? body : JSON.stringify(body))
  }
  return body
}

const ok = (data) => ({
  content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
})

const server = new McpServer({ name: APP_NAME, version: '1.0.0' })

/** registerTool(name, { description, inputSchema(Zod) }, handler) */
const tool = (name, description, shape, handler) =>
  server.registerTool(name, { description, inputSchema: z.object(shape) }, async (args) => {
    try {
      return ok(await handler(args || {}))
    } catch (e) {
      return {
        content: [{ type: 'text', text: `调用失败：${e instanceof Error ? e.message : String(e)}` }],
        isError: true,
      }
    }
  })

const PLATFORM_ENUM = z.enum(['zhihu', 'baijiahao', 'toutiaohao', 'gongzhonghao', 'csdn', 'cnblogs'])

// ---------------- 平台与账号 ----------------

tool('list_platforms', '列出所有支持的发布平台及其规则（标题长度、正文字数下限、标签数、是否需封面）', {}, () =>
  api('/api/platforms'),
)

tool('list_accounts', '列出已绑定的平台账号及其登录态（online/offline）', {}, () => api('/api/accounts'))

tool(
  'add_account',
  '新增一个平台账号，会弹出登录窗口供扫码绑定',
  {
    platform: PLATFORM_ENUM.describe('平台 key'),
    note: z.string().optional().describe('备注，如「主号」「小号」'),
  },
  ({ platform, note }) => api('/api/accounts', { method: 'POST', body: JSON.stringify({ platform, note }) }),
)

tool(
  'check_account',
  '校验某个平台账号的登录态是否仍然有效',
  { id: z.number().describe('账号 id') },
  ({ id }) => api(`/api/accounts/${id}/check`, { method: 'POST' }),
)

// ---------------- 文章 ----------------

tool(
  'list_articles',
  '列出文章，可按状态过滤',
  { status: z.enum(['draft', 'published', 'archived']).optional() },
  ({ status }) => api(`/api/articles${status ? `?status=${status}` : ''}`),
)

tool(
  'get_article',
  '读取一篇文章的完整内容（含正文）',
  { id: z.number().describe('文章 id') },
  ({ id }) => api(`/api/articles/${id}`),
)

tool(
  'create_article',
  '创建一篇新文章（Markdown 正文）。百家号 / 公众号要求封面，需用 coverPath 指定本地图片绝对路径',
  {
    title: z.string().describe('标题'),
    content: z.string().optional().describe('正文 Markdown'),
    summary: z.string().optional().describe('摘要/导语'),
    tags: z.string().optional().describe('标签，逗号分隔'),
    coverPath: z.string().optional().describe('封面图本地绝对路径（jpg/png/webp/gif，≤10MB）'),
    status: z.enum(['draft', 'published', 'archived']).optional(),
  },
  (args) => api('/api/articles', { method: 'POST', body: JSON.stringify(args) }),
)

tool(
  'update_article',
  '更新已有文章的标题/正文/摘要/标签/封面/状态',
  {
    id: z.number().describe('文章 id'),
    title: z.string().optional(),
    content: z.string().optional(),
    summary: z.string().optional(),
    tags: z.string().optional(),
    coverPath: z.string().nullable().optional().describe('封面图本地绝对路径，传 null 清空'),
    status: z.enum(['draft', 'published', 'archived']).optional(),
  },
  ({ id, ...patch }) => api(`/api/articles/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
)

tool(
  'delete_article',
  '删除一篇文章',
  { id: z.number().describe('文章 id') },
  ({ id }) => api(`/api/articles/${id}`, { method: 'DELETE' }),
)

// ---------------- 分发 ----------------

tool(
  'dispatch_article',
  '把一篇文章分发到指定的一个或多个平台账号；可指定定时时间戳（毫秒），不传则进入队列等待执行',
  {
    articleId: z.number().describe('文章 id'),
    accountIds: z.array(z.number()).describe('目标账号 id 列表'),
    scheduledAt: z.number().optional().describe('定时发布时间戳（毫秒）'),
  },
  (args) => api('/api/distributions', { method: 'POST', body: JSON.stringify(args) }),
)

tool(
  'list_distributions',
  '查看分发任务与账号快照、阶段、开始/结束/截止时间、执行令牌及结果来源。awaiting_manual 是待人工完成而非成功；needs_review 必须核对，不可自动重发。success 的 resultSource 可为 automatic 或 manual_confirmed',
  {
    articleId: z.number().optional(),
    status: z.enum(['pending', 'running', 'awaiting_manual', 'needs_review', 'success', 'failed', 'canceled']).optional(),
  },
  ({ articleId, status }) => {
    const qs = new URLSearchParams()
    if (articleId != null) qs.set('articleId', String(articleId))
    if (status) qs.set('status', status)
    return api(`/api/distributions${qs.toString() ? `?${qs}` : ''}`)
  },
)

tool(
  'run_distribution',
  '立即执行一条分发任务（串行执行，同一时刻只跑一个）',
  { id: z.number().describe('任务 id') },
  ({ id }) => api(`/api/distributions/${id}/run`, { method: 'POST' }),
)

tool(
  'cancel_distribution',
  '取消待执行任务或停止正在运行的本地操作。停止不会撤回平台投稿；返回权威任务行，可能是 canceled 或 needs_review，不得仅据请求成功判为已取消',
  { id: z.number().describe('任务 id') },
  ({ id }) => api(`/api/distributions/${id}/cancel`, { method: 'POST' }),
)

tool(
  'retry_distribution',
  '把 failed/canceled/needs_review 重置为 pending，返回权威任务行。若 needs_review 或可能已投稿，必须先向用户说明重复发布风险并获得明确同意，再传 duplicateRiskAcknowledged:true；严禁自动重试或自行代用户确认',
  {
    id: z.number().int().positive().describe('任务 id'),
    duplicateRiskAcknowledged: z.boolean().optional().describe('仅在用户明确接受重复发布风险后传 true；不得自动填 true'),
  },
  ({ id, duplicateRiskAcknowledged }) => api(`/api/distributions/${id}/retry`, {
    method: 'POST', body: JSON.stringify({ duplicateRiskAcknowledged }),
  }),
)

tool(
  'confirm_manual_distribution',
  '显式记录 awaiting_manual/needs_review 的人工核对结果，不执行发布。必须向用户确认真实结果，confirmed 必须为 true；attemptId 原样使用最新任务行的令牌，不得猜测或修改。success 标记 resultSource=manual_confirmed；链接可省略但不可伪造',
  {
    id: z.number().int().positive().describe('任务 id'),
    attemptId: z.string().min(1).max(100).describe('任务行的原始 attemptId；原样发送，不做 trim'),
    confirmed: z.literal(true).describe('用户已明确核对并确认结果，必须为 true'),
    outcome: z.enum(['success', 'failed', 'canceled']),
    url: z.string().url().max(4096).optional().describe('真实 HTTPS 文章链接；没有则不填，禁止编辑器或占位链接'),
    publishedAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional().describe('真实发布时间戳（毫秒），不得虚构'),
    error: z.string().max(2000).optional().describe('失败或取消的人工核对说明'),
  },
  ({ id, ...confirmation }) => api(`/api/distributions/${id}/confirm-manual`, { method: 'POST', body: JSON.stringify(confirmation) }),
)

tool(
  'reopen_manual_distribution',
  '仅显示 awaiting_manual/needs_review 对应的原人工窗口，不导航、不重新填充。attemptId 必须原样使用任务行令牌；窗口已丢失时会报错，不会重建，不可用 fill/run 自动兜底',
  {
    id: z.number().int().positive().describe('任务 id'),
    attemptId: z.string().min(1).max(100).describe('任务行的原始 attemptId；原样发送，不做 trim'),
  },
  ({ id, attemptId }) => api(`/api/distributions/${id}/reopen-manual`, { method: 'POST', body: JSON.stringify({ attemptId }) }),
)

tool(
  'fill_distribution',
  '只填充、不点发布：准备原人工窗口并进入 awaiting_manual，不代表发布成功；之后只用 reopen_manual_distribution 显示原窗口，用户核对后用 confirm_manual_distribution 显式完成。不得把填充完成当作 success，也不得以此绕过不确定任务的重试风险确认',
  { id: z.number().describe('任务 id') },
  ({ id }) => api(`/api/distributions/${id}/fill`, { method: 'POST' }),
)

tool(
  'wait_for_login',
  '打开某账号的扫码登录窗并等待登录完成（默认 3 分钟）。命中登录特征后立刻把 cookie 刷盘并标记为已登录，避免「扫完码马上校验却判未登录」',
  {
    id: z.number().describe('账号 id'),
    timeoutMs: z.number().optional().describe('等待毫秒数，默认 180000'),
  },
  ({ id, timeoutMs }) =>
    api(`/api/accounts/${id}/wait-login`, { method: 'POST', body: JSON.stringify({ timeoutMs }) }),
)

tool(
  'inspect_account',
  '抓取某账号当前页面的现场（URL / 标题 / 可见文本 / 按钮文案），用于排查「明明登录了却判未登录」或校准 selector',
  {
    id: z.number().describe('账号 id'),
    url: z.string().optional().describe('要打开的页面，默认该平台取 token 页或创作页'),
    waitMs: z.number().optional().describe('打开后的等待毫秒数，默认 3000'),
  },
  ({ id, url, waitMs }) =>
    api(`/api/accounts/${id}/inspect`, { method: 'POST', body: JSON.stringify({ url, waitMs }) }),
)

tool(
  'eval_account',
  '在指定账号已登录的会话里执行一段 JS 并返回结果，用于校准 selector（查标题输入框、正文编辑区、发布按钮的真实 DOM）。返回体需可序列化',
  {
    id: z.number().describe('账号 id'),
    code: z.string().describe('要执行的 JS，用 return 返回结果'),
    url: z.string().optional().describe('先导航到该页面再执行'),
    waitMs: z.number().optional().describe('打开后的等待毫秒数，默认 3000'),
  },
  ({ id, code, url, waitMs }) =>
    api(`/api/accounts/${id}/eval`, { method: 'POST', body: JSON.stringify({ code, url, waitMs }) }),
)

tool(
  'validate_distribution',
  '发布前置体检：检查该任务的文章内容是否满足目标平台规则（如知乎标题至少 5 字、百家号必须有封面）。返回 problems（硬性阻断，非空时不该执行）与 warnings（软性提醒，如公众号摘要未填）。内容不合规时平台只会静默存草稿，发之前先查最省事',
  { id: z.number().describe('任务 id') },
  ({ id }) => api(`/api/distributions/${id}/validate`),
)

tool(
  'probe_distribution',
  '探查发布流程：打开编辑器、填好内容、点「发布」，然后把页面现场（URL/按钮文案/弹窗文本）原样带回来，但**不点最终确认**。用于校准新平台的 selector，或排查「点了发布却只存草稿」',
  {
    id: z.number().describe('任务 id'),
    clicks: z.number().optional().describe('连点几次「发布」按钮（默认 1，最多 3）。知乎实测需要 2 次'),
    waitMs: z.number().optional().describe('每次点击后的等待毫秒数，默认 2500'),
  },
  ({ id, clicks, waitMs }) =>
    api(`/api/distributions/${id}/probe`, {
      method: 'POST',
      body: JSON.stringify({ clicks, waitMs }),
    }),
)

tool('run_due_distributions', '立即扫描并执行所有到期的分发任务（客户端默认每 60 秒自动扫描一次）', {}, () =>
  api('/api/distributions/run-due', { method: 'POST' }),
)

// ---------------- 启动 ----------------

const transport = new StdioServerTransport()
await server.connect(transport)
console.error(`[mcp] ${APP_NAME} MCP bridge ready → ${await base()}`)
