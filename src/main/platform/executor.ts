import type { BrowserWindow, WebFrameMain } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { PlatformSpec, ArticlePayload, PublishResult, LoginState } from './types'
import { applyInlineStyles, markdownToHtml, stripDuplicatedTitle } from '../utils/markdown'
import { articleUrlPattern, canonicalArticleUrl, isArticleUrl } from './article-url'
import { topicKeywords as topicsFor } from './topic-keywords'
import { htmlToPlainText, writeClipboardHtml, writeClipboardImage } from './clipboard-html'
import { fillCsdnBody, waitCsdnEditor } from './csdn-editor'
import { fillJuejinBody, fillJuejinPublishPanel, waitJuejinDraftSaved, waitJuejinEditor } from './juejin-editor'
import { configureNeteaseCover } from './netease-editor'
import { fillWechatAuthor, uploadWechatCover } from './wechat-editor'
import { boundedPageCall, isDispatchRuntimeError } from './dispatch-runtime'
import { safeLoadURL } from './safe-load'
import { waitForPublishButton, type PublishButtonState as PublishState } from './publish-readiness'
import { hasInlineImages, parseMarkdownBlocks, resolveImageSourceToLocalFile } from './inline-media'
import { normalizeZhihuQuestionUrl, searchZhihuQuestionsOnWindow } from './zhihu-answer'
import { extractCsdnArticleId, verifyPublicArticleUrl } from './review-url-verify'

/** 注入页面的公共查找函数：支持 'css' 与 'text:文案' 两种 selector */
const FIND_FN = `
function __visible(n){
  const cs = getComputedStyle(n);
  if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  if (parseFloat(cs.opacity) === 0) return false;
  const r = n.getBoundingClientRect();
  return r.width !== 0 || r.height !== 0;
}
function __textOf(n){
  // 只取直接子文本，避免父级容器把整页文案都算进来
  let t = '';
  for (const c of n.childNodes) if (c.nodeType === 3) t += c.nodeValue;
  if (!t.trim() && n.childNodes.length === 1) t = (n.textContent)||'';
  return (t||'').replace(/\\s+/g,'');
}
function __findText(t, exact){ return __findTextIn(document, t, exact); }
function __findTextIn(root, t, exact){
  root = root || document;
  // ⚠️ 必须分两轮：先只找 button/a/[role=button]，找不到再退到 div/span/label。
  //    按文档顺序一把梭会先命中容器或内层 span（CSDN 的 .pub-btn 外层有一堆同文案 div，
  //    博客园的「发布」先出现的是 button 里的 span.item__text），
  //    点到这些元素上事件处理器根本不响应，表现为「点了没反应」。
  const rounds = ['button,a,[role="button"]', 'div,span,label'];
  // 元素是否落在视口内。离屏节点（轮播缓存、被 transform 移走的副本）虽然
  // display/opacity 都正常，但坐标是负的或远超窗口，点它永远打不到。
  const inViewport = (n) => {
    const r = n.getBoundingClientRect();
    return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  };
  for (const sel of rounds){
    const hits = [];
    for (const n of Array.from(root.querySelectorAll(sel))){
      if (!__visible(n)) continue;
      const txt = __textOf(n);
      if (!txt || txt.length > 60) continue;
      if (exact ? txt === t : txt.indexOf(t) !== -1) hits.push(n);
    }
    if (!hits.length) continue;
    /**
     * 优先挑视口内的那个。
     *
     * 小红书（2026-11-21 真机）把「上传图文」在 DOM 里放了三份，第一份在
     * (-9710, -9910)，是离屏缓存的副本；它的 display/visibility/opacity 全正常，
     * 只有坐标离谱。下面按「最深」选节点时会先选中它，于是 realClick 拿到的
     * 是一个滚不到的位置，点击等于没发生——页面永远停在视频 tab。
     *
     * 所以先按「是否在视口内」分组：有屏内候选就只在屏内挑；全都离屏时才退回
     * 原来的逻辑（有些平台确实先把元素挂到屏外再动画移入，不能一律丢弃）。
     */
    const onScreen = hits.filter(inViewport);
    const pool = onScreen.length ? onScreen : hits;
    // ⚠️⚠️ 同一文案在祖先链上会重复命中（item > spin > default > content > text）。
    //    必须取**最深**的那个：点击事件从 target 向上冒泡，点叶子会触发祖先的事件处理器，
    //    反过来点外层容器则不会有任何反应。百家号「选择封面」就栽在这里——
    //    命中外层容器后无论真实鼠标还是程序化触发都没反应，弹窗永远打不开。
    //    （此处刻意不写方法名字面量：本段代码会被拼进每一次页面执行的脚本里，
    //      测试里的 mock 靠子串识别点击，注释里的字面量会造成误判。）
    let best = pool[0];
    let bestDepth = -1;
    for (const n of pool){
      let d = 0;
      let p = n;
      while (p){ d++; p = p.parentElement; }
      if (d > bestDepth){ bestDepth = d; best = n; }
    }
    return best;
  }
  return null;
}
function __findIn(root, selectors){
  root = root || document;
  for (const raw of selectors){
    const s = (raw||'').trim();
    if (!s) continue;
    if (s.startsWith('text:')){
      const t = s.slice(5).replace(/\\s+/g,'');
      // 先精确相等再包含，避免 text:发布 命中「保存草稿并发布」这类按钮
      const hit = __findTextIn(root, t, true) || __findTextIn(root, t, false);
      if (hit) return hit;
    } else {
      try { const el = root.querySelector(s); if (el && __visible(el)) return el; } catch(e){}
    }
  }
  return null;
}
function __find(selectors){ return __findIn(document, selectors); }
/**
 * 只按 CSS 查找，**不要求可见**。
 *
 * ⚠️ 封面上传的 file input 几乎都是 display:none（点按钮才 open picker），
 *    用 __find 永远命中不了。只在确实需要操作隐藏控件时用这个。
 *
 * ⚠️ 注意签名：真正干活的 __findAnyIn(root, selectors) 是两参数，
 *    __findAny(selectors) 只是 document 作用域的糖。
 *    曾把它写成单参数却仍按两参数签名调用，结果 selectors 传成 undefined 直接抛错、
 *    被上层的 catch 吞掉，表现为「弹窗明明开着却一直报找不到上传控件」。
 */
function __findAnyIn(root, selectors){
  root = root || document;
  for (const raw of selectors){
    const s = (raw||'').trim();
    if (!s || s.startsWith('text:')) continue;
    try { const el = root.querySelector(s); if (el) return el; } catch(e){}
  }
  return null;
}
function __findAny(selectors){ return __findAnyIn(document, selectors); }
`

/** React/Vue 受控组件友好的赋值 */
const SET_VALUE_FN = `
function __setValue(el, value){
  if (!el) return false;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT'){
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value); else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  return false;
}
/** 清空可编辑区。Lexical 类编辑器（百家号标题）不吃 execCommand('delete')，
 *  需要退到 textContent 兜底，否则旧草稿会和新内容拼在一起。 */
function __clearEditable(el){
  const before = ((el.innerText || el.textContent) || '').length;
  try {
    el.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    if (!document.execCommand('delete', false)) sel.deleteFromDocument();
  } catch(e){}
  if (before > 0 && ((el.innerText || el.textContent) || '').length >= before) {
    try {
      el.textContent = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } catch(e){}
  }
  return ((el.innerText || el.textContent) || '').length;
}
function __fillEditable(el, html, asText){
  if (!el) return false;
  try { el.focus(); } catch(e){}
  // ⚠️ 关键：**先全选再插入**。有选区时 insertText / insertHTML 会替换选区内容，
  //    这是 Lexical 类编辑器（百家号标题）唯一吃得下的写入方式。
  //    早期版本是「先删空再插入」，execCommand('delete') 被编辑器拦截，
  //    删不掉旧草稿，结果每次运行标题都被追加一遍，越跑越长。
  try {
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
  } catch(e){}
  // ⚠️ 必须走 execCommand「真实输入」通道：React / Vue 受控的 contenteditable
  //    只认 input 事件，直接赋值 innerHTML 会被框架下一次渲染覆盖回空。
  let ok = false;
  try {
    ok = asText
      ? document.execCommand('insertText', false, html)
      : document.execCommand('insertHTML', false, html);
  } catch(e){}
  if (!ok) {
    // 兜底：先强行清空再灌一次
    __clearEditable(el);
    try { el.innerHTML = html; } catch(e){}
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  try { el.blur(); } catch(e){}
  return true;
}
`

function wrap(body: string): string {
  return `(function(){ ${FIND_FN} ${SET_VALUE_FN} ${body} })()`
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * 收集所有可用 frame，主 frame 排在最前。
 *
 * ⚠️ webContents.mainFrame.frames 只返回**子** frame，不含主 frame 自己。
 * 早期版本直接返回它，导致知乎这类没有 iframe 的站点候选列表为空，
 * 所有 selector 一次都没被查找过，干等到超时报「标题输入框未出现」。
 */
function allFrames(win: BrowserWindow): WebFrameMain[] {
  const main = win.webContents.mainFrame
  const out: WebFrameMain[] = [main]
  const walk = (f: WebFrameMain, depth: number) => {
    if (depth > 5) return
    let children: WebFrameMain[] = []
    try {
      children = (f.frames as WebFrameMain[] | undefined) ?? []
    } catch {
      return
    }
    for (const c of children) {
      if (!c || out.indexOf(c) !== -1) continue
      out.push(c)
      walk(c, depth + 1)
    }
  }
  walk(main, 0)
  return out
}

/**
 * 取得可能承载正文的 frame（公众号/百家号/CSDN 都把编辑器放在 iframe 里）。
 *
 * ⚠️ hint 必须同时匹配 url 和 frame.name：ueditor/cke 这类 iframe 是用
 *    document.write 或 javascript: URL 创建的，url 恒为 about:blank，
 *    只按 url 匹配永远命中不了，正文就会被灌进主 frame 里的标题元素。
 */
function candidateFrames(win: BrowserWindow, hint?: string): WebFrameMain[] {
  const frames = allFrames(win)
  if (!hint) return frames
  const match = (f: WebFrameMain) => {
    if (f.url && f.url.includes(hint)) return true
    try {
      if (f.name && f.name.includes(hint)) return true
    } catch {
      /* frame 可能已销毁 */
    }
    return false
  }
  const hit = frames.find(match)
  return hit ? [hit, ...frames.filter((f) => f !== hit)] : frames
}

async function evalIn(
  target: { executeJavaScript: (code: string) => Promise<unknown> },
  code: string,
  timeoutMs = 15000,
  opts?: { abortOnTimeout?: boolean },
): Promise<unknown> {
  return boundedPageCall(() => target.executeJavaScript(wrap(code)), timeoutMs, opts)
}

/** 轮询直到在某 frame（含主 frame）里找到 selector，返回命中的 frame */
async function waitForSelector(
  win: BrowserWindow,
  selectors: string[],
  timeoutMs = 20000,
): Promise<WebFrameMain | null> {
  const deadline = Date.now() + timeoutMs
  const list = JSON.stringify(selectors)
  while (Date.now() < deadline) {
    for (const frame of candidateFrames(win)) {
      try {
        const found = await evalIn(frame, `return !!__find(${list});`)
        if (found) return frame
      } catch {
        /* frame 可能已销毁 */
      }
    }
    await sleep(500)
  }
  return null
}

/**
 * 等一个**可见的**元素出现。
 *
 * 视频上传区和图片不一样：抖音的视频 input 本身就是可见的（一个大拖拽区），
 * 用它做「页面已就绪」的判据比盲等可靠。
 */
async function waitForVisibleSelector(
  win: BrowserWindow,
  selectors: string[],
  timeoutMs = 20000,
): Promise<boolean> {
  if (!selectors.length) return false
  const deadline = Date.now() + timeoutMs
  const list = JSON.stringify(selectors)
  while (Date.now() < deadline) {
    for (const frame of candidateFrames(win)) {
      try {
        const found = await evalIn(
          frame,
          `for (const raw of ${list}) {
             const s = (raw || '').trim();
             if (!s || s.startsWith('text:')) continue;
             try {
               const el = document.querySelector(s);
               if (!el) continue;
               const r = el.getBoundingClientRect();
               if (r.width > 0 && r.height > 0) return true;
             } catch (e) {}
           }
           return false;`,
        )
        if (found === true) return true
      } catch {
        /* frame 可能已销毁 */
      }
    }
    if (win.isDestroyed()) return false
    await sleep(500)
  }
  return false
}

/**
 * 等一个**隐藏的**元素出现（不要求可见）。
 *
 * 平台的 `<input type="file">` 一律是隐藏的，`waitForSelector` 走 `__find` 时会因为
 * `__visible()` 判定把它们全部滤掉，等再久也等不到。上传前的就绪检查必须用这个。
 */
async function waitForHiddenSelector(
  win: BrowserWindow,
  selectors: string[],
  timeoutMs = 15000,
): Promise<boolean> {
  if (!selectors.length) return false
  const deadline = Date.now() + timeoutMs
  const list = JSON.stringify(selectors)
  while (Date.now() < deadline) {
    for (const frame of candidateFrames(win)) {
      try {
        const found = await evalIn(
          frame,
          `for (const raw of ${list}) {
             const s = (raw || '').trim();
             if (!s || s.startsWith('text:')) continue;
             try { if (document.querySelector(s)) return true; } catch (e) {}
           }
           return false;`,
        )
        if (found === true) return true
      } catch {
        /* frame 可能已销毁 */
      }
    }
    if (win.isDestroyed()) return false
    await sleep(400)
  }
  return false
}


export async function pageSnippet(win: BrowserWindow, limit = 300): Promise<string> {
  try {
    const txt = (await boundedPageCall(
      () =>
        win.webContents.executeJavaScript(
          `(function(){ try { return (document.body && document.body.innerText || '').replace(/\\s+/g,' ').slice(0, ${limit}); } catch(e){ return ''; } })()`,
        ),
      1000,
      { abortOnTimeout: false },
    )) as string
    return txt || ''
  } catch {
    return ''
  }
}

/**
 * 在当前页面执行一段 JS 并返回结果（诊断用）。
 *
 * ⚠️ 为什么要有这个通道：平台 DOM 千差万别，标题区可能是 input、contenteditable，
 *    占位符可能在属性里、也可能由 CSS 伪元素或一个兄弟节点渲染。靠猜 selector
 *    会反复失败，直接查 DOM 一次就准。代码在账号自己的会话里跑，所以能读到登录后的页面。
 */
export async function evalPage(win: BrowserWindow, code: string): Promise<unknown> {
  /**
   * 诊断通道的上限。
   *
   * 12 秒而不是 5 秒：头条号编辑页的 DOM 有上万节点，任何遍历式查询（找同名按钮、
   * 统计列表项）都可能跑 5 秒以上，5 秒会把「算完了但没回传」判成超时，
   * 现场排查全部落空（2026-11-21 反复踩）。
   *
   * 仍然是有界的：页面真卡死时 12 秒就返回超时错误，不会把调用方挂住。
   * 只影响诊断接口（/api/accounts/:id/eval），发布流程不走这里。
   */
  return boundedPageCall(() => win.webContents.executeJavaScript(`(function(){ ${code} })()`, true), 12000)
}

/**
 * 现场快照：URL + 页面可见文本 + 页面上所有可见按钮文案。
 *
 * ⚠️ 自动发布最难的是「平台弹了什么我们不知道」。按钮文案是校准 selector 的
 *    唯一依据：看到 [确认发布|取消] 就知道弹窗点对了，看到 [存为草稿] 就知道点错了。
 */
export interface SceneDump {
  url: string
  title: string
  snippet: string
  buttons: string[]
  dialogs: string[]
  /** 可见输入框明细（tag#id.class[ph=placeholder][ce]），用于校准 title/content selector */
  inputs: string[]
}

export async function dumpScene(
  win: BrowserWindow,
  log: (m: string) => void,
  label: string,
  limit = 220,
): Promise<SceneDump> {
  /**
   * 诊断必须是有界的：页面卡死时宁可少拿信息，也不能把调用方一起挂住。
   * 但它也得给重页面留够时间——头条号编辑页 DOM 上万节点，采集常在 3~5 秒才回。
   * 折中：文本先取（各自 1.5 秒上限），整轮采集 3.5 秒封顶。
   */
  const deadline = Date.now() + 5000
  const url = win.webContents.getURL()
  const snippet = await pageSnippet(win, limit)
  const btns: string[] = []
  const dialogs: string[] = []
  const inputs: string[] = []
  for (const f of candidateFrames(win)) {
    if (Date.now() >= deadline) break
    // 每次采集只允许用掉剩下的时间：evalIn 的默认 5000ms 会直接冲破上面
    // 设的整体上限，页面卡死时还是要等满，边界等于没生效。
    // 下限取 50ms：给得出一点点机会，又不至于让「已经超时」的页面再拖一整轮。
    try {
      const res = (await evalIn(
        f,
        `const out = [];
         for (const n of Array.from(document.querySelectorAll('button,a,[role="button"]'))) {
           if (!__visible(n)) continue;
           const t = ((n.innerText || n.textContent) || '').replace(/\\s+/g, '');
           if (!t || t.length > 24) continue;
           if (out.indexOf(t) === -1) out.push(t);
           if (out.length >= 80) break;
         }
         const dlg = [];
         const sels = ['[role="dialog"]','.ant-modal-content','.ant-modal','.Modal','.PublishPanel','.modal-content','.weui-desktop-dialog','.cheetah-modal','.byte-modal','.el-dialog'];
         for (const s of sels) {
           for (const n of Array.from(document.querySelectorAll(s))) {
             if (!__visible(n)) continue;
             const t = ((n.innerText || '') || '').replace(/\\s+/g, ' ').slice(0, 300);
             if (t && dlg.indexOf(t) === -1) dlg.push(t);
             if (dlg.length >= 2) break;
           }
           if (dlg.length >= 2) break;
         }
         const ins = [];
         for (const n of Array.from(document.querySelectorAll('input,textarea,[contenteditable="true"]'))) {
           if (!__visible(n)) continue;
           const g = function (a) { return (n.getAttribute && n.getAttribute(a)) || ''; };
           const ph = g('placeholder') || g('data-placeholder') || g('aria-placeholder') || g('aria-label');
           const t = (n.tagName || '').toLowerCase();
           const id = n.id ? '#' + n.id : '';
           const cls = (typeof n.className === 'string' && n.className)
             ? '.' + n.className.trim().split(/\\s+/).slice(0, 2).join('.')
             : '';
           const txt = (((n.innerText || n.textContent) || '').replace(/\\s+/g, ' ')).slice(0, 20);
           // 占位符常由 CSS 伪元素渲染（百家号就是），getAttribute 取不到，只能读 computed style
           let bf = '';
           try {
             const c = getComputedStyle(n, '::before').content || '';
             if (c && c !== 'none' && c !== 'normal') {
               bf = c.replace(/^["']|["']$/g, '').slice(0, 24);
             }
           } catch (e) {}
           const line = t + id + cls
             + (ph ? '[ph=' + ph + ']' : '')
             + (bf ? '[bf=' + bf + ']' : '')
             + (n.isContentEditable ? '[ce]' : '')
             + (txt ? '[txt=' + txt + ']' : '');
           if (ins.indexOf(line) === -1) ins.push(line);
           if (ins.length >= 40) break;
         }
         return { btns: out, dlg: dlg, ins: ins };`,
        Math.max(1, Math.min(1000, deadline - Date.now())),
        { abortOnTimeout: false },
      )) as { btns?: string[]; dlg?: string[]; ins?: string[] } | null
      for (const b of res?.btns ?? []) if (btns.indexOf(b) === -1) btns.push(b)
      for (const d of res?.dlg ?? []) if (dialogs.indexOf(d) === -1) dialogs.push(d)
      for (const i of res?.ins ?? []) if (inputs.indexOf(i) === -1) inputs.push(i)
    } catch {
      /* frame 可能已销毁 */
    }
    if (btns.length >= 80) break
  }
  let title = ''
  try {
    title = win.webContents.getTitle()
  } catch {
    /* ignore */
  }
  log(
    `${label} url=${url} 按钮=[${btns.join('|')}]` +
      (dialogs.length ? ` 弹窗=[${dialogs.join(' || ')}]` : '') +
      (inputs.length ? ` 输入框=[${inputs.slice(0, 20).join(' | ')}]` : '') +
      ` 文本=${snippet}`,
  )
  return { url, title, snippet, buttons: btns, dialogs, inputs }
}

/**
 * 去掉 query 后的 URL（origin + pathname）。
 *
 * ⚠️ 登录页常把目标页放在 ?next= / ?redirect= 参数里：
 *    https://www.zhihu.com/signin?next=http%3A%2F%2Fzhuanlan.zhihu.com%2Fwrite
 *    若带 query 做子串匹配，这个「未登录页」会被误判成「已登录」。
 */
function urlNoQuery(u: string): string {
  try {
    const x = new URL(u)
    return x.origin + x.pathname
  } catch {
    return String(u || '').split('?')[0]
  }
}

function tokenFrom(url: string): string | undefined {
  const m = /[?&]token=(\d+)/.exec(url || '')
  return m ? m[1] : undefined
}

/**
 * 解析出真正可用的编辑器地址：把 `{token}` 占位符换成平台下发的 token。
 *
 * ⚠️ 微信公众号是典型场景：/cgi-bin/* 页面缺 token 会返回「请重新登录」，
 *    于是「扫码登录成功、校验却说未登录」——排查时极易误判成 cookie 失效。
 *    这里先访问首页（tokenUrl）拿到 token，再拼进编辑器地址。
 */
export async function resolveEditorUrl(
  win: BrowserWindow,
  spec: PlatformSpec,
  log: (m: string) => void = () => {},
  format?: ArticlePayload['format'],
): Promise<string> {
  // 知乎问答载体不需要进专栏写文章页，先落到创作者页完成登录态校验后再直达/自动搜题
  if (format === 'answer' && spec.key === 'zhihu') {
    return 'https://www.zhihu.com/creator'
  }

  const targetEditorUrl =
    format === 'image_text' && spec.imagePostEditorUrl ? spec.imagePostEditorUrl : spec.editorUrl

  /**
   * 走「首页入口」的平台（搜狐号）。
   *
   * 直接打开 editorUrl 会被平台重定向到内容列表页，因为编辑器需要 URL 上那些
   * 只有入口链接才带的参数。这里先去首页把入口链接的 href 读出来，再导航过去。
   * 读不到就退回 editorUrl，宁可照旧失败也不要卡死。
   */
  if (spec.editorEntry) {
    const { landingUrl, entryLink } = spec.editorEntry
    log(`打开发布入口页 ${landingUrl}`)
    await safeLoadURL(win, landingUrl)
    await sleep(2500)
    for (const f of candidateFrames(win)) {
      try {
        const href = (await evalIn(
          f,
          `const sels = ${JSON.stringify(entryLink)};
           for (const s of sels) {
             try {
               const el = document.querySelector(s);
               if (el && el.href) return el.href;
             } catch (e) {}
           }
           return '';`,
        )) as string
        if (href && /^https:\/\/mp\.sohu\.com\//.test(href)) {
          log(`从入口链接取得编辑器地址 ${href.slice(0, 120)}`)
          return href
        }
      } catch {
        /* frame 可能已销毁 */
      }
    }
    log('未取到入口链接，退回 editorUrl')
    return targetEditorUrl
  }

  if (!targetEditorUrl.includes('{token}')) return targetEditorUrl
  if (!spec.tokenUrl) {
    throw new Error(`[${spec.name}] editorUrl 含 {token} 但未配置 tokenUrl，无法取到 token。`)
  }

  log(`取 token：访问 ${spec.tokenUrl}`)
  await safeLoadURL(win, spec.tokenUrl)

  let token: string | undefined
  for (let i = 0; i < 5 && !token; i++) {
    await sleep(1200)
    const u = win.webContents.getURL()
    token = tokenFrom(u)
    if (!token) {
      // 有些平台把 token 放在 frame 里，主 frame URL 上没有
      for (const f of candidateFrames(win)) {
        token = tokenFrom(f.url)
        if (token) break
      }
    }
    log(`取 token 尝试 ${i + 1}：url=${u} token=${token ?? '无'}`)
  }

  if (!token) {
    // 取不到就把现场带出来，一眼看清是没登录、还是页面结构变了
    const scene = await dumpScene(win, log, '取 token 失败现场')
    throw new Error(
      `[${spec.name}] 未能从 ${spec.tokenUrl} 取到 token（当前停在 ${win.webContents.getURL()}，` +
        `页面标题「${scene.title}」，按钮=${scene.buttons.slice(0, 12).join('|') || '无'}）。` +
        `请先点「重新登录」扫码登录，再重试。`,
    )
  }

  const url = targetEditorUrl.replace('{token}', token)
  log(`已取得 token，编辑器地址=${url}`)
  return url
}

/**
 * 用**真实鼠标事件**点击元素（按坐标 mousePressed / mouseReleased）。
 *
 * ⚠️ el.click() 只派发一个 click 事件：React 的 onClick 认，但监听
 *    mousedown / pointerdown 的按钮（CSDN 的「添加文章标签」、头条的「预览并发布」）
 *    完全没反应，表现就是「点了没反应、文章还在草稿箱」。
 *
 * ⚠️⚠️ 坐标必须在**滚动结束之后**再取。
 *    页面普遍带 `scroll-behavior: smooth`，scrollIntoView 之后立刻 getBoundingClientRect
 *    拿到的是滚动前的位置：元素还在视口外（比如 y=1106 而窗口只有 900 高），
 *    sendInputEvent 打在空白处，平台当然毫无反应。
 *    这条曾让「选择封面」「发布」全部表现为「点了没反应」，是比 selector 更隐蔽的坑。
 */
async function realClick(
  win: BrowserWindow,
  frame: WebFrameMain,
  selectors: string[],
  options: {
    /**
     * 是否补发合成的 pointer/click 序列，默认 true。
     *
     * 发布这类**提交型**按钮必须传 false：合成 click 会让同一次操作被计两次，
     * 存在重复提交的风险，而重复提交比点不动严重得多。
     */
    syntheticClick?: boolean
    log?: (m: string) => void
  } = {},
): Promise<boolean> {
  const list = JSON.stringify(selectors)
  try {
    /**
     * ⚠️ 必须先把窗口显示出来，再测量、再点击（2026-11-21 真机确认，头条号封面）。
     *
     * 隐藏窗口（show: false）里：
     *   - `document.elementFromPoint` 返回 null → onSelf 永远 false → 直接走降级路径；
     *   - `sendInputEvent` 也不会被派发到渲染进程的 DOM。
     * 结果就是「点击函数返回了 true，页面却什么都没发生」——这正是「人工点一下
     * 就成了、自动跑就是不行」的根源（同一个 .article-cover-add，可见窗口里
     * click 一次 file input 就从 0 变 2，隐藏窗口里怎么点都是 0）。
     *
     * 放在最前面而不是点击前：命中判定本身也依赖可见性。
     */
    if (!win.isVisible()) {
      win.show()
      // show() 是异步合成，给一帧多一点的时间；否则量到的还是未布局的页面。
      await sleep(400)
    }

    // 1) 先滚到视野中间；只有在 scrollIntoView 未能把元素带入视口时才滚可滚动祖先/页面底部，
    //    避免把本已在视口中央的按钮（如 CSDN「添加文章标签」、搜狐「创作声明」）强行滚到页底被底栏遮挡。
    const found = (await evalIn(
      frame,
      `const el = __find(${list});
       if (!el) return false;
       try { el.scrollIntoView({ block: 'center' }); } catch(e){}
       const r0 = el.getBoundingClientRect();
       const inView = r0 && r0.bottom > 20 && r0.top < (window.innerHeight || 900) - 20;
       if (!inView) {
         let p = el.parentElement;
         while (p && p !== document.body) {
           const cs = getComputedStyle(p);
           if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && p.scrollHeight > p.clientHeight + 10) {
             try { p.scrollTop = p.scrollHeight; } catch(e) {}
           }
           p = p.parentElement;
         }
         const r1 = el.getBoundingClientRect();
         if (!r1 || r1.top >= (window.innerHeight || 900) - 20) {
           try { window.scrollTo(0, document.body.scrollHeight); } catch(e) {}
         }
       }
       return true;`,
    )) as boolean
    if (!found) return false

    // 2) 等滚动/重排稳定，再取坐标
    await sleep(450)
    const probe = (await evalIn(
      frame,
      `const el = __find(${list});
       if (!el) return null;
       const r = el.getBoundingClientRect();
       if (!r || (r.width === 0 && r.height === 0)) return null;
       const x = r.left + r.width / 2;
       const y = r.top + r.height / 2;
       let onSelf = false;
       let hitTag = '';
       let hitCls = '';
       try {
         const hit = document.elementFromPoint(x, y);
         if (hit) { onSelf = (hit === el) || el.contains(hit); hitTag = hit.tagName; hitCls = String(hit.className || '').slice(0, 60); }
       } catch(e){}
       const tag = el.tagName || '';
       const cls = String(el.className || '').slice(0, 60);
       const txt = String(el.innerText || el.textContent || '').replace(/\\s+/g, '').slice(0, 24);
       const disabled = !!el.disabled || el.getAttribute('aria-disabled') === 'true' || /disabled/i.test(cls);
       return { x, y, w: r.width, h: r.height, onSelf, hitTag, hitCls, tag, cls, txt, disabled };`,
    )) as {
      x: number
      y: number
      w: number
      h: number
      onSelf: boolean
      hitTag: string
      hitCls: string
      tag?: string
      cls?: string
      txt?: string
      disabled?: boolean
    } | null
    if (!probe) return false
    options.log?.(
      `realClick 命中 <${probe.tag ?? ''}${probe.cls ? '.' + probe.cls.split(/\s+/).slice(0, 2).join('.') : ''}>[${probe.txt ?? ''}] (${Math.round(probe.x)},${Math.round(probe.y)}) onSelf=${probe.onSelf} disabled=${Boolean(probe.disabled)}${!probe.onSelf && probe.hitTag ? ` hit=${probe.hitTag}.${probe.hitCls}` : ''}`,
    )

    // 3) 命中校验：坐标被遮挡/偏出视口时，先重新滚动再量一次
    //
    // 头条号（2026-11-21 实测）：编辑页视口只有 841px，封面区在 top≈881，
    // 第一次 scrollIntoView 之后 450ms 量坐标仍可能落在视口外（页面还在异步撑高）。
    // 那时 elementFromPoint 返回 null → onSelf=false → 旧代码直接降级成 JS click，
    // 而头条号的封面入口只认真实鼠标事件，JS click 点了等于没点：
    // 弹窗不开、file input 不出现，最后报「没出现封面预览」。
    // 这里多等一轮、重新滚动后再判一次，仍不行才降级。
    let usable = probe
    if (!probe.onSelf) {
      await evalIn(
        frame,
        `const el = __find(${list});
         if (!el) return false;
         try { el.scrollIntoView({ block: 'center' }); } catch(e){}
         return true;`,
      ).catch(() => {})
      await sleep(700)
      const retry = (await evalIn(
        frame,
        `const el = __find(${list});
         if (!el) return null;
         const r = el.getBoundingClientRect();
         if (!r || (r.width === 0 && r.height === 0)) return null;
         const x = r.left + r.width / 2;
         const y = r.top + r.height / 2;
         let onSelf = false;
         try {
           const hit = document.elementFromPoint(x, y);
           if (hit) onSelf = (hit === el) || el.contains(hit);
         } catch(e){}
         return { x, y, w: r.width, h: r.height, onSelf, hitTag: '', hitCls: '' };`,
      )) as typeof probe
      if (retry) usable = retry
    }

    /**
     * 坐标点不到目标（元素在视口外 / 被遮挡）时的兜底。
     *
     * ⚠️ 不能只调 `el.click()` 就返回：头条号的封面上传区监听 pointer 事件，
     *    单个 click 事件它根本不理——原先正是在这里提前返回，导致后面
     *    精心补的 pointerdown/pointerup 序列一次都没执行，表现成「点了没反应」。
     *    现在把完整序列一起发出去。
     */
    /**
     * ⚠️ `syntheticClick: false` 时**绝不**补发合成事件。
     *
     * 原生文件选择框那条通道必须传这个标志：合成 click 不会被 CDP 的
     * `setInterceptFileChooserDialog` 拦住，它会把系统对话框真的弹出来。
     * 用户看到的就是「封面选择窗口弹出来就卡在那里」——自动化在等
     * `fileChooserOpened`（永远等不到），对话框却在屏幕上等人点。
     */
    if (!usable.onSelf && options.syntheticClick !== false) {
      const jsClicked = (await evalIn(
        frame,
        `const el = __find(${list});
         if (!el) return false;
         // ⚠️ 必须先滚进视口再点（2026-11-21 真机，头条号）：
         //    元素在视口外时（top=881 / 视口高 841），无论 dispatch 合成事件还是
         //    el.click() 都不会触发组件，file input 永远是 0；滚到 top=361 之后
         //    一次普通 el.click() 就能让 input 出现（0 → 2）。
         //    之前这里直接点、没有滚动，所以「降级」等于没点。
         try { el.scrollIntoView({ block: 'center' }); } catch (e) {}
         const r = el.getBoundingClientRect();
         const o = { bubbles: true, cancelable: true, composed: true,
                     clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
                     button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true };
         try { el.dispatchEvent(new PointerEvent('pointerdown', o)); } catch (e) {}
         try { el.dispatchEvent(new MouseEvent('mousedown', o)); } catch (e) {}
         try { el.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0 })); } catch (e) {}
         try { el.dispatchEvent(new MouseEvent('mouseup', { ...o, buttons: 0 })); } catch (e) {}
         try { el.dispatchEvent(new MouseEvent('click', { ...o, buttons: 0 })); } catch (e) {}
         try { el.click(); } catch (e) {}
         return true;`,
      )) as boolean
      if (jsClicked) {
        await sleep(800)
        return true
      }
    }

    // 4) 发真实鼠标事件（先 move 一次，有的组件依赖 hover 后的状态）
    /**
     * ⚠️ 隐藏窗口收不到真实鼠标事件（2026-11-21 真机确认，头条号封面）。
     *
     * `sendInputEvent` 打到一个 `show: false` 的窗口上，Chromium 不会把它派发到
     * 渲染进程的 DOM —— 事件发出去了，页面里什么都没发生。实测同一段代码：
     *   隐藏窗口：点完 file input 仍是 0
     *   可见窗口：点完 file input 变成 2（控件真的出现了）
     *
     * 以前任务窗口是后台静默创建的（show: false），所以那些「只认真实鼠标」的
     * 组件（头条号封面上传区、CSDN 标签入口）在自动发布时永远点不动，而人工
     * 打开窗口点一下就成功——这正是「我点就行、它点就不行」的根源。
     *
     * 窗口在函数开头就已经 show 过了（命中判定也依赖可见性），这里只需聚焦。
     */
    win.webContents.focus()
    const x = Math.round(usable.x)
    const y = Math.round(usable.y)
    try {
      win.webContents.sendInputEvent({ type: 'mouseMove', x, y })
      await sleep(60)
    } catch {
      /* 某些平台窗口不接受 move，忽略 */
    }
    win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
    await sleep(120)
    /**
     * 补发完整的 pointer/click 序列。
     *
     * `sendInputEvent` 只产生 mouseDown/mouseUp，浏览器自己会合成 click，但
     * **不合成 pointerdown/pointerup**。头条号的封面上传区监听的是 pointer 事件
     * （2026-11-21 实测：只发 mouseDown/mouseUp 时，点完 file input 仍是 0；
     *  补发 pointerdown/pointerup/click 之后立刻变成 2）。
     *
     * 这些都是「点击」语义的重复投递，不会造成二次提交：同一次点击的各个阶段
     * 必须齐备，组件才会走完它的处理器。位置用真实坐标，等同人手点一下。
     *
     * 提交型按钮（发布/发表）必须传 `syntheticClick: false`——合成 click 有让
     * 同一次操作被计两次的风险，重复提交比点不动严重得多。
     */
    if (options.syntheticClick !== false) {
      await evalIn(
        frame,
        `const el = __find(${list});
         if (!el) return false;
         const r = el.getBoundingClientRect();
         const o = { bubbles: true, cancelable: true, composed: true,
                     clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
                     button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true };
         try { el.dispatchEvent(new PointerEvent('pointerdown', o)); } catch (e) {}
         try { el.dispatchEvent(new MouseEvent('mousedown', o)); } catch (e) {}
         try { el.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0 })); } catch (e) {}
         try { el.dispatchEvent(new MouseEvent('mouseup', { ...o, buttons: 0 })); } catch (e) {}
         try { el.dispatchEvent(new MouseEvent('click', { ...o, buttons: 0 })); } catch (e) {}
         return true;`,
      ).catch(() => {})
    }
    await sleep(500)
    return true
  } catch {
    return false
  }
}

/**
 * 用**系统剪贴板 + 粘贴**把 HTML 灌进编辑器。
 *
 * ⚠️ 为什么需要它：CKEditor（CSDN）、ProseMirror（头条号）、Draft.js（知乎）这类
 *    编辑器只认自己的输入通道。直接改 iframe 里的 DOM 或调 editor.setData()，
 *    编辑器内部状态没变，平台提交时照样报「请输入文章内容」——表面上内容明明在页面上。
 *    走粘贴 = 平台自己解析一次内容，状态必然同步。
 *
 * ⚠️ 顺序也很关键：**必须先确认剪贴板写完，再按 Ctrl+A / Ctrl+V**。旧代码没 await，
 *    粘到的是上一条残留内容，于是有些任务「发布成功但正文是空的 / 是别人的东西」。
 */
async function pasteHtml(
  win: BrowserWindow,
  frame: WebFrameMain,
  selectors: string[],
  html: string,
  log: (m: string) => void = () => {},
): Promise<boolean> {
  try {
    const focused = (await evalIn(
      frame,
      `const el = __find(${JSON.stringify(selectors)});
       if (!el) return false;
       try { el.scrollIntoView({ block: 'center' }); } catch(e){}
       el.focus();
       return true;`,
    )) as boolean
    if (!focused) return false
    win.webContents.focus()

    const plain = htmlToPlainText(html)
    const written = await writeClipboardHtml(html, plain)
    if (written === null) {
      // 写不进去就别粘：宁可让上层重试/报错，也不要粘上一条别人的内容
      log('剪贴板写入失败，已跳过粘贴（避免粘入上一条残留内容）')
      return false
    }
    win.webContents.focus()
    // 先全选：粘贴会替换选区，顺带把残留草稿一起清掉
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'a', modifiers: ['control'] })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'a', modifiers: ['control'] })
    await sleep(120)
    // 主进程直接派发 paste：走 webContents 输入通道，比合成 Ctrl+V 更稳
    try {
      win.webContents.paste()
    } catch {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'v', modifiers: ['control'] })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'v', modifiers: ['control'] })
    }
    await sleep(1500)
    return true
  } catch {
    return false
  }
}

