import fs from 'node:fs'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { boundedPageCall } from './dispatch-runtime'

const COVER_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/** 递归校验元素及其全部祖先均可见，避免误命中微信 DOM 中外层 display:none 的隐藏弹窗。 */
const IS_VIS_HELPER = `
const __isVis = (el) => {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  for (let cur = el; cur; cur = cur.parentElement) {
    const s = getComputedStyle(cur);
    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
  }
  return true;
};
`

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 仅关闭微信公众号新手引导/公告类浮层（如「路线指南」「我知道了」），绝不误关封面或发表弹窗。 */
export async function dismissWechatOnboardingTips(
  win: BrowserWindow,
  log: (m: string) => void = () => {},
): Promise<boolean> {
  const closed = (await boundedPageCall(
    () =>
      win.webContents.executeJavaScript(
        `(function(){
          ${IS_VIS_HELPER}
          const dlgs = Array.from(document.querySelectorAll('.weui-desktop-dialog')).filter(__isVis);
          for (const d of dlgs) {
            const txt = (d.innerText || '').replace(/\\s+/g, ' ');
            if (/选择图片|编辑封面|发表|群发|扫码|验证/.test(txt)) continue;
            const closeBtn = d.querySelector('.weui-desktop-dialog__close-btn, .weui-desktop-icon-btn')
              || Array.from(d.querySelectorAll('button, a')).find(b => __isVis(b) && /^我知道了$|^知道了$|^关闭$/.test((b.innerText || '').trim()));
            if (closeBtn && __isVis(closeBtn)) {
              closeBtn.click();
              return txt.slice(0, 40) || 'closed';
            }
          }
          return '';
        })()`,
        true,
      ),
    3000,
    { abortOnTimeout: false },
  ).catch(() => '')) as string
  if (closed) {
    log(`已关闭公众号引导浮层：${closed}`)
    await sleep(350)
    return true
  }
  return false
}

/**
 * 自动填写微信公众号「作者」字段（微信硬限制中文 8 字 / 英文 16 字符）。
 * 优先取传入的 author（品牌名或公众号名），失败仅记日志不中止发表流程。
 */
export async function fillWechatAuthor(
  win: BrowserWindow,
  rawAuthor: string | null | undefined,
  log: (m: string) => void = () => {},
): Promise<boolean> {
  const author = (rawAuthor ?? '').trim().slice(0, 8)
  if (!author) return false
  try {
    const res = (await boundedPageCall(
      () =>
        win.webContents.executeJavaScript(
          `(function(){
            const sels = [
              '#author',
              'input#author',
              'input.js_author',
              'input[name="author"]',
              'input[placeholder*="请输入作者"]',
              'input[placeholder*="作者"]',
              '.weui-desktop-form__input[placeholder*="作者"]'
            ];
            let el = null;
            for (const s of sels) {
              const found = document.querySelector(s);
              if (found) { el = found; break; }
            }
            if (!el) return { ok: false, reason: 'not_found' };
            try { el.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (e) {}
            el.focus();
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            if (setter) setter.call(el, ${JSON.stringify(author)});
            else el.value = ${JSON.stringify(author)};
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new Event('blur', { bubbles: true }));
            const got = String(el.value || '').trim();
            return { ok: got.length > 0, got };
          })()`,
          true,
        ),
      5000,
      { abortOnTimeout: false },
    )) as { ok?: boolean; got?: string; reason?: string } | null
    if (res?.ok) {
      log(`公众号作者已填写：${res.got || author}`)
      return true
    }
    log(`公众号作者输入框未命中（${res?.reason || 'empty'}），已跳过`)
    return false
  } catch {
    log('公众号作者填写异常，已跳过')
    return false
  }
}

