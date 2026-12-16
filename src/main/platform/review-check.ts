/**
 * 发布后公开链接校验与平台审核状态巡检。
 *
 * 解决两类真实线上问题：
 *  1. 平台（如 CSDN）提交后立刻给出一个详情页 URL，但页面同时写着「正在审核中」，
 *     匿名访问该链接返回 404——此前系统把它当成「已发布」并保存了无效链接；
 *  2. 稿件进入审核队列后被平台机审/人工驳回（如 CSDN「审核未通过」、搜狐「未通过」、
 *     头条/百家号「未通过/违规」），此前系统只查「已发布」列表，永远不知道已经失败。
 */
import type { Account } from '../db/schema'
import { publishedContentService, titlesMatchForPlatform } from '../services/published-content-service'
import { logger } from '../utils/logger'
import { canonicalArticleUrl, isArticleUrl } from './article-url'
import {
  classifyPlatformReviewStatus,
  extractCsdnArticleId,
  verifyPublicArticleUrl,
  type PublicUrlVerdict,
  type ReviewStatusClass,
} from './review-url-verify'
import { sessionManager } from './session-manager'
import { safeLoadURL } from './safe-load'
import { SPECS } from './specs'
import type { PlatformKey } from './types'

export { classifyPlatformReviewStatus, extractCsdnArticleId, verifyPublicArticleUrl }
export type { PublicUrlVerdict, ReviewStatusClass }

export interface ReviewCheckTarget {
  key: string
  title: string
  platformArticleId?: string | null
}

export type ReviewCheckVerdict =
  | { key: string; verdict: 'approved'; url: string; publishedAt: number | null; platformStatus: string }
  | { key: string; verdict: 'rejected'; reason: string; platformStatus: string }
  | { key: string; verdict: 'pending'; platformStatus?: string }

interface RawReviewRow {
  externalId: string
  title: string
  url: string | null
  publishedAt: number | null
  platformStatus: string
  reason?: string | null
}

function parseLocalDate(raw: string | null | undefined): number | null {
  const s = (raw ?? '').trim()
  if (!s) return null
  const normalized = /^\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?$/.test(s)
    ? s.replace(' ', 'T') + (s.length === 16 ? ':00' : '') + '+08:00'
    : s
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : null
}

/**
 * 读取 CSDN 创作中心「全部」列表（同时覆盖已发布、审核中、审核未通过三态）。
 * 2026-12-04 实测 DOM：默认就是「全部(N)」Tab，驳回态有 `.article-list-item-tag` 文案「审核未通过」。
 */
async function readCsdnAllReviewRows(account: Account): Promise<RawReviewRow[]> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { BrowserWindow } = require('electron') as typeof import('electron')
  const win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 900,
    webPreferences: {
      partition: sessionManager.partitionOf(account.id),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.webContents.setUserAgent(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  )
  const killTimer = setTimeout(() => {
    if (!win.isDestroyed()) win.destroy()
  }, 35_000)

  try {
    await safeLoadURL(win, 'https://mp.csdn.net/mp_blog/manage/article')
    for (let i = 0; i < 24; i++) {
      const cur = win.webContents.getURL()
      if (/passport|\/login|\/signin/i.test(cur)) {
        throw new Error('CSDN 登录已失效，无法巡检审核状态')
      }
      const ready = await win.webContents.mainFrame.executeJavaScript(
        `!!document.querySelector('.list-item-mp-right, [class*="empty"]') || /全部\\(0\\)/.test(document.body?.innerText || '')`,
      )
      if (ready) break
      await new Promise((r) => setTimeout(r, 500))
    }
    await new Promise((r) => setTimeout(r, 800))

    // 确保处于「全部」Tab，一次同时看到已发布 + 审核中 + 审核未通过
    await win.webContents.mainFrame
      .executeJavaScript(
        `(() => {
          const tab = [...document.querySelectorAll('[role="tab"]')].find(n => (n.textContent || '').trim().startsWith('全部('));
          if (tab && !tab.classList.contains('active')) tab.click();
        })()`,
      )
      .catch(() => undefined)
    await new Promise((r) => setTimeout(r, 1200))

    const rows = (await win.webContents.mainFrame.executeJavaScript(`(() => {
      const nodes = [...document.querySelectorAll('.list-item-mp-right')];
      return nodes.slice(0, 30).map(r => {
        const link = r.querySelector('a[href*="blog.csdn.net/"][href*="/article/details/"]');
        const href = link ? link.href : null;
        const m = href ? /\\/article\\/details\\/(\\d+)/.exec(href) : null;
        const title = (r.querySelector('.article-list-item-txt')?.innerText || '').trim();
        const publishedAt = (r.querySelector('.article-list-item-time')?.innerText || '').trim();
        const tags = [...r.querySelectorAll('.article-list-item-tag, [class*="status"], [class*="audit"], [class*="reason"]')]
          .map(n => (n.innerText || n.textContent || '').trim())
          .filter(Boolean);
        const typeText = (r.querySelector('.article-list-type')?.innerText || '').trim();
        const statusHit =
          tags.find(t => /未通过|不通过|审核|违规|下架|屏蔽|退回|草稿/.test(t)) ||
          (/审核未通过|未通过|审核不通过/.test(typeText) ? '审核未通过' : /审核中|待审核/.test(typeText) ? '审核中' : '');
        const reasonEl = r.querySelector('[class*="reason"], [class*="reject"], [class*="fail-tip"], [title*="未通过"], [title*="原因"]');
        const reason = reasonEl ? ((reasonEl.getAttribute('title') || reasonEl.innerText || '').trim() || null) : null;
        return {
          externalId: m ? m[1] : '',
          title,
          url: href,
          publishedAt,
          platformStatus: statusHit || '已发布',
          reason,
        };
      }).filter(x => x.title);
    })()`)) as Array<{
      externalId: string
      title: string
      url: string | null
      publishedAt: string
      platformStatus: string
      reason: string | null
    }>

    return rows.map((r) => ({
      externalId: r.externalId,
      title: r.title,
      url: r.url ? (canonicalArticleUrl('csdn', r.url) ?? r.url) : null,
      publishedAt: parseLocalDate(r.publishedAt),
      platformStatus: r.platformStatus,
      reason: r.reason,
    }))
  } finally {
    clearTimeout(killTimer)
    if (!win.isDestroyed()) win.destroy()
  }
}