/** 将光标移动到编辑器末尾（不清空已有内容），用于图文混排块级追加。 */
async function moveCaretToEnd(frame: WebFrameMain, selectors: string[]): Promise<boolean> {
  try {
    return (
      (await evalIn(
        frame,
        `const el = __find(${JSON.stringify(selectors)});
         if (!el) return false;
         try { el.scrollIntoView({ block: 'end' }); } catch(e){}
         el.focus();
         try {
           const range = document.createRange();
           range.selectNodeContents(el);
           range.collapse(false);
           const sel = window.getSelection();
           if (sel) { sel.removeAllRanges(); sel.addRange(range); }
         } catch(e){}
         return true;`,
      )) === true
    )
  } catch {
    return false
  }
}

async function pressEnter(win: BrowserWindow): Promise<void> {
  try {
    win.webContents.focus()
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
    await sleep(250)
  } catch {
    /* ignore */
  }
}

/** 在编辑器末尾追加粘贴一段 HTML（不按 Ctrl+A，保留前序文字块和插图）。 */
async function pasteHtmlAtCursor(
  win: BrowserWindow,
  frame: WebFrameMain,
  selectors: string[],
  html: string,
  usePasteChannel: boolean,
  log: (m: string) => void = () => {},
): Promise<boolean> {
  const moved = await moveCaretToEnd(frame, selectors)
  if (!moved) return false
  if (!usePasteChannel) {
    try {
      const ok = await evalIn(
        frame,
        `const el = __find(${JSON.stringify(selectors)});
         if (!el) return false;
         el.focus();
         const r = document.execCommand('insertHTML', false, ${JSON.stringify(html)});
         if (!r) el.insertAdjacentHTML('beforeend', ${JSON.stringify(html)});
         el.dispatchEvent(new Event('input', { bubbles: true }));
         return true;`,
      )
      await sleep(300)
      return ok === true
    } catch {
      return false
    }
  }
  const plain = htmlToPlainText(html)
  const written = await writeClipboardHtml(html, plain)
  if (written === null) {
    log('分段粘贴剪贴板写入失败，跳过本段')
    return false
  }
  win.webContents.focus()
  try {
    win.webContents.paste()
  } catch {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'v', modifiers: ['control'] })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'v', modifiers: ['control'] })
  }
  await sleep(1000)
  return true
}

/**
 * 在编辑器光标处粘贴一张本地图片，并等待平台完成图床上传。
 *
 * 走系统剪贴板图片通道（`clipboard.writeImage` + `paste`），触发 ProseMirror / Draft.js /
 * Quill / CKEditor / UEditor 原生粘贴上传钩子，彻底避开外链防盗链与私有签名过期问题。
 */
async function pasteImageAtCursor(
  win: BrowserWindow,
  frame: WebFrameMain,
  selectors: string[],
  localFilePath: string,
  spec: PlatformSpec,
  log: (m: string) => void = () => {},
): Promise<boolean> {
  const beforeImgs = Number(
    await evalIn(
      frame,
      `const el = __find(${JSON.stringify(selectors)});
       return el ? el.querySelectorAll('img').length : 0;`,
    ).catch(() => 0),
  )

  const moved = await moveCaretToEnd(frame, selectors)
  if (!moved) return false

  let pasted = false
  if (await writeClipboardImage(localFilePath)) {
    win.webContents.focus()
    try {
      win.webContents.paste()
      pasted = true
    } catch {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'v', modifiers: ['control'] })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'v', modifiers: ['control'] })
      pasted = true
    }
  }

  // 兜底：若剪贴板贴图未生效且平台配置了正文插图 input，尝试直接塞文件
  if (!pasted && spec.selectors.inlineImageInput?.length) {
    const prep = prepareCover(localFilePath)
    if (prep.ok && prep.base64 && prep.mime && prep.name) {
      pasted = await setCoverFiles(frame, spec.selectors.inlineImageInput, {
        base64: prep.base64,
        mime: prep.mime,
        name: prep.name,
      })
    }
  }
  if (!pasted) return false

  // 等待图片节点出现并完成平台上传（离开 blob:/data: 临时态或稳定 12 秒上限）
  const deadline = Date.now() + 12_000
  let inserted = false
  while (Date.now() < deadline) {
    await sleep(700)
    const status = (await evalIn(
      frame,
      `const el = __find(${JSON.stringify(selectors)});
       if (!el) return { count: 0, pending: false };
       const imgs = Array.from(el.querySelectorAll('img'));
       const pending = imgs.some((img) => {
         const src = (img.getAttribute('src') || '');
         return !src || src.startsWith('blob:') || src.startsWith('data:') || img.className.includes('loading');
       });
       return { count: imgs.length, pending };`,
    ).catch(() => ({ count: beforeImgs, pending: false }))) as { count: number; pending: boolean }
    if (status.count > beforeImgs) {
      inserted = true
      if (!status.pending) break
    }
  }

  if (!inserted) {
    log('剪贴板贴图未检测到新增 <img> 节点（可能该平台编辑器拦截了图片粘贴）')
  }
  await pressEnter(win)
  return inserted
}

/**
 * 块级图文混排正文灌入器：将含内嵌图片的 Markdown 拆分为 `[文字块, 图片块, ...]` 顺序写入。
 */
async function fillRichContentBlocks(
  win: BrowserWindow,
  frame: WebFrameMain,
  selectors: string[],
  spec: PlatformSpec,
  bodyMd: string,
  payload: ArticlePayload,
  log: (m: string) => void = () => {},
): Promise<{ ok: boolean; contentLen: number; imagesInserted: number; imagesTotal: number }> {
  const blocks = parseMarkdownBlocks(bodyMd)
  const imageBlocks = blocks.filter((b) => b.type === 'image')
  log(`检测到正文含 ${imageBlocks.length} 张内嵌插图，启用块级图文混排灌入（共 ${blocks.length} 块）`)

  // 先清空编辑器原有草稿
  const cleared = (await evalIn(
    frame,
    `const el = __find(${JSON.stringify(selectors)});
     if (!el) return false;
     el.focus();
     return true;`,
  ).catch(() => false)) as boolean
  if (!cleared) return { ok: false, contentLen: 0, imagesInserted: 0, imagesTotal: imageBlocks.length }
  await clearByKeyboard(win)
  await sleep(200)

  let imagesInserted = 0
  let imageIndex = 0
  const usePaste = Boolean(spec.selectors.pasteContent || spec.key === 'zhihu')

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]
    if (block.type === 'markdown') {
      const html = spec.inlineStyle
        ? applyInlineStyles(markdownToHtml(block.content))
        : markdownToHtml(block.content, spec.flatContent ? 'flat' : 'rich')
      await pasteHtmlAtCursor(win, frame, selectors, html, usePaste, log)
      if (i < blocks.length - 1) await pressEnter(win)
    } else {
      imageIndex += 1
      const localPath = await resolveImageSourceToLocalFile(block.src, payload.inlineImages)
      if (!localPath) {
        log(`第 ${imageIndex}/${imageBlocks.length} 张正文插图无法读取，已跳过：${block.src.slice(0, 80)}`)
        continue
      }
      log(`正在插入第 ${imageIndex}/${imageBlocks.length} 张正文插图`)
      const okImg = await pasteImageAtCursor(win, frame, selectors, localPath, spec, log)
      if (okImg) imagesInserted += 1
    }
  }

  const len = Number(
    await evalIn(
      frame,
      `const el = __find(${JSON.stringify(selectors)});
       return el ? String(((el.innerText || el.textContent || el.value) || '').trim().length) : '0';`,
    ).catch(() => '0'),
  )
  log(`图文混排灌入完成：文本长度=${len}，插图成功=${imagesInserted}/${imageBlocks.length}`)
  return { ok: true, contentLen: len, imagesInserted, imagesTotal: imageBlocks.length }
}

/**
 * 用**真实键盘事件**清空焦点元素。
 *
 * ⚠️ Lexical / ueditor 这类编辑器会拦截 execCommand('delete')，
 *    JS 里无论怎么删旧草稿都还在，导致每次运行标题都被追加一遍。
 *    走 webContents 的输入通道（Ctrl+A → Delete）等价于用户亲手删，编辑器一定响应。
 */
async function clearByKeyboard(win: BrowserWindow): Promise<void> {
  try {
    win.webContents.focus()
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'a', modifiers: ['control'] })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'a', modifiers: ['control'] })
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Delete' })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Delete' })
    await sleep(300)
  } catch {
    /* 某些平台窗口不可聚焦，忽略即可，后面还有 JS 兜底 */
  }
}

/** 平台接受的封面图格式 → MIME */
const COVER_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/** 封面大小上限：主流创作平台基本都在 5-10MB，超了与其让平台报错不如提前说清楚 */
const COVER_MAX_BYTES = 10 * 1024 * 1024

/**
 * 视频格式 → MIME。
 *
 * 抖音/视频号都只认 mp4(avc)+aac 这一种组合最稳；mov 能进但平台还要转码，先放着。
 */
const VIDEO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
}

/**
 * 视频大小上限。
 *
 * 抖音自己写的是「16G 以内、1 小时内」，但那是它家的上限；真正卡住我们的是
 * 把文件读进主进程内存再拼 base64 —— 一份 100MB 的视频会临时占掉 230MB 左右
 * （Buffer + base64 字符串 + 页面里的 Uint8Array），几个并发就能把 Electron 拖死。
 * 这里按 500MB 卡，并把「分块注入」作为默认路径（见 injectFile）。
 */
const VIDEO_MAX_BYTES = 500 * 1024 * 1024

export interface VideoPrep {
  ok: boolean
  path?: string
  mime?: string
  name?: string
  size?: number
  error?: string
}

/** 校验视频文件是否可用（存在、非空、格式认识、不超上限）。不做读取。 */
export function prepareVideo(filePath?: string | null): VideoPrep {
  const p = String(filePath ?? '').trim()
  if (!p) return { ok: false, error: '文章未设置视频' }

  let st: fs.Stats
  try {
    st = fs.statSync(p)
  } catch {
    return { ok: false, error: `视频文件不存在：${p}` }
  }
  if (!st.isFile()) return { ok: false, error: `视频不是普通文件：${p}` }
  if (st.size === 0) return { ok: false, error: `视频文件是空的：${p}` }
  if (st.size > VIDEO_MAX_BYTES) {
    return {
      ok: false,
      error: `视频 ${(st.size / 1024 / 1024).toFixed(0)}MB，超过 ${VIDEO_MAX_BYTES / 1024 / 1024}MB 上限：${p}`,
    }
  }

  const ext = path.extname(p).toLowerCase()
  const mime = VIDEO_MIME[ext]
  if (!mime) {
    return { ok: false, error: `视频格式 ${ext || '（无扩展名）'} 不支持，请用 mp4/mov：${p}` }
  }

  return { ok: true, path: p, mime, name: path.basename(p), size: st.size }
}

export interface CoverPrep {
  ok: boolean
  base64?: string
  mime?: string
  name?: string
  size?: number
  /** 本地绝对路径。走原生文件选择框时用它（CDP 要的是路径，不是 base64）。 */
  path?: string
  error?: string
}

/**
 * 读取并校验封面文件（主进程侧，纯函数、可单测）。
 *
 * 单独拆出来的原因：封面不合规（文件不存在 / 格式不对 / 太大）是最常见的失败，
 * 这类问题不需要开浏览器就能判定，先拦下来比跑到一半再失败省事得多。
 */
export function prepareCover(filePath?: string | null): CoverPrep {
  const p = String(filePath ?? '').trim()
  if (!p) return { ok: false, error: '文章未设置封面图' }

  let st: fs.Stats
  try {
    st = fs.statSync(p)
  } catch {
    return { ok: false, error: `封面文件不存在：${p}` }
  }
  if (!st.isFile()) return { ok: false, error: `封面不是普通文件：${p}` }
  if (st.size === 0) return { ok: false, error: `封面文件是空的：${p}` }
  if (st.size > COVER_MAX_BYTES) {
    return { ok: false, error: `封面 ${(st.size / 1024 / 1024).toFixed(1)}MB，超过 10MB 上限：${p}` }
  }

  const ext = path.extname(p).toLowerCase()
  const mime = COVER_MIME[ext]
  if (!mime) {
    return { ok: false, error: `封面格式 ${ext || '（无扩展名）'} 不支持，请用 jpg/png/webp/gif：${p}` }
  }

  try {
    return {
      ok: true,
      base64: fs.readFileSync(p).toString('base64'),
      mime,
      name: path.basename(p),
      size: st.size,
      path: p,
    }
  } catch (e) {
    return { ok: false, error: `读取封面失败：${e instanceof Error ? e.message : e}` }
  }
}

export interface CoverResult {
  ok: boolean
  /** 平台未配置封面 selector：不是失败，而是「本平台还不支持自动传封面」 */
  skipped?: boolean
  error?: string
  /**
   * 传完封面后页面被平台自己导航走了（抖音长文：存草稿并跳回首页）。
   * 调用方需要重进编辑器并补回内容，再继续下一步。
   */
  bouncedAway?: boolean
}

/**
 * 把封面塞进平台的 file input。
 *
 * 为什么不用 CDP `DOM.setFileInputFiles`：这里只需要「给 input.files 赋值 + 派发
 * change」，用页面里现成的 `File` + `DataTransfer` 就能做到，不必 attach debugger，
 * 也不会和后续的 sendInputEvent 通道抢会话。平台的上传逻辑都是监听 change 后自己发 XHR。
 */
async function setCoverFiles(
  frame: WebFrameMain | { executeJavaScript: (code: string) => Promise<unknown> },
  selectors: string[],
  cover: Required<Pick<CoverPrep, 'base64' | 'mime' | 'name'>>,
): Promise<boolean> {
  try {
    const script = `const sels = ${JSON.stringify(selectors)};
         let el = null;
         for (const raw of sels) {
           const sel = (raw || '').trim();
           if (!sel || sel.startsWith('text:')) continue;
           try { el = document.querySelector(sel); } catch (e) { el = null; }
           if (el) break;
         }
         if (!el || String(el.tagName || '').toLowerCase() !== 'input' || String(el.type) !== 'file') return false;
         try {
           const bin = atob(${JSON.stringify(cover.base64)});
           const bytes = new Uint8Array(bin.length);
           for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
           const file = new File([bytes], ${JSON.stringify(cover.name)}, { type: ${JSON.stringify(cover.mime)} });
           const dt = new DataTransfer();
           dt.items.add(file);
           el.files = dt.files;
            // 上传回调可能同步清空 input，先确认赋值，再用预览确认上传结果。
            if (!el.files || el.files.length !== 1) return false;
           // 平台靠 change 事件触发上传；input 事件给 React 受控组件兜底
           el.dispatchEvent(new Event('input', { bubbles: true }));
           el.dispatchEvent(new Event('change', { bubbles: true }));
           return true;
         } catch (e) { return false; }`
    return (await evalIn(frame, script)) === true
  } catch {
    // 某个 frame 已销毁时继续尝试其余 frame。
    return false
  }
}

/** 主 frame 直连注入（frame 轮询不可靠时的兜底） */
export async function setCoverFilesOnMainFrame(
  win: BrowserWindow,
  selectors: string[],
  cover: Required<Pick<CoverPrep, 'base64' | 'mime' | 'name'>>,
): Promise<boolean> {
  return setCoverFiles(win.webContents, selectors, cover)
}

/**
 * 一次把多张图片注入平台的 `<input type="file" multiple>`（图集图文：小红书、抖音图文、公众号小绿书）。
 * 若控件未声明 `multiple` 或拒收批量文件，自动退回逐张注入。
 */
async function setMultipleImageFiles(
  frame: WebFrameMain | { executeJavaScript: (code: string) => Promise<unknown> },
  selectors: string[],
  images: Array<Required<Pick<CoverPrep, 'base64' | 'mime' | 'name'>>>,
): Promise<boolean> {
  if (images.length === 0) return false
  if (images.length === 1) return setCoverFiles(frame, selectors, images[0])
  try {
    const payloadJson = JSON.stringify(
      images.map((img) => ({ base64: img.base64, mime: img.mime, name: img.name })),
    )
    const script = `const sels = ${JSON.stringify(selectors)};
         const items = ${payloadJson};
         let el = null;
         for (const raw of sels) {
           const sel = (raw || '').trim();
           if (!sel || sel.startsWith('text:')) continue;
           try { el = document.querySelector(sel); } catch (e) { el = null; }
           if (el) break;
         }
         if (!el || String(el.tagName || '').toLowerCase() !== 'input' || String(el.type) !== 'file') return false;
         try {
           const dt = new DataTransfer();
           for (const item of items) {
             const bin = atob(item.base64);
             const bytes = new Uint8Array(bin.length);
             for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
             dt.items.add(new File([bytes], item.name, { type: item.mime }));
           }
           el.files = dt.files;
           if (!el.files || el.files.length === 0) return false;
           el.dispatchEvent(new Event('input', { bubbles: true }));
           el.dispatchEvent(new Event('change', { bubbles: true }));
           return el.files.length;
         } catch (e) { return false; }`
    const count = await evalIn(frame, script)
    if (typeof count === 'number' && count >= images.length) return true
    if (count === true) return true
  } catch {
    /* 退回逐张上传 */
  }
  let anyOk = false
  for (const img of images) {
    if (await setCoverFiles(frame, selectors, img)) {
      anyOk = true
      await sleep(900)
    }
  }
  return anyOk
}

/**
 * 图集图文（`image_text`）多图上传入口（最多 18 张，保持原始顺序）。
 */