/** 检测公众号封面预览区是否真正显示了非空封面图（排除默认隐藏的 style="display:none; background-image:url(\"\")"）。 */
async function hasRealWechatCover(win: BrowserWindow): Promise<boolean> {
  const ok = (await boundedPageCall(
    () =>
      win.webContents.executeJavaScript(
        `(function(){
          ${IS_VIS_HELPER}
          const preview = document.querySelector('#js_cover_area .js_cover_preview_new');
          if (preview && __isVis(preview)) {
            const bg = String(preview.style.backgroundImage || getComputedStyle(preview).backgroundImage || '');
            if (/url\\(["']?(?:https?:|blob:|\\/\\/)/i.test(bg)) return true;
          }
          const cdnInput = document.querySelector('#js_cover_area input.js_cdn_url, input[name="cdn_url"]');
          if (cdnInput && /^https?:\\/\\//i.test(String(cdnInput.value || ''))) return true;
          return false;
        })()`,
        true,
      ),
    3000,
    { abortOnTimeout: false },
  ).catch(() => false)) as boolean
  return ok === true
}

/**
 * 自动上传并裁剪确认微信公众号封面图（基于 2026-12-06 真机实测 DOM 校准）。
 *
 * 实测精确路径：
 *  1. 先关引导浮层，滚动到 `#js_cover_area`，点击 `#js_cover_null .js_imagedialog`（「从图片库选择」）；
 *     注意：绝不点击「上传文件」按钮，防止弹出 Windows 原生文件对话框卡死；
 *  2. 等待「选择图片」弹窗出现，向弹窗内 `.js_upload_btn_container input[type="file"]` 注入封面文件；
 *  3. 等待新图片上传完成并出现在 `.weui-desktop-img-picker__item` 首项，选中首项后点击「下一步」；
 *  4. 等待「编辑封面（2.35:1 / 1:1）」裁剪弹窗就绪，点击底栏主按钮「确认」；
 *  5. 校验 `#js_cover_area .js_cover_preview_new` 真正可见且含有效封面 URL。
 */
