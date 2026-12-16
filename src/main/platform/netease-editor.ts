import fs from 'node:fs'
import path from 'node:path'
import type { BrowserWindow } from 'electron'

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function selectNeteaseCoverMode(win: BrowserWindow, modeText: '单图' | '自动'): Promise<boolean> {
  if (win.isDestroyed()) return false
  const ok = await win.webContents.mainFrame.executeJavaScript(
    `(() => {
      const target = [...document.querySelectorAll('.cover-pic__radio')].find(
        (el) => (el.textContent || '').trim() === ${JSON.stringify(modeText)}
      );
      if (!target) return false;
      target.scrollIntoView({ block: 'center' });
      target.click();
      return true;
    })()`,
    true,
  )
  return Boolean(ok)
}

async function closeAnyNeteaseModal(win: BrowserWindow): Promise<void> {
  if (win.isDestroyed()) return
  await win.webContents.mainFrame
    .executeJavaScript(
      `(() => {
        const close = document.querySelector('.ne-modal-close, .ne-modal .custom-button');
        if (close) close.click();
      })()`,
      true,
    )
    .catch(() => undefined)
}

/**
 * 网易号封面配置：
 * - 内容资产有封面图（coverPath 存在）：先通过编辑器工具栏图片入口上传到正文
 *   （网易号封面选择器要求正文中至少有一张图），再切「单图」尝试选中该图作为封面；
 *   若单图裁剪弹窗未命中则回退「自动」，由网易号自动取已上传的图片作封面。
 * - 内容资产无封面图：直接将封面模式切换为「自动」，避免默认「三图」导致阻塞。
 */
export async function configureNeteaseCover(
  win: BrowserWindow,
  coverPath: string | undefined,
  log: (m: string) => void,
): Promise<void> {
  const hasRealCover = Boolean(coverPath && fs.existsSync(coverPath) && fs.statSync(coverPath).size > 0)
  if (!hasRealCover) {
    const switched = await selectNeteaseCoverMode(win, '自动')
    log(switched ? '内容资产无封面，已将网易号封面切为「自动」' : '内容资产无封面，未能切换网易号封面模式')
    return
  }

  const filePath = coverPath!
  const ext = path.extname(filePath).toLowerCase()
  const mime = MIME_BY_EXT[ext] ?? 'image/png'
  const fileName = path.basename(filePath) || 'cover.png'
  const b64 = fs.readFileSync(filePath).toString('base64')
  log(`内容资产带封面（${fileName}），通过网易号图片上传入口写入并设置单图封面`)

  try {
    // 1. 打开编辑器工具栏「图片」上传弹窗
    const opened = await win.webContents.mainFrame.executeJavaScript(
      `(() => {
        const btn = [...document.querySelectorAll('.rich-editor-panel-item')].find((el) =>
          (el.innerHTML || '').includes('icon_image')
        );
        if (!btn) return false;
        btn.scrollIntoView({ block: 'center' });
        btn.click();
        return true;
      })()`,
      true,
    )
    if (!opened) {
      log('未找到网易号编辑器图片上传按钮，回退「自动」封面')
      await selectNeteaseCoverMode(win, '自动')
      return
    }
    await sleep(700)

    // 2. 向弹窗内的隐藏 file input 注入本地封面文件
    const injected = await win.webContents.mainFrame.executeJavaScript(
      `(() => {
        const input = document.querySelector('.ne-modal-content input[type="file"][accept*="image"]')
          || document.querySelector('input[type="file"][accept*="image"]');
        if (!input) return false;
        const raw = atob(${JSON.stringify(b64)});
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        const file = new File([bytes], ${JSON.stringify(fileName)}, { type: ${JSON.stringify(mime)} });
        const dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`,
      true,
    )
    if (!injected) {
      log('未找到网易号图片弹窗 file input，关闭弹窗并回退「自动」封面')
      await closeAnyNeteaseModal(win)
      await selectNeteaseCoverMode(win, '自动')
      return
    }

    // 3. 等待「确定」按钮可用并点击确认插入
    const uploadDeadline = Date.now() + 12000
    let confirmed = false
    while (Date.now() < uploadDeadline) {
      await sleep(500)
      confirmed = Boolean(
        await win.webContents.mainFrame.executeJavaScript(
          `(() => {
            const btn = document.querySelector('.ne-modal button.s-confirm-btn')
              || [...document.querySelectorAll('.ne-modal button')].find((b) => (b.textContent || '').trim() === '确定');
            if (!btn) return false;
            if (btn.disabled || btn.className.includes('disabled')) return false;
            btn.click();
            return true;
          })()`,
          true,
        ),
      )
      if (confirmed) break
    }
    if (!confirmed) {
      log('网易号封面图上传超时未就绪，关闭弹窗并回退「自动」封面')
      await closeAnyNeteaseModal(win)
      await selectNeteaseCoverMode(win, '自动')
      return
    }
    log('网易号封面图已上传并插入正文')
    await sleep(900)

    // 4. 切换为「单图」封面并尝试选中刚上传的图片
    await selectNeteaseCoverMode(win, '单图')
    await sleep(400)
    const clickedCoverBox = Boolean(
      await win.webContents.mainFrame.executeJavaScript(
        `(() => {
          const box = document.querySelector('.cover-pic__single__content__choose')
            || document.querySelector('.cover-pic__single__content-btn');
          if (!box) return false;
          box.scrollIntoView({ block: 'center' });
          box.click();
          return true;
        })()`,
        true,
      ),
    )
    if (clickedCoverBox) {
      await sleep(900)
      const picked = Boolean(
        await win.webContents.mainFrame.executeJavaScript(
          `(() => {
            const modal = document.querySelector('.ne-modal, .ne-modal-container');
            if (!modal) return false;
            if ((modal.innerText || '').includes('至少上传一张图片')) {
              const ok = [...modal.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '确认');
              if (ok) ok.click();
              return false;
            }
            const img = modal.querySelector('img');
            if (img) img.click();
            return !!img;
          })()`,
          true,
        ),
      )
      if (picked) {
        await sleep(500)
        const saved = Boolean(
          await win.webContents.mainFrame.executeJavaScript(
            `(() => {
              const modal = document.querySelector('.ne-modal, .ne-modal-container');
              if (!modal) return true;
              const btn = [...modal.querySelectorAll('button')].find((b) =>
                /^(确定|确认|完成|保存)$/.test((b.textContent || '').trim()) && !b.disabled && !b.className.includes('disabled')
              );
              if (btn) { btn.click(); return true; }
              return false;
            })()`,
            true,
          ),
        )
        if (saved) {
          log('网易号已选中单图封面')
          await sleep(600)
          return
        }
      }
      await closeAnyNeteaseModal(win)
    }

    // 单图选择器若未完成确认，切回「自动」让平台直接取已上传的图片作封面
    await selectNeteaseCoverMode(win, '自动')
    log('单图弹窗未命中确认，已切「自动」沿用刚上传的图片作为封面')
  } catch (e) {
    log(`网易号封面处理异常，回退「自动」：${e instanceof Error ? e.message : String(e)}`)
    await closeAnyNeteaseModal(win)
    await selectNeteaseCoverMode(win, '自动')
  }
}
