import fs from 'node:fs'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import type { ArticlePayload } from './types'

const JUEJIN_CATEGORIES = [
  { name: '人工智能', keywords: /ai|llm|gpt|geo|大模型|人工智能|机器学习|深度学习|agent|智能体|deepseek|rag|向量|prompt|豆包|千问|文心|元宝/i },
  { name: '前端', keywords: /前端|react|vue|angular|next\.?js|typescript|javascript|css|html|vite|webpack|浏览器|小程序|electron/i },
  { name: '后端', keywords: /后端|node\.?js|java|golang|go语言|python|rust|spring|postgres|mysql|redis|docker|k8s|微服务|数据库|nginx|linux|运维|服务器|api/i },
  { name: 'Android', keywords: /android|安卓|kotlin|jetpack|flutter/i },
  { name: 'iOS', keywords: /\bios\b|swift|swiftui|xcode|objective-c/i },
  { name: '开发工具', keywords: /工具|效率|git|vscode|cursor|cli|mcp|插件|自动化|脚本|工作流|软件选型|saas/i },
  { name: '代码人生', keywords: /职场|团队|创业|架构师|管理|面试|成长|经验|复盘|一人公司/i },
  { name: '阅读', keywords: /读书|书评|行业洞察|营销|增长|品牌|商业|选型指南|对比/i },
] as const

const COVER_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/** 从标题、标签与正文前段推断最匹配的稀土掘金分类。 */
export function pickJuejinCategory(title: string, tags?: string[], content?: string): string {
  const haystack = `${title} ${(tags ?? []).join(' ')} ${(content ?? '').slice(0, 600)}`
  for (const cat of JUEJIN_CATEGORIES) {
    if (cat.keywords.test(haystack)) return cat.name
  }
  return '开发工具'
}

/**
 * 清洗 Markdown 并生成满足稀土掘金必填要求（50~100 字）的文章摘要。
 *
 * 掘金发布面板要求「编辑摘要」最少 50 字、最多 100 字，不足 50 字点「确定并发布」会被表单拦下。
 */
