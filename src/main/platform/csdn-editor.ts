import type { BrowserWindow } from 'electron'

/** A visible title field can precede CKEditor's initialization and later be reset. */
export async function waitCsdnEditor(win: BrowserWindow, timeoutMs: number): Promise<void> {
  const timeout = Math.max(1, timeoutMs)
  const message = `[CSDN] 编辑器加载超时（${timeout}ms），未填写或发布文章`
  const deadline = Date.now() + timeout
  let previous: string | undefined
  let stableSince = 0
  while (Date.now() < deadline) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const state = await Promise.race([
        win.webContents.executeJavaScript(`(function(){
          const editor = globalThis.CKEDITOR?.instances?.editor;
          try {
            const ready = location.hostname === 'mp.csdn.net'
              && location.pathname.startsWith('/mp_blog/creation/editor')
              && editor?.status === 'ready' && editor.mode === 'wysiwyg'
              && document.readyState === 'complete' && !!document.querySelector('#txtTitle')
              && !!editor.document?.getBody();
            if (!ready) return null;
            const previous = globalThis.__wenqiaoCsdnReadiness;
            if (!previous || previous.editor !== editor) {
              globalThis.__wenqiaoCsdnReadiness = { editor, generation: (previous?.generation || 0) + 1 };
            }
            return String(performance.timeOrigin) + ':' + globalThis.__wenqiaoCsdnReadiness.generation;
          } catch (_) { return null; }
        })()`, true),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(message)), Math.min(1000, deadline - Date.now()))
        }),
      ])
      if (typeof state !== 'string' || !state) {
        previous = undefined
      } else if (state !== previous) {
        previous = state
        stableSince = Date.now()
      } else if (Date.now() - stableSince >= 500) {
        return
      }
    } catch {
      // Navigation may destroy a snapshot's execution context. A fresh one is polled next.
      previous = undefined
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(100, deadline - Date.now()))))
  }
  throw new Error(message)
}

/** CSDN's CKEditor owns its iframe. Write through that editor and read its data back. */
export async function fillCsdnBody(win: BrowserWindow, html: string, timeoutMs: number): Promise<number> {
  const timeout = Math.max(1, timeoutMs)
  const timeoutMessage = `[CSDN] 正文写入超时（CKEditor，${timeout}ms），已中止发布`
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      win.webContents.executeJavaScript(`(function(){
        if (location.hostname !== 'mp.csdn.net' || !location.pathname.startsWith('/mp_blog/creation/editor')) {
          throw new Error('[CSDN] 当前不是正文编辑页');
        }
        const editor = globalThis.CKEDITOR?.instances?.editor;
        if (!editor || editor.status !== 'ready' || editor.mode !== 'wysiwyg') {
          throw new Error('[CSDN] CKEditor 未就绪，请等待编辑器加载完成后重试');
        }
        return new Promise((resolve, reject) => {
          let finished = false;
          const deadline = setTimeout(() => {
            finished = true;
            reject(new Error(${JSON.stringify(timeoutMessage)}));
          }, ${timeout});
          const fail = error => { if (!finished) { finished = true; clearTimeout(deadline); reject(error); } };
          try {
            editor.setData(${JSON.stringify(html)}, { callback: function(){
              if (finished) return;
              try {
                editor.fire('change');
                editor.updateElement();
                const data = editor.getData();
                const length = editor.document.getBody().getText().trim().length;
                if (!data.trim() || !length) throw new Error('[CSDN] 正文回读为空，已中止发布');
                finished = true;
                clearTimeout(deadline);
                resolve(length);
              } catch (error) { fail(error); }
            }});
          } catch (error) { fail(error); }
        });
      })()`, true),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(timeoutMessage)), timeout) }),
    ])
    if (typeof result !== 'number' || !Number.isSafeInteger(result) || result <= 0) {
      throw new Error('[CSDN] 正文回读结果无效，已中止发布')
    }
    return result
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