export async function uploadWechatCover(
  win: BrowserWindow,
  coverPath: string | null | undefined,
  log: (m: string) => void = () => {},
): Promise<boolean> {
  if (!coverPath || !fs.existsSync(coverPath)) return false
  if (await hasRealWechatCover(win)) {
    log('公众号封面已存在，跳过重复上传')
    return true
  }

  const ext = path.extname(coverPath).toLowerCase()
  const mime = COVER_MIME[ext] ?? 'image/jpeg'
  const filename = path.basename(coverPath) || 'cover.jpg'
  let b64: string
  try {
    b64 = fs.readFileSync(coverPath).toString('base64')
  } catch {
    return false
  }

  await dismissWechatOnboardingTips(win, log)
  log(`尝试自动上传公众号封面：${filename}`)

  // 1) 打开封面「从图片库选择」弹窗（不触发系统文件选择器）
  const opened = (await boundedPageCall(
    () =>
      win.webContents.executeJavaScript(
        `(function(){
          const area = document.querySelector('#js_cover_area');
          if (area) {
            try { area.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (e) {}
          }
          const btn = document.querySelector('#js_cover_null .js_imagedialog')
            || document.querySelector('#js_cover_area .js_imagedialog');
          if (!btn) return { ok: false, reason: 'no_imagedialog_btn' };
          btn.click();
          return { ok: true };
        })()`,
        true,
      ),
    4000,
    { abortOnTimeout: false },
  ).catch(() => null)) as { ok?: boolean; reason?: string } | null

  if (!opened?.ok) {
    log(`公众号封面「从图片库选择」入口未命中（${opened?.reason || 'unknown'}），保留给人工设置`)
    return false
  }

  // 2) 等待「选择图片」弹窗与内部的上传控件挂载完成（最多等 6 秒）
  let beforeState: { count: number; firstText: string } | null = null
  for (let i = 0; i < 12; i++) {
    await sleep(500)
    const ready = (await boundedPageCall(
      () =>
        win.webContents.executeJavaScript(
          `(function(){
            ${IS_VIS_HELPER}
            const dlg = Array.from(document.querySelectorAll('.weui-desktop-dialog'))
              .find(d => __isVis(d) && (d.innerText || '').includes('选择图片'));
            if (!dlg) return null;
            const inp = dlg.querySelector('.js_upload_btn_container input[type="file"], .webuploader-container input[type="file"], input[type="file"]');
            if (!inp) return null;
            const items = Array.from(dlg.querySelectorAll('.weui-desktop-img-picker__item')).filter(__isVis);
            const firstText = items[0] ? (items[0].innerText || '').replace(/\\s+/g, ' ').trim() : '';
            return { count: items.length, firstText };
          })()`,
          true,
        ),
      3000,
      { abortOnTimeout: false },
    ).catch(() => null)) as { count: number; firstText: string } | null
    if (ready) {
      beforeState = ready
      break
    }
  }

  if (!beforeState) {
    log('公众号「选择图片」弹窗未在 6s 内就绪，保留给人工设置')
    return false
  }

  // 3) 向「选择图片」弹窗专用的 webuploader <input type="file"> 注入封面文件
  const injected = (await boundedPageCall(
    () =>
      win.webContents.executeJavaScript(
        `(function(){
          ${IS_VIS_HELPER}
          const dlg = Array.from(document.querySelectorAll('.weui-desktop-dialog'))
            .find(d => __isVis(d) && (d.innerText || '').includes('选择图片'));
          if (!dlg) return { ok: false, reason: 'dialog_gone' };
          const target = dlg.querySelector('.js_upload_btn_container input[type="file"], .webuploader-container input[type="file"], input[type="file"]');
          if (!target) return { ok: false, reason: 'no_dialog_file_input' };
          const bin = atob(${JSON.stringify(b64)});
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const file = new File([bytes], ${JSON.stringify(filename)}, { type: ${JSON.stringify(mime)} });
          const dt = new DataTransfer();
          dt.items.add(file);
          try {
            target.files = dt.files;
          } catch (e) {
            Object.defineProperty(target, 'files', { value: dt.files, configurable: true, writable: true });
          }
          target.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true };
        })()`,
        true,
      ),
    6000,
    { abortOnTimeout: false },
  ).catch(() => null)) as { ok?: boolean; reason?: string } | null

  if (!injected?.ok) {
    log(`公众号图片库上传控件注入失败（${injected?.reason || 'unknown'}），保留给人工设置`)
    return false
  }

  log('公众号封面文件已提交到图片库，等待上传完成并自动选中')

  // 4) 等待图片上传完成（首项更新或已自动选中），选中后点击「下一步」
  let clickedNext = false
  for (let round = 0; round < 18; round++) {
    await sleep(700)
    const res = (await boundedPageCall(
      () =>
        win.webContents.executeJavaScript(
          `(function(){
            ${IS_VIS_HELPER}
            const dlg = Array.from(document.querySelectorAll('.weui-desktop-dialog'))
              .find(d => __isVis(d) && (d.innerText || '').includes('选择图片'));
            if (!dlg) return { movedOn: true };
            // 若还在上传进度中，先等它传完
            const uploading = /上传中|正在上传/.test(dlg.innerText || '');
            if (uploading) return { uploading: true };
            const items = Array.from(dlg.querySelectorAll('.weui-desktop-img-picker__item')).filter(__isVis);
            const first = items[0];
            const firstText = first ? (first.innerText || '').replace(/\\s+/g, ' ').trim() : '';
            const uploadedNew = items.length > ${beforeState.count} || (firstText && firstText !== ${JSON.stringify(beforeState.firstText)});
            const nextBtn = Array.from(dlg.querySelectorAll('button')).find(b => __isVis(b) && (b.innerText || '').replace(/\\s+/g, '') === '下一步');
            const nextEnabled = Boolean(nextBtn && !nextBtn.disabled && !nextBtn.classList.contains('weui-desktop-btn_disabled'));
            if (nextEnabled && (uploadedNew || ${round} >= 4)) {
              nextBtn.click();
              return { clickedNext: true, firstText };
            }
            // 上传完成后如微信未自动勾选第一张，主动点选第一张卡片
            if (first && (uploadedNew || ${round} >= 5)) {
              first.click();
              return { pickedFirst: true, firstText, uploadedNew };
            }
            return { waiting: true, count: items.length, firstText };
          })()`,
          true,
        ),
      4000,
      { abortOnTimeout: false },
    ).catch(() => null)) as { clickedNext?: boolean; movedOn?: boolean; pickedFirst?: boolean; firstText?: string } | null

    if (res?.pickedFirst) {
      log(`公众号图片库已选中封面：${res.firstText || '首张图片'}`)
    }
    if (res?.clickedNext || res?.movedOn) {
      clickedNext = true
      log('公众号封面选择：已点击「下一步」，等待进入裁剪确认')
      break
    }
  }

  if (!clickedNext) {
    log('公众号图片库未能推进到裁剪确认，保留给人工处理')
    return false
  }

  // 5) 等待「编辑封面（2.35:1 / 1:1）」裁剪弹窗渲染完成后，点击底栏主按钮「确认」
  for (let round = 0; round < 16; round++) {
    await sleep(750)
    if (await hasRealWechatCover(win)) {
      log('公众号封面已真正生效')
      return true
    }
    const cropStep = (await boundedPageCall(
      () =>
        win.webContents.executeJavaScript(
          `(function(){
            ${IS_VIS_HELPER}
            const dlgs = Array.from(document.querySelectorAll('.weui-desktop-dialog')).filter(__isVis);
            const cropDlg = dlgs.find(d => /编辑封面|裁剪|2\\.35:1|1:1/.test(d.innerText || '')) || dlgs[dlgs.length - 1];
            if (!cropDlg) return { noDialog: true };
            const ft = cropDlg.querySelector('.weui-desktop-dialog__ft') || cropDlg;
            const btns = Array.from(ft.querySelectorAll('button, a.weui-desktop-btn')).filter(__isVis);
            const primary = btns.find(b => {
              const t = (b.innerText || '').replace(/\\s+/g, '');
              if (!['确认', '完成', '确定', '下一步'].includes(t)) return false;
              const disabled = b.disabled || b.classList.contains('weui-desktop-btn_disabled') || b.getAttribute('aria-disabled') === 'true';
              return !disabled;
            });
            if (primary) {
              const label = (primary.innerText || '').trim();
              primary.click();
              return { clicked: label };
            }
            return { waiting: true };
          })()`,
          true,
        ),
      4000,
      { abortOnTimeout: false },
    ).catch(() => null)) as { clicked?: string; noDialog?: boolean } | null

    if (cropStep?.clicked) {
      log(`公众号封面裁剪：已点击「${cropStep.clicked}」`)
      if (cropStep.clicked === '确认' || cropStep.clicked === '完成' || cropStep.clicked === '确定') {
        await sleep(1200)
        if (await hasRealWechatCover(win)) {
          log('公众号封面设置完成并已校验生效')
          return true
        }
      }
    }
  }

  const finalOk = await hasRealWechatCover(win)
  log(finalOk ? '公众号封面已生效' : '公众号封面未能自动确认生效，保留给人工微调')
  return finalOk
}