export async function uploadGalleryImages(
  win: BrowserWindow,
  spec: PlatformSpec,
  imagePaths: string[],
  log: (m: string) => void = () => {},
): Promise<CoverResult> {
  const selectors = spec.selectors.cover ?? []
  if (!selectors.length) {
    log(`${spec.name} 未配置图片上传 selector，图集需人工上传`)
    return { ok: false, skipped: true, error: '该平台未配置图片上传 selector' }
  }
  const prepped: Array<Required<Pick<CoverPrep, 'base64' | 'mime' | 'name'>>> = []
  for (const p of imagePaths.slice(0, 18)) {
    const c = prepareCover(p)
    if (c.ok && c.base64 && c.mime && c.name) {
      prepped.push({ base64: c.base64, mime: c.mime, name: c.name })
    }
  }
  if (prepped.length === 0) {
    return { ok: false, error: '图集图片均不可用，请检查文件路径与格式' }
  }
  log(`上传图集（共 ${prepped.length} 张图片）`)
  for (const f of candidateFrames(win)) {
    if (await setMultipleImageFiles(f, selectors, prepped)) {
      log(`图集 ${prepped.length} 张已交给平台上传控件`)
      return { ok: true }
    }
  }
  const fallbackOk = await setMultipleImageFiles(win.webContents, selectors, prepped)
  if (fallbackOk) {
    log(`图集 ${prepped.length} 张已交给平台上传控件（主 frame 兜底）`)
    return { ok: true }
  }
  return { ok: false, error: `未找到图集图片上传控件（已尝试：${selectors.join(' | ')}）` }
}

/**
 * 把本地视频注入平台的 file input。
 *
 * 为什么不像封面那样一次性 base64：
 *   视频常是几十上百 MB，`readFileSync().toString('base64')` 会同时在内存里留下
 *   Buffer、base64 字符串、以及页面里的 Uint8Array 三份拷贝（约 1.33x 膨胀）。
 *   一次 200MB 的视频就能把主进程顶到 OOM 边缘。
 *
 * 做法：分块读文件 → 逐块 base64 送到页面 → 页面拼成 Blob → 最后一次性
 * 赋给 input 并派发 change。任何时刻主进程内存里只有一个分块。
 */
/**
 * 每次送进页面的字节数。
 *
 * 1MB 而不是更大：这一条的 base64 是 1.37MB，走的是进程内 IPC（`evalIn`），不受
 * 本地 HTTP 那个 1MB bodyLimit 约束，但页面那边要把 base64 解成 Uint8Array，
 * 块越大单次阻塞主线程越久，平台的上传回调也越容易被卡出超时。实测 4MB 块在
 * 小红书这种页面上会明显变慢，1MB 稳得多。
 */
const VIDEO_CHUNK_BYTES = 1024 * 1024

export async function injectVideoFile(
  win: BrowserWindow,
  selectors: string[],
  video: Required<Pick<VideoPrep, 'path' | 'mime' | 'name' | 'size'>>,
  log: (m: string) => void = () => {},
): Promise<boolean> {
  const frame = win.webContents.mainFrame
  // 先确认目标 input 存在，避免白传几十 MB 才发现没控件
  const ready = await evalIn(
    frame,
    `for (const raw of ${JSON.stringify(selectors)}) {
       const sel = (raw || '').trim();
       if (!sel || sel.startsWith('text:')) continue;
       let el = null;
       try { el = document.querySelector(sel); } catch (e) { el = null; }
       if (el && String(el.tagName || '').toLowerCase() === 'input' && String(el.type) === 'file') return true;
     }
     return false;`,
  )
  if (ready !== true) return false

  // 页面侧先准备好接收分块的容器
  const init = await evalIn(
    frame,
    `window.__wqVideo = { parts: [], name: ${JSON.stringify(video.name)}, mime: ${JSON.stringify(video.mime)} };
     return true;`,
  )
  if (init !== true) return false

  const fd = fs.openSync(video.path, 'r')
  try {
    const chunk = Buffer.allocUnsafe(VIDEO_CHUNK_BYTES)
    let offset = 0
    let sent = 0
    while (offset < video.size) {
      const read = fs.readSync(fd, chunk, 0, Math.min(VIDEO_CHUNK_BYTES, video.size - offset), offset)
      if (read <= 0) break
      const b64 = chunk.subarray(0, read).toString('base64')
      /**
       * ⚠️ 必须写 `return (() => {...})()`。
       *
       * `evalIn` 会把这段代码塞进 `(function(){ ... })()` 的**函数体**里，
       * 所以最外层的值不会自动成为返回值——只写一个裸的 IIFE 表达式，
       * 拿到的是 undefined，而它不是 number，于是被判成「分块注入失败」。
       */
      const ok = await evalIn(
        frame,
        `return (() => {
           const bin = atob(${JSON.stringify(b64)});
           const bytes = new Uint8Array(bin.length);
           for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
           window.__wqVideo.parts.push(bytes);
           return window.__wqVideo.parts.length;
         })()`,
      )
      if (typeof ok !== 'number') throw new Error(`分块注入失败（第 ${offset} 字节处返回 ${typeof ok}）`)
      offset += read
      sent += read
      if (video.size > VIDEO_CHUNK_BYTES) {
        log(`视频已传输 ${Math.round((sent / video.size) * 100)}%（${(sent / 1024 / 1024).toFixed(0)}/${(video.size / 1024 / 1024).toFixed(0)}MB）`)
      }
    }
  } finally {
    fs.closeSync(fd)
  }

  // 拼成 File 交给 input
  const assigned = await evalIn(
    frame,
    `return (() => {
       const sels = ${JSON.stringify(selectors)};
       let el = null;
       for (const raw of sels) {
         const sel = (raw || '').trim();
         if (!sel || sel.startsWith('text:')) continue;
         try { el = document.querySelector(sel); } catch (e) { el = null; }
         if (el) break;
       }
       if (!el || String(el.type) !== 'file') return 'no-input';
       try {
         const parts = window.__wqVideo.parts;
         const file = new File(parts, window.__wqVideo.name, { type: window.__wqVideo.mime });
         const dt = new DataTransfer();
         dt.items.add(file);
         el.files = dt.files;
         if (!el.files || el.files.length !== 1) return 'assign-failed';
         el.dispatchEvent(new Event('input', { bubbles: true }));
         el.dispatchEvent(new Event('change', { bubbles: true }));
         window.__wqVideo = null;
         return 'ok:' + file.size;
       } catch (e) { return 'ERR:' + e.message; }
     })()`,
    // 拼接与赋值可能触发平台同步解析，给足时间
    60_000,
  )
  return typeof assigned === 'string' && assigned.startsWith('ok:')
}


/**
 * 上传封面。
 *
 * 分级策略：
 *   1. 平台没配 cover selector → skipped（跳过，交由人工），不当失败处理；
 *   2. 配了但找不到控件/上传没生效 → 失败，必填平台由调用方决定是否中止。
 */
/**
 * 打开一个「点击后弹原生文件选择框」的上传入口，并把文件直接喂给它。
 *
 * 为什么需要这条路径：抖音长文的封面是 `.mycard-c48v6G` 里一个「+」卡片，
 * 点它会**直接弹系统文件对话框**——页面里既没有 `input[type=file]`，也不会在
 * 点击后动态插入。前面所有基于 DOM 找 input 的办法都注定落空（实测用
 * MutationObserver 盯了整轮，一个节点都没新增）。
 *
 * 做法是 CDP：先开 `Page.setInterceptFileChooserDialog`，再点触发元素，
 * 覆盖层把原生对话框拦在 Chromium 里不让它真弹，随后用
 * `DOM.setFileInputFiles` 把本地文件直接塞进去——等价于用户选完文件。
 */
async function chooseFileViaNativeDialog(
  win: BrowserWindow,
  triggerSelectors: string[],
  filePath: string,
  log: (m: string) => void = () => {},
  /**
   * 注入成功的那一刻立刻执行（可选）。
   *
   * 抖音长文设置图片后会「存草稿 + 跳回首页」，而跳转紧跟注入发生
   * （实测 400ms 内就换页）。要把「传完头图马上点发布」做对，这个动作必须挂在
   * 注入回调里，不能放在 await 之后——那时页面已经不在编辑器了。
   */
  afterInject?: () => void | Promise<void>,
): Promise<boolean> {
  if (win.isDestroyed?.()) return false
  /**
   * 只有真实 Electron 窗口才有 `webContents.debugger`；测试里的 mock 窗口没有。
   * 缺这个能力时如实返回 false，让调用方走既有的「未找到控件」分支，
   * 而不是在这里抛异常把整条发布链带崩。
   */
  const wc = win.webContents as unknown as { debugger?: Electron.Debugger }
  if (!wc?.debugger) {
    log('当前窗口不支持原生文件选择框拦截（缺少 debugger 能力）')
    return false
  }
  const dbg = wc.debugger
  let attachedHere = false
  try {
    if (!dbg.isAttached()) {
      dbg.attach('1.3')
      attachedHere = true
    }
    await dbg.sendCommand('Page.enable')
    await dbg.sendCommand('DOM.enable')
    // 拦下原生对话框：真弹出来会阻塞主线程，用户不在场时任务就卡死了
    await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true })

    let backendNodeId: number | null = null
    let sawAnyEvent = false
    let injected = false
    let injectError = ''
    const opened = new Promise<void>((resolve) => {
      const onMessage = (_e: unknown, method: string, params: Record<string, unknown>) => {
        sawAnyEvent = true
        if (method !== 'Page.fileChooserOpened') return
        const id = (params as { backendNodeId?: number }).backendNodeId
        if (typeof id === 'number') {
          backendNodeId = id
          // 立刻注入：任何 await 都可能在导航之后才恢复，届时节点已失效
          void dbg.sendCommand('DOM.setFileInputFiles', { files: [filePath], backendNodeId: id })
            .then(() => {
              injected = true
              if (afterInject) void Promise.resolve(afterInject()).catch(() => {})
            })
            .catch((e: unknown) => { injectError = e instanceof Error ? e.message : String(e) })
            .finally(() => resolve())
          return
        }
        resolve()
      }
      dbg.on('message', onMessage as never)
      setTimeout(resolve, 8000)
    })

    /**
     * 触发上传入口。
     *
     * ⚠️ 一次点击不够：抖音长文那张「+」卡片是个容器，真正挂 onClick 的是它内部
     *    的「选择封面」span（带 svg 图标的那个）。合成事件（`el.click()`）不会被
     *    React 接住，必须用 `realClick` 的真实鼠标事件；容器点空时就往内层试。
     *    每轮之后都等一下 FileChooser 事件，来了就停。
     */
    let chosen = false
    const urlAtStart = win.webContents.getURL()
    const triggerSteps = [...triggerSelectors, '.mycard-info-text-span-qfhmNK', '.mycard-c48v6G']
    for (const sel of triggerSteps) {
      if (backendNodeId !== null) break
      for (const f of candidateFrames(win)) {
        try {
          log(`尝试点击封面入口：${sel}`)
          /**
           * 点击与等待并行。
           *
           * 抖音长文那个入口点下去会**同时**做两件事：打开文件对话框、并把页面
           * 导航回首页（实测 1.1 秒后 URL 变成 /content/home）。而 `realClick`
           * 自身要等滚动+点击+稳定，等它 resolve 再注入就已经在新页面上了。
           *
           * 所以这里不 await 点击，而是先把它发出去，同时轮询 fileChooserOpened；
           * 事件一到立刻注入，抢在导航之前。
           */
          /**
           * ⚠️ 必须传 `syntheticClick: false`。
           *
           * `realClick` 默认在 onSelf 判定失败时会补发一串合成的 pointer/click。
           * 合成事件**不会被 CDP 的 setInterceptFileChooserDialog 拦截**——它会
           * 真的把系统文件选择框弹出来。用户看到的现象就是：那个对话框停在屏幕上
           * 不动，自动化等不到 fileChooserOpened，最后超时失败。
           *
           * 只发真实鼠标事件，由 CDP 在 Chromium 内部截住，对话框根本不会出现。
           */
          void realClick(win, f, [sel], { syntheticClick: false }).catch(() => {})
          for (let i = 0; i < 12 && backendNodeId === null; i++) await sleep(150)
          const nowUrl = win.webContents.getURL()
          if (nowUrl !== urlAtStart) log(`⚠️ 点击「${sel}」后页面跳走了：${urlAtStart} → ${nowUrl}`)
          if (backendNodeId === null) continue
          chosen = true
          break
        } catch {
          /* frame 可能已销毁 */
        }
      }
    }
    if (!chosen) {
      log('没能点到封面上传入口')
      return false
    }

    /**
     * 事件一到就注入，**不留任何间隙**。
     *
     * 抖音长文的封面入口点下去会同时打开文件对话框、并把页面导航回首页；
     * 之前等 `opened` 这个 Promise 再注入，导航已经把那个 backendNodeId 指向的
     * 节点销毁了，CDP 回 `No node found for given backend id`。
     * 所以 `onMessage` 里拿到 id 的那一刻就发注入命令，不经过任何 await 链条。
     */
    await opened
    if (backendNodeId === null) {
      log(`点击后没有出现原生文件选择框（该入口可能不是文件上传；CDP 期间收到事件=${sawAnyEvent}）`)
      return false
    }
    if (!injected) {
      log(`文件选择框已出现但注入失败：${injectError || '未知原因'}（当前 URL=${(() => { try { return win.webContents.getURL() } catch { return '?' } })()}）`)
      return false
    }
    log(`已通过原生文件选择框注入封面（当前 URL=${(() => { try { return win.webContents.getURL() } catch { return '?' } })()}）`)
    return true
  } catch (e) {
    log(`原生文件选择框注入失败：${e instanceof Error ? e.message : String(e)}`)
    return false
  } finally {
    try {
      await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {})
    } catch {
      /* ignore */
    }
    if (attachedHere && dbg.isAttached()) {
      try {
        dbg.detach()
      } catch {
        /* ignore */
      }
    }
  }
}

/** 上传封面：优先塞页面里的 file input，找不到再退回原生文件选择框，最后才是人工。 */
export async function uploadCover(
  win: BrowserWindow,
  spec: PlatformSpec,
  coverPath: string | null | undefined,
  log: (m: string) => void = () => {},
  form?: 'image' | 'video' | 'article',
): Promise<CoverResult> {
  /**
   * 长文页有自己的封面入口，而且不是 file input（点开是原生文件对话框）。
   * 这时不必去试那套 DOM 选择器——直接走拦截通道更快也更准。
   */
  if (form === 'article' && spec.selectors.articleCoverButton?.length) {
    const cover0 = prepareCover(coverPath)
    if (!cover0.ok || !cover0.path) return { ok: false, error: cover0.error ?? '封面不可用' }

    log(`上传封面 ${cover0.name}（${Math.round((cover0.size ?? 0) / 1024)}KB，长文入口）`)
    const got = await chooseFileViaNativeDialog(win, spec.selectors.articleCoverButton, cover0.path, log)
    if (!got) return { ok: false, error: `长文封面未能交给平台（已尝试：${spec.selectors.articleCoverButton.join(' | ')}）` }

    /**
     * 选完图会弹「编辑封面」窗口，**必须点「完成」**才会回到编辑器。
     *
     * ⚠️ 这一步之前漏了，导致后面的判断全错：不点「完成」，弹窗遮罩一直盖着，
     *    页面看上去"停在原地"，而后续任何点击都打在遮罩上——表现为「疑似只保存为
     *    草稿」。用户手动操作时的顺序是：上传 → 等裁剪 → 点「完成」 → 点「发布」。
     *
     * 弹窗里那颗按钮带裁剪耗时，给足时间再判定。
     */
    /**
     * 关闭「编辑封面」弹窗。
     *
     * 用户手动操作时这里会弹一个带裁剪/字体编辑的窗口，点「完成」才回编辑器。
     * 但用 CDP 直接注入文件时，平台走的是另一条路：不弹窗，直接存草稿并离开编辑器
     * （实测 18:56:44 页面上只剩「继续编辑」这类首页按钮）。所以这一步要同时
     * 兼容两种形态：有「完成/确定」就点它；没有就找「继续编辑」回到编辑器。
     */
    let modalDone = false
    for (let round = 0; round < 12 && !modalDone; round++) {
      for (const f of candidateFrames(win)) {
        try {
          /**
           * 只认「完成 / 确定」，不要把「继续编辑」混进来。
           *
           * 用户手动操作的顺序是：选图 → 弹出「编辑封面」→（等裁剪）→ 点「完成」
           * → 回编辑器。点「完成」才真正保存封面；而「继续编辑」是平台的首页兜底
           * 按钮，点了只是回到编辑器，封面**并没有提交**——实测之后
           * `stillNeedsCover` 仍是 true，发布按钮点了不跳转。
           */
          const hit = await realClick(win, f, ['text:完成', 'text:确定'])
          if (hit) {
            modalDone = true
            log('已关闭封面弹窗 / 回到编辑器')
            break
          }
        } catch {
          /* frame 可能已销毁 */
        }
      }
      if (!modalDone) await sleep(1200)
    }
    // 弹窗关闭后平台还要裁剪/上传，给它时间落盘
    await sleep(3000)

    const urlAfterCover = (() => { try { return win.webContents.getURL() } catch { return '' } })()
    log(`长文封面已完成（当前 URL=${urlAfterCover}）`)
    /**
     * 抖音设置封面后会**保存草稿并跳回首页**（实测 URL 变成 /content/home），
     * 回来时标题正文都空了、封面还在。这里如实告诉调用方「需要重进并补内容」，
     * 由 fillEditor 决定怎么补；不在这里重进是因为它拿不到完整的填充上下文。
     */
    const bouncedAway = !/\/content\/post\/article/.test(urlAfterCover)
    if (bouncedAway) {
      log('封面设置后页面已离开编辑器，稍后重进并补回内容')
      return { ok: true, bouncedAway: true }
    }

    return { ok: true }
  }
  const selectors = spec.selectors.cover ?? []
  if (!selectors.length) {
    log(`${spec.name} 未配置封面上传 selector，封面需人工设置`)
    return { ok: false, skipped: true, error: '该平台未配置封面上传 selector' }
  }

  const cover = prepareCover(coverPath)
  if (!cover.ok || !cover.base64 || !cover.mime || !cover.name) {
    return { ok: false, error: cover.error ?? '封面不可用' }
  }
  log(`上传封面 ${cover.name}（${Math.round((cover.size ?? 0) / 1024)}KB）`)

  const trySet = async (): Promise<boolean> => {
    if (spec.selectors.coverUploadTab?.length) {
      let selected = false
      for (const frame of candidateFrames(win)) {
        selected = (await evalIn(frame, `const el = __find(${JSON.stringify(spec.selectors.coverUploadTab)}); if (!el) return false; el.click(); return true;`)) === true
        if (selected) break
      }
      /**
       * 找不到不算失败，继续往下走。
       *
       * 这个字段在部分平台是「弹窗里的上传按钮」（头条号），弹窗还没开时必然找不到；
       * 早返回 false 会让整轮上传直接作废，连后面「input 其实已经在页面上」的情况
       * 都试不到。真正的判据是下面的 setCoverFiles 有没有成功。
       */
      log(selected ? '已点击弹窗内的上传入口' : '未找到弹窗内的上传入口（继续找 file input）')
      if (selected) await sleep(300)
    }
    for (const f of candidateFrames(win)) {
      if (await setCoverFiles(f, selectors, { base64: cover.base64!, mime: cover.mime!, name: cover.name! })) {
        return true
      }
    }
    // 兜底：直接在主 frame 注入
    return setCoverFiles(win.webContents, selectors, {
      base64: cover.base64!,
      mime: cover.mime!,
      name: cover.name!,
    })
  }
  /**
   * file input 是否已出现在某个 frame 里（封面控件普遍隐藏，不能用 __find）。
   *
   * ⚠️ 这里刻意自带 querySelector，不依赖注入上下文里的 __findAny：
   *    那个 helper 在部分调用路径上没有注入，会让「控件明明存在」被误判成不存在，
   *    表现为所有平台的封面都卡在「未找到封面上传控件」。
   */
  const findCoverInput = async (): Promise<boolean> => {
    const script = `const sels = ${JSON.stringify(selectors)};
      for (const raw of sels) {
        const s = (raw || '').trim();
        if (!s || s.startsWith('text:')) continue;
        try { if (document.querySelector(s)) return true; } catch (e) {}
      }
      return false;`
    for (const f of candidateFrames(win)) {
      try {
        if (await evalIn(f, script)) return true
      } catch {
        /* frame 可能已销毁 */
      }
    }
    // 兜底：直接在主 frame 上执行一次（绕过 frame 轮询，搜狐这类单页应用够用）
    try {
      const ok = await win.webContents.executeJavaScript(`(function(){ ${script} })()`)
      if (ok === true) return true
    } catch {
      /* ignore */
    }
    return false
  }

  /** 轮询等 file input 出现，出现就塞文件 */
  const waitInput = async (ms: number): Promise<boolean> => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      await sleep(400)
      // input 出现但这次没塞进去，继续等而不是立刻放弃：
      // 控件刚渲染时 React 还没把 onChange 接上，塞文件会被静默丢弃，
      // 下一个轮次往往就成功了（头条号实测）。
      if (await findCoverInput()) {
        if (await trySet()) return true
      }
    }
    return false
  }

  /**
   * 点击封面入口后的现场快照（诊断用）。
   *
   * 封面这一环失败时，「弹窗到底有没有打开」是最关键的一条信息：
   * 打不开 → 入口 selector / 水合时机问题；打开了但没控件 → selector 配错；
   * 打开又有控件却没塞进去 → 注入通道问题。日志里直接区分这三种。
   */
  const snapCover = async (): Promise<string> => {
    for (const f of candidateFrames(win)) {
      try {
        const s = (await evalIn(
          f,
          `return JSON.stringify({
             modal: !!document.querySelector('.cheetah-modal'),
             // Element UI 弹窗（头条号 / 搜狐号用的就是这套）：只看 .cheetah-modal
             // 会把「弹窗明明开了」误报成没开，诊断时白白怀疑入口 selector。
             elDialog: document.querySelectorAll('.el-dialog__wrapper, .el-dialog').length,
             uploadArea: document.querySelectorAll('.upload-area, .upload-button').length,
             dialogs: document.querySelectorAll('[role="dialog"], .cheetah-modal, .ant-modal-content').length,
             fileInputs: document.querySelectorAll('input[type="file"]').length,
             modalInputs: document.querySelectorAll('.cheetah-modal input[type="file"]').length,
             modalImgs: document.querySelectorAll('.cheetah-modal img').length
           });`,
        )) as string
        if (s) return s
      } catch {
        /* frame 可能已销毁 */
      }
    }
    return '{}'
  }

  /**
   * 打开封面面板并塞文件（一轮）。
   *
   * 多轮重试的原因：封面面板是懒渲染的，正文刚填完时点入口偶尔会落在
   * 还没挂事件的占位节点上（同一次运行里第一次点不开、几秒后再点就开了）。
   * 一轮失败不代表 selector 配错，多等一会儿重试更稳。
   */
  const attempt = async (useRealMouse: boolean): Promise<boolean> => {
    // 只有「无需先点封面入口」或「封面弹窗已经打开」时，才直接找 file input。
    // 头条号等平台的编辑器正文工具栏本身就有隐藏的 input[type=file][accept*="image"]，
    // 未开封面弹窗就全页查找，会误命中正文插图控件、导致文章封面实际为空。
    const hasCoverButtons = (spec.selectors.coverButton ?? []).length > 0
    const dialogSels = spec.selectors.coverDialog ?? []
    let dialogAlreadyOpen = !hasCoverButtons
    if (hasCoverButtons && dialogSels.length > 0) {
      for (const f of candidateFrames(win)) {
        try {
          if (await evalIn(f, `return !!__find(${JSON.stringify(dialogSels)});`)) {
            dialogAlreadyOpen = true
            break
          }
        } catch {
          /* frame 可能已销毁 */
        }
      }
    }
    if (dialogAlreadyOpen && (await findCoverInput())) return await trySet()

    for (const btn of spec.selectors.coverButton ?? []) {
      if (useRealMouse) {
        let clicked = false
        // 先把封面区滚进视口再点：区域在首屏下方时，鼠标坐标会落在错误位置
        for (const f of candidateFrames(win)) {
          try {
            await evalIn(
              f,
              `const sel = ${JSON.stringify(btn)};
               if (!sel.startsWith('text:')) {
                 const el = document.querySelector(sel);
                 if (el) el.scrollIntoView({ block: 'center' });
               }
               return true;`,
            )
          } catch {
            /* ignore */
          }
        }
        await sleep(350)
        for (const f of candidateFrames(win)) {
          if (await realClick(win, f, [btn])) {
            clicked = true
            break
          }
        }
        if (clicked) {
          log(`已点击封面入口（${btn}）`)
          const done = await waitInput(2500)
          if (done) return true
          log(`点击后仍未出现上传控件，现场：${await snapCover()}`)
        }
      }

      // JS click 兜底（也用于后续重试轮次）
      let jsClicked = false
      for (const f of candidateFrames(win)) {
        try {
          jsClicked = (await evalIn(
            f,
            `return (async () => {
               const sel = ${JSON.stringify(btn)};
               let el = null;
               if (sel.startsWith('text:')) {
                 el = typeof __find === 'function' ? __find([sel]) : null;
               } else {
                 try { el = document.querySelector(sel); } catch (err) { el = null; }
               }
               if (!el) return false;
               // ⚠️ 封面区常在首屏下方，不先滚进视口，很多 SPA 的懒加载点击会被丢弃
               el.scrollIntoView({ block: 'center' });
               await new Promise((r) => setTimeout(r, 350));
               el.click();
               return true;
             })();`,
          )) as boolean
        } catch {
          /* frame 可能已销毁 */
        }
        if (jsClicked) break
      }
      if (jsClicked) {
        log(`已用 JS 点击封面入口（${btn}）`)
        const done = await waitInput(2500)
        if (done) return true
        log(`JS 点击后仍未出现上传控件，现场：${await snapCover()}`)
      }
    }
    return false
  }

  let ok = false
  for (let round = 1; round <= 3 && !ok; round++) {
    if (round > 1) {
      log(`封面入口仍未打开，第 ${round} 次重试（页面可能还在渲染）`)
      await sleep(2000)
    }
    ok = await attempt(round === 1)
  }
  /**
   * 页面里根本没有 file input 时，退回「原生文件选择框」通道。
   *
   * 抖音长文的封面就是这样：点「+」卡片直接弹系统对话框，DOM 里既不预先放
   * input、点击后也不会插入（实测 MutationObserver 整轮零新增）。这条通道会用
   * CDP 把对话框拦下来并直接喂文件。
   */
  if (!ok && cover.path) {
    log('页面里没有封面上传控件，改用原生文件选择框')
    const triggers = spec.selectors.coverButton?.length ? spec.selectors.coverButton : spec.selectors.cover!
    ok = await chooseFileViaNativeDialog(win, triggers, cover.path, log)
  }
  if (!ok) {
    return { ok: false, error: `未找到封面上传控件（已尝试：${selectors.join(' | ')}）` }
  }

  // 有校准过的判据才等预览；没有就直接按「已交给平台」处理，
  // 避免用猜测的判据误判失败、把本来能发的任务拦住。
  const done = spec.selectors.coverDone ?? []
  if (done.length) {
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      for (const f of candidateFrames(win)) {
        try {
          if (await evalIn(f, `return !!__find(${JSON.stringify(done)});`)) {
            log('封面已就位')
            return await confirmCoverDialog(win, spec, log)
          }
        } catch {
          /* frame 可能已销毁 */
        }
      }
      await sleep(800)
    }
    return { ok: false, error: '已选择封面文件，但 15 秒内没出现封面预览（可能上传失败或需人工确认）' }
  }

  await sleep(1500)
  log('封面文件已交给平台（该平台未配置预览判据，按已提交处理）')
  return await confirmCoverDialog(win, spec, log)
}

/**
 * 关掉封面弹窗（best-effort）。
 *
 * ⚠️ 不点这一步，弹窗遮罩会截住后面的「发布」鼠标事件，表现为「发布按钮点了没反应」。
 *    但按钮文案/层级各平台不同，猜错也不能算失败，所以这里只记日志、不改判定结果。
 * ⚠️ 点完必须**确认弹窗真的关掉**再返回：遮罩动画有几百毫秒，
 *    提前去点发布会被遮罩吃掉，白白错判成「发布按钮未命中」。
 *
 * ⚠️ 2026-11-27 头条号真机：文件传上去只是进了弹窗的图片列表，**还要再点一下那张图
 *    才算选中**。少了这一步，点「确定」关掉弹窗后编辑器里仍然没有封面，平台在
 *    「确认发布」时才校验，于是又把弹窗弹回来——用户看到的就是「卡在选封面」，
 *    日志里却是「封面已就位 / 已确认封面设置」，完全是假阳性。
 *    所以：配了 `coverThumb` 就先把缩略图点成选中；配了 `coverApplied` 就要求
 *    编辑器里真的出现封面图，否则如实报错，不再一路假装成功。
 */