/**
 * 读取搜狐号内容管理「全部」列表（含已发布、审核中、未通过）。
 * 必须先打开 https://mp.sohu.com/home 再跳转，直接加载内容列表页会触发 ERR_FAILED。
 */
async function readSohuAllReviewRows(account: Account): Promise<RawReviewRow[]> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { BrowserWindow } = require('electron') as typeof import('electron')
  const win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 900,
    webPreferences: {
      partition: sessionManager.partitionOf(account.id),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.webContents.setUserAgent(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  )
  const killTimer = setTimeout(() => {
    if (!win.isDestroyed()) win.destroy()
  }, 40_000)

  try {
    await safeLoadURL(win, 'https://mp.sohu.com/home')
    for (let i = 0; i < 12; i++) {
      const cur = win.webContents.getURL()
      if (/\/login|\/signin/i.test(cur)) throw new Error('搜狐号登录已失效，无法巡检审核状态')
      if (cur.includes('mp.sohu.com')) break
      await new Promise((r) => setTimeout(r, 400))
    }
    await win.webContents.mainFrame.executeJavaScript(
      `location.assign('https://mp.sohu.com/mpfe/v4/contentManagement/first/page?newsType=1')`,
    )
    for (let i = 0; i < 24; i++) {
      const ready = await win.webContents.mainFrame
        .executeJavaScript(
          `location.pathname === '/mpfe/v4/contentManagement/first/page' && (!!document.querySelector('.article-content-info') || !!document.querySelector('.status-control'))`,
        )
        .catch(() => false)
      if (ready) break
      await new Promise((r) => setTimeout(r, 500))
    }
    await new Promise((r) => setTimeout(r, 1500))

    // 切回「全部」Tab，覆盖已发布 + 审核中 + 未通过
    await win.webContents.mainFrame
      .executeJavaScript(
        `(() => {
          const allTab = [...document.querySelectorAll('.status-control')].find(el => (el.textContent || '').includes('全部'));
          if (allTab && !allTab.classList.contains('status-active')) allTab.click();
        })()`,
      )
      .catch(() => undefined)
    await new Promise((r) => setTimeout(r, 1500))

    const rows = (await win.webContents.mainFrame.executeJavaScript(`(() => {
      return [...document.querySelectorAll('.article-content-info')].slice(0, 30).map(row => {
        const a = row.querySelector('h3 a') || row.querySelector('a[href*="/a/"]');
        const title = (row.querySelector('h3 a, h3')?.innerText || '').trim();
        const href = a && a.href ? a.href : null;
        const m = href ? /\\/a\\/(\\d+(?:_\\d+)?)/.exec(href) : null;
        const status = (row.querySelector('.status-view-icon')?.innerText || '').trim();
        const reasonEl = row.querySelector('[class*="reason"], [class*="fail"], [class*="reject"], .status-tip');
        const reason = reasonEl ? ((reasonEl.innerText || '').trim() || null) : null;
        const timeEl = row.querySelector('.publish-time, [class*="time"]');
        return {
          externalId: m ? m[1] : '',
          title,
          url: href,
          publishedAt: (timeEl?.innerText || '').trim(),
          platformStatus: status || '未知',
          reason,
        };
      }).filter(x => x.title);
    })()`)) as Array<{
      externalId: string
      title: string
      url: string | null
      publishedAt: string
      platformStatus: string
      reason: string | null
    }>

    return rows.map((r) => ({
      externalId: r.externalId,
      title: r.title,
      url: r.url && isArticleUrl('sohu', r.url) ? r.url : null,
      publishedAt: parseLocalDate(r.publishedAt),
      platformStatus: r.platformStatus,
      reason: r.reason,
    }))
  } finally {
    clearTimeout(killTimer)
    if (!win.isDestroyed()) win.destroy()
  }
}