export interface WechatQrSnapshot {
  found: boolean
  dataUrl: string | null
  expired: boolean
  hint: string | null
}

/**
 * 抓取当前微信公众号页面上的「管理员微信扫码确认发表」二维码。
 *
 * 严格使用全祖先 `__isVis` 过滤，避免命中微信 DOM 中隐藏的提示弹窗；
 * 优先在页面内把同源 <img>/<canvas> 绘制到带白边的 Canvas 上直接导出 PNG DataURL（后台窗口也可抓取），
 * 跨域污染时自动退回 Electron `capturePage(rect)`。
 */
export async function captureWechatQrSnapshot(
  win: BrowserWindow,
  opts: { autoRefresh?: boolean } = {},
): Promise<WechatQrSnapshot> {
  if (win.isDestroyed()) return { found: false, dataUrl: null, expired: false, hint: null }

  const probe = (await boundedPageCall(
    () =>
      win.webContents.executeJavaScript(
        `(function(){
          ${IS_VIS_HELPER}
          const dialogs = Array.from(document.querySelectorAll('.weui-desktop-dialog, .weui-desktop-drawer, [role="dialog"], .dialog_wrp, .safe_qr_dialog, .qrcode_dialog, .masssend_dialog'))
            .filter(d => __isVis(d) && d.getBoundingClientRect().width > 140 && d.getBoundingClientRect().height > 120);
          const scope = dialogs.length ? dialogs[dialogs.length - 1] : document.body;
          const scopeText = ((scope && scope.innerText) || '').replace(/\\s+/g, ' ');
          const expired = /二维码已过期|二维码已失效|点击刷新|重新获取二维码|已过期/.test(scopeText);
          if (expired && ${JSON.stringify(Boolean(opts.autoRefresh))}) {
            const refreshables = Array.from(scope.querySelectorAll('a, button, span, i, div')).filter(el => {
              if (!__isVis(el)) return false;
              const t = (el.innerText || el.textContent || '').replace(/\\s+/g, '');
              const cls = String(el.className || '');
              return /刷新|重试|重新获取/.test(t) || /refresh|reload/i.test(cls);
            });
            if (refreshables[0]) {
              try { refreshables[0].click(); } catch (e) {}
            }
          }

          const candidates = [];
          const sels = [
            'img[src*="safeassistant"]',
            'img[src*="getqrcode"]',
            'img[src*="qrcode"]',
            'img[src*="scan"]',
            'img.js_qrcode_img',
            '.qrcode img',
            '.qrcode canvas',
            'canvas',
            'img'
          ];
          const seen = new Set();
          for (const sel of sels) {
            for (const el of Array.from(scope.querySelectorAll(sel))) {
              if (seen.has(el) || !__isVis(el)) continue;
              seen.add(el);
              const r = el.getBoundingClientRect();
              if (r.width < 90 || r.height < 90 || r.width > 420 || r.height > 420) continue;
              const ratio = r.width / r.height;
              if (ratio < 0.75 || ratio > 1.35) continue;
              const src = (el.tagName === 'IMG' ? String(el.currentSrc || el.src || '') : '');
              const cls = String(el.className || '') + ' ' + String(el.id || '');
              const isQrLike = /safeassistant|qrcode|getqrcode|scan|verify/i.test(src + ' ' + cls)
                || (dialogs.length > 0 && /扫码|微信扫描|管理员|验证|确认发表|群发/.test(scopeText));
              if (!isQrLike) continue;
              if (el.tagName === 'IMG' && (!el.complete || !el.naturalWidth)) continue;
              candidates.push({
                el,
                rect: {
                  x: Math.max(0, Math.floor(r.left) - 10),
                  y: Math.max(0, Math.floor(r.top) - 10),
                  width: Math.ceil(r.width) + 20,
                  height: Math.ceil(r.height) + 20,
                },
                priority: /safeassistant|getqrcode|qrcode/i.test(src + ' ' + cls) ? 2 : 1,
              });
            }
          }
          candidates.sort((a, b) => b.priority - a.priority);
          const hit = candidates[0];
          if (!hit) {
            return { found: false, expired, hint: dialogs.length ? scopeText.slice(0, 160) : null };
          }
          let dataUrl = null;
          try {
            const pad = 12;
            const w = Math.max(120, Math.min(360, Math.round(hit.rect.width)));
            const h = Math.max(120, Math.min(360, Math.round(hit.rect.height)));
            const c = document.createElement('canvas');
            c.width = w + pad * 2;
            c.height = h + pad * 2;
            const ctx = c.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, c.width, c.height);
              ctx.drawImage(hit.el, pad, pad, w, h);
              const out = c.toDataURL('image/png');
              if (out && out.startsWith('data:image/png;base64,') && out.length > 200) {
                dataUrl = out;
              }
            }
          } catch (e) {}
          return {
            found: true,
            dataUrl,
            rect: hit.rect,
            expired,
            hint: /扫码|管理员|验证|确认/.test(scopeText) ? '请使用公众号管理员微信扫码确认发表' : scopeText.slice(0, 120),
          };
        })()`,
        true,
      ),
    4000,
    { abortOnTimeout: false },
  ).catch(() => null)) as {
    found?: boolean
    dataUrl?: string | null
    rect?: { x: number; y: number; width: number; height: number }
    expired?: boolean
    hint?: string | null
  } | null

  if (!probe?.found) {
    return { found: false, dataUrl: null, expired: Boolean(probe?.expired), hint: probe?.hint ?? null }
  }

  let dataUrl = probe.dataUrl ?? null
  if (!dataUrl && probe.rect && !win.isDestroyed()) {
    try {
      const img = await win.webContents.capturePage(probe.rect)
      const png = img.toPNG()
      if (png.length > 100) {
        dataUrl = `data:image/png;base64,${png.toString('base64')}`
      }
    } catch {
      /* ignore */
    }
  }

  return {
    found: Boolean(dataUrl),
    dataUrl,
    expired: Boolean(probe.expired),
    hint: probe.hint ?? '请使用公众号管理员微信扫码确认发表',
  }
}