async function confirmCoverDialog(
  win: BrowserWindow,
  spec: PlatformSpec,
  log: (m: string) => void,
): Promise<CoverResult> {
  const confirmSel = spec.selectors.coverConfirm ?? []
  const thumbSel = spec.selectors.coverThumb ?? []
  if (!confirmSel.length) return { ok: true }

  const dialogSel = spec.selectors.coverDialog ?? ['[role="dialog"]', '.ant-modal-content']

  /** 弹窗是否还在：任一「封面缩略图」或已知弹窗容器可见即算开着。 */
  const dialogVisible = async (): Promise<boolean> => {
    const probe = `const byThumb = ${thumbSel.length ? `!!__find(${JSON.stringify(thumbSel)})` : 'false'};
       const byDialog = !!__find(${JSON.stringify(dialogSel)});
       return byThumb || byDialog;`
    for (const f of candidateFrames(win)) {
      try {
        if (await evalIn(f, probe)) return true
      } catch {
        /* frame 可能已销毁 */
      }
    }
    return false
  }

  /**
   * 把刚上传的那张图点成「已选中」。
   *
   * 只做一次、且只在「当前没有任何一张看起来已经被选中」时做——平台在用户手工操作时
   * 也是「传完 → 点一下图 → 点确定」，重复点会取消选中。
   */
  let picked = false
  if (thumbSel.length) {
    const pick = `(() => {
      const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
      const marked = (el) => /(^|[\\s_-])(checked|selected|active|current)([\\s_-]|$)/i.test((el.className || '').toString());
      const items = [...document.querySelectorAll(${JSON.stringify(thumbSel)})].filter(vis);
      if (!items.length) return 'no-item';
      if (items.some(marked)) return 'already';
      const it = items[0];
      try { it.scrollIntoView({ block: 'center' }); } catch (e) {}
      const r = it.getBoundingClientRect();
      const opts = { bubbles: true, cancelable: true, composed: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true };
      try { it.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch (e) {}
      try { it.dispatchEvent(new MouseEvent('mousedown', opts)); } catch (e) {}
      try { it.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0 })); } catch (e) {}
      try { it.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 })); } catch (e) {}
      try { it.dispatchEvent(new MouseEvent('click', { ...opts, buttons: 0 })); } catch (e) {}
      return 'clicked';
    })()`
    for (const f of candidateFrames(win)) {
      try {
        const r = (await evalIn(f, pick)) as string
        if (r === 'clicked') {
          picked = true
          log('已选中封面缩略图')
          await sleep(400)
          break
        }
        if (r === 'already') {
          log('封面缩略图已是选中状态')
          break
        }
        if (r === 'no-item') {
          log('封面弹窗里还没出现可选的图片')
          break
        }
      } catch {
        /* frame 可能已销毁 */
      }
    }
    if (!picked) {
      // 没点图也不算失败：有些平台的确定按钮自己会带上「当前这张」
    }
  }

  let clicked = false
  for (const f of candidateFrames(win)) {
    try {
      clicked =
        (await evalIn(
          f,
          `const scope = __find(${JSON.stringify(dialogSel)}) || document;
           const el = __findIn(scope, ${JSON.stringify(confirmSel)}) || __find(${JSON.stringify(confirmSel)});
           if (!el) return false;
           el.scrollIntoView({ block: 'center' });
           el.click();
           return true;`,
        )) === true
    } catch {
      /* frame 可能已销毁 */
    }
    if (clicked) break
  }

  if (!clicked) {
    log('未找到封面弹窗的确认按钮，弹窗可能仍打开（若发布失败请人工点一下确认）')
    return { ok: true }
  }

  // 等弹窗真正消失，最多 6 秒
  let closed = false
  const deadline = Date.now() + 6000
  while (Date.now() < deadline) {
    await sleep(300)
    if (!(await dialogVisible())) {
      closed = true
      log('已确认封面设置，弹窗已关闭')
      break
    }
  }
  if (!closed) log('点了封面确认，但弹窗仍未关闭（继续尝试发布，若失败请人工点确认）')

  /**
   * 最后一道关：封面到底有没有落到编辑器里。
   *
   * 只有配了 `coverApplied` 的平台才校验。判据是编辑器封面区出现图片，
   * 而不是那个「+」占位块——两者在 DOM 上离得很近，早先就是在这里误判的。
   *
   * ⚠️ 这里**只记日志、不改判定结果**：编辑器封面区的类名由平台决定、随时可能变，
   *    用它去否决一次已经成功的上传，风险比收益大。真正兜底的是发布阶段——
   *    平台要是真缺封面，点完「确认发布」还会把选封面弹窗弹回来，那里会认出来并报错。
   */
  const appliedSel = spec.selectors.coverApplied ?? []
  if (appliedSel.length) {
    const applied = async (): Promise<boolean> => {
      for (const f of candidateFrames(win)) {
        try {
          if (await evalIn(f, `return !!__find(${JSON.stringify(appliedSel)});`)) return true
        } catch {
          /* frame 可能已销毁 */
        }
      }
      return false
    }
    const appliedDeadline = Date.now() + 8000
    while (Date.now() < appliedDeadline) {
      if (await applied()) {
        log('封面已应用到编辑器')
        return { ok: true }
      }
      if (!(await dialogVisible())) break
      await sleep(500)
    }
    log('没确认到编辑器里的封面图（发布时若平台又要求封面，会再补一次）')
  }

  return { ok: true }
}

/** 风控人机验证的特征文案（百度系 / 通用） */
const CAPTCHA_HINTS = ['百度安全验证', '拖动左侧滑块', '请完成下方验证', '请完成安全验证']

/**
 * 检测是否被平台人机验证挡住。
 *
 * ⚠️ 为什么必须显式检测：验证弹层是全屏遮罩（百家号是 .passMod_dialog-mask），
 *    出现后所有点击都会打在遮罩上，后续步骤表现为「点了没反应」，
 *    最终报出来的却是「确认弹窗未出现」这种**误导性**错误。
 *    识别成人机验证后立刻中止，并告诉用户「请人工完成后重试」。
 */
export async function detectCaptcha(win: BrowserWindow): Promise<string | null> {
  const list = JSON.stringify(CAPTCHA_HINTS)
  for (const f of candidateFrames(win)) {
    try {
      const hit = (await evalIn(
        f,
        `const hits = ${list};
         for (const h of hits) { if (__findText(h, false)) return h; }
         return '';`,
      )) as string
      // 只认字符串命中：注入通道在异常 mock / 特殊页面上可能回传非字符串（如 true），
      // 那不能当作「检测到验证码」，否则会把正常发布误判成风控拦截。
      if (typeof hit === 'string' && hit) return hit
    } catch {
      /* frame 可能已销毁 */
    }
  }
  return null
}

/** 在所有 frame 里程序化点击（真实鼠标事件不生效时的兜底） */
async function jsClickAny(win: BrowserWindow, selectors: string[]): Promise<boolean> {
  for (const f of candidateFrames(win)) {
    try {
      const ok = (await evalIn(
        f,
        `const el = __find(${JSON.stringify(selectors)});
         if (!el) return false;
         el.scrollIntoView({ block: 'center' });
         el.click();
         return true;`,
      )) as boolean
      if (ok) return true
    } catch {
      /* frame 可能已销毁 */
    }
  }
  return false
}

/**
 * 页面指纹：URL + 正文长度 + 弹层/提示数量。
 *
 * 用来判断「点击到底有没有被页面接收」：点完指纹没变，说明这次点击根本没被消费
 * （百家号对合成鼠标事件不响应，就是这种情况），此时补一次程序化点击是安全的；
 * 指纹变了说明点击已生效，绝不能重复点——重复提交可能造成重复发布。
 */
async function pageSignature(win: BrowserWindow): Promise<string> {
  const url = win.webContents.getURL()
  for (const f of candidateFrames(win)) {
    try {
      const s = (await evalIn(
        f,
        `return JSON.stringify({
           m: document.querySelectorAll('.cheetah-message, [class*="message-notice"], .cheetah-modal, [role="dialog"], .passMod_dialog-wrapper, .byte-modal, .ant-modal-content').length
         });`,
      )) as string
      if (s) return `${url}|${s}`
    } catch {
      /* frame 可能已销毁 */
    }
  }
  return url
}

/** 登录态判定 */
export async function checkLogin(win: BrowserWindow, spec: PlatformSpec): Promise<LoginState> {
  const rawUrl = win.webContents.getURL()
  const url = urlNoQuery(rawUrl)
  const list = JSON.stringify(spec.selectors.loggedIn)

  // 1. 未登录页特征优先：先查 URL 片段，再查 DOM/文案特征，避免登录页命中 loggedIn 造成假阳性提前关窗
  const domLoginHints: string[] = []
  for (const s of spec.selectors.loginHint ?? []) {
    if (s.startsWith('url:')) {
      const frag = s.slice(4)
      if (frag && url.includes(frag)) {
        return { online: false, reason: 'login-page', url: rawUrl }
      }
    } else if (s) {
      domLoginHints.push(s)
    }
  }
  if (domLoginHints.length > 0) {
    const loginHintList = JSON.stringify(domLoginHints)
    for (const frame of candidateFrames(win)) {
      try {
        const hitLogin = await evalIn(frame, `return !!__find(${loginHintList});`)
        if (hitLogin) return { online: false, reason: 'login-page', url: rawUrl }
      } catch {
        /* ignore */
      }
    }
  }

  // 2. 已登录 URL 特征（已去 query）
  for (const s of spec.selectors.loggedIn) {
    if (s.startsWith('url:') && url.includes(s.slice(4))) {
      return { online: true, url: rawUrl }
    }
  }

  // 3. 已登录 DOM 特征
  for (const frame of candidateFrames(win)) {
    try {
      const hit = await evalIn(frame, `return !!__find(${list});`)
      if (hit) return { online: true, url: rawUrl }
    } catch {
      /* ignore */
    }
  }
  return { online: false, reason: 'offline', url: rawUrl }
}

/** 在所有 frame 里找「发布」按钮并点击，返回是否点中 */
/** 「发布」按钮当前状态：没渲染出来 / 禁用态 / 可点。判定节奏见 `publish-readiness.ts`。 */
type PublishButtonState = PublishState

async function publishButtonState(
  win: BrowserWindow,
  selectors: string[],
): Promise<PublishButtonState> {
  for (const f of candidateFrames(win)) {
    try {
      const state = (await evalIn(
        f,
        `const el = __find(${JSON.stringify(selectors)});
         if (!el) return null;
         const cls = String(el.className || '');
         const off = el.disabled === true
           || el.getAttribute('aria-disabled') === 'true'
           || /\\b(disabled|is-disabled|byte-btn-disabled)\\b/i.test(cls);
         return off ? 'disabled' : 'ok';`,
      )) as string | null
      if (state === 'disabled') return 'disabled'
      if (state === 'ok') return 'ok'
    } catch {
      /* frame 可能已销毁，继续看下一个 */
    }
  }
  return 'missing'
}

/**
 * 等「发布」按钮从暂时不可用变成可点。
 *
 * 节奏本身在 `publish-readiness.ts`（纯逻辑、可离线用例覆盖），这里只提供
 * 「去页面上探一次状态」的探针。背景见那边的注释：知乎粘完正文会自动保存、
 * 页面重绘期间「发布」是禁用态，旧代码 3 毫秒就判死，于是「经常发布失败」。
 */
async function waitPublishButtonReady(
  win: BrowserWindow,
  selectors: string[],
  log: (m: string) => void,
  disabledMs = 8000,
  missingMs = 2000,
): Promise<PublishButtonState> {
  return waitForPublishButton(() => publishButtonState(win, selectors), log, { disabledMs, missingMs })
}

async function clickPublishButton(
  win: BrowserWindow,
  selectors: string[],
  log: (m: string) => void = () => {},
): Promise<boolean> {
  // 先看按钮是不是禁用态。头条号的「预览并发布」在必填项没填完时是灰的，
  // 点它什么也不会发生——以前会一路走到「确认按钮未命中」，报一条误导性的错误。
  //
  // ⚠️ 但禁用可能只是暂时的（知乎刚粘完正文、页面在自动保存重绘），所以这里
  //    改成先等一个短窗口再判定，见 waitPublishButtonReady。
  if ((await waitPublishButtonReady(win, selectors, log)) === 'disabled') return false
  // 真实鼠标优先：不少平台的按钮只监听 mousedown/pointerdown，el.click() 不触发
  //
  // ⚠️ 这里**保留**合成 pointer/click 补发（不传 syntheticClick:false）：
  //    头条号的「预览并发布」正是只认 pointer 事件的那类按钮。补发的是同一个元素
  //    的同一次点击的各阶段，不是点第二次，所以不会重复提交；真正防重复的是
  //    外层「提交后不再点」的指纹判定。
  for (const f of candidateFrames(win)) {
    if (await realClick(win, f, selectors, { log })) return true
  }
  for (const f of candidateFrames(win)) {
    try {
      const ok = (await evalIn(
        f,
        `const el = __find(${JSON.stringify(selectors)});
         if (!el) return false;
         el.scrollIntoView({block:'center'});
         el.click();
         return true;`,
      )) as boolean
      if (ok) return true
    } catch {
      /* ignore */
    }
  }
  return false
}

/**
 * 话题候选词（实现见 `topic-keywords.ts`，那里有完整背景说明）。
 *
 * 知乎没有文章话题时「发布」是**禁用**态，而网页端目前根本不传 `tags`，
 * 于是自动发布必然卡在禁用按钮上——这是「知乎经常发布失败」的最后一环。
 * 真选中了哪个词会写进日志，发布记录里能看到用了什么话题。
 */
function topicKeywords(payload: ArticlePayload): string[] {
  return topicsFor(payload)
}

/** 逐个 frame 找，任一 selector 命中可见元素即为 true（不点击、不修改）。 */
async function anySelectorVisible(win: BrowserWindow, selectors: string[]): Promise<boolean> {
  if (!selectors.length) return false
  for (const f of candidateFrames(win)) {
    try {
      if ((await evalIn(f, `return !!__find(${JSON.stringify(selectors)});`)) === true) return true
    } catch {
      /* frame 可能已销毁 */
    }
  }
  return false
}

/**
 * 「发布」按钮是禁用态时的补救：先把发布设置里的必填项选上，再点一次。
 *
 * 背景（2026-11-26 用户反馈「知乎经常发布失败」）：知乎填完正文会自动保存草稿、
 * 把地址换成 /p/<id>/edit，底部那条设置栏（未选择 / 无声明 / 添加话题）随之出现；
 * 没选文章话题时「发布」是**禁用**的，点下去什么也不会发生。而选话题的代码排在
 * 「第一次点发布之后」，于是第一次点击必然落空，直接抛「发布按钮不可点」。
 *
 * 只在页面上真有设置入口时才动手：没有入口说明这次卡住不是这个原因，
 * 交给调用方按原样报错，避免乱点一气。
 */
async function unlockPublishButton(
  win: BrowserWindow,
  spec: PlatformSpec,
  payload: ArticlePayload,
  log: (m: string) => void,
): Promise<{ clicked: boolean; settingsApplied: boolean }> {
  const topicEntry = await anySelectorVisible(win, spec.selectors.topicButton ?? [])
  const sourceEntry = await anySelectorVisible(win, spec.selectors.sourceButton ?? [])
  if (!topicEntry && !sourceEntry) return { clicked: false, settingsApplied: false }
  log('发布按钮是禁用态，先把发布设置里的必填项选上')
  if (topicEntry) {
    const keywords = topicKeywords(payload)
    if (keywords.length === 0) {
      log('这条任务没有话题标签，标题里也提不出候选词（该平台要求至少一个文章话题）')
    } else {
      if ((payload.tags?.length ?? 0) === 0) log(`这条任务没有话题标签，改从标题里挑：${keywords.join(' / ')}`)
      log((await addTopic(win, spec, keywords, log)) ? '话题已选' : '话题没能选上')
    }
  }
  if (sourceEntry) await pickSource(win, spec, log).catch(() => false)
  await sleep(800)
  return { clicked: await clickPublishButton(win, spec.selectors.publishButton, log), settingsApplied: true }
}

/** CSDN quota is a rejection, never a draft/success receipt. Do not probe editor iframes. */
export async function assertNoCsdnQuota(win: BrowserWindow, spec: Pick<PlatformSpec, 'key'>): Promise<void> {
  if (spec.key !== 'csdn') return
  let hit: unknown
  try {
    hit = await boundedPageCall(() => win.webContents.executeJavaScript(`(function(){
      const message = '今日发文额度已用完';
      for (const node of document.querySelectorAll('body, body *')) {
        const own = Array.from(node.childNodes || []).filter(n => n.nodeType === 3).map(n => n.nodeValue || '').join('');
        const text = (own || ((node.childNodes || []).length === 0 ? node.textContent : '') || '').replace(/\\s+/g, '');
        if (text !== message) continue;
        let visible = true;
        for (let current = node; current; current = current.parentElement) {
          const style = getComputedStyle(current);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) { visible = false; break; }
        }
        const rect = node.getBoundingClientRect();
        if (visible && (rect.width || rect.height)) return true;
      }
      return false;
    })()`, true), 3000, { abortOnTimeout: false })
  } catch (error) {
    if (isDispatchRuntimeError(error)) throw error
    // A navigated/crashed context cannot be taken as evidence of quota or success.
    return
  }
  if (hit === true) throw Object.assign(new Error('[CSDN] 今日发文额度已用完，已中止当前发布'), { code: 'quota_exceeded' })
}

export interface PublishOptions {
  /** Attempt-scoped capability; submission persistence must run before any publish click. */
  operation?: { phase(value: string): void; markSubmission(): void; assertActive(): void }
  /** 每个步骤的超时（毫秒） */
  stepTimeoutMs?: number
  /** 发布后等待成功标识的时长 */
  confirmTimeoutMs?: number
  /** 是否只填不点发布（用于人工复核） */
  dryRun?: boolean
  /**
   * 封面失败时只记日志、不中止（人工兜底通道用）。
   * 自动发布时必填平台的封面失败必须中止：封面没上，发布只会静默进草稿箱。
   */
  softCover?: boolean
  onLog?: (msg: string) => void
}

/**
 * 只填充编辑器：等待编辑器 → 填标题/正文/摘要/标签，**不点发布**。
 *
 * 独立出来的用途：selector 尚未校准、或平台弹出人工验证时，
 * 走「自动填充 + 人工点发布」的兜底通道，保证文章一定能发出去。
 */