/**
 * 批量巡检单个账号名下处于「审核中」的任务。
 *
 * 返回每个目标的明确结论：
 *  - `approved`：平台已展示为通过，且公开链接通过真实可达性校验（不为 404 / 审核中）
 *  - `rejected`：平台明确标记审核未通过 / 违规 / 下架，附带可读失败原因
 *  - `pending`：仍在审核中或尚未同步到列表，继续等待下一轮巡检
 */
export async function checkAccountReviewItems(
  account: Account,
  targets: ReviewCheckTarget[],
): Promise<ReviewCheckVerdict[]> {
  if (targets.length === 0) return []
  const platformKey = account.platform as PlatformKey
  const platformName = SPECS[platformKey]?.name ?? account.platform

  let rows: RawReviewRow[] = []
  if (platformKey === 'csdn') {
    rows = await readCsdnAllReviewRows(account)
  } else if (platformKey === 'sohu') {
    rows = await readSohuAllReviewRows(account)
  } else {
    const synced = await publishedContentService.sync(account.id, false)
    rows = synced.items.map((item) => ({
      externalId: item.externalId,
      title: item.title,
      url: item.url,
      publishedAt: item.publishedAt,
      platformStatus: item.platformStatus,
      reason: null,
    }))
  }

  const verdicts: ReviewCheckVerdict[] = []
  for (const target of targets) {
    const rawMatches = rows.filter((r) => {
      if (target.platformArticleId && r.externalId && r.externalId === target.platformArticleId) return true
      return titlesMatchForPlatform(r.title, target.title, platformKey)
    })

    // 头条号发长文后会自动衍生一条同标题微头条（status='由文章生成'、url=weitoutiao.zjurl.cn），
    // 且时间戳更新排在最前；必须跳过这类衍生微头条，否则会把真正「已发布」的主文章遮住导致一直卡审核中。
    const isDerivative = (r: RawReviewRow): boolean =>
      platformKey === 'toutiaohao' &&
      (r.platformStatus.includes('由文章生成') || Boolean(r.url && /weitoutiao\.zjurl\.cn/i.test(r.url)))

    const candidates = rawMatches.filter((r) => !isDerivative(r))
    const pool = candidates.length > 0 ? candidates : rawMatches

    // 优先命中带 exact platformArticleId 的行，其次优先「已通过且具备合法公开链接」的行，最后取最新行
    const match =
      (target.platformArticleId ? pool.find((r) => r.externalId === target.platformArticleId) : undefined) ??
      pool.find((r) => {
        const cls = classifyPlatformReviewStatus(r.platformStatus)
        const cand = r.url ? (canonicalArticleUrl(platformKey, r.url) ?? r.url) : null
        return cls === 'approved' && Boolean(cand && isArticleUrl(platformKey, cand))
      }) ??
      pool[0]

    if (!match) {
      verdicts.push({ key: target.key, verdict: 'pending' })
      continue
    }

    const statusClass = classifyPlatformReviewStatus(match.platformStatus)
    if (statusClass === 'rejected') {
      const detail = match.reason && !match.reason.includes(match.platformStatus)
        ? `${match.platformStatus}（${match.reason}）`
        : match.reason || match.platformStatus
      const reason = `[${platformName}] 平台审核未通过：${detail}`
      logger.warn('review', `检测到审核未通过 account=${account.id} (${platformKey}) title=${target.title} reason=${reason}`)
      verdicts.push({
        key: target.key,
        verdict: 'rejected',
        reason,
        platformStatus: match.platformStatus,
      })
      continue
    }

    if (statusClass === 'pending') {
      verdicts.push({ key: target.key, verdict: 'pending', platformStatus: match.platformStatus })
      continue
    }

    const candidate = match.url ? (canonicalArticleUrl(platformKey, match.url) ?? match.url) : null
    if (!candidate || !isArticleUrl(platformKey, candidate)) {
      verdicts.push({ key: target.key, verdict: 'pending', platformStatus: match.platformStatus })
      continue
    }

    // 二次校验公开链接是否真的对外可访问，防止 404/延迟生效链接被回填
    const reachability = await verifyPublicArticleUrl(platformKey, candidate)
    if (reachability === 'not_live') {
      logger.info(
        'review',
        `列表显示「${match.platformStatus}」但公开页暂不可访问（404/失效），继续等待 account=${account.id} url=${candidate}`,
      )
      verdicts.push({ key: target.key, verdict: 'pending', platformStatus: match.platformStatus })
      continue
    }

    verdicts.push({
      key: target.key,
      verdict: 'approved',
      url: candidate,
      publishedAt: match.publishedAt,
      platformStatus: match.platformStatus,
    })
  }

  return verdicts
}
