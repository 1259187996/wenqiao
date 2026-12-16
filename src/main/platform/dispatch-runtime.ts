import type { BrowserWindow } from 'electron'

export type DispatchRuntimeErrorCode = 'operation_canceled' | 'operation_timeout' | 'page_timeout'

export class DispatchRuntimeError extends Error {
  constructor(readonly code: DispatchRuntimeErrorCode, message: string) {
    super(message)
    this.name = 'DispatchRuntimeError'
  }
}

export function isDispatchRuntimeError(error: unknown): error is DispatchRuntimeError {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'operation_canceled' || code === 'operation_timeout' || code === 'page_timeout'
}

const pageAbort = new WeakMap<object, (error: DispatchRuntimeError) => void>()

/** Main-process bound for legacy/diagnostic calls, even without an attempt runtime. */
export async function boundedPageCall<T>(
  work: () => Promise<T>,
  timeoutMs = 15000,
  opts: { abortOnTimeout?: boolean } = {},
): Promise<T> {
  const abortOnTimeout = opts.abortOnTimeout ?? true
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const pending = work()
    // 诊断调用不熔断运行时时，底层 Promise 仍可能在晚些时候 reject，提前挂空 catch 避免未处理异常
    void pending.catch(() => {})
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new DispatchRuntimeError('page_timeout', `页面调用超时（${timeoutMs}ms）`)
          if (abortOnTimeout) pageAbort.get(pending)?.(error)
          reject(error)
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * A revocable automation capability for one captured, dedicated attempt window.
 * Never look a window up by account on abort: a replacement/login must survive.
 */
export class DispatchRuntime {
  readonly window: BrowserWindow
  private readonly timeoutMs: number
  private readonly callTimeoutMs: number
  private readonly proxies = new WeakMap<object, object>()
  private readonly pending = new Set<(error: DispatchRuntimeError) => void>()
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private failure?: DispatchRuntimeError
  private submission = false

  constructor(
    private readonly win: BrowserWindow,
    private readonly options: {
      timeoutMs?: number
      callTimeoutMs?: number
      onPhase?: (phase: string) => void
      onSubmission?: () => void
    } = {},
  ) {
    this.timeoutMs = this.validTimeout(options.timeoutMs, 180000)
    this.callTimeoutMs = this.validTimeout(options.callTimeoutMs, 15000)
    this.window = this.guard(win)
  }

  get submitted(): boolean { return this.submission }

  assertActive(): void {
    if (this.failure) throw this.failure
    if (this.win.isDestroyed()) {
      this.revoke(new DispatchRuntimeError('operation_canceled', '任务窗口已关闭'), false)
      throw this.failure
    }
  }

  phase(value: string): void {
    this.assertActive()
    this.options.onPhase?.(value)
    this.assertActive()
  }

  markSubmission(): void {
    this.assertActive()
    if (this.submission) return
    // The callback is deliberately synchronous: persistence must precede a click.
    this.options.onSubmission?.()
    this.assertActive()
    this.submission = true
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    this.assertActive()
    return this.bound(work, this.timeoutMs, 'operation_timeout')
  }

  stop(reason = '操作已取消'): void {
    this.revoke(new DispatchRuntimeError('operation_canceled', reason), true)
  }

  /** Revoke all automation, but leave a raw window alive for manual handoff. */
  dispose(): void {
    this.revoke(new DispatchRuntimeError('operation_canceled', '自动化已结束'), false)
  }

  private validTimeout(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback
  }

  private revoke(error: DispatchRuntimeError, destroy: boolean): void {
    this.failure ??= error
    // Stop/destroy before releasing the caller to retry: injected page timers must die.
    if (destroy) {
      try { if (!this.win.isDestroyed()) this.win.webContents.stop() } catch { /* renderer crashed */ }
      try { if (!this.win.isDestroyed()) this.win.destroy() } catch { /* already destroyed */ }
    }
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    for (const reject of [...this.pending]) reject(this.failure)
    this.pending.clear()
  }

  private bound<T>(work: () => T | PromiseLike<T>, timeoutMs: number, code: DispatchRuntimeErrorCode): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = () => {
        if (timer !== undefined) { clearTimeout(timer); this.timers.delete(timer) }
        this.pending.delete(fail)
      }
      const fail = (error: unknown) => { cleanup(); reject(error) }
      this.pending.add(fail)
      timer = setTimeout(() => {
        this.revoke(new DispatchRuntimeError(code, `${code === 'page_timeout' ? '页面调用' : '任务执行'}超时（${timeoutMs}ms）`), true)
      }, timeoutMs)
      this.timers.add(timer)
      try {
        this.assertActive()
        // Invoke synchronously so cancellation cannot slip between validation and IO.
        Promise.resolve(work()).then(value => {
          try { this.assertActive(); cleanup(); resolve(value) } catch (error) { fail(error) }
        }, fail)
      } catch (error) { fail(error) }
    })
  }

  private guardValue(value: unknown): unknown {
    this.assertActive()
    if (Array.isArray(value)) return value.map(item => this.guardValue(item))
    return value && typeof value === 'object' ? this.guard(value) : value
  }

  private guard<T extends object>(target: T): T {
    const cached = this.proxies.get(target)
    if (cached) return cached as T
    const proxy = new Proxy(target, {
      get: (raw, key) => {
        this.assertActive()
        const value: unknown = Reflect.get(raw, key, raw)
        if (typeof value === 'function') {
          return (...args: unknown[]) => {
            this.assertActive()
            // All asynchronous Electron entry points are bounded, including frame eval,
            // navigation, insertText and debugger.sendCommand. Sync IO is checked too.
            const result: unknown = Reflect.apply(value, raw, args)
            if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
              const rawPromise =
                key === 'loadURL' && process.versions.electron
                  ? Promise.resolve(result as PromiseLike<unknown>).catch(async (err) => {
                      // 脱离 Chromium did-fail-load C++ 回调栈，避免上层 catch 同步 destroy() 触发 -36861 闪退
                      if (!this.failure && !isDispatchRuntimeError(err)) {
                        await new Promise((resolve) => setTimeout(resolve, 60))
                      }
                      throw err
                    })
                  : Promise.resolve(result as PromiseLike<unknown>)
              const settled = rawPromise.then(value => this.guardValue(value))
              // Even synchronous revocation inside an Electron mock/callback must not
              // leave the original late-rejecting operation without a handler.
              void settled.catch(() => {})
              const bounded = this.bound(() => settled, this.callTimeoutMs, 'page_timeout')
              pageAbort.set(bounded, error => this.revoke(error, true))
              return bounded
            }
            this.assertActive()
            if (result === raw) return proxy
            return this.guardValue(result)
          }
        }
        if (Array.isArray(value)) return value.map(item => item && typeof item === 'object' ? this.guard(item) : item)
        if (value && typeof value === 'object') return this.guard(value)
        return value
      },
      set: (raw, key, value) => { this.assertActive(); return Reflect.set(raw, key, value, raw) },
    })
    this.proxies.set(target, proxy)
    return proxy
  }
}