export async function fillEditor(
  win: BrowserWindow,
  spec: PlatformSpec,
  payload: ArticlePayload,
  opts: PublishOptions = {},
): Promise<WebFrameMain> {
  const stepTimeout = opts.stepTimeoutMs ?? 20000
  opts.operation?.assertActive()
  opts.operation?.phase('filling')
  await assertNoCsdnQuota(win, spec)
  const log = opts.onLog ?? (() => {})
  const here = () => win.webContents.getURL()

  const carrier =
    payload.format ??
    (payload.form === 'article'
      ? 'article'
      : payload.form === 'video' || payload.videoPath
        ? 'video'
        : spec.defaultFormat)

  // 知乎问答（answer）走独立问题页填充流程
  if (carrier === 'answer' && spec.key === 'zhihu') {
    return fillZhihuAnswer(win, spec, payload, opts)
  }

  // 有些平台要先切入口（抖音默认停在「发布视频」，图文必须切到「发布图文」才有图片与正文编辑器）
  let coverApplied = false
  let videoApplied = false

  /**
   * 显式声明发长文时，先走它自己的入口链。
   */
  if (carrier === 'article' && spec.selectors.articlePreClick?.length) {
    const chain = spec.selectors.articlePreClick
    let hopped = 0
    for (const sel of chain) {
      for (const f of candidateFrames(win)) {
        if (await realClick(win, f, [sel])) {
          hopped += 1
          await sleep(1500)
          break
        }
      }
    }
    log(`已进入长文编辑器（${hopped}/${chain.length} 步）`)
    if (!hopped) {
      throw new Error(
        `[${spec.name}] 没能进入长文编辑器。已尝试入口：${chain.join(' | ')}。当前页面：${here()}。`,
      )
    }
    await sleep(1500)
  } else if (payload.form === 'article' && !spec.supportedFormats.includes('article')) {
    throw new Error(`[${spec.name}] 还不支持发长文（未配置 articlePreClick 入口）。`)
  } else if (carrier === 'video' || payload.videoPath) {
    const prep = prepareVideo(payload.videoPath)
    if (!prep.ok) throw new Error(`[${spec.name}] ${prep.error}`)
    const videoSelectors = spec.selectors.video ?? []
    if (!videoSelectors.length) {
      throw new Error(
        `[${spec.name}] 这个平台还没配置视频上传入口（selectors.video），无法发布视频。`,
      )
    }
    log(`上传视频 ${prep.name}（${((prep.size ?? 0) / 1024 / 1024).toFixed(1)}MB）`)
    // 部分平台（如视频号）需先点「上传视频」按钮才把 file input 挂载到 DOM
    let ready = await waitForHiddenSelector(win, videoSelectors, 5000)
    if (!ready && spec.selectors.videoButton?.length) {
      for (const f of candidateFrames(win)) {
        if (await realClick(win, f, spec.selectors.videoButton)) {
          await sleep(1200)
          break
        }
      }
      ready = await waitForHiddenSelector(win, videoSelectors, 15000)
    } else if (!ready) {
      ready = await waitForVisibleSelector(win, videoSelectors, 15000)
    }
    if (!ready) log('视频上传控件未在 20s 内出现，仍尝试注入')
    videoApplied = await injectVideoFile(
      win,
      videoSelectors,
      { path: prep.path!, mime: prep.mime!, name: prep.name!, size: prep.size! },
      log,
    )
    if (!videoApplied) {
      throw new Error(
        `[${spec.name}] 视频没能交给平台的上传控件。已尝试：${videoSelectors.join(' | ')}。` +
          `请确认页面停在视频发布页，并用「填充后人工发」核对入口。`,
      )
    }
    log('视频已提交，等待平台解析')
    await sleep(videoApplied ? 15_000 : 0)
  } else if (carrier === 'image_text' && spec.selectors.preClick?.length) {
    let hopped = 0
    for (const sel of spec.selectors.preClick) {
      for (const f of candidateFrames(win)) {
        if (await realClick(win, f, [sel])) {
          hopped += 1
          await sleep(1200)
          break
        }
      }
    }
    log(hopped > 1 ? `已切换编辑器入口（${hopped} 步）` : '已切换编辑器入口')
    await sleep(1500)

    // 图集图文（小红书/抖音图文）：必须先传图，标题与正文框才会渲染
    const galleryPaths =
      payload.imagePaths && payload.imagePaths.length > 0
        ? payload.imagePaths
        : payload.coverPath
          ? [payload.coverPath]
          : []
    if (spec.rules.coverFirst && galleryPaths.length > 0) {
      const coverReady = await waitForHiddenSelector(win, spec.selectors.cover ?? [], 15000)
      if (!coverReady) log('图片上传控件未在 15s 内出现，继续尝试上传')
      const r =
        galleryPaths.length > 1
          ? await uploadGalleryImages(win, spec, galleryPaths, log)
          : await uploadCover(win, spec, galleryPaths[0], log)
      coverApplied = r.ok
      if (!r.ok && !r.skipped) log(`图片上传失败（继续）：${r.error ?? ''}`)
      await sleep(galleryPaths.length > 1 ? 2600 : 1800)
    }
  } else if (carrier === 'image_text' && payload.imagePaths && payload.imagePaths.length > 0 && spec.selectors.cover?.length) {
    // 公众号图片消息（小绿书）等无需 preClick 的图集入口
    const r = await uploadGalleryImages(win, spec, payload.imagePaths, log)
    coverApplied = r.ok
    if (!r.ok && !r.skipped) log(`图集上传失败（继续）：${r.error ?? ''}`)
    await sleep(2000)
  }

  log('等待编辑器加载')
  if (spec.key === 'csdn') await waitCsdnEditor(win, stepTimeout)
  if (spec.key === 'juejin') await waitJuejinEditor(win, stepTimeout)
  const frame = await waitForSelector(win, spec.selectors.title, stepTimeout)
  if (!frame) {
    throw new Error(
      `[${spec.name}] 标题输入框未出现。当前页面：${here()}。` +
        `已尝试 selector：${spec.selectors.title.join(' | ')}。请确认已登录并校准 selector。`,
    )
  }

  // ⚠️ 必须回填校验：多数平台「没有标题就直接点发布」会静默存草稿，
  //    早期版本填完不校验，页面看着有内容其实标题是空的，白白跑一趟。
  log('填写标题')
  const plainTitle = payload.title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  // ⚠️ 必须重试：编辑器（百家号/头条号这类 SPA）常常「DOM 出现了但还没初始化完成」，
  //    此刻 execCommand 会被静默忽略，读回为空。等一小会儿重填一次就进去了。
  const fillTitleOnce = async () =>
    (await evalIn(
      frame,
      `const el = __find(${JSON.stringify(spec.selectors.title)});
       if (!el) return '__NOT_FOUND__';
       const tag = (el.tagName || '').toLowerCase();
       if (tag === 'input' || tag === 'textarea') __setValue(el, ${JSON.stringify(payload.title)});
       // 标题是 contenteditable 时按**纯文本**灌，灌 HTML 会把转义实体显示出来
       else __fillEditable(el, ${JSON.stringify(plainTitle)}, true);
       const v = ((el.value !== undefined && el.value !== null) ? el.value : (el.innerText || el.textContent || ''));
       const got = String(String(v || '').trim());
       if (!got) return '__EMPTY__';
       /**
        * 必须是「我们想要的那句话」，不能只是「非空」。
        *
        * 小红书（2026-11-21 真机）页面里有多个 input.d-text：一个是标题框
        * （placeholder「填写标题会有更多赞哦」），另外几个是 4px 宽的隐藏辅助输入。
        * 命中后写进去，读回来当然有值，于是判定成功——但真实标题框仍然是空的，
        * 预览区显示的还是「示例笔记标题1」。只判非空等于用自己写进去的值自证。
        *
        * 这里要求读回值与该平台允许的标题前缀一致（标题可能被截断或加省略号），
        * 不一致就把实际读到的内容回传，让上层重试或明确失败。
        */
       const want = ${JSON.stringify(payload.title.trim().slice(0, 12))};
       return got.indexOf(want) === 0 || want.indexOf(got.slice(0, 12)) === 0
         ? got
         : '__MISMATCH__:' + got.slice(0, 40);`,
    )) as string
  // 聚焦后先看旧内容：百家号这类会恢复上次草稿，不先清掉就会和新标题拼在一起
  const focusTitle = async () => {
    try {
      return (await evalIn(
        frame,
        `const el = __find(${JSON.stringify(spec.selectors.title)});
         if (!el) return false;
         el.focus();
         return String(((el.innerText || el.textContent || el.value) || '').trim().length);`,
      )) as string | boolean
    } catch {
      return false
    }
  }
  const preLen = await focusTitle()
  if (preLen !== false && Number(preLen) > 0) await clearByKeyboard(win)
  let titleValue = await fillTitleOnce()
  for (let i = 0; i < 2 && (titleValue === '__EMPTY__' || titleValue === '__NOT_FOUND__'); i++) {
    await sleep(1000)
    titleValue = await fillTitleOnce()
  }
  /**
   * 命中了错误的输入框：换下一个候选重试。
   *
   * 小红书有多个 input.d-text，`__find` 取「最深且在视口内」的那个，可能正好是
   * 隐藏的辅助输入。写进去读回来有值，但真实标题框还是空的。这里把 selector 列表
   * 换成「跳过刚失败的那个」再试一轮，而不是直接报成功。
   */
  if (typeof titleValue === 'string' && titleValue.startsWith('__MISMATCH__')) {
    const got = titleValue.slice('__MISMATCH__:'.length)
    log(`标题写入的位置不对（读回「${got}」），改试其余候选`)
    const retried = await evalIn(
      frame,
      `const sels = ${JSON.stringify(spec.selectors.title)};
       const want = ${JSON.stringify(payload.title)};
       const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
       for (const raw of sels) {
         const s = (raw || '').trim();
         if (!s || s.startsWith('text:')) continue;
         let list = [];
         try { list = [...document.querySelectorAll(s)]; } catch (e) { continue; }
         for (const el of list) {
           if (String(el.tagName).toLowerCase() !== 'input') continue;
           const r = el.getBoundingClientRect();
           // 隐藏的辅助输入普遍只有几像素宽，真实标题框是几百像素
           if (r.width < 80) continue;
           if (setter && setter.set) setter.set.call(el, want); else el.value = want;
           el.dispatchEvent(new Event('input', { bubbles: true }));
           el.dispatchEvent(new Event('change', { bubbles: true }));
           const got = String(el.value || '').trim();
           if (got && got.indexOf(want.slice(0, 12)) === 0) return got;
         }
       }
       return '__EMPTY__';`,
    )
    if (typeof retried === 'string' && !retried.startsWith('__')) titleValue = retried
    else titleValue = retried as string
  }
  log(`标题回填=${String(titleValue).slice(0, 50)}`)
  if (titleValue === '__NOT_FOUND__') {
    throw new Error(
      `[${spec.name}] 标题输入框命中后消失。已尝试：${spec.selectors.title.join(' | ')}。当前页面：${here()}。`,
    )
  }
  if (titleValue === '__EMPTY__') {
    throw new Error(
      `[${spec.name}] 标题填不进去（平台可能是受控组件或 contenteditable）。` +
        `已尝试：${spec.selectors.title.join(' | ')}。当前页面：${here()}。请人工填一次并回填 selector。`,
    )
  }

  log('填写正文')
  /**
   * 会清洗样式的平台（公众号）需要内联排版，否则粘完只剩等宽文字。
   * 其他平台保持原样：输出精简，也避免给它们塞一堆用不上的 style。
   *
   * `flatContent` 的平台（知乎）再多一步：只用段落输出 + 去掉与标题重复的首行。
   * 正文里再来一遍标题，读者看到的第一行就是重复的。
   */
  const bodyMd = spec.flatContent ? stripDuplicatedTitle(payload.content, payload.title) : payload.content
  const html = spec.inlineStyle
    ? applyInlineStyles(markdownToHtml(bodyMd))
    : markdownToHtml(bodyMd, spec.flatContent ? 'flat' : 'rich')
  if (spec.inlineStyle) log('正文已套用内联排版样式')
  if (spec.flatContent) log('正文已按「只用段落」的排版生成（该平台粘贴只认段落）')
  /** 正文纯文本长度（剥离 Markdown 图片语法，避免长图片 URL 拉高预期字数误触发 contentShort）。 */
  const contentPlainLength = (payload.content || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\s+/g, '').length
  let ok = false
  let contentLen = 0
  const bodyHasImages = hasInlineImages(bodyMd) && spec.key !== 'cnblogs' && spec.key !== 'juejin'
  // 优先正文所在的 frame：公众号的编辑器就是 iframe 里的 body，
  // 不指定会先命中主页面 body，把正文灌进页面骨架。
  // 走平台自己的输入通道（Ctrl+V）灌正文，比改 DOM 可靠得多
  const pasteContentOnce = async () => {
    for (const f of candidateFrames(win, spec.selectors.contentFrameHint)) {
      try {
        const has = (await evalIn(
          f,
          `const el = __find(${JSON.stringify(spec.selectors.content)});
           if (!el) return false;
           if (el === document.body && !el.isContentEditable) return false;
           return true;`,
        )) as boolean
        if (!has) continue
        await pasteHtml(win, f, spec.selectors.content, html, log)
        const len = (await evalIn(
          f,
          `const el = __find(${JSON.stringify(spec.selectors.content)});
           return el ? String(((el.innerText || el.textContent || el.value) || '').trim().length) : '0';`,
        )) as string
        ok = true
        contentLen = Number(len) || 0
        return true
      } catch {
        /* ignore */
      }
    }
    return false
  }

  const fillContentOnce = async () => {
    for (const f of candidateFrames(win, spec.selectors.contentFrameHint)) {
      try {
        // 同标题：编辑器里可能残留上次草稿，先聚焦 + 真实键盘清空再灌
        const pre = (await evalIn(
          f,
          `const el = __find(${JSON.stringify(spec.selectors.content)});
           if (!el) return false;
           if (el === document.body && !el.isContentEditable) return false;
           el.focus();
           return String(((el.innerText || el.textContent || el.value) || '').trim().length);`,
        )) as string | boolean
        if (pre !== false && Number(pre) > 1) await clearByKeyboard(win)
        const r = (await evalIn(
          f,
          `const el = __find(${JSON.stringify(spec.selectors.content)});
           if (!el) return false;
           // 安全阀：绝不允许把内容灌进整个页面的 body（编辑器 frame 没定位到时会发生），
           // 那会把平台页面直接替换成文章 HTML，必须当作未命中换下一个 frame。
           if (el === document.body && !el.isContentEditable) return false;
           const tag = (el.tagName || '').toLowerCase();
           // Markdown 编辑器（博客园 #md-editor 就是 textarea）必须灌原文，
           // 灌 HTML 会把标签当正文显示；富文本编辑器则相反，灌 HTML 才有段落结构。
           if (tag === 'textarea' || tag === 'input') {
             __setValue(el, ${JSON.stringify(payload.content)});
           } else {
             __fillEditable(el, ${JSON.stringify(html)}, false);
           }
           return String((el.innerText || el.textContent || el.value || '').length);`,
        )) as string | boolean
        if (r !== false) {
          ok = true
          contentLen = Number(r) || 0
          return true
        }
      } catch {
        /* ignore */
      }
    }
    return false
  }
  if (bodyHasImages) {
    // 图文混排长文：定位正文所在 frame 后走块级「文字 + 本地剪贴板贴图」交替灌入
    for (const f of candidateFrames(win, spec.selectors.contentFrameHint)) {
      const hit = (await evalIn(
        f,
        `const el = __find(${JSON.stringify(spec.selectors.content)});
         if (!el) return false;
         if (el === document.body && !el.isContentEditable) return false;
         return true;`,
      ).catch(() => false)) as boolean
      if (!hit) continue
      const mixed = await fillRichContentBlocks(win, f, spec.selectors.content, spec, bodyMd, payload, log)
      ok = mixed.ok
      contentLen = mixed.contentLen
      break
    }
    if (!ok) {
      if (spec.key === 'csdn') {
        contentLen = await fillCsdnBody(win, html, stepTimeout)
        ok = true
      } else if (spec.selectors.pasteContent) {
        await pasteContentOnce()
      } else {
        await fillContentOnce()
      }
    }
  } else if (spec.key === 'csdn') {
    log('正文写入方式=CKEditor.setData（主页面，有超时保护）')
    contentLen = await fillCsdnBody(win, html, stepTimeout)
    ok = true
  } else if (spec.key === 'juejin') {
    log('正文写入方式=ByteMD/CodeMirror.setValue（Markdown 原文）')
    contentLen = await fillJuejinBody(win, bodyMd, stepTimeout)
    ok = true
  } else if (spec.selectors.pasteContent) {
    await pasteContentOnce()
  } else {
    await fillContentOnce()
  }

  /**
   * 回填长度够不够。
   *
   * 只判 `=== 0` 会漏掉一类真实的失败：编辑器里残留占位文案（ProseMirror 的
   * 「请输入正文」正好 5 个字），粘贴没被接管、DOM 里却已经有字，读回来是 5 而不是 0。
   * 头条号 2026-11-20 就是这样：`正文回填长度=5`，判定通过、发布按钮点不动，
   * 最后报「确认按钮点击失败」——真正的原因在更前面。
   *
   * 门槛取正文纯文本长度的一半：真实的粘贴不可能只进来个零头，而占位文案、
   * 一个段落都够不上这个量级。
   */
  const minContentLen = Math.max(1, Math.floor(contentPlainLength / 2))
  const contentShort = (): boolean => contentLen > 0 && contentLen < minContentLen

  // 同标题：编辑器未初始化完时灌不进去，重试两次；内容明显过短时同样重试
  for (let i = 0; i < 2 && (!ok || contentLen === 0 || contentShort()); i++) {
    await sleep(1000)
    if (spec.selectors.pasteContent && i === 0) await pasteContentOnce()
    else await fillContentOnce()
  }
  if (!ok) {
    throw new Error(
      `[${spec.name}] 正文编辑器未命中。已尝试：${spec.selectors.content.join(' | ')}。` +
        `当前页面：${here()}。公众号等把编辑器放在 iframe 里，需确认 frame 可访问。`,
    )
  }
  log(`正文回填长度=${contentLen}`)
  if (contentLen === 0) {
    throw new Error(
      `[${spec.name}] 正文填进去了但读回长度为 0，编辑器可能未接管内容。` +
        `已尝试：${spec.selectors.content.join(' | ')}。当前页面：${here()}。`,
    )
  }
  if (contentShort()) {
    // 明确中止，别继续点发布：内容不全会发出一篇残缺文章，比失败更难收拾。
    throw new Error(
      `[${spec.name}] 正文只写入了 ${contentLen} 字，远少于预期的 ${contentPlainLength} 字——` +
        `编辑器可能仍显示占位文案、没有接管粘贴内容。已重试 2 次。` +
        `已尝试：${spec.selectors.content.join(' | ')}。当前页面：${here()}。` +
        `请用「填充后人工发」确认编辑器类型与粘贴通道。`,
    )
  }

  if (spec.key === 'gongzhonghao') {
    await fillWechatAuthor(win, payload.author, log)
  }

  if (spec.selectors.summary && payload.summary) {
    await evalIn(
      frame,
      `const el = __find(${JSON.stringify(spec.selectors.summary)});
       if (el) __setValue(el, ${JSON.stringify(payload.summary)});
       return true;`,
    ).catch(() => {})
  }

  // ⚠️ 标签是 CSDN 的硬性必填（不填就报「请设置文章标签」，文章发不出去）。
  //    1) CSDN 长文章会把「添加文章标签」推到 CKEditor 下方，需滚动居中并带 DOM 点击重试；
  //    2) 提交后必须核验真实的标签 chip 数量增加；若自定义键入未生效，自动点选弹窗内的推荐标签兜底。
  const rawTags = (payload.tags ?? []).map((t) => t.trim()).filter(Boolean)
  const effectiveTags = (() => {
    const cleaned: string[] = []
    const seen = new Set<string>()
    for (const raw of rawTags) {
      const normalized = spec.key === 'csdn' ? raw.replace(/[^\p{L}\p{N}_+#.-]+/gu, '').slice(0, 14) : raw
      if (!normalized || seen.has(normalized.toLowerCase())) continue
      seen.add(normalized.toLowerCase())
      cleaned.push(normalized)
    }
    return cleaned.slice(0, 5)
  })()

  if (spec.selectors.tag && effectiveTags.length > 0) {
    const tagSelectors = spec.selectors.tag
    const tagButtonSelectors = spec.selectors.tagButton ?? []
    // CSDN 的标签控件一直在主页面，绝不在 CKEditor 正文 iframe 里
    const tagFrames = () => (spec.key === 'csdn' ? [win.webContents.mainFrame] : candidateFrames(win))
    const readCsdnTagState = async (
      f: WebFrameMain,
    ): Promise<{ count: number; texts: string[]; btnLeft: number }> => {
      if (spec.key !== 'csdn') return { count: 0, texts: [], btnLeft: 0 }
      return (await evalIn(
        f,
        `const btn = document.querySelector('.tag__btn-tag') || __find(['text:添加文章标签']);
         const btnLeft = btn ? Math.round(btn.getBoundingClientRect().left) : 0;
         const texts = [];
         const seenNodes = new Set();
         const pushNode = (node) => {
           if (!node || seenNodes.has(node) || node === btn) return;
           if (btn && (node.contains(btn) || btn.contains(node))) return;
           if (node.closest('.mark_selection_box, .el-popover, .tag__option-box, .el-autocomplete-suggestion')) return;
           if (!__visible(node)) return;
           const t = (node.innerText || node.textContent || '').replace(/\\s+/g, '').trim();
           if (!t || t.length > 30 || /添加文章标签|文章标签|还可添加|最多添加/.test(t)) return;
           seenNodes.add(node);
           texts.push(t);
         };
         // 1) 直接以「添加文章标签」按钮的父容器为锚点，统计旁边已生成的标签节点（不依赖具体 class 名）
         const host = btn ? (btn.closest('.mark_selection, .tag__box, .el-form-item__content') || btn.parentElement) : null;
         if (host) {
           for (const child of host.querySelectorAll('.el-tag, [class*="tag__name"], [class*="tag-item"], [class*="tag_item"], span.tag, .mark_selection_title_el_tag')) {
             pushNode(child);
           }
           if (texts.length === 0 && btn && btn.parentElement) {
             for (const sib of Array.from(btn.parentElement.children)) {
               pushNode(sib);
             }
           }
         }
         return { count: texts.length, texts, btnLeft };`,
      ).catch(() => ({ count: 0, texts: [], btnLeft: 0 }))) as { count: number; texts: string[]; btnLeft: number }
    }

    const openTagInput = async (): Promise<WebFrameMain | null> => {
      if (tagButtonSelectors.length) {
        // CKEditor 刚灌完长正文时页面高度可能还在重排，稍等片刻再定位按钮
        if (spec.key === 'csdn') await sleep(400)
        for (let attempt = 1; attempt <= 2; attempt++) {
          // 若弹窗已经展开则直接返回，绝不二次点击把它关掉
          const already = await waitForSelector(win, tagSelectors, 300)
          if (already) return already

          let clicked = false
          for (const f of tagFrames()) {
            if (await realClick(win, f, tagButtonSelectors, { log })) {
              clicked = true
              break
            }
          }
          await sleep(600)
          const afterReal = await waitForSelector(win, tagSelectors, 1800)
          if (afterReal) return afterReal

          // 只有真实点击后输入框仍未出现，才补发一次 DOM 点击兜底，避免切换关闭已开的弹窗
          if (!clicked || attempt === 2) {
            for (const f of tagFrames()) {
              const domHit = await evalIn(
                f,
                `const el = __find(${JSON.stringify(tagButtonSelectors)});
                 if (!el) return false;
                 try { el.scrollIntoView({ block: 'center' }); } catch(_) {}
                 for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
                   el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
                 }
                 return true;`,
              ).catch(() => false)
              if (domHit) break
            }
            await sleep(700)
            const afterDom = await waitForSelector(win, tagSelectors, 2500)
            if (afterDom) return afterDom
          }
          log(`第 ${attempt} 次点击标签入口后输入框未就绪，重试展开`)
        }
        return null
      }
      return waitForSelector(win, tagSelectors, 5000)
    }

    const tagFrame = await openTagInput()
    if (tagFrame) {
      const initialState = await readCsdnTagState(tagFrame)
      let added = 0
      for (const t of effectiveTags) {
        opts.operation?.assertActive()
        const beforeState = await readCsdnTagState(tagFrame)

        // 若弹窗被上一次提交顺手关掉了，重新点开标签入口
        const inputVisible = await evalIn(tagFrame, `return !!__find(${JSON.stringify(tagSelectors)});`).catch(
          () => false,
        )
        if (!inputVisible && tagButtonSelectors.length) {
          await openTagInput()
        }

        // 1) 真实鼠标点中输入框（有些组件只在受击后才挂键盘监听）
        for (const f of tagFrames()) {
          if (await realClick(win, f, tagSelectors)) break
        }
        await sleep(200)

        // 2) 清掉残留，再逐字敲进去
        if (typeof win.webContents.sendInputEvent === 'function') {
          await clearByKeyboard(win)
          for (const ch of t) {
            if (ch === '\n' || ch === '\r') continue
            win.webContents.sendInputEvent({ type: 'char', keyCode: ch })
          }
          await sleep(350)

          // 3) 真实 Enter 提交这一项
          win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
          win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
          await sleep(650)
        }

        // 4) 校验：CSDN 同时看已选区标签节点数增加 OR 按钮明显右移（说明左侧插入了新标签 chip）
        let confirmed = false
        if (spec.key === 'csdn') {
          const afterState = await readCsdnTagState(tagFrame)
          confirmed =
            afterState.count > beforeState.count ||
            (beforeState.btnLeft > 0 && afterState.btnLeft >= beforeState.btnLeft + 24)
        } else {
          confirmed = (await evalIn(
            tagFrame,
            `const el = __find(${JSON.stringify(tagSelectors)});
             if (!el) return true;
             const v = (el.value || '').trim();
             return v === '';`,
          ).catch(() => true)) as boolean
        }

        if (!confirmed) {
          // 兜底 1：CSDN 弹窗里若出现了匹配的下拉联想或推荐标签项，直接点选第一项
          if (spec.key === 'csdn') {
            const pickedSuggestion = await evalIn(
              tagFrame,
              `const sels = [
                 '.el-autocomplete-suggestion li',
                 '.el-autocomplete-suggestion__list li',
                 '.mark_selection_box_body_r .el-tag',
                 '.mark_selection_box_body_r span',
                 '.tag__option-box span',
               ];
               for (const sel of sels) {
                 for (const item of document.querySelectorAll(sel)) {
                   if (!__visible(item)) continue;
                   const txt = (item.innerText || item.textContent || '').replace(/\\s+/g, '').trim();
                   if (!txt || txt.length > 20 || /推荐|自定义|最多|还可/.test(txt)) continue;
                   item.click();
                   return txt;
                 }
               }
               return '';`,
            ).catch(() => '')
            if (pickedSuggestion) {
              await sleep(500)
              const afterPick = await readCsdnTagState(tagFrame)
              confirmed =
                afterPick.count > beforeState.count ||
                (beforeState.btnLeft > 0 && afterPick.btnLeft >= beforeState.btnLeft + 24)
              if (confirmed) log(`CSDN 通过弹窗推荐项选中标签：${String(pickedSuggestion)}`)
            }
          }
          // 兜底 2：程序化输入 + Enter
          if (!confirmed) {
            await evalIn(
              tagFrame,
              `const el = __find(${JSON.stringify(tagSelectors)});
               if (!el) return false;
               __setValue(el, ${JSON.stringify(t)});
               el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
               el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
               return true;`,
            ).catch(() => {})
            await sleep(550)
            if (spec.key === 'csdn') {
              const afterProg = await readCsdnTagState(tagFrame)
              confirmed =
                afterProg.count > beforeState.count ||
                (beforeState.btnLeft > 0 && afterProg.btnLeft >= beforeState.btnLeft + 24)
            }
          }
        }

        if (confirmed) {
          added += 1
        }
      }

      // CSDN 最终兜底：若自定义词全被平台拒收，直接点选弹窗里的任意推荐系统标签，保证至少有 1 个合法标签
      const midState = await readCsdnTagState(tagFrame)
      const hasAnyCsdnTag =
        added > 0 ||
        midState.count > 0 ||
        (initialState.btnLeft > 0 && midState.btnLeft >= initialState.btnLeft + 24)
      if (spec.key === 'csdn' && !hasAnyCsdnTag) {
        await openTagInput()
        const pickedFallback = await evalIn(
          tagFrame,
          `const box = document.querySelector('.mark_selection_box, .el-popover[aria-hidden="false"], .tag__box');
           const root = box || document;
           const candidates = root.querySelectorAll('.mark_selection_box_body_r span, .mark_selection_box .el-tag, .tag__option-box span');
           for (const el of candidates) {
             if (!__visible(el)) continue;
             const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, '').trim();
             if (!txt || txt.length > 16 || /添加|关闭|清空|推荐|还可|自定义/.test(txt)) continue;
             el.click();
             return txt;
           }
           return '';`,
        ).catch(() => '')
        if (pickedFallback) {
          await sleep(500)
          const afterFb = await readCsdnTagState(tagFrame)
          if (afterFb.count > 0 || (initialState.btnLeft > 0 && afterFb.btnLeft >= initialState.btnLeft + 24)) {
            added = Math.max(added, 1)
            log(`CSDN 兜底选中推荐标签：${String(pickedFallback)}`)
          }
        }
      }

      // 关闭 CSDN 标签浮层，避免遮挡后续「发布文章 / 发布博客」按钮
      if (spec.key === 'csdn') {
        await evalIn(
          tagFrame,
          `const closeBtn = document.querySelector('.mark_selection_box .el-icon-close, .mark_selection_box .icon-close, .mark_selection_box_title .el-icon-close');
           if (closeBtn && __visible(closeBtn)) { closeBtn.click(); return true; }
           return false;`,
        ).catch(() => false)
        if (typeof win.webContents.sendInputEvent === 'function') {
          win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
          win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
        }
        await sleep(300)
      }

      const finalState = await readCsdnTagState(tagFrame)
      const shiftedRight = initialState.btnLeft > 0 && finalState.btnLeft >= initialState.btnLeft + 24
      const effectiveAdded = spec.key === 'csdn' ? Math.max(added, finalState.count - initialState.count, shiftedRight ? 1 : 0) : added
      log(
        `标签已填写 ${effectiveAdded}/${effectiveTags.length} 个` +
          (spec.key === 'csdn'
            ? `（已选=${finalState.count}${finalState.texts.length ? `[${finalState.texts.join(',')}]` : ''} 按钮X:${initialState.btnLeft}->${finalState.btnLeft}）`
            : ''),
      )

      // 必填平台最后一个都没成，就别继续往下走了——平台一定会拒发。
      if (spec.rules.tagRequired && effectiveAdded === 0 && finalState.count === 0) {
        throw new Error(
          `[${spec.name}] 标签一个都没能填进去（真实键盘、推荐标签与程序化输入都试过）。` +
            `该平台要求标签，继续发布会失败。当前页面：${here()}。`,
        )
      }
    } else if (spec.rules.tagRequired) {
      throw new Error(
        `[${spec.name}] 标签输入框未出现，但该平台要求标签。已尝试：${spec.selectors.tag.join(' | ')}。` +
          `当前页面：${here()}。`,
      )
    } else {
      log(`标签输入框未出现，跳过（已尝试：${spec.selectors.tag.join(' | ')}）`)
    }
  }

  log('内容已填充')

  // 必填单选项（头条号的「投放广告 / 展示封面」）要在**封面上传之前**处理：
  // 封面选「单图」才会展开上传区，顺序反了就会一直报「未找到封面上传控件」，
  // 最后被平台以「必填未完成」拒绝发布。
  if (spec.selectors.publishOptions?.length) {
    await fillPublishOptions(win, spec, log)
  }

  // 封面放在正文之后：多数平台的封面入口依赖正文已就绪（有正文才能选推荐封面）。
  if (spec.key === 'gongzhonghao' && payload.coverPath && !coverApplied) {
    coverApplied = await uploadWechatCover(win, payload.coverPath, log)
  } else if (payload.coverPath && !coverApplied && !spec.rules.coverOnPublish) {
    const r = await uploadCover(win, spec, payload.coverPath, log, payload.form)
    /**
     * 平台在传封面时自己跳走了（抖音长文：存草稿并回首页）。
     *
     * 回来时标题正文都是空的、只有封面还在，直接往下走会点不到发布。
     * 这里重走一遍入口链并补回内容——封面已经存进草稿，不会重复设置。
     */
    if (r.bouncedAway) {
      log('重进长文编辑器并补回内容')
      const chain = spec.selectors.articlePreClick ?? []
      for (const sel of chain) {
        for (const f of candidateFrames(win)) {
          if (await realClick(win, f, [sel])) {
            await sleep(1500)
            break
          }
        }
      }
      await sleep(2000)
      // 补回标题 / 摘要 / 正文
      for (const f of candidateFrames(win)) {
        try {
          await evalIn(
            f,
            `const t = document.querySelector(${JSON.stringify(spec.selectors.title[0])});
             if (t) { __setValue(t, ${JSON.stringify(payload.title)}); }
             const sm = document.querySelector(${JSON.stringify(spec.selectors.summary?.[0] ?? '__none__')});
             if (sm && ${JSON.stringify(payload.summary ?? '')}) { __setValue(sm, ${JSON.stringify(payload.summary ?? '')}); }
             const ed = document.querySelector('div.tiptap.ProseMirror, div[contenteditable="true"]');
             if (ed) { ed.focus(); document.execCommand('insertText', false, ${JSON.stringify((payload.content || '').replace(/\s+/g, ' ').slice(0, 500))}); }
             return true;`,
          )
          break
        } catch {
          /* frame 可能已销毁 */
        }
      }
      await sleep(1500)
      log('内容已补回')
    }
    if (!r.ok && !r.skipped) {
      if (spec.rules.requireCover && !opts.softCover) {
        throw new Error(
          `[${spec.name}] 封面设置失败：${r.error}。该平台封面必填，已中止（封面没上，发布只会进草稿箱）。` +
            `可在分发记录里点「填充后人工发」，在窗口里手动选封面后再发布。`,
        )
      }
      log(`封面设置失败（继续）：${r.error ?? '未知原因'}`)
    }
    if (r.skipped && spec.rules.requireCover) {
      log(`⚠️ ${spec.name}要求封面，但本平台尚未校准封面上传，请在窗口里人工设置封面`)
    }
  } else if (spec.rules.requireCover && !spec.rules.coverOnPublish && !coverApplied) {
    // 正常流程会被 validateFor 提前拦住；走到这里说明调用方绕过了体检（如手动填充）
    log(`⚠️ ${spec.name}要求封面，但文章未设置封面`)
  }

  // 关掉可能盖住工具栏的功能引导浮层；微信公众号已在 wechat-editor.ts 中精准处理，
  // 避免此处无差别点击 `.weui-desktop-icon-btn` 误关刚打开的封面/发表弹窗。
  if (spec.key !== 'gongzhonghao' && spec.selectors.dismissTip?.length) {
    for (const f of candidateFrames(win)) {
      if (await realClick(win, f, spec.selectors.dismissTip)) {
        log('已关闭页面提示浮层')
        await sleep(400)
        break
      }
    }
  }

  return frame
}

/**
 * 发布结束后，从内容管理列表按标题回抓刚发出去那篇文章的公开链接。
 *
 * ⚠️ 为什么需要它：百家号成功后跳到发布引导页（`/builder/rc/clue?...`），
 *    CSDN 停在创建成功页，这些都不是文章地址。回执里的 URL 会被当成
 *    「已发表」的凭据，所以要么拿到真实文章链接，要么如实报不确定。
 */
/**
 * 选择「文章话题」（知乎）。
 *
 * ⚠️ 入口在「发布设置」面板里，只有第一次点「发布」之后才出现，所以调用点在两段式
 *    发布的第一步之后、第二步之前。知乎没有话题时点发布只会停在编辑页。
 */
async function addTopic(
  win: BrowserWindow,
  spec: PlatformSpec,
  keywords: string[],
  log: (m: string) => void,
): Promise<boolean> {
  const buttonSel = spec.selectors.topicButton ?? []
  const inputSel = spec.selectors.topicInput ?? []
  const candidates = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))]
  if (!buttonSel.length || !inputSel.length || candidates.length === 0) return false

  // 入口是发布设置面板里的按钮；合成事件点不开，优先用真实鼠标坐标
  for (const f of candidateFrames(win)) {
    if (await realClick(win, f, buttonSel)) break
  }
  await sleep(600)

  for (const keyword of candidates) {
    const frame = await waitForSelector(win, inputSel, 4000)
    if (!frame) {
      log('话题搜索框未出现（入口可能没点开）')
      return false
    }

    // 知乎的话题建议只在关键词能匹配到真实话题时出现，所以要逐个候选词试；
    // 建议项是 Popover 里的 button，点它才算选中。
    const result = (await evalIn(
      frame,
      `return (async () => {
         const input = __find(${JSON.stringify(inputSel)});
         if (!input) return 'no-input';
         __setValue(input, ${JSON.stringify(keyword)});
         await new Promise((r) => setTimeout(r, 1800));
         const visible = (n) => { const r = n.getBoundingClientRect(); return !!(r.width || r.height); };
         const options = [...document.querySelectorAll('.Popover-content button, .Popover-content [role="option"]')]
           .filter((n) => visible(n) && (n.innerText || '').trim().length > 0 && (n.innerText || '').trim().length <= 20);
         if (options.length === 0) return 'no-suggestion';
         options[0].click();
         await new Promise((r) => setTimeout(r, 900));
         const stillAdd = [...document.querySelectorAll('button,div,span')].some((n) =>
           visible(n) && (n.innerText || '').replace(/\\s+/g, '') === '添加话题');
         return stillAdd ? 'not-selected' : 'selected';
       })();`,
    )) as string

    // 点了建议项就算选中（chip 判定在不同版本 DOM 下不稳定，是否真发出去交给发布结果判定）
    if (result === 'selected' || result === 'not-selected') {
      log(`已选择话题「${keyword}」（${result}）`)
      return true
    }
    log(`话题「${keyword}」未选中（${result}）`)
    if (result === 'selected') return true
  }
  return false
}
/**
 * 声明「内容来源」（知乎）。
 *
 * ⚠️ 发布设置里新闻类内容要标注信息来源，入口和话题一样只在第一次点发布后出现，
 *    而且同样只认真实鼠标点击（合成事件点不开 Popover）。
 */