/**
 * 公众号填完标题/作者/正文/摘要/封面后，自动点击「发表」→「发表/继续发表/群发」并抓出管理员扫码确认二维码。
 */
export async function triggerWechatPublishAndCaptureQr(
  win: BrowserWindow,
  log: (m: string) => void = () => {},
): Promise<{ qrDataUrl: string | null; hint: string | null; blockedReason: string | null }> {
  await dismissWechatOnboardingTips(win, log)

  const coverOk = await hasRealWechatCover(win)
  if (!coverOk) {
    log('公众号尚未检测到有效封面，跳过自动点击发表，交由人工窗口确认封面后发表')
    return { qrDataUrl: null, hint: null, blockedReason: '封面图尚未设置成功，请在窗口中确认封面后点击「发表」' }
  }

  // 点击底部「发表」按钮（#js_send，绝不点「保存为草稿」#js_submit）
  const firstClick = (await boundedPageCall(
    () =>
      win.webContents.executeJavaScript(
        `(function(){
          ${IS_VIS_HELPER}
          const btn = document.querySelector('#js_send') || Array.from(document.querySelectorAll('button, a')).find(b => __isVis(b) && (b.innerText || b.textContent || '').replace(/\\s+/g, '') === '发表');
          if (!btn) return 'not_found';
          const disabled = btn.disabled || btn.classList.contains('weui-desktop-btn_disabled');
          if (disabled) return 'disabled';
          try { btn.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (e) {}
          btn.click();
          return 'clicked';
        })()`,
        true,
      ),
    4000,
    { abortOnTimeout: false },
  ).catch(() => null)) as string | null

  if (firstClick !== 'clicked') {
    log(`公众号「发表」按钮未就绪（${firstClick || 'unknown'}），转交窗口人工处理`)
    return {
      qrDataUrl: null,
      hint: null,
      blockedReason: firstClick === 'disabled' ? '发表按钮暂不可用（请检查标题、正文或封面是否完整）' : null,
    }
  }

  log('已点击公众号「发表」，等待发表设置弹窗与管理员扫码二维码')

  // 最多 12 轮（约 12 秒）：推进「发表 / 继续发表 / 继续群发 / 确认发表」弹窗，直到抓出管理员扫码二维码
  let lastDialogSummary = ''
  for (let step = 0; step < 12; step++) {
    await sleep(1000)

    const qr = await captureWechatQrSnapshot(win)
    if (qr.found && qr.dataUrl) {
      log('已抓取到微信公众号管理员确认二维码，正在同步回主站')
      return { qrDataUrl: qr.dataUrl, hint: qr.hint, blockedReason: null }
    }

    const dialogAction = (await boundedPageCall(
      () =>
        win.webContents.executeJavaScript(
          `(function(){
            ${IS_VIS_HELPER}
            // 先查可见的 toast 校验报错
            for (const sel of ['.weui-desktop-tips', '.JS_TIPS', '.page_tips']) {
              const toast = document.querySelector(sel);
              if (toast && __isVis(toast)) {
                const t = (toast.innerText || '').replace(/\\s+/g, ' ').trim();
                if (/请设置封面|必须插入.*封面|请上传封面|标题不能为空|字数超出|请先/.test(t)) {
                  return { blocked: t.slice(0, 120) };
                }
              }
            }
            const containers = Array.from(document.querySelectorAll('.weui-desktop-dialog, .weui-desktop-drawer, [role="dialog"], .masssend_dialog, .publish_dialog, .appmsg_publish_dialog, .weui-desktop-popover'))
              .filter(d => __isVis(d) && d.getBoundingClientRect().width > 180 && d.getBoundingClientRect().height > 100);
            if (!containers.length) return { waiting: true };
            const top = containers[containers.length - 1];
            const txt = (top.innerText || '').replace(/\\s+/g, ' ').trim();
            const btns = Array.from(top.querySelectorAll('button, a.weui-desktop-btn, .weui-desktop-btn_primary')).filter(__isVis);
            const btnLabels = btns.map(b => (b.innerText || '').replace(/\\s+/g, '')).filter(Boolean).slice(0, 8);
            if (/微信扫一扫|管理员.*扫码|扫码验证|扫码确认/.test(txt)) {
              return { qrLoading: true, summary: txt.slice(0, 80), btnLabels };
            }
            const target = btns.find(b => {
              const t = (b.innerText || '').replace(/\\s+/g, '');
              if (!['发表', '继续发表', '群发', '继续群发', '确定', '确认发表', '立即发表', '群发并发表'].includes(t)) return false;
              const disabled = b.disabled || b.classList.contains('weui-desktop-btn_disabled');
              return !disabled;
            });
            if (target) {
              const label = (target.innerText || '').trim();
              target.click();
              return { clicked: label, summary: txt.slice(0, 80), btnLabels };
            }
            return { waiting: true, summary: txt.slice(0, 80), btnLabels };
          })()`,
          true,
        ),
      4000,
      { abortOnTimeout: false },
    ).catch(() => null)) as {
      blocked?: string
      clicked?: string
      qrLoading?: boolean
      summary?: string
      btnLabels?: string[]
    } | null

    if (dialogAction?.blocked) {
      log(`公众号发表前提示：${dialogAction.blocked}`)
      return { qrDataUrl: null, hint: null, blockedReason: dialogAction.blocked }
    }
    if (dialogAction?.clicked) {
      log(`公众号发表弹窗：已点击「${dialogAction.clicked}」（按钮=${(dialogAction.btnLabels ?? []).join('|')}）`)
    } else if (dialogAction?.summary && dialogAction.summary !== lastDialogSummary) {
      lastDialogSummary = dialogAction.summary
      log(`公众号当前可见弹窗：${dialogAction.summary} 按钮=[${(dialogAction.btnLabels ?? []).join('|')}]`)
    }
  }

  return { qrDataUrl: null, hint: null, blockedReason: null }
}