export function buildJuejinSummary(summary?: string | null, title?: string, markdown?: string): string {
  const stripMd = (raw: string): string =>
    raw
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/[*_~`>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim()

  const cleanSummary = stripMd(summary ?? '')
  if (cleanSummary.length >= 50) return cleanSummary.slice(0, 100)

  const cleanBody = stripMd(markdown ?? '')
  const cleanTitle = stripMd(title ?? '')
  const combined = [cleanSummary, cleanBody].filter(Boolean).join(' ').trim() || cleanTitle
  if (combined.length >= 50) return combined.slice(0, 96)

  const withTitle = [cleanTitle, combined].filter(Boolean).join('：').trim()
  if (withTitle.length >= 50) return withTitle.slice(0, 96)

  // 极端短文兜底：补足提示语以满足 50 字门槛（不超过 100 字）
  const pad = '本文围绕核心应用场景、关键选型维度与落地实践要点展开说明，帮助读者快速建立清晰判断框架。'
  return `${withTitle}${withTitle ? '。' : ''}${pad}`.slice(0, 96)
}

/** 等待稀土掘金 ByteMD / CodeMirror 编辑器完成挂载并稳定。 */
export async function waitJuejinEditor(win: BrowserWindow, timeoutMs: number): Promise<void> {
  const timeout = Math.max(1, timeoutMs)
  const message = `[稀土掘金] 编辑器加载超时（${timeout}ms），未填写或发布文章`
  const deadline = Date.now() + timeout
  let stableSince = 0

  while (Date.now() < deadline) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const ready = await Promise.race([
        win.webContents.executeJavaScript(
          `(function(){
            if (location.hostname !== 'juejin.cn' || !location.pathname.startsWith('/editor/drafts')) return false;
            if (document.readyState !== 'complete') return false;
            const title = document.querySelector('input.title-input, input[placeholder*="输入文章标题"], input[placeholder*="标题"]');
            const cm = document.querySelector('.bytemd-editor .CodeMirror');
            const cm6 = document.querySelector('.bytemd-editor .cm-content');
            const ta = document.querySelector('.bytemd-editor textarea');
            return Boolean(title && ((cm && cm.CodeMirror) || cm6 || ta));
          })()`,
          true,
        ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(message)), Math.min(1000, Math.max(100, deadline - Date.now())))
        }),
      ])
      if (ready === true) {
        if (!stableSince) stableSince = Date.now()
        else if (Date.now() - stableSince >= 400) return
      } else {
        stableSince = 0
      }
    } catch {
      stableSince = 0
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(150, deadline - Date.now()))))
  }
  throw new Error(message)
}

/**
 * 写入稀土掘金 ByteMD 正文（Markdown 原文）。
 *
 * 优先走 CodeMirror 5 实例的 `setValue()`（会同步触发 ByteMD 内部 change 事件与自动存草稿），
 * 若未来改版为 CodeMirror 6 或普通 textarea 则自动回退到 DOM/输入事件写入。
 */
export async function fillJuejinBody(win: BrowserWindow, markdown: string, timeoutMs: number): Promise<number> {
  const timeout = Math.max(1, timeoutMs)
  const timeoutMessage = `[稀土掘金] 正文写入超时（ByteMD，${timeout}ms），已中止发布`
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      win.webContents.executeJavaScript(
        `(function(){
          if (location.hostname !== 'juejin.cn' || !location.pathname.startsWith('/editor/drafts')) {
            throw new Error('[稀土掘金] 当前不是文章编辑页');
          }
          const md = ${JSON.stringify(markdown)};
          const cmEl = document.querySelector('.bytemd-editor .CodeMirror') || document.querySelector('.CodeMirror');
          if (cmEl && cmEl.CodeMirror && typeof cmEl.CodeMirror.setValue === 'function') {
            const cm = cmEl.CodeMirror;
            cm.setValue(md);
            if (typeof cm.refresh === 'function') cm.refresh();
            const val = String(cm.getValue() || '').trim();
            return val.length;
          }
          const ta = document.querySelector('.bytemd-editor textarea');
          if (ta) {
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
            ta.focus();
            if (setter) setter.call(ta, md);
            else ta.value = md;
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            ta.dispatchEvent(new Event('change', { bubbles: true }));
            return String(ta.value || '').trim().length;
          }
          const cm6 = document.querySelector('.bytemd-editor .cm-content');
          if (cm6) {
            cm6.focus();
            document.execCommand('selectAll', false);
            document.execCommand('insertText', false, md);
            return String((cm6.textContent || '').trim()).length;
          }
          throw new Error('[稀土掘金] 未找到 ByteMD Markdown 编辑器实例');
        })()`,
        true,
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), timeout)
      }),
    ])
    if (typeof result !== 'number' || !Number.isSafeInteger(result) || result <= 0) {
      throw new Error('[稀土掘金] 正文回读为空，已中止发布')
    }
    return result
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * 等待稀土掘金完成首次草稿自动保存（`/editor/drafts/new` → `/editor/drafts/<id>` 或出现「保存成功」），
 * 并将视口滚回顶部，避免首次建草稿跳转把刚刚点开的发布设置面板直接冲掉。
 */
export async function waitJuejinDraftSaved(
  win: BrowserWindow,
  log: (msg: string) => void,
  timeoutMs = 8000,
): Promise<void> {
  const deadline = Date.now() + Math.max(1000, timeoutMs)
  let draftReadySince = 0

  while (Date.now() < deadline) {
    try {
      const state = (await win.webContents.executeJavaScript(
        `(function(){
          const p = location.pathname || '';
          const hasDraftId = /^\\/editor\\/drafts\\/\\d+/.test(p);
          const header = document.querySelector('header, .editor-header');
          const headerText = ((header && header.textContent) || '').replace(/\\s+/g, ' ');
          const saved = /保存成功|已保存/.test(headerText);
          const saving = /保存中/.test(headerText);
          return { url: location.href, hasDraftId, saved, saving };
        })()`,
        true,
      )) as { url: string; hasDraftId: boolean; saved: boolean; saving: boolean }

      if (state.hasDraftId && !state.saving) {
        if (state.saved) {
          log(`掘金草稿已保存就绪 ${state.url}`)
          break
        }
        if (!draftReadySince) draftReadySince = Date.now()
        else if (Date.now() - draftReadySince >= 1200) {
          log(`掘金草稿已生成 ${state.url}`)
          break
        }
      } else {
        draftReadySince = 0
      }
    } catch {
      /* 路由切换瞬间可能中断执行，继续轮询 */
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }

  // 滚回顶部并稍作停顿，确保顶部「发布」按钮完整位于地址栏下方且不再被自动保存重绘吞掉
  await win.webContents
    .executeJavaScript(`try { window.scrollTo(0, 0); document.documentElement.scrollTop = 0; } catch {}`, true)
    .catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 500))
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** 在页面端复用的公共查找片段：定位掘金发布面板与可见性判断（同步执行，<10ms，绝不触发 5000ms 单次调用超时）。 */
const PANEL_HELPERS_JS = `
  const visible = el => {
    if (!el) return false;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
  };
  const setNativeValue = (el, val, shouldBlur = true) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    el.focus();
    if (setter) setter.call(el, val);
    else el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (shouldBlur) el.dispatchEvent(new Event('blur', { bubbles: true }));
  };
  const findPanel = () => {
    const direct = [...document.querySelectorAll('.publish-popup .panel, .panel, .publish-panel, [class*="publish-panel"]')].find(visible);
    if (direct) return direct;
    const confirmBtn = [...document.querySelectorAll('button, [role="button"], .ui-btn')].find(
      el => visible(el) && /确定并发布/.test((el.textContent || '').replace(/\\s+/g, ''))
    );
    if (!confirmBtn) return null;
    return confirmBtn.closest('.panel, [class*="panel"], [class*="popup"], [class*="popover"], [class*="drawer"], [class*="modal"]')
      || confirmBtn.parentElement?.parentElement
      || null;
  };
  const findTagRow = panel => {
    const formItems = [...panel.querySelectorAll('.form-item, [class*="form-item"]')];
    return formItems.find(row => /添加标签/.test(row.textContent || ''))
      || panel.querySelector('.tag-input')
      || panel;
  };
  const countSelectedTags = tagRow => {
    const chips = tagRow.querySelectorAll(
      '.byte-select__tag, .byte-select-tag, .byte-select-view-tag, .byte-tag, .selected-tag, .tag-chip, .tag-item'
    );
    return [...chips].filter(el => visible(el) && !el.querySelector('input')).length;
  };
  const excludedBtnTexts = new Set(['草稿箱', '发布', '取消', '确定并发布', '关闭']);
  const findTagOptions = () => {
    const structured = [
      ...document.querySelectorAll(
        '.byte-select-dropdown .byte-select-option, .byte-select__dropdown .byte-select__option, .byte-select-option, .byte-select__option, [role="option"], .byte-select-dropdown li, .byte-select-dropdown button, [class*="select-dropdown"] li, [class*="select-dropdown"] button'
      ),
    ].filter(el => visible(el) && (el.textContent || '').trim().length > 0);
    if (structured.length > 0) return structured;
    return [...document.querySelectorAll('body button')].filter(el => {
      if (!visible(el)) return false;
      if (el.closest('.category-list, header, .editor-header, .bytemd-toolbar, .footer')) return false;
      const t = (el.textContent || '').trim();
      if (!t || t.length > 24 || excludedBtnTexts.has(t)) return false;
      return true;
    });
  };
`

/**
 * 填充稀土掘金点「发布」后展开的发布设置面板（.panel）：
 *  1. 分类（必选）
 *  2. 标签（必选，1~3 个）
 *  3. 封面（可选，若任务带封面则注入面板内的上传框）
 *  4. 摘要（必填，50~100 字）
 *
 * ⚠️ DispatchRuntime 对单次 `executeJavaScript` 有 5000ms 硬超时保护，
 *    因此每一步 DOM 操作拆成瞬时同步调用，所有等待都在主进程 `sleep()` 完成。
 */
export async function fillJuejinPublishPanel(
  win: BrowserWindow,
  payload: ArticlePayload,
  log: (msg: string) => void,
): Promise<void> {
  const preferredCategory = pickJuejinCategory(payload.title, payload.tags, payload.content)
  const candidateTags = [
    ...(payload.tags ?? []).map((t) => t.trim()).filter(Boolean),
    preferredCategory,
    '人工智能',
    '前端',
    '后端',
  ].filter((v, idx, arr) => arr.indexOf(v) === idx).slice(0, 4)
  const summaryText = buildJuejinSummary(payload.summary, payload.title, payload.content)

  let coverData: { base64: string; name: string; mime: string } | null = null
  if (payload.coverPath) {
    try {
      const ext = path.extname(payload.coverPath).toLowerCase()
      const mime = COVER_MIME[ext]
      const stat = fs.statSync(payload.coverPath)
      if (mime && stat.isFile() && stat.size > 0 && stat.size <= 10 * 1024 * 1024) {
        coverData = {
          base64: fs.readFileSync(payload.coverPath).toString('base64'),
          name: path.basename(payload.coverPath),
          mime,
        }
      }
    } catch {
      /* 封面读取失败不影响其余必填项 */
    }
  }

  // 0. 等待发布设置面板出现
  let panelReady = false
  for (let i = 0; i < 15; i++) {
    panelReady = Boolean(
      await win.webContents.executeJavaScript(`(function(){${PANEL_HELPERS_JS} return Boolean(findPanel()); })()`, true),
    )
    if (panelReady) break
    await sleep(200)
  }
  if (!panelReady) {
    log('掘金发布面板未自动填充：未检测到掘金发布设置面板')
    return
  }

  // 1. 分类（必选）
  const category = (await win.webContents.executeJavaScript(
    `(function(){
      ${PANEL_HELPERS_JS}
      const panel = findPanel();
      if (!panel) return '';
      const catItems = [...panel.querySelectorAll('.category-list .item, [class*="category"] .item')].filter(visible);
      const activeCat = catItems.find(el => el.classList.contains('active'));
      if (activeCat) return (activeCat.textContent || '').trim();
      if (catItems.length === 0) return '';
      const preferred = ${JSON.stringify(preferredCategory)};
      const pick = catItems.find(el => (el.textContent || '').trim() === preferred)
        || catItems.find(el => (el.textContent || '').includes(preferred))
        || catItems[0];
      pick.click();
      return (pick.textContent || '').trim();
    })()`,
    true,
  )) as string
  await sleep(250)

  // 2. 添加标签（必选，1~3 个）
  const pickedTags: string[] = []
  let selectedTagCount = (await win.webContents.executeJavaScript(
    `(function(){ ${PANEL_HELPERS_JS} const p = findPanel(); return p ? countSelectedTags(findTagRow(p)) : 0; })()`,
    true,
  )) as number
  let tagDebug = ''

  if (selectedTagCount === 0) {
    // 2a. 先按关键词检索并点击匹配项（目标至少 1 个，最多 2 个）
    for (const kw of candidateTags) {
      if (selectedTagCount >= 2) break
      await win.webContents.executeJavaScript(
        `(function(){
          ${PANEL_HELPERS_JS}
          const panel = findPanel();
          if (!panel) return false;
          const tagRow = findTagRow(panel);
          const tagBox = tagRow.querySelector('.byte-select, .byte-select-wrap, .tag-input') || tagRow;
          const tagInput = tagRow.querySelector('input.byte-select__input, input[placeholder*="标签"], input');
          if (tagBox) tagBox.click();
          if (tagInput) {
            tagInput.click();
            setNativeValue(tagInput, ${JSON.stringify(kw)}, false);
          }
          return true;
        })()`,
        true,
      )
      await sleep(550)

      const picked = (await win.webContents.executeJavaScript(
        `(function(){
          ${PANEL_HELPERS_JS}
          const panel = findPanel();
          if (!panel) return { label: '', count: 0, opts: 0 };
          const tagRow = findTagRow(panel);
          const kw = ${JSON.stringify(kw)}.toLowerCase();
          const options = findTagOptions();
          const hit = options.find(o => (o.textContent || '').trim().toLowerCase() === kw)
            || options.find(o => (o.textContent || '').toLowerCase().includes(kw))
            || options[0];
          if (!hit) return { label: '', count: countSelectedTags(tagRow), opts: options.length };
          const label = (hit.textContent || '').trim();
          hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
          hit.click();
          return { label, count: countSelectedTags(tagRow), opts: options.length };
        })()`,
        true,
      )) as { label: string; count: number; opts: number }

      await sleep(250)
      selectedTagCount = (await win.webContents.executeJavaScript(
        `(function(){ ${PANEL_HELPERS_JS} const p = findPanel(); return p ? countSelectedTags(findTagRow(p)) : 0; })()`,
        true,
      )) as number
      if (picked.label && !pickedTags.includes(picked.label)) pickedTags.push(picked.label)
      if (selectedTagCount >= 1) break
    }

    // 2b. 兜底：若搜索后仍为 0，清空输入展开默认推荐标签列表直接选第一项
    if (selectedTagCount === 0) {
      await win.webContents.executeJavaScript(
        `(function(){
          ${PANEL_HELPERS_JS}
          const panel = findPanel();
          if (!panel) return false;
          const tagRow = findTagRow(panel);
          const tagBox = tagRow.querySelector('.byte-select, .byte-select-wrap, .tag-input') || tagRow;
          const tagInput = tagRow.querySelector('input.byte-select__input, input[placeholder*="标签"], input');
          if (tagInput) {
            setNativeValue(tagInput, '', false);
            tagInput.click();
          }
          if (tagBox) tagBox.click();
          return true;
        })()`,
        true,
      )
      await sleep(500)

      const fallback = (await win.webContents.executeJavaScript(
        `(function(){
          ${PANEL_HELPERS_JS}
          const options = findTagOptions();
          if (options.length === 0) return { label: '', sample: 'empty' };
          const first = options[0];
          const label = (first.textContent || '').trim();
          first.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
          first.click();
          return { label, sample: options.slice(0, 5).map(o => (o.textContent || '').trim()).join('|') };
        })()`,
        true,
      )) as { label: string; sample: string }

      await sleep(250)
      selectedTagCount = (await win.webContents.executeJavaScript(
        `(function(){ ${PANEL_HELPERS_JS} const p = findPanel(); return p ? countSelectedTags(findTagRow(p)) : 0; })()`,
        true,
      )) as number
      if (fallback.label && !pickedTags.includes(fallback.label)) pickedTags.push(fallback.label)
      if (selectedTagCount === 0) tagDebug = `tag-fallback=${fallback.sample}`
    }

    // 收起标签下拉浮层，避免遮挡摘要与确认按钮
    await win.webContents.executeJavaScript(
      `(function(){
        ${PANEL_HELPERS_JS}
        const panel = findPanel();
        const title = panel && panel.querySelector('.title, [class*="title"]');
        if (title) title.click();
      })()`,
      true,
    )
    await sleep(200)
  }

  // 3. 封面（可选）
  let coverInjected = false
  if (coverData) {
    coverInjected = Boolean(
      await win.webContents.executeJavaScript(
        `(function(){
          ${PANEL_HELPERS_JS}
          const panel = findPanel();
          if (!panel) return false;
          const fileInput = panel.querySelector('input[type="file"][accept*="image"], input[type="file"]');
          if (!fileInput) return false;
          try {
            const cover = ${JSON.stringify(coverData)};
            const bin = atob(cover.base64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            const dt = new DataTransfer();
            dt.items.add(new File([bytes], cover.name, { type: cover.mime }));
            fileInput.files = dt.files;
            fileInput.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
          } catch {
            return false;
          }
        })()`,
        true,
      ),
    )
    if (coverInjected) await sleep(1200)
  }

  // 4. 编辑摘要（必填 50~100 字）
  const summaryLen = (await win.webContents.executeJavaScript(
    `(function(){
      ${PANEL_HELPERS_JS}
      const panel = findPanel();
      if (!panel) return 0;
      const summaryEl = panel.querySelector('.summary-textarea textarea, textarea[placeholder*="摘要"], textarea');
      if (!summaryEl) return 0;
      const cur = String(summaryEl.value || '').trim();
      if (cur.length < 50) {
        setNativeValue(summaryEl, ${JSON.stringify(summaryText)}, true);
      }
      return String(summaryEl.value || '').trim().length;
    })()`,
    true,
  )) as number
  await sleep(200)

  log(
    `掘金发布面板已填充：分类=${category || '默认'}，标签=${pickedTags.join('/') || '无'}(已选${selectedTagCount}个)，摘要=${summaryLen}字${coverInjected ? '，封面已注入' : ''}${tagDebug ? ` [${tagDebug}]` : ''}`,
  )
}