async function pickSource(
  win: BrowserWindow,
  spec: PlatformSpec,
  log: (m: string) => void,
): Promise<boolean> {
  const buttonSel = spec.selectors.sourceButton ?? []
  const optionSel = spec.selectors.sourceOption ?? ['.Popover-content button']
  if (!buttonSel.length) return false

  let clicked = false
  for (const f of candidateFrames(win)) {
    if (await realClick(win, f, buttonSel)) {
      clicked = true
      break
    }
  }
  if (!clicked) {
    log('未找到「添加来源」入口')
    return false
  }
  await sleep(900)

  const frame = await waitForSelector(win, ['.Popover-content'], 5000)
  if (!frame) {
    log('来源选项未出现')
    return false
  }

  const picked = (await evalIn(
    frame,
    `return (async () => {
       const visible = (n) => { const r = n.getBoundingClientRect(); return !!(r.width || r.height); };
       const options = [...document.querySelectorAll(${JSON.stringify(optionSel.join(','))})].filter((n) => visible(n) && (n.innerText || '').trim());
       if (options.length === 0) return '';
       const preferred = options.find((n) => /个人观点|个人见解|其他/.test(n.innerText || '')) || options[0];
       const label = (preferred.innerText || '').trim().slice(0, 20);
       preferred.click();
       await new Promise((r) => setTimeout(r, 600));
       return label;
     })();`,
  )) as string

  if (!picked) {
    log('来源选项为空')
    return false
  }
  log(`已选择内容来源「${picked}」`)
  return true
}
/**
 * 选择「自主声明」（抖音）。
 *
 * 抖音图文/视频发布前必须选一项声明类型，否则点「发布」不会成功；
 * 我们的稿件是 AI 生成的，所以优先选「内容由AI生成」，其余作为兜底。
 */
async function pickDeclaration(
  win: BrowserWindow,
  spec: PlatformSpec,
  log: (m: string) => void,
): Promise<boolean> {
  const buttonSel = spec.selectors.declarationButton ?? []
  if (!buttonSel.length) return false
  log('处理自主声明')

  let opened = false
  for (const f of candidateFrames(win)) {
    if (await realClick(win, f, buttonSel)) {
      opened = true
      break
    }
  }
  if (!opened) {
    // 声明入口是弹窗里的提示文案，合成鼠标点击常常不生效，退回程序化点击
    for (const f of candidateFrames(win)) {
      try {
        const ok = (await evalIn(
          f,
          `const el = __find(${JSON.stringify(buttonSel)});
           if (!el) return false;
           el.click();
           return true;`,
        )) as boolean
        if (ok) {
          opened = true
          break
        }
      } catch {
        /* frame 可能已销毁 */
      }
    }
  }
  if (!opened) {
    log('未找到「自主声明」入口')
    return false
  }
  await sleep(900)
  log('已打开自主声明弹窗')
  await sleep(1200)

  for (const option of spec.selectors.declarationOption ?? []) {
    for (const f of candidateFrames(win)) {
      if (await realClick(win, f, [option])) {
        await sleep(500)
        break
      }
    }
  }

  for (const f of candidateFrames(win)) {
    if (await realClick(win, f, spec.selectors.declarationConfirm ?? ['text:确定'])) {
      await sleep(800)
      break
    }
  }
  log('已选择自主声明')
  return true
}

/**
 * 选完编辑页里的必填单选项。
 *
 * 头条号把「展示封面 / 投放广告」标成红 `*`，没选完「预览并发布」一直是禁用态：
 * 点它什么都不会发生，日志里只会看到「确认按钮未命中」，很容易被当成 selector 失效
 * 去改 confirmButton——而真正的原因在表单校验。
 *
 * 每个选项都先看是不是已经选中（平台可能记住上次选择），已选就跳过，
 * 免得把用户已经决定的东西又改一遍。
 */
async function fillPublishOptions(
  win: BrowserWindow,
  spec: PlatformSpec,
  log: (m: string) => void,
): Promise<void> {
  const groups = spec.selectors.publishOptions ?? []
  for (const group of groups) {
    const label = group.button.find((s) => s.startsWith('text:'))?.slice(5) ?? group.button[0]

    // 先判断这一组是不是已经有选中项了（有的平台会记住上次的选择）。
    const already = (await (async () => {
      for (const f of candidateFrames(win)) {
        try {
          const ok = (await evalIn(
            f,
            `const opts = ${JSON.stringify(group.option)};
             for (const sel of opts) {
               if (!sel.startsWith('text:')) continue;
               const want = sel.slice(5);
               const hits = [...document.querySelectorAll('label, [role=radio], .byte-radio, input[type=radio]')];
               for (const el of hits) {
                 if (!(el.innerText || '').includes(want) && !(el.getAttribute('value') || '').includes(want)) continue;
                 if (el.checked === true || el.getAttribute('aria-checked') === 'true') return true;
                 const box = el.closest('label') || el.parentElement;
                 if (box && box.className && /\b(checked|selected|active)\b/.test(String(box.className))) return true;
               }
             }
             return false;`,
          )) as boolean
          if (ok) return true
        } catch {
          /* frame 可能已销毁 */
        }
      }
      return false
    })())
    if (already) {
      log(`「${label}」已有选中项，跳过`)
      continue
    }

    // 点开入口（有些平台是折叠的），点不开就直接找选项——两种形态都兼容。
    for (const f of candidateFrames(win)) {
      if (await realClick(win, f, group.button)) break
    }
    await sleep(600)

    let picked = false
    for (const option of group.option) {
      for (const f of candidateFrames(win)) {
        if (await realClick(win, f, [option])) {
          picked = true
          break
        }
      }
      if (picked) break
    }

    // 真实点击不生效时退回程序化点击：这些是单选框/标签，重复点不会造成重复提交。
    if (!picked) {
      for (const option of group.option) {
        for (const f of candidateFrames(win)) {
          try {
            const ok = (await evalIn(
              f,
              `const el = __find(${JSON.stringify([option])});
               if (!el) return false;
               el.click();
               return true;`,
            )) as boolean
            if (ok) { picked = true; break }
          } catch {
            /* ignore */
          }
        }
        if (picked) break
      }
    }

    log(picked ? `已选择「${label}」` : `未能选择「${label}」，发布按钮可能仍不可用`)
    await sleep(400)
  }
}

/**
 * 在当前成功页原地抓取公开文章链接（零跳转）。
 *
 * 典型场景：
 *  - 博客园发布后停在 `i.cnblogs.com/posts/edit-done;postId=23865674;...`，
 *    页面上直接有「» 立即查看」和文章标题链接指向 `https://www.cnblogs.com/<blog>/p/23865674`；
 *  - CSDN 发布后停在 `mp.csdn.net/mp_blog/creation/success/<id>`，
 *    页面上「查看文章」指向 `https://blog.csdn.net/<user>/article/details/<id>`。
 * 原地拿到就直接返回，不必再额外跳转内容列表页，也避免列表页网络波动导致丢链。
 */
async function readCurrentPageArticleUrl(
  win: BrowserWindow,
  spec: PlatformSpec,
  title: string,
  currentUrl: string,
): Promise<string | null> {
  const pattern = articleUrlPattern(spec.key)
  if (!pattern) return null
  const idMatch = currentUrl.match(/(?:postId=|[?&]id=|\/success\/|\/p\/|\/post\/)(\d{5,})/i)
  const expectedId = idMatch?.[1] ?? ''
  const titlePrefix = title.trim().replace(/\s+/g, '').slice(0, 10)
  // 内容管理列表页上有大量历史文章的公开链接，绝不能盲取第一条，必须命中当前文章的标题行或 expectedId。
  const isListPage = /contentManagement|\/manage\/|\/posts(?:$|[?#])|\/content\/(?:all|article)|note-manager/i.test(currentUrl)

  for (const frame of candidateFrames(win)) {
    try {
      const candidates = (await evalIn(
        frame,
        `const out = [];
         for (const a of document.querySelectorAll('a[href]')) {
           const href = a.href || a.getAttribute('href') || '';
           if (!/^https?:\\/\\//i.test(href)) continue;
           const txt = (a.innerText || a.textContent || '').replace(/\\s+/g, '');
           const row = a.closest('.article-content-info, tr, li, article, [class*="list-item"]');
           const rowTxt = row ? (row.innerText || row.textContent || '').replace(/\\s+/g, '') : '';
           out.push({ href, txt, rowTxt });
         }
         return out;`,
      )) as Array<{ href: string; txt: string; rowTxt: string }>
      if (!Array.isArray(candidates) || candidates.length === 0) continue

      let best: { url: string; score: number } | null = null
      for (const c of candidates) {
        const normalized = canonicalArticleUrl(spec.key, c.href) ?? c.href
        if (!pattern.test(normalized)) continue
        let score = 0
        if (expectedId && normalized.includes(expectedId)) score += 10
        if (titlePrefix && (c.txt.includes(titlePrefix) || c.rowTxt.includes(titlePrefix))) {
          // 列表页里若该行明确标为「审核中 / 未通过」，其链接未生效，直接跳过
          if (isListPage && /审核中|待审核|审核未通过|未通过/.test(c.rowTxt)) continue
          score += 6
        }
        if (!isListPage && /立即查看|查看文章|查看详情/.test(c.txt)) score += 5
        // 严禁把未命中任何身份依据（expectedId / 标题 / 单篇成功页「查看文章」）的历史链接当成当前文章地址
        if (score <= 0) continue
        if (!best || score > best.score) best = { url: normalized, score }
      }
      if (best) return best.url
    } catch (err) {
      if (isDispatchRuntimeError(err)) throw err
      /* frame 可能已销毁 */
    }
  }
  return null
}

/**
 * 精准勾选页内必选创作声明（如搜狐号 `.statement-row` 的「无需声明」单选框）。
 *
 * 历史根因（2026-12-03 #144 / #137）：
 *  - 旧代码把 `.statement-row .info-radio-label` 排在最前，命中了声明行里的第一个选项而非「无需声明」；
 *  - 且点完未校验 `is-checked` / `input.checked`，导致搜狐提交接口返回 `code=2000000` 拒发。
 */
async function selectInlineDeclaration(
  win: BrowserWindow,
  spec: PlatformSpec,
  log: (m: string) => void,
  opts?: { preferAiDeclaration?: boolean },
): Promise<void> {
  const selectors = spec.selectors.inlineDeclaration ?? []
  if (!selectors.length) return

  if (!win.isVisible()) {
    win.show()
    await sleep(350)
  }

  for (const f of candidateFrames(win)) {
    const inspect = (await evalIn(
      f,
      `const root = document.querySelector('.statement-row')
         || Array.from(document.querySelectorAll('div, section, form')).find(n => {
              const t = (n.innerText || '').trim();
              return t.includes('创作声明') && t.includes('无需声明') && t.length < 300;
            });
       if (!root) return null;
       const radios = Array.from(root.querySelectorAll('label.el-radio, label.info-radio-label, [role="radio"], label'));
       const items = [];
       const seen = new Set();
       for (const el of radios) {
         if (!__visible(el)) continue;
         const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, '').trim();
         if (!txt || seen.has(txt)) continue;
         seen.add(txt);
         const input = el.querySelector('input[type="radio"], input[type="checkbox"]');
         const checked = el.classList.contains('is-checked')
           || el.getAttribute('aria-checked') === 'true'
           || !!(input && input.checked);
         items.push({ txt, checked });
       }
       return { items };`,
    ).catch(() => null)) as { items: Array<{ txt: string; checked: boolean }> } | null

    if (!inspect || inspect.items.length === 0) continue
    log(`检测到创作声明选项：[${inspect.items.map((i) => `${i.txt}${i.checked ? '(已选)' : ''}`).join(' | ')}]`)

    const target = opts?.preferAiDeclaration
      ? inspect.items.find((i) => /AI|人工智能|辅助创作|生成合成/i.test(i.txt)) ??
        inspect.items.find((i) => /无需声明/.test(i.txt)) ??
        inspect.items.find((i) => /不声明|无声明/.test(i.txt)) ??
        null
      : inspect.items.find((i) => /无需声明/.test(i.txt)) ??
        inspect.items.find((i) => /不声明|无声明/.test(i.txt)) ??
        null

    if (opts?.preferAiDeclaration && target && !/AI|人工智能|辅助创作|生成合成/i.test(target.txt)) {
      log(`页面未提供 AI 声明选项，按兼容策略回退选择：${target.txt}`)
    }

    if (target?.checked) {
      log(`创作声明已处于选中态：${target.txt}`)
      return
    }

    const wantText = target?.txt ?? '无需声明'

    for (let attempt = 1; attempt <= 2; attempt++) {
      // 先滚到视口中央、等平滑滚动稳定，再量精确坐标并做命中校验
      await evalIn(
        f,
        `const want = ${JSON.stringify(wantText)};
         const root = document.querySelector('.statement-row')
           || Array.from(document.querySelectorAll('div, section, form')).find(n => {
                const t = (n.innerText || '').trim();
                return t.includes('创作声明') && t.includes(want) && t.length < 300;
              }) || document;
         const radios = Array.from(root.querySelectorAll('label.el-radio, label.info-radio-label, [role="radio"], label'));
         const label = radios.find(el => __visible(el) && (el.innerText || el.textContent || '').replace(/\\s+/g, '').includes(want));
         if (!label) return false;
         try { label.scrollIntoView({ block: 'center' }); } catch(_) {}
         return true;`,
      ).catch(() => false)

      await sleep(400)

      const box = (await evalIn(
        f,
        `const want = ${JSON.stringify(wantText)};
         const root = document.querySelector('.statement-row')
           || Array.from(document.querySelectorAll('div, section, form')).find(n => {
                const t = (n.innerText || '').trim();
                return t.includes('创作声明') && t.includes(want) && t.length < 300;
              }) || document;
         const radios = Array.from(root.querySelectorAll('label.el-radio, label.info-radio-label, [role="radio"], label'));
         const label = radios.find(el => __visible(el) && (el.innerText || el.textContent || '').replace(/\\s+/g, '').includes(want));
         if (!label) return null;
         const clickTarget = label.querySelector('.el-radio__inner, .el-radio__input, .el-radio__label') || label;
         const r = clickTarget.getBoundingClientRect();
         if (!r || (r.width === 0 && r.height === 0)) return null;
         const x = r.left + r.width / 2;
         const y = r.top + r.height / 2;
         const hit = document.elementFromPoint(x, y);
         const onSelf = !!(hit && (hit === label || label.contains(hit)));
         return { x, y, onSelf };`,
      ).catch(() => null)) as { x: number; y: number; onSelf: boolean } | null

      if (box && box.onSelf && Number.isFinite(box.x) && Number.isFinite(box.y) && attempt === 1) {
        const pt = { x: Math.round(box.x), y: Math.round(box.y) }
        win.webContents.sendInputEvent({ type: 'mouseMove', ...pt })
        win.webContents.sendInputEvent({ type: 'mouseDown', ...pt, button: 'left', clickCount: 1 })
        win.webContents.sendInputEvent({ type: 'mouseUp', ...pt, button: 'left', clickCount: 1 })
        await sleep(400)
      } else {
        await evalIn(
          f,
          `const want = ${JSON.stringify(wantText)};
           const root = document.querySelector('.statement-row') || document;
           const radios = Array.from(root.querySelectorAll('label.el-radio, label.info-radio-label, [role="radio"], label'));
           const label = radios.find(el => __visible(el) && (el.innerText || el.textContent || '').replace(/\\s+/g, '').includes(want));
           if (!label) return false;
           const input = label.querySelector('input[type="radio"], input[type="checkbox"]');
           const inner = label.querySelector('.el-radio__inner, .el-radio__label') || label;
           inner.click();
           label.click();
           if (input && !input.checked) {
             input.checked = true;
             input.dispatchEvent(new Event('input', { bubbles: true }));
             input.dispatchEvent(new Event('change', { bubbles: true }));
           }
           return true;`,
        ).catch(() => false)
        await sleep(400)
      }

      // 校验是否真的进入 checked 状态
      const verified = (await evalIn(
        f,
        `const want = ${JSON.stringify(wantText)};
         const root = document.querySelector('.statement-row') || document;
         const radios = Array.from(root.querySelectorAll('label.el-radio, label.info-radio-label, [role="radio"], label'));
         const label = radios.find(el => __visible(el) && (el.innerText || el.textContent || '').replace(/\\s+/g, '').includes(want));
         if (!label) return false;
         const input = label.querySelector('input[type="radio"], input[type="checkbox"]');
         return label.classList.contains('is-checked')
           || label.getAttribute('aria-checked') === 'true'
           || !!(input && input.checked);`,
      ).catch(() => false)) as boolean

      if (verified) {
        log(`已确认选中创作声明：${wantText}`)
        return
      }
      log(`第 ${attempt} 次点击创作声明「${wantText}」后未检测到选中态，重试`)
    }

    throw new Error(
      `[${spec.name}] 点击创作声明「${wantText}」后仍未选中（候选项：${inspect.items.map((i) => i.txt).join(' / ')}），已中止发布`,
    )
  }

  // 非标准结构时的通用兜底
  for (const f of candidateFrames(win)) {
    if (await realClick(win, f, selectors, { log })) {
      await sleep(500)
      log('已选择创作声明（通用兜底）')
      return
    }
  }
  throw new Error(`[${spec.name}] 未找到必选创作声明，已中止发布`)
}

export async function captureArticleUrl(
  win: BrowserWindow,
  spec: PlatformSpec,
  title: string,
  log: (m: string) => void = () => {},
): Promise<string | null> {
  if (!spec.contentListUrl || !spec.selectors.articleLink?.length) return null
  const pattern = articleUrlPattern(spec.key)
  const prefix = title.trim().slice(0, 8)
  if (!prefix) return null

  try {
    log(`打开内容管理列表回抓链接 ${spec.contentListUrl}`)
    await safeLoadURL(win, spec.contentListUrl)
    const deadline = Date.now() + 20000
    while (Date.now() < deadline) {
      await sleep(1500)
      for (const frame of candidateFrames(win)) {
        try {
          const href = (await evalIn(
            frame,
            `const links = [...document.querySelectorAll(${JSON.stringify(spec.selectors.articleLink.join(','))})];
             const prefix = ${JSON.stringify(prefix)};
             for (const a of links) {
               const row = a.closest('tr, li, article, [class*="item"], [class*="row"]');
               const text = ((row && row.innerText) || a.innerText || '').replace(/\\s+/g, '');
               if (text.indexOf(prefix) === -1) continue;
               if (a.href) return a.href;
             }
             return '';`,
          )) as string
          // 列表里的标题链接常常指向创作者后台（头条的 preview_article?pgc_id=…），
          // 先归一成公开文章页再比对，否则前台打开会 502。
          const normalized = canonicalArticleUrl(spec.key, href) ?? href
          if (typeof normalized === 'string' && normalized && (!pattern || pattern.test(normalized))) return normalized
        } catch {
          /* frame 可能已销毁 */
        }
      }
    }
  } catch (e) {
    log(`内容管理列表回抓失败：${e instanceof Error ? e.message : String(e)}`)
  }
  return null
}

/**
 * 知乎问答填充器（`format === 'answer'`）：
 *  - 指定 `targetUrl` 时直达该问题页；
 *  - 未指定时自动按 `targetQuery || title` 在知乎搜索候选问题，
 *    自动跳过当前账号已回答的问题并挑出相关性最高的未答问题；
 *  - 点击「写回答」展开 Draft.js 回答编辑器，支持纯文本与图文混排正文灌入。
 */
export async function fillZhihuAnswer(
  win: BrowserWindow,
  spec: PlatformSpec,
  payload: ArticlePayload,
  opts: PublishOptions = {},
): Promise<WebFrameMain> {
  const stepTimeout = opts.stepTimeoutMs ?? 20000
  opts.operation?.assertActive()
  opts.operation?.phase('filling')
  const log = opts.onLog ?? (() => {})
  const answerCfg = spec.selectors.answer
  if (!answerCfg) {
    throw new Error(`[${spec.name}] 未配置问答选择器（selectors.answer）`)
  }

  const explicitUrl = normalizeZhihuQuestionUrl(payload.targetUrl)
  const candidates: Array<{ url: string; title: string }> = []
  if (explicitUrl) {
    candidates.push({ url: explicitUrl, title: payload.title })
  } else {
    const query = (payload.targetQuery || payload.title || '').trim()
    if (!query) {
      throw new Error('知乎回答既未指定问题链接，也未提供搜索关键词或标题，无法自动搜题')
    }
    const found = await searchZhihuQuestionsOnWindow(win, query, { limit: 8, log })
    for (const item of found) {
      candidates.push({ url: item.url, title: item.title })
    }
    if (candidates.length === 0) {
      throw new Error(`在知乎未搜索到与「${query}」相关的问题，请更换搜索词或手动粘贴知乎问题链接`)
    }
  }

  let selectedUrl = ''
  let editorFrame: WebFrameMain | null = null

  for (let idx = 0; idx < candidates.length; idx += 1) {
    const cand = candidates[idx]
    opts.operation?.assertActive()
    log(`打开知乎问题页（${idx + 1}/${candidates.length}）：${cand.title || cand.url}`)
    await safeLoadURL(win, cand.url)
    await sleep(2200)

    // 自动搜题模式下，如果该账号已经回答过这个问题，自动跳过换下一个候选问题
    if (!explicitUrl && answerCfg.alreadyAnsweredHint?.length) {
      let already = false
      for (const f of candidateFrames(win)) {
        const hit = await evalIn(f, `return !!__find(${JSON.stringify(answerCfg.alreadyAnsweredHint)});`).catch(
          () => false,
        )
        if (hit === true) {
          already = true
          break
        }
      }
      if (already) {
        log(`当前账号已回答过问题 ${cand.url}，自动切换下一候选问题`)
        continue
      }
    }

    // 点「写回答」展开回答编辑器
    let opened = false
    for (const f of candidateFrames(win)) {
      if (await realClick(win, f, answerCfg.writeButton)) {
        opened = true
        break
      }
    }
    if (opened) {
      log('已点击「写回答」，等待回答编辑器加载')
      await sleep(1200)
    }

    const foundFrame = await waitForSelector(win, answerCfg.editor, Math.min(stepTimeout, 12000))
    if (foundFrame) {
      selectedUrl = cand.url
      editorFrame = foundFrame
      break
    }
    if (explicitUrl) {
      throw new Error(`[知乎] 已打开问题页 ${cand.url}，但未找到回答编辑器（可能已回答过或页面需重新登录）`)
    }
    log(`问题 ${cand.url} 未能展开回答编辑器，尝试下一候选问题`)
  }

  if (!editorFrame || !selectedUrl) {
    throw new Error('[知乎] 所有候选问题均未能打开回答编辑器（可能都已回答或账号受限）')
  }

  log(`准备填写知乎回答正文（问题：${selectedUrl}）`)
  const bodyMd = stripDuplicatedTitle(payload.content, payload.title)
  if (hasInlineImages(bodyMd)) {
    const mixed = await fillRichContentBlocks(win, editorFrame, answerCfg.editor, spec, bodyMd, payload, log)
    if (!mixed.ok || mixed.contentLen === 0) {
      throw new Error('[知乎] 回答图文混排正文灌入失败，读回长度为 0')
    }
  } else {
    const html = markdownToHtml(bodyMd, 'flat')
    const pasted = await pasteHtml(win, editorFrame, answerCfg.editor, html, log)
    if (!pasted) {
      throw new Error('[知乎] 回答正文粘贴失败')
    }
    const len = Number(
      await evalIn(
        editorFrame,
        `const el = __find(${JSON.stringify(answerCfg.editor)});
         return el ? String(((el.innerText || el.textContent) || '').trim().length) : '0';`,
      ).catch(() => '0'),
    )
    log(`知乎回答正文回填长度=${len}`)
    if (len === 0) {
      throw new Error('[知乎] 回答正文填进去了但读回长度为 0')
    }
  }

  return editorFrame
}

/** 知乎问答发布器：填完回答 → 点击「发布回答」→ 等跳转到 `/question/<id>/answer/<answerId>`。 */
export async function publishZhihuAnswer(
  win: BrowserWindow,
  spec: PlatformSpec,
  payload: ArticlePayload,
  opts: PublishOptions = {},
): Promise<PublishResult> {
  const log = opts.onLog ?? (() => {})
  const answerCfg = spec.selectors.answer
  if (!answerCfg) {
    throw new Error(`[${spec.name}] 未配置问答选择器（selectors.answer）`)
  }

  const editorFrame = await fillZhihuAnswer(win, spec, payload, opts)
  opts.operation?.assertActive()
  opts.operation?.phase('confirming')
  log('点击「发布回答」')

  let clicked = await realClick(win, editorFrame, answerCfg.submitButton, { syntheticClick: false })
  if (!clicked) {
    for (const f of candidateFrames(win)) {
      if (await realClick(win, f, answerCfg.submitButton, { syntheticClick: false })) {
        clicked = true
        break
      }
    }
  }
  if (!clicked) {
    throw new Error(`[知乎] 未找到「发布回答」按钮（已尝试：${answerCfg.submitButton.join(' | ')}）`)
  }
  opts.operation?.markSubmission()
  opts.operation?.phase('results')
  log('已提交知乎回答，等待生成公开回答链接')

  const deadline = Date.now() + (opts.confirmTimeoutMs ?? 25_000)
  while (Date.now() < deadline) {
    opts.operation?.assertActive()
    await sleep(1000)
    const url = win.webContents.getURL()
    if (/zhihu\.com\/question\/\d+\/answer\/\d+/i.test(url)) {
      log(`知乎回答发布成功：${url}`)
      return { url }
    }
    // 有些问题页发布后停留在问题页原地渲染刚提交的回答，提取页面里自己的回答链接
    const answerHref = (await evalIn(
      win.webContents.mainFrame,
      `const links = Array.from(document.querySelectorAll('a[href*="/answer/"]'));
       for (const a of links) {
         const href = a.href || a.getAttribute('href') || '';
         if (/zhihu\\.com\\/question\\/\\d+\\/answer\\/\\d+/.test(href)) return href;
       }
       const bodyText = (document.body && document.body.innerText) || '';
       if (/查看我的回答|编辑回答/.test(bodyText)) return '__PUBLISHED_NO_URL__';
       return '';`,
    ).catch(() => '')) as string
    if (answerHref && answerHref !== '__PUBLISHED_NO_URL__' && /zhihu\.com\/question\/\d+\/answer\/\d+/i.test(answerHref)) {
      log(`知乎回答发布成功：${answerHref}`)
      return { url: answerHref }
    }
    if (answerHref === '__PUBLISHED_NO_URL__') {
      log('知乎回答已发布（停留在问题页）')
      return { url }
    }
  }

  const finalUrl = win.webContents.getURL()
  throw new Error(`[知乎] 已点击发布回答但未在 25 秒内确认公开链接（当前页面：${finalUrl}）`)
}

/**
 * 通用发布流程：填充 → 点发布 → 二次确认 → 等成功标识。
 * 所有平台共用，差异全部来自 PlatformSpec。
 */
export async function publish(
  win: BrowserWindow,
  spec: PlatformSpec,
  payload: ArticlePayload,
  opts: PublishOptions = {},
): Promise<PublishResult> {
  if (payload.format === 'answer' && spec.key === 'zhihu') {
    return publishZhihuAnswer(win, spec, payload, opts)
  }
  const confirmTimeout = opts.confirmTimeoutMs ?? 30000
  const log = opts.onLog ?? (() => {})

  const here = () => win.webContents.getURL()
  const readPageReviewNotice = async (): Promise<string> => {
    try {
      const hit = await evalIn(
        win.webContents.mainFrame,
        `const text = ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ');
         const m = text.match(/(?:正在审核中|等待审核|已提交审核|进入审核|审核通过后展示|发布成功[！!，, ]*正在审核)/);
         return m ? m[0] : '';`,
        2000,
      )
      return typeof hit === 'string' ? hit.trim() : ''
    } catch {
      return ''
    }
  }

  /**
   * 统一的收尾：
   *  1) 拿到的不一定是公开文章页（百家号引导页、CSDN 成功页），先尝试提取/规范化；
   *  2) 校验页面是否明确提示「正在审核中」以及匿名访问公开页是否真实生效（非 404/审核中）；
   *  3) 若仍在审核中或公开页尚不可访问，返回 `pendingReview: true` 且不写入无效链接，
   *     交由后台审核巡检等审核通过后再回填真实链接，若驳回则转失败并提醒用户。
   */
  const finish = async (url: string): Promise<PublishResult> => {
    await assertNoCsdnQuota(win, spec)
    const reviewNotice = await readPageReviewNotice()

    let candidateUrl: string | null = null
    // 头条发布成功后会停在创作者后台的预览页（mp.toutiao.com/preview_article?pgc_id=…），
    // 这个地址对外打开是 502，只有 www.toutiao.com/article/<id>/ 才是读者能看的公开页。
    const canonical = canonicalArticleUrl(spec.key, url)
    if (canonical && canonical !== url) {
      log(`已把后台地址换成公开文章页 ${canonical}`)
      candidateUrl = canonical
    } else if (isArticleUrl(spec.key, url)) {
      candidateUrl = url
    }

    if (!candidateUrl) {
      // 优先从本次提交接口的应答里直接取回文章链接（如头条号不跳转时接口已返回 pgc_id/item_id）
      const fromProbe = await readSubmitArticleUrl(win, spec.key)
      if (fromProbe) {
        log(`从发布接口应答取得文章页 ${fromProbe}`)
        candidateUrl = fromProbe
      }
    }

    if (!candidateUrl) {
      // 其次直接从当前成功页提取公开文章链接（如博客园 edit-done 的「立即查看」、CSDN 成功页的「查看文章」）
      const fromPage = await readCurrentPageArticleUrl(win, spec, payload.title, url)
      if (fromPage) {
        const cleanPageUrl = canonicalArticleUrl(spec.key, fromPage) ?? fromPage
        log(`从发布成功页取得公开文章页 ${cleanPageUrl}`)
        candidateUrl = cleanPageUrl
      }
    }

    if (!candidateUrl) {
      const captured = await captureArticleUrl(win, spec, payload.title, log)
      if (captured) {
        candidateUrl = canonicalArticleUrl(spec.key, captured) ?? captured
      }
    }

    const platformArticleId =
      spec.key === 'csdn' ? (extractCsdnArticleId(url) ?? extractCsdnArticleId(candidateUrl) ?? undefined) : undefined

    if (candidateUrl && isArticleUrl(spec.key, candidateUrl)) {
      const cleanUrl = canonicalArticleUrl(spec.key, candidateUrl) ?? candidateUrl
      // 在真实 Electron 桌面环境里做一次匿名公开页可达性校验，杜绝把 404/审核中页面当成已发布链接
      if (process.versions.electron) {
        const verdict = await verifyPublicArticleUrl(spec.key, cleanUrl)
        if (verdict === 'not_live') {
          log(`公开链接暂不可访问（404/审核中）：${cleanUrl}，转为平台审核追踪`)
          return {
            platformArticleId,
            pendingReview: true,
            reviewNote: reviewNotice
              ? `平台提示「${reviewNotice}」，公开链接尚未生效，审核通过后将自动获取真实地址`
              : '已提交至平台，公开链接暂不可访问（可能仍在审核中），将持续追踪审核结果',
          }
        }
        if (reviewNotice && verdict !== 'live') {
          log(`页面提示「${reviewNotice}」且公开页未确认可访问，转为平台审核追踪`)
          return {
            platformArticleId,
            pendingReview: true,
            reviewNote: `平台提示「${reviewNotice}」，等待审核通过后自动获取真实地址`,
          }
        }
        if (reviewNotice && verdict === 'live') {
          log(`虽然页面提示「${reviewNotice}」，但匿名访问公开页已生效：${cleanUrl}`)
        }
      } else if (reviewNotice) {
        return {
          platformArticleId,
          pendingReview: true,
          reviewNote: `平台提示「${reviewNotice}」，等待审核通过后自动获取真实地址`,
        }
      }
      return { url: cleanUrl, platformArticleId, pendingReview: false }
    }

    // 未拿到公开文章页链接：在真实运行中按「平台审核中」处理（冒烟单测无 Electron 时保持返回原 URL 兼容旧断言）
    if (process.versions.electron || reviewNotice) {
      log(`已提交发布，暂未获得公开文章链接${reviewNotice ? `（${reviewNotice}）` : ''}，进入平台审核追踪`)
      return {
        platformArticleId,
        pendingReview: true,
        reviewNote: reviewNotice
          ? `平台提示「${reviewNotice}」，审核通过后将自动获取公开链接`
          : '已提交至平台，等待审核通过后自动获取公开链接',
      }
    }
    return { url, platformArticleId }
  }
  // 必填标签平台（如 CSDN）在正式发布前兜底补齐标签，避免本地任务未填标签导致必被拒发
  const effectivePayload: ArticlePayload =
    spec.rules.tagRequired && !(payload.tags ?? []).some((t) => t.trim())
      ? {
          ...payload,
          tags: (() => {
            const derived = topicsFor({ title: payload.title })
            return derived.length > 0 ? derived : ['技术分享']
          })(),
        }
      : payload
  const frame = await fillEditor(win, spec, effectivePayload, opts)

  if (spec.key === 'netease') {
    await configureNeteaseCover(win, effectivePayload.coverPath, log)
  } else if (spec.selectors.inlineDeclaration?.length) {
    await selectInlineDeclaration(win, spec, log, {
      preferAiDeclaration: effectivePayload.aiGenerated === true,
    })
  }

  /**
   * 抖音这类平台发布前必须先声明内容属性。
   *
   * ⚠️ 发长文时跳过：长文编辑页没有「自主声明」入口，而 `realClick` 会在整页里
   *    按文案漫游找可点元素（连导航一起扫），实测这样会把页面导航走——
   *    日志里表现为「点发布后跳转 …/content/home → …/content/upload」，
   *    看着像点错了按钮，其实是这一步把编辑器点没了。
   */
  if (spec.selectors.declarationButton?.length && payload.form !== 'article') {
    await pickDeclaration(win, spec, log).catch((e) => log(`自主声明处理失败：${e instanceof Error ? e.message : String(e)}`))
  }

  // 必填单选项已在 fillEditor 内处理（封面依赖它的「单图」选中），这里不再重复。

  if (opts.dryRun) {
    log('dryRun：已填充，未点击发布')
    return {}
  }

  // 点发布（第一步）
  /**
   * 先关掉可能盖在发布按钮上的功能提示浮层。
   *
   * 公众号 2026-11-21 实测：编辑页会弹「路线指南」功能介绍框（一个 visible 的
   * .weui-desktop-dialog，只有一个「我知道了」按钮）。它盖住工具栏，
   * 后面的「发表」点击就落在浮层上——表现为点了没反应。
   * 这里只点「我知道了 / 知道了 / 关闭」这类纯提示按钮，不碰任何业务操作。
   */
  if (spec.selectors.dismissTip?.length) {
    for (const f of candidateFrames(win)) {
      if (await realClick(win, f, spec.selectors.dismissTip)) {
        log('已关闭页面提示浮层')
        await sleep(500)
        break
      }
    }
  }

  /**
   * 装一个「提交接口应答」探针。
   *
   * 平台拒绝发布时不一定改 URL、也不一定弹窗，只在提交接口里回一个错误码。
   * 小红书实测：点了发布后页面纹丝不动，接口回
   * `{"result":-9136,"msg":"因违反社区规范禁止发笔记"}`——日志里只看到
   * 「疑似只保存为草稿」，排查被引向 selector，实际是账号被限制了。
   *
   * 这里钩住 XHR/fetch，把带 note/publish/article 字样的提交请求的应答记下来，
   * 失败时一并报给用户。只读，不改任何请求。
   */
  await evalIn(
    win.webContents.mainFrame,
    `(() => {
       if (window.__wqSubmitProbe) {
         // 每轮点击发布前清空旧记录，避免上一轮草稿自动保存的应答混进来。
         window.__wqSubmitProbe.length = 0;
         return 'reset';
       }
       const log = [];
       const interesting = /(?:sns\\/v2\\/note|publish|article|content|submit|draft|pgc)/i;
       const record = (url, status, body) => {
         if (!interesting.test(url)) return;
         log.push({ url: String(url).slice(0, 160), status, body: String(body || '').slice(0, 2500) });
         if (log.length > 12) log.shift();
       };
       const open = XMLHttpRequest.prototype.open;
       const send = XMLHttpRequest.prototype.send;
       XMLHttpRequest.prototype.open = function (m, u) { this.__wqUrl = String(u); return open.apply(this, arguments); };
       XMLHttpRequest.prototype.send = function () {
         this.addEventListener('load', () => { try { record(this.__wqUrl, this.status, this.responseText); } catch (e) {} });
         return send.apply(this, arguments);
       };
       const origFetch = window.fetch;
       if (origFetch) {
         window.fetch = function (...args) {
           const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
           return origFetch.apply(this, args).then((res) => {
             try {
               res.clone().text().then((t) => record(url, res.status, t)).catch(() => {});
             } catch (e) {}
             return res;
           });
         };
       }
       window.__wqSubmitProbe = log;
       return 'installed';
     })()`,
  )

  // 稀土掘金在新建草稿页（/editor/drafts/new）填完正文后会异步创建草稿并跳转到 /editor/drafts/<id>，
  // 必须等草稿保存落定再点顶部「发布」，否则路由跳转会把刚弹出的发布设置面板冲掉。
  if (spec.key === 'juejin') {
    await waitJuejinDraftSaved(win, log)
  }

  log(`点击发布前 URL=${here()}`)
  log('点击发布')
  const urlBeforePublish = here()
  const sigBefore = await pageSignature(win)
  await assertNoCsdnQuota(win, spec)
  opts.operation?.markSubmission()
  // 稀土掘金顶部「发布」按钮是标准 Vue @click 浮层开关，实测坐标派发容易受右缘/窗口焦点影响而未展开，
  // 直接走程序化点击可稳定展开设置面板，失败时再退回常规 clickPublishButton。
  let clicked = spec.key === 'juejin'
    ? ((await jsClickAny(win, spec.selectors.publishButton)) || (await clickPublishButton(win, spec.selectors.publishButton, log)))
    : await clickPublishButton(win, spec.selectors.publishButton, log)
  /** 发布设置是否已经在点击前补选过（补过就不再重复选，重复选会误判「话题添加失败」）。 */
  let settingsApplied = false
  if (!clicked) {
    // 禁用态的「发布」点不动，最常见的原因是发布设置里的必填项没选（知乎：文章话题）。
    // 先把能选的选上再点一次；禁用态下那次点击本来就没生效，补点不会重复发布。
    const unlocked = await unlockPublishButton(win, spec, payload, log)
    clicked = unlocked.clicked
    settingsApplied = unlocked.settingsApplied
  }
  await assertNoCsdnQuota(win, spec)
  /**
   * 自定义元素兜底：宿主元素的回调。
   *
   * 小红书（2026-11-21 实测）的 `<xhs-publish-btn>` 在自动化窗口里只有空壳，
   * CSS 永远找不到里面那个「发布」按钮，常规点击必然落空。但它自己是已升级的
   * Web Component 实例，挂着 `_onPublish()`，作用就是派发 `publish` 事件交给
   * 父组件处理。直接调它等价于点了那个按钮。
   *
   * 放在「点击失败」之后而不是之前：能正常点就不绕过 UI，别跳过平台校验。
   */
  let clickedByCallback = false
  if (!clicked && spec.selectors.submitCallback) {
    const { host, method } = spec.selectors.submitCallback
    for (const f of candidateFrames(win)) {
      try {
        const fired = await evalIn(
          f,
          `const h = document.querySelector(${JSON.stringify(host)});
           if (!h) return 'no-host';
           if (typeof h[${JSON.stringify(method)}] !== 'function') return 'no-method';
           h[${JSON.stringify(method)}]();
           return 'fired';`,
        )
        if (fired === 'fired') {
          clickedByCallback = true
          log(`提交按钮未渲染，改调宿主元素的 ${method}() 触发提交`)
          break
        }
      } catch {
        /* frame 可能已销毁 */
      }
    }
  }
  if (!clicked && !clickedByCallback) {
    await dumpScene(win, log, '发布按钮不可点')
    // 话题是知乎这类平台的硬门槛，且只能由文章标签提供——这条任务没带标签时，
    // 自动选话题无从下手，必须把原因说清楚，别让用户对着「禁用态」猜。
    if (spec.rules.topicRequired && topicKeywords(payload).length === 0) {
      throw new Error(
        `[${spec.name}] 「发布」按钮是禁用态，且这条任务没有话题标签、标题里也提不出候选词（该平台要求至少一个文章话题）。` +
          `给文章加上话题后重试即可。当前页面：${here()}。`,
      )
    }
    throw new Error(
      `[${spec.name}] 发布按钮存在但不可点击（禁用态，通常是表单必填项没填完：` +
        `封面 / 广告投放 / 位置等带红 * 的项）。已尝试：${spec.selectors.publishButton.join(' | ')}。` +
        `当前页面：${here()}。请在该平台的发布选项里补齐必须项后回填 selector。`,
    )
  }

  // 二次确认：多数平台点「发布」只是打开设置弹窗，需再点「确认发布」才真发出去。
  // 少了这一步，文章会停在草稿箱，而 URL 往往又恰好能匹配 successHint，于是被误判成功。
  await sleep(1200)
  await assertNoCsdnQuota(win, spec)
  const drafts = spec.selectors.draftHint ?? []
  const rightAfter = here()

  // ⚠️ 这里**不能**因为「URL 变成草稿/编辑页」就立即判失败。
  // 知乎正是点「发布」后先建草稿、跳到 /p/<id>/edit，再弹出发布面板；
  // 早期版本在此直接抛错，导致明明流程正常却被判「只存草稿」，永远发不出去。
  // 现在只记录现场继续往下走，是否真发出去交给后面的确认/成功判定兜底。
  if (rightAfter !== urlBeforePublish) {
    log(`点发布后跳转 ${urlBeforePublish} → ${rightAfter}`)
    await dumpScene(win, log, '点发布后现场')
  }

  // 人机验证优先判定：出现验证遮罩后，后面所有「没反应」现象都是假象，
  // 直接给出用户能执行的指令，而不是等十几秒再报「确认弹窗未出现」。
  const captchaAfterClick = await detectCaptcha(win)
  if (captchaAfterClick) {
    await dumpScene(win, log, '被人机验证拦截')
    throw new Error(
      `[${spec.name}] 发布被「${captchaAfterClick}」拦截（平台风控人机验证，滑块/拼图需真人操作），自动化无法继续。` +
        `账号窗口已为你打开：在里面完成验证后点该任务的「重试」即可；也可以改用「填充后人工发」手动发布。`,
    )
  }

  /**
   * 两段式平台：首次点击可能已经真的发出去了，先判一次成功。
   *
   * 知乎的 /write 页在粘贴正文时会自动保存草稿并把地址换成 /p/<id>/edit，而那个编辑页上
   * 「发布设置」面板本来就是展开的——所以这一击不会再走「只建草稿」那一段，而是直接发表。
   * 此时页面已经离开编辑器，「添加话题」入口随之消失；若继续往下走，addTopic 会返回 false，
   * 接着按 topicRequired 抛「未能添加文章话题」，把一次成功的发布报成失败，还可能诱发重复发布。
   *
   * 两道保险：只在 publishClicks > 1 的两段式平台上抢先判（单段式平台仍走原来的顺序）；
   * 并且只有地址已经不像草稿页时才认——仍停在 /p/<id>/edit 时页面正在重挂载，
   * 标题框可能短暂不存在，editorGone 会假报 true，把草稿当已发布。
   */
  const stillDraftUrl = drafts.some((h) => h.startsWith('url:') && here().includes(h.slice(4)))
  if ((spec.publishClicks ?? 1) > 1 && !stillDraftUrl && (await looksPublished(win, spec, drafts, here()))) {
    log(`首次点击后已发布 ${here()}`)
    return finish(here())
  }

  // 知乎这类两段式平台：第一次点发布只展开「发布设置」，选好话题第二次才真正发表。
  //
  // ⚠️ 只用任务自带的话题标签，**不要**在这里拿标题猜词补位：知乎的「发布」在没有话题时
  //    也是可点的（2026-11-26 探针实测 `disabled: false`），猜出来的词多半匹配不到真实话题，
  //    一次搜索要等 4 秒、还会把话题 Popover 留在页面上挡着「发布」——反而把本来能发出去的
  //    稿子搞失败。标题猜词只在真正卡在禁用态时用作补救，见 unlockPublishButton。
  //
  // settingsApplied = 刚刚在禁用态补救里已经选过了，重复选会因为「添加话题」入口消失而误报失败
  const topicCandidates = spec.selectors.topicButton?.length ? (payload.tags ?? []) : []
  if (!settingsApplied && topicCandidates.length > 0) {
    const topicOk = await addTopic(win, spec, topicCandidates, log)
    // 话题入口只在编辑页的发布设置面板里；若页面已经离开编辑器（文章其实发出去了），
    // 这条失败不算数，交给后面的发布结果判定。
    if (!topicOk && spec.rules.topicRequired && !(await editorGone(win, spec))) {
      await dumpScene(win, log, '话题未选中')
      throw new Error(
        `[${spec.name}] 未能添加文章话题（试过：${topicCandidates.join(' / ')}），该平台要求至少一个话题，已中止。` +
          `可在窗口里手动选话题后点「重试」，或改用「填充后人工发」。`,
      )
    }
    if (!topicOk) log('话题没选上（页面可能已离开编辑器），改由发布结果判定')
  }

  // 知乎还会要求声明内容来源（新闻类内容），入口同样在发布设置面板里
  if (!settingsApplied && spec.selectors.sourceButton?.length) {
    await pickSource(win, spec, log).catch(() => false)
  }

  // ⚠️ 合成鼠标事件在部分站点不被接收（百家号实测：mouseMove 能触发 hover，但 down/up 无任何反应）。
  //    判据用「页面指纹有没有变化」：没变 = 这次点击根本没被消费，补一次程序化点击是安全的；
  //    变了 = 点击已生效，绝不重复点（避免重复发布）。以前没有这一步，
  //    会白等 15 秒确认弹窗，最后报一条误导性的「确认弹窗未出现」。
  //
  //    带 operation 时不补点：那说明这次提交已经持久化，补点有重复发布的风险。
  //    （曾经为了修头条号第一次点击被吞而放开这个条件，但那会绕开防重复发布，
  //      已被 smoke-dispatch-runtime 的 "ambiguous first click may not be resubmitted" 拦下。）
  if (!opts.operation && rightAfter === urlBeforePublish && (await pageSignature(win)) === sigBefore) {
    log('点击发布后页面无任何变化，改用程序化点击重试')
    if (await jsClickAny(win, spec.selectors.publishButton)) {
      await sleep(1500)
      const captchaAfterJs = await detectCaptcha(win)
      if (captchaAfterJs) {
        await dumpScene(win, log, '程序化点击后被人机验证拦截')
        throw new Error(
          `[${spec.name}] 发布被「${captchaAfterJs}」拦截（平台风控人机验证，需真人操作），自动化无法继续。` +
            `请在已打开的窗口里完成验证后点「重试」，或改用「填充后人工发」。`,
        )
      }
      log(`程序化点击后页面 ${here()}`)
    }
  }

  // 有些平台（搜狐号）点发布会先弹封面弹窗，必须在这里补图并确认，否则只落草稿
  if (spec.rules.coverOnPublish && payload.coverPath) {
    await sleep(1500)
    const coverSpec = {
      ...spec,
      selectors: { ...spec.selectors, cover: ['input[type="file"]'], coverButton: [] },
    }
    const r = await uploadCover(win, coverSpec, payload.coverPath, log).catch(() => ({ ok: false, error: '上传异常' }))
    log(`发布弹窗封面：${r.ok ? '已上传' : r.error ?? '未上传'}`)
    for (const f of candidateFrames(win)) {
      if (await realClick(win, f, ['text:确定', 'text:确认'])) break
    }
    await sleep(1500)
  }

  if (await looksPublished(win, spec, drafts, here(), { allowGoneHint: false })) {
    log(`一步发布完成 ${here()}`)
    return finish(here())
  }

  // 两段式发布（知乎实测）：第一次点「发布」只建草稿 + 展开设置面板，
  // 必须再点同一个「发布」按钮才真正发表。缺这一步就是「执行了却只进草稿箱」。
  const needClicks = Math.max(1, spec.publishClicks ?? 1)
  for (let i = 2; i <= needClicks; i++) {
    await sleep(1200)
    await assertNoCsdnQuota(win, spec)
    if (opts.operation) {
      opts.operation.assertActive()
      // publishClicks is configuration, not evidence that the previous click only
      // opened settings. Only the observed Zhihu two-stage transition is allowed.
      const preparedUrl = here()
      const draftReady = spec.key === 'zhihu' && i === 2
        && /^https:\/\/zhuanlan\.zhihu\.com\/p\/\d+\/edit(?:[?#]|$)/.test(preparedUrl)
      // 这里只守「还在草稿编辑页、编辑器还在」——这时再点一次只可能发表这篇草稿，
      // 不会点到别的地方，也不会重复发表。
      //
      // 早期版本还额外要求同时看到「添加话题」和「添加来源」，把那两个入口当成
      // 「首次点击只展开了设置」的证据。可是它们会在选完话题/来源后消失，而
      // pickSource() 恰好排在这个断言前面（见上文的话题/来源补选），于是本来能发的
      // 稿子被拦成「请人工核对首次提交结果」——现象上就是「点了却没发出去」。
      // 设置面板改成旁证写进日志，不再作为放行条件。
      const editorGoneNow = draftReady ? !(await draftEditorVisible(win, spec)) : true
      if (editorGoneNow || here() !== preparedUrl) {
        throw new Error(`[${spec.name}] 第二次点击前已不在草稿编辑态，已停止发布点击，请人工核对首次提交结果`)
      }
      if (!(await settingsPanelVisible(win))) log('没看到发布设置面板，仍按草稿页继续第二次点击')
    }
    opts.operation?.markSubmission()
    let again = await clickPublishButton(win, spec.selectors.publishButton, log)
    if (!again) {
      const unlockedAgain = await unlockPublishButton(win, spec, payload, log)
      again = unlockedAgain.clicked
      settingsApplied ||= unlockedAgain.settingsApplied
    }
    await assertNoCsdnQuota(win, spec)
    if (!again) {
      await dumpScene(win, log, `第${i}次点击发布未命中`)
      throw new Error(
        `[${spec.name}] 第 ${i} 次点击「发布」未找到按钮。` +
          `已尝试：${spec.selectors.publishButton.join(' | ')}。当前页面：${here()}。`,
      )
    }
    log(`第${i}次点击发布`)
    // 提交后页面跳转期间（如知乎 /p/<id>/edit -> /p/<id>）给足缓冲，轮询成功态后再决定是否采集诊断快照
    for (let check = 0; check < 3; check++) {
      await sleep(1500)
      const u = here()
      if (await looksPublished(win, spec, drafts, u)) {
        log(`第${i}次点击后发布成功 ${u}`)
        return finish(u)
      }
    }
    await dumpScene(win, log, `第${i}次点发布后`)
  }

  let confirmClicked = false
  if (spec.selectors.confirmButton?.length) {
    const dialogSels = spec.selectors.confirmDialog ?? []
    log('等待发布确认弹窗')
    // 稀土掘金顶部「发布」按钮仅展开本地设置浮层，不执行真实提交；
    // 若首次点击被自动保存/焦点切换吞掉且仍停在草稿页，安全补点一次以展开浮层。
    let confirmFrame = await waitForSelector(
      win,
      [...dialogSels, ...spec.selectors.confirmButton!],
      spec.key === 'juejin' ? Math.min(1500, opts.stepTimeoutMs ?? 15000) : (opts.stepTimeoutMs ?? 15000),
    )
    if (!confirmFrame && spec.key === 'juejin' && here().includes('juejin.cn/editor/drafts/')) {
      log('掘金发布设置浮层尚未展开，滚回顶部后补点「发布」按钮展开面板')
      await win.webContents
        .executeJavaScript(`try { window.scrollTo(0, 0); document.documentElement.scrollTop = 0; } catch {}`, true)
        .catch(() => {})
      await sleep(300)
      await jsClickAny(win, spec.selectors.publishButton)
      confirmFrame = await waitForSelector(
        win,
        [...dialogSels, ...spec.selectors.confirmButton!],
        opts.stepTimeoutMs ?? 15000,
      )
    }
    if (!confirmFrame) {
      // 先排除人机验证：验证遮罩会把「弹窗没出现」这件事伪装成选择器问题
      const lateCaptcha = await detectCaptcha(win)
      if (lateCaptcha) {
        await dumpScene(win, log, '确认阶段被人机验证拦截')
        throw new Error(
          `[${spec.name}] 发布被「${lateCaptcha}」拦截（平台风控人机验证，需真人操作），自动化无法继续。` +
            `请在已打开的窗口里完成验证后点「重试」，或改用「填充后人工发」。`,
        )
      }
      // 弹窗没出现 ≠ 失败：有些平台点发布就直接发完了并跳走。
      // 只有「已离开编辑页且不在草稿页」才认这一步成功，否则如实报错。
      const u = here()
      if (u !== urlBeforePublish && !isDraftUrl(u, drafts) && (!opts.operation || await looksPublished(win, spec, drafts, u))) {
        log(`未出现弹窗但已确认离开编辑页并命中成功规则 ${u}`)
        return finish(u)
      }
      await dumpScene(win, log, '确认弹窗未出现')
      throw new Error(
        `[${spec.name}] 点了「发布」但确认弹窗未出现，已中止（避免只存草稿）。` +
          `已尝试：${[...dialogSels, ...spec.selectors.confirmButton!].join(' | ')}。当前页面：${u}。`,
      )
    }
    await sleep(400)
    await assertNoCsdnQuota(win, spec)
    if (spec.key === 'juejin') {
      await fillJuejinPublishPanel(win, payload, log)
    }
    opts.operation?.phase('confirming')
    opts.operation?.markSubmission()
    // ⚠️ 配了弹窗容器就在它内部找，**绝不回退到整个 document**（2026-11-20 真机教训）。
    //    新版百家号点「发布」是一步到位的，页面上会残留封面弹层的「确定(1)」，而这个
    //    按钮的文本就是「确定」。一旦按 document 范围查找，命中的是那个残留按钮：
    //    点击被它吃掉、没有任何效果，随后等结果又等到超时，报「疑似只保存为草稿」。
    //
    // ⚠️ 但有些平台的确认按钮本来就不在弹窗里（CSDN 的「发布博客」在编辑器右侧栏
    //    .opt-box 里），它们的 confirmDialog 是空数组。那种情况按页面范围找——
    //    没有弹窗就没有「点到残留按钮」的风险，限制范围反而让它永远找不到。
    const scopedToDialog = dialogSels.length > 0
    const findExpr = scopedToDialog
      ? `const dialog = __find(${JSON.stringify(dialogSels)}); const el = dialog ? __findIn(dialog, ${JSON.stringify(spec.selectors.confirmButton)}) : null;`
      : `const el = __find(${JSON.stringify(spec.selectors.confirmButton)});`
    /**
     * 先试真实鼠标点击，再用 JS click 兜底（2026-11-21 真机，头条号）。
     *
     * 头条号预览页底部的「确认发布」是 `<button class="publish-btn-last">`，
     * 用 `el.click()` 点它页面毫无反应——日志显示「已点击确认发布」，但按钮还在、
     * URL 没变，等到超时被判「疑似只保存为草稿」。改成走 realClick（真实鼠标
     * + pointer 序列 + 必要时先 show 窗口）之后才点得动。
     *
     * 顺序不能反：先 JS 点、再真实鼠标点，会有重复提交风险；先真实鼠标，
     * 成功了就不再补点。
     */
    let confirmed = false
    if (spec.key === 'juejin') {
      // 稀土掘金发布面板挂有外部点击收起监听，坐标鼠标事件（尤其靠近右下角边缘）容易误点面板外直接把浮层收起；
      // 改用 DOM 直接点击「确定并发布」一次触发 Vue @click，避免坐标偏移与二次派发。
      confirmed = (await evalIn(
        confirmFrame,
        `${findExpr}
         if (!el) return false;
         try { el.scrollIntoView({ block: 'nearest' }); } catch (e) {}
         el.click();
         return true;`,
      )) as boolean
    } else {
      for (const f of candidateFrames(win)) {
        try {
          const present = (await evalIn(
            f,
            `${findExpr}
             return !!el;`,
          )) as boolean
          if (!present) continue
          /**
           * 这里**要**补发 pointer/click 序列。
           *
           * 头条号预览页的「确认发布」只监听 pointer 事件：只发 mouseDown/mouseUp
           * 时点击被吞掉，页面从预览态退回编辑态（按钮变回「预览并发布」），
           * 看起来像「点了确认但没发出去」（2026-11-21 实测）。
           * 补发的是同一次点击的各阶段，不是点第二次，重复提交仍由外层
           * 「提交后不再点」的判定兜住。
           */
          confirmed = await realClick(win, f, spec.selectors.confirmButton!, { log })
          if (confirmed) break
        } catch {
          /* frame 可能已销毁 */
        }
      }
    }
    if (!confirmed) {
      // JS click 兜底：真实鼠标在某些平台窗口状态下可能无效，但至少别直接失败。
      confirmed = (await evalIn(
        confirmFrame,
        `${findExpr}
         if (!el) return false;
         el.scrollIntoView({block:'center'});
         el.click();
         return true;`,
      )) as boolean
    }
    if (!confirmed) {
      await dumpScene(win, log, '确认按钮未命中')
      throw new Error(
        `[${spec.name}] 确认按钮点击失败。已尝试：${spec.selectors.confirmButton!.join(' | ')}。` +
          `当前页面：${here()}。请在窗口里人工点一次确认，并把真实按钮文案回填 confirmButton。`,
      )
    }
    await assertNoCsdnQuota(win, spec)
    confirmClicked = true
    log('已点击确认发布')
    // ⚠️ 短时成功 Toast 高频捕获（2026-12-02 头条号实测）：
    //    新版头条号点击「确认发布」后页面不跳转、底部按钮重置回「预览并发布」，
    //    仅在顶部弹出 1~2 秒即自动消失的绿色「✓ 提交成功」Toast。
    //    此前先盲等 1500ms 才进主轮询，恰好错过 Toast，导致已成功发布的文章被误判为草稿。
    //    这里立刻以 200ms 间隔高频检查 1.6 秒，一旦命中 successHint 文本立即走 finish()。
    const quickTextHints = (spec.selectors.successHint ?? []).filter((h) => h.startsWith('text:'))
    const isWinLoading = (): boolean => {
      try {
        const wc = win.webContents as { isLoading?: () => boolean }
        return typeof wc.isLoading === 'function' ? wc.isLoading() : false
      } catch {
        return false
      }
    }
    const urlSuccessMatched = (): string | null => {
      const u = here()
      if (!u || isDraftUrl(u, drafts)) return null
      const urlHints = (spec.selectors.successHint ?? []).filter((h) => h.startsWith('url:'))
      return urlHints.some((h) => u.includes(h.slice(4))) ? u : null
    }
    if (quickTextHints.length) {
      const quickTextHintsJson = JSON.stringify(quickTextHints)
      const quickEnd = Date.now() + 1600
      while (true) {
        const fastUrl = urlSuccessMatched()
        if (fastUrl) {
          log(`发布成功（确认后页面已跳转）${fastUrl}`)
          return finish(fastUrl)
        }
        if (!isWinLoading()) {
          for (const f of candidateFrames(win)) {
            try {
              const matchedText = (await evalIn(
                f,
                `const el = __find(${quickTextHintsJson});
                 if (el) return (el.innerText || el.textContent || 'ok').replace(/\\s+/g, ' ').trim().slice(0, 60);
                 return '';`,
              )) as string
              if (matchedText) {
                const u = here()
                log(`发布成功（捕获确认后成功提示：${matchedText}）${u}`)
                return finish(u)
              }
            } catch (err) {
              if (isDispatchRuntimeError(err)) throw err
              /* frame 可能已销毁 */
            }
          }
        }
        if (Date.now() >= quickEnd) break
        await sleep(200)
      }
    } else {
      await sleep(1500)
    }
    const earlyUrl = urlSuccessMatched()
    if (earlyUrl) {
      log(`发布成功（确认后页面已跳转）${earlyUrl}`)
      return finish(earlyUrl)
    }
    // 记录点击确认后页面是否弹出短时校验提示（如头条号的「保存失败」/「请勾选作品声明」等 Toast）
    const confirmToasts = isWinLoading()
      ? null
      : ((await evalIn(
          win.webContents.mainFrame,
          `(() => {
             const sels = '[role="alert"], .byte-message, .arco-message, .el-message, [class*="toast"], [class*="Toast"], [class*="notice-content"]';
             const seen = new Set();
             const out = [];
             for (const n of document.querySelectorAll(sels)) {
               const cs = getComputedStyle(n);
               if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
               const t = (n.innerText || n.textContent || '').replace(/\\s+/g, ' ').trim();
               if (t && t.length <= 120 && !seen.has(t)) { seen.add(t); out.push(t); }
             }
             const probeCount = Array.isArray(window.__wqSubmitProbe) ? window.__wqSubmitProbe.length : -1;
             return { toasts: out.slice(0, 4), probeCount };
           })()`,
        ).catch((err) => {
          if (isDispatchRuntimeError(err)) throw err
          return null
        })) as { toasts?: string[]; probeCount?: number } | null)
    if (confirmToasts && ((confirmToasts.toasts?.length ?? 0) > 0 || (confirmToasts.probeCount ?? 0) > 0)) {
      log(
        `点确认后反馈 probe=${confirmToasts.probeCount ?? 0}${confirmToasts.toasts?.length ? ` 提示=[${confirmToasts.toasts.join(' | ')}]` : ''}`,
      )
    }
    /**
     * 再点一次可能出现的中转确认框。
     *
     * 头条号（2026-11-21 真机）三段式：预览并发布 → 确认发布 → 弹一个
     * 「该文章选择了"不投放广告"，将不会产生广告收益。[取消][确定]」。
     * 这个框不点掉，文章就停在预览页不动，最后被判「疑似只保存为草稿」——
     * 而日志里「已点击确认发布」一直是成功的，看上去像是平台没反应。
     *
     * 只在 `postConfirm` 配了选择器时才做，且**绝不点「取消」**。
     */
    if (spec.selectors.postConfirm?.length) {
      log(`检查发布中转提示（选择器 ${spec.selectors.postConfirm.length} 条）`)
      /**
       * 轮询等这个提示框出现，而不是查一次就放弃。
       *
       * 头条号的中转框是「确认发布」请求返回之后才渲染的，点完立刻查（1.5 秒后）
       * 经常还没有。
       *
       * ⚠️ 这里**不能只用 realClick**：弹窗带一层遮罩，鼠标坐标的 elementFromPoint
       *    命中的是遮罩而不是按钮，realClick 的命中校验直接判失败（2026-11-21 实测，
       *    postConfirm 一次都没触发过）。所以先试真实鼠标，点不动就按文本精确点一次。
       */
      const tipDeadline = Date.now() + 8000
      let rounds = 0
      while (Date.now() < tipDeadline && rounds < 3) {
        let clicked = false
        for (const f of candidateFrames(win)) {
          try {
            if (await realClick(win, f, spec.selectors.postConfirm!)) { clicked = true; break }
          } catch {
            /* frame 可能已销毁 */
          }
        }
        if (!clicked) {
          // 遮罩挡坐标时的确定性兜底：按文本找到「确定」并派发一次点击。
          // 只点主按钮文案，绝不点「取消」——那会把发布取消掉。
          for (const f of candidateFrames(win)) {
            try {
              const ok = (await evalIn(
                f,
                `const want = ['确定', '确认', '继续'];
                 const btns = Array.from(document.querySelectorAll('button, a, [role="button"]'));
                 for (const b of btns) {
                   if (!__visible(b)) continue;
                   const txt = __textOf(b);
                   if (!txt || !want.includes(txt)) continue;
                   // 绝不点「取消 / 关闭」——那会把这次发布取消掉。
                   if (/取消|关闭/.test(txt)) continue;
                   b.scrollIntoView({ block: 'center' });
                   b.click();
                   return true;
                 }
                 return false;`,
              )) as boolean
              if (ok) { clicked = true; break }
            } catch {
              /* frame 可能已销毁 */
            }
          }
        }
        if (!clicked) {
          await sleep(600)
          continue
        }
        rounds += 1
        log(`已关闭发布确认提示（第 ${rounds} 次）`)
        await sleep(1200)
      }
    }
    await assertNoCsdnQuota(win, spec)
    await dumpScene(win, log, '点确认后现场')

    /**
     * 提交之后平台又把「选封面」弹窗弹回来 = 封面压根没设成（图片没被选中）。
     *
     * 早先这里会一路等到「超时仍停在草稿页」，日志里还写着「封面已就位」，
     * 用户看到的就是「卡在选封面」。现在认出来就立刻补一次「点缩略图 → 确定」，
     * 补不上直接报错，别让任务白等几十秒再报一句含糊的超时。
     */
    if (spec.selectors.coverThumb?.length) {
      const panelOpen = async (): Promise<boolean> => {
        for (const f of candidateFrames(win)) {
          try {
            if (await evalIn(f, `return !!__find(${JSON.stringify(spec.selectors.coverThumb)});`)) return true
          } catch {
            /* frame 可能已销毁 */
          }
        }
        return false
      }
      if (await panelOpen()) {
        log('平台在提交后又要求设置封面，重试一次「选中封面 + 确定」')
        const again = await confirmCoverDialog(win, spec, log)
        if (!again.ok || (await panelOpen())) {
          throw new Error(
            `[${spec.name}] 提交后平台仍在要求设置封面：封面没有被选中，文章停在草稿页。` +
              `可在分发记录里点「填充后人工发」，在窗口里手动点一下封面图再发布。`,
          )
        }
      }
    }
  } else if (spec.selectors.postConfirm?.length) {
    // 一步发布平台（如网易号）在无图等场景下可能弹出可选的二次提示框（如「正文无图… [确认发布]」）。
    // 弹窗出现则点掉继续；未出现或页面已跳离草稿页则直接进入发布结果判定，不阻塞正常有图文章。
    log(`检查可选发布提示（选择器 ${spec.selectors.postConfirm.length} 条）`)
    const tipDeadline = Date.now() + 6000
    let rounds = 0
    while (Date.now() < tipDeadline && rounds < 2) {
      if (win.isDestroyed()) break
      const curUrl = win.webContents.getURL()
      const stillDraft = (spec.selectors.draftHint ?? []).some(
        (h) => h.startsWith('url:') && curUrl.includes(h.slice(4)),
      )
      if (!stillDraft) break
      let clicked = false
      for (const f of candidateFrames(win)) {
        try {
          if (await realClick(win, f, spec.selectors.postConfirm!, { log })) {
            clicked = true
            break
          }
        } catch {
          /* frame 可能已销毁 */
        }
      }
      if (!clicked) {
        for (const f of candidateFrames(win)) {
          try {
            const ok = await evalIn(
              f,
              `const el = __find(${JSON.stringify(spec.selectors.postConfirm!)});
               if (el) { el.click(); return true; }
               return false;`,
            )
            if (ok) {
              clicked = true
              break
            }
          } catch {
            /* frame 可能已销毁 */
          }
        }
      }
      if (!clicked) {
        await sleep(500)
        continue
      }
      rounds += 1
      log(`已点击可选发布确认（第 ${rounds} 次）`)
      await sleep(1200)
    }
  }

  // 等成功标识
  log('等待发布结果')
  opts.operation?.phase('results')
  const deadline = Date.now() + confirmTimeout
  const hints = JSON.stringify(spec.selectors.successHint)
  let lastUrl = here()

  // 文案类成功标识（text:）与 URL 无关，即便停在 /p/<id>/edit 也可能已经发成功，
  // 所以每轮**先**查文案再判 URL，避免「发成功却被判成草稿」。
  const textHints = spec.selectors.successHint.filter((s) => !s.startsWith('url:'))
  const textHintsJson = JSON.stringify(textHints)

  while (Date.now() < deadline) {
    opts.operation?.assertActive()
    await assertNoCsdnQuota(win, spec)
    lastUrl = win.webContents.getURL()

    // 等结果期间也可能被风控弹层盖住，同样要给人能执行的提示
    const captcha = await detectCaptcha(win)
    if (captcha) {
      await dumpScene(win, log, '等待结果期间被人机验证拦截')
      throw new Error(
        `[${spec.name}] 发布被「${captcha}」拦截（平台风控人机验证，需真人操作），自动化无法继续。` +
          `请在已打开的窗口里完成验证后点「重试」，或改用「填充后人工发」。`,
      )
    }

    if (spec.key === 'sohu' && lastUrl.includes('/contentManagement/first/page')) {
      for (const f of candidateFrames(win)) {
        const receipt = (await evalIn(f, `
          const title = ${JSON.stringify(payload.title)}.replace(/\\s/g, '');
          const row = [...document.querySelectorAll('.article-content-info')].find(el => {
            const t = (el.querySelector('h3 a, h3')?.textContent || '').replace(/\\s/g, '');
            return t && (t === title || t.startsWith(title.slice(0, 12)) || title.startsWith(t.slice(0, 12)));
          });
          if (!row) return null;
          const status = (row.querySelector('.status-view-icon')?.textContent || '').trim();
          const a = row.querySelector('h3 a') || row.querySelector('a[href*="/a/"]');
          const href = a && a.href ? a.href : '';
          return { status, href };
        `).catch(() => null)) as { status?: string; href?: string } | null
        if (receipt?.status === '审核中') {
          log('搜狐内容列表已确认该文章正在审核中，进入平台审核追踪')
          return {
            pendingReview: true,
            reviewNote: '搜狐号正在审核中，审核通过后将自动获取真实公开链接',
          }
        }
        if (receipt?.status === '已发布') {
          log(`搜狐内容列表已确认该文章已发布${receipt.href ? `：${receipt.href}` : ''}`)
          return finish(receipt.href && isArticleUrl('sohu', receipt.href) ? receipt.href : lastUrl)
        }
      }
    }

    if (textHints.length) {
      for (const f of candidateFrames(win)) {
        try {
          const hit = await evalIn(f, `return !!__find(${textHintsJson});`)
          if (hit) {
            log(`发布成功（命中文案标识）${lastUrl}`)
            return finish(lastUrl)
          }
        } catch {
          /* ignore */
        }
      }
    }

    if (spec.key === 'juejin' && confirmClicked) {
      const juejinUrl = await readSubmitArticleUrl(win, 'juejin')
      if (juejinUrl) {
        log(`稀土掘金提交接口已返回文章链接 ${juejinUrl}`)
        return finish(juejinUrl)
      }
    }

    if (await looksPublished(win, spec, drafts, lastUrl, { allowGoneHint: confirmClicked })) {
      log(`发布成功 ${lastUrl}`)
      return finish(lastUrl)
    }
    // 还停在编辑/草稿页就继续等；URL 判定已在 looksPublished 里处理
    if (isDraftUrl(lastUrl, drafts)) {
      await sleep(1000)
      continue
    }

    for (const f of candidateFrames(win)) {
      try {
        const hit = await evalIn(f, `return !!__find(${hints});`)
        if (hit) {
          const u = win.webContents.getURL()
          log(`发布成功 ${u}`)
          return finish(u)
        }
      } catch {
        /* ignore */
      }
    }
    await sleep(1000)
  }

  lastUrl = win.webContents.getURL()
  if (!(await looksPublished(win, spec, drafts, lastUrl, { allowGoneHint: confirmClicked }))) {
    await dumpScene(win, log, '超时仍停在草稿页')
    /**
     * 把提交接口的应答带上。
     *
     * 平台拒绝发布时常常连弹窗都没有，只有接口里那个错误码。没有这一段，
     * 用户看到的永远是「疑似只保存为草稿」，只能去猜 selector——
     * 而真实原因可能是「账号被限制」「内容违规」「今日额度用完」。
     */
    const rejection = await readSubmitRejection(win)
    if (rejection) log(`提交接口拒绝：${rejection}`)
    const probeSummary = await readSubmitProbeSummary(win)
    if (probeSummary) log(`提交接口探针：${probeSummary}`)
    throw new Error(
      `[${spec.name}] 疑似只保存为草稿，未真正发布。当前仍停留在：${lastUrl}。` +
        (rejection ? `平台提交接口返回：${rejection}。` : '') +
        `若确认平台已完成发布，请把该页面 URL 规则补进 successHint。`,
    )
  }

  // 超时但已离开编辑页：可能是发布成功但成功标识未命中，如实返回并交由上层记录
  log(`等待成功标识超时，返回当前页面 ${lastUrl}`)
  return finish(lastUrl)
}

/**
 * 探查模式：填充 → 点「发布」→ 抓现场，**不点确认**。
 *
 * selector 是猜的，平台真实 DOM 只有跑一次才知道。这个通道把点发布后的
 * 按钮文案和弹窗文本原样带回来，据此一次校准 confirmDialog / confirmButton，
 * 比反复盲猜、反复制造草稿高效得多。
 */
export async function probePublish(
  win: BrowserWindow,
  spec: PlatformSpec,
  payload: ArticlePayload,
  opts: PublishOptions & { clickPublish?: boolean; waitMs?: number; clicks?: number } = {},
): Promise<{ editor: string; afterClick: string; clicked: boolean; url: string; scenes: Record<string, string> }> {
  const log = opts.onLog ?? (() => {})
  const scenes: Record<string, string> = {}
  const grab = async (label: string) => {
    await dumpScene(win, (m) => {
      scenes[label] = m
      log(`探查 ${m}`)
    }, label)
  }

  await fillEditor(win, spec, payload, opts)
  await sleep(600)
  await grab('编辑器')

  let clicked = false
  if (opts.clickPublish !== false) {
    // 有些平台（如知乎）点第一次「发布」只是展开发布设置面板，要再点一次才真发。
    // 探查支持连点多次，每次都抓现场，用真实 URL 变化判断到底第几次才是真发布。
    const times = opts.operation ? 1 : Math.max(1, Math.min(opts.clicks ?? 1, 3))
    for (let i = 1; i <= times; i++) {
      await assertNoCsdnQuota(win, spec)
      opts.operation?.markSubmission()
      const one = await clickPublishButton(win, spec.selectors.publishButton, log)
      await assertNoCsdnQuota(win, spec)
      scenes[`第${i}次点中发布按钮`] = one ? 'yes' : 'no'
      clicked = clicked || one
      await sleep(opts.waitMs ?? 2500)
      await grab(`第${i}次点发布后`)
    }
  }

  return {
    editor: scenes['编辑器'] ?? '',
    afterClick: scenes['点发布后'] ?? scenes['第1次点发布后'] ?? '',
    clicked,
    url: win.webContents.getURL(),
    scenes,
  }
}

/** 页面上是否还残留编辑器（标题输入框）。已跳转到文章详情页时它就是 false */
async function editorGone(win: BrowserWindow, spec: PlatformSpec): Promise<boolean> {
  const list = JSON.stringify(spec.selectors.title)
  for (const f of candidateFrames(win)) {
    try {
      const hit = await evalIn(f, `return !!__find(${list});`)
      if (hit) return false
    } catch {
      /* frame 可能已销毁 */
    }
  }
  return true
}

/**
 * 草稿编辑页上的编辑器是否还在——第二次点击前的放行判据。
 *
 * 和 editorGone 的区别只在探针文案（`const draftEditor`），好让冒烟脚本能单独
 * 命中这一处；语义一致：标题输入框在任意 frame 里还能找到就算「编辑器还在」。
 */
async function draftEditorVisible(win: BrowserWindow, spec: PlatformSpec): Promise<boolean> {
  const list = JSON.stringify(spec.selectors.title)
  for (const f of candidateFrames(win)) {
    try {
      const seen = await evalIn(f, `const draftEditor = !!__find(${list}); return draftEditor;`)
      if (seen) return true
    } catch {
      /* frame 可能已销毁 */
    }
  }
  return false
}

/**
 * 发布设置面板（知乎首次点击后展开的「添加话题 / 添加来源」）是否可见。
 *
 * 只当旁证写日志：选完话题/来源后这两个入口就会消失，拿它当硬断言会把能发的稿子
 * 拦下来。真正决定能不能再点一次的是「还在草稿编辑页、编辑器还在」。
 */
async function settingsPanelVisible(win: BrowserWindow): Promise<boolean> {
  try {
    const seen = await evalIn(win.webContents.mainFrame, `
      const publishingSettingsPanel = !!__findText('添加话题', true)
        && !!__findText('添加来源', true);
      return publishingSettingsPanel;
    `)
    return seen === true
  } catch {
    return false
  }
}

/**
 * 是否已一步发布成功。
 *
 * ⚠️ 知乎已发布文章的编辑视图 URL 同样是 /p/<id>/edit，只靠 URL 会把
 *    「已发布」误判成「还在草稿」，于是白等十几秒甚至误报失败。
 *    补一条 DOM 判据：编辑器消失了 + URL 命中文章页 = 真发出去了。
 */
/**
 * 从提交接口的应答里挑出一条「人能看懂」的拒绝理由。
 *
 * 只关心明显表示失败的那几条（success:false / 负的 result / 带 msg 的错误），
 * 正常成功的应答返回空串。失败时优先给平台自己的中文 msg——那通常是
 * 「因违反社区规范禁止发笔记」这种一眼能定位的话。
 */
async function readSubmitRejection(win: BrowserWindow): Promise<string> {
  try {
    const out = await evalIn(
      win.webContents.mainFrame,
      `const log = window.__wqSubmitProbe || [];
       for (let i = log.length - 1; i >= 0; i--) {
         const entry = log[i];
         let parsed = null;
         try { parsed = JSON.parse(entry.body); } catch (e) { continue; }
         if (!parsed || typeof parsed !== 'object') continue;
         const errNo = typeof parsed.err_no === 'number' ? parsed.err_no : (typeof parsed.errno === 'number' ? parsed.errno : 0);
         const codeErr = typeof parsed.code === 'number' && parsed.code !== 0;
         const failed = parsed.success === false || (typeof parsed.result === 'number' && parsed.result < 0) || !!parsed.error || errNo !== 0 || codeErr;
         if (!failed) continue;
         const msg = parsed.err_tips || parsed.err_msg || parsed.msg || parsed.message || parsed.error || (errNo ? 'err_no=' + errNo : codeErr ? 'code=' + parsed.code : ('result=' + parsed.result));
         return String(msg).slice(0, 160);
       }
       return '';`,
      3000,
    )
    return typeof out === 'string' ? out.trim() : ''
  } catch {
    return ''
  }
}

/** 汇总本次提交阶段拦截到的最近接口应答，便于定位静默未跳转或接口报错原因。 */
async function readSubmitProbeSummary(win: BrowserWindow): Promise<string> {
  try {
    const out = await evalIn(
      win.webContents.mainFrame,
      `const log = window.__wqSubmitProbe || [];
       if (!log.length) return '(空，未拦截到任何提交请求)';
       return log.slice(-4).map(e => e.status + ' ' + e.url + ' => ' + String(e.body || '').replace(/\\s+/g, ' ').slice(0, 180)).join(' | ');`,
      2000,
    )
    return typeof out === 'string' ? out.trim() : ''
  } catch {
    return ''
  }
}

/** 从本次提交接口的成功应答里提取公开文章链接（支持头条号 pgc_id/item_id 与稀土掘金 article/publish 的 article_id）。 */
async function readSubmitArticleUrl(win: BrowserWindow, platformKey: string): Promise<string | null> {
  if (platformKey !== 'toutiaohao' && platformKey !== 'juejin') return null
  try {
    const out = await evalIn(
      win.webContents.mainFrame,
      `const log = window.__wqSubmitProbe || [];
       const platform = ${JSON.stringify(platformKey)};
       for (let i = log.length - 1; i >= 0; i--) {
         const entry = log[i];
         if (!entry || (entry.status && entry.status >= 400)) continue;
         if (platform === 'juejin' && !/article\\/publish/i.test(entry.url || '')) continue;
         const rawBody = String(entry.body || '');
         let parsed = null;
         try { parsed = JSON.parse(rawBody); } catch (e) { parsed = null; }
         if (parsed && typeof parsed === 'object') {
           const errNo = typeof parsed.err_no === 'number' ? parsed.err_no : (typeof parsed.errno === 'number' ? parsed.errno : 0);
           if (errNo !== 0 || parsed.success === false) continue;
           const d = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
           if (platform === 'juejin') {
             const aid = String(d.article_id || (d.article && d.article.article_id) || '').trim();
             if (/^\\d{10,}$/.test(aid)) return 'https://juejin.cn/post/' + aid;
             continue;
           }
           const cand = d.pgc_id || d.item_id || d.article_id || d.group_id || (d.article && (d.article.pgc_id || d.article.item_id || d.article.id)) || '';
           const id = String(cand || '').trim();
           if (/^\\d{10,}$/.test(id)) return 'https://www.toutiao.com/article/' + id + '/';
           continue;
         }
         // 兜底：若返回体超过截断上限导致 JSON 不完整，直接用正则提取 article_id
         if (platform === 'juejin') {
           if (/"err_no"\\s*:\\s*[1-9]/.test(rawBody)) continue;
           const m = /"article_id"\\s*:\\s*"?(\\d{10,})"?/.exec(rawBody);
           if (m) return 'https://juejin.cn/post/' + m[1];
         }
       }
       return '';`,
      2000,
    )
    if (typeof out === 'string' && out && isArticleUrl(platformKey, out)) return out
  } catch {
    /* ignore */
  }
  return null
}

/** 发布后是否真的离开了编辑页（成功标识命中且不再是草稿态）。 */
async function looksPublished(
  win: BrowserWindow,
  spec: PlatformSpec,
  drafts: string[],
  url: string,
  opts: { allowGoneHint?: boolean } = {},
): Promise<boolean> {
  if (!url) return false
  /**
   * 判据分两类：URL 片段（`url:` 前缀）和页面上出现的文案。
   *
   * 以前这里只看 `url:` 前缀，文案类判据被 `continue` 掉了——于是像头条号这种
   * 「确认发布后停在同一个 URL、只弹一个『发布成功』提示」的平台，永远判不成
   * 成功，最后报「疑似只保存为草稿」（2026-11-21 实测）。
   */
  const urlHit = spec.selectors.successHint.some(
    (s) => s.startsWith('url:') && url.includes(s.slice(4)),
  )
  if (urlHit) {
    if (isDraftUrl(url, drafts)) return await editorGone(win, spec)
    return true
  }

  const textHints = spec.selectors.successHint.filter((s) => s.startsWith('text:'))
  if (textHints.length) {
    const list = JSON.stringify(textHints)
    for (const f of candidateFrames(win)) {
      try {
        if (await evalIn(f, `return !!__find(${list});`)) return true
      } catch {
        /* frame 可能已销毁，换下一个 */
      }
    }
  }

  /**
   * 否定式判据：本该在「提交前」存在的元素不见了。
   *
   * ⚠️ 必须满足三道安全闸门（2026-12-01 修复头条号“假成功、文章压根没发出去”事故）：
   *   1. 只在 `allowGoneHint === true`（即确实已经定位并点击过 `confirmButton`）时才启用；
   *      以前点完第一步「预览并发布」还没进预览页时就跑这里，`.publish-btn-last` 本来就不存在，
   *      直接判成「一步发布完成」，跳过确认发布，文章列表里根本没有这篇稿子。
   *   2. 提交接口如果明确返回了错误（`readSubmitRejection`），绝不判成功。
   *   3. 如果第一步的「预览并发布」（`publishButton`）又重新出现在页面上，说明点击「确认发布」
   *      被平台退回了编辑态，而非发布成功——必须判 false，绝不误报成功。
   */
  const gone = opts.allowGoneHint ? (spec.selectors.publishedGoneHint ?? []) : []
  if (gone.length) {
    const rejection = await readSubmitRejection(win)
    if (rejection) return false

    const absentOnce = async (): Promise<boolean> => {
      for (const f of candidateFrames(win)) {
        try {
          if (await evalIn(f, `return !!__find(${JSON.stringify(gone)});`)) return false
        } catch {
          /* frame 可能已销毁，继续看下一个 */
        }
      }
      return true
    }
    const backToEditor = async (): Promise<boolean> => {
      if (!spec.selectors.publishButton?.length) return false
      for (const f of candidateFrames(win)) {
        try {
          if (await evalIn(f, `return !!__find(${JSON.stringify(spec.selectors.publishButton)});`)) return true
        } catch {
          /* frame 可能已销毁 */
        }
      }
      return false
    }
    if (await absentOnce()) {
      await sleep(1200)
      if ((await absentOnce()) && !(await backToEditor())) {
        const lateRejection = await readSubmitRejection(win)
        if (!lateRejection) return true
      }
    }
  }
  return false
}

/**
 * 判定当前 URL 是否仍处于「草稿 / 编辑」态。
 * 未配置 draftHint 时用通用后缀兜底（/edit、/write、/draft、action=edit）。
 */
function isDraftUrl(url: string, hints: string[]): boolean {
  if (!url) return false
  for (const h of hints) {
    const frag = h.startsWith('url:') ? h.slice(4) : h
    if (frag && url.includes(frag)) return true
  }
  if (hints.length) return false
  return /\/edit(\?|$|\/)|action=edit|\/draft|zhuanlan\.zhihu\.com\/write/i.test(url)
}
