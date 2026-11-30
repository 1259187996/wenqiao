/**
 * 「发布」按钮的就绪等待。
 *
 * 抽成独立模块的唯一理由是**可测**：真正的探测器要读线上 DOM，只能在真机上跑；
 * 而「什么时候该继续等、什么时候该放弃」这段节奏是纯逻辑，必须能被离线用例锁住，
 * 否则以后有人把 8 秒改回「一眼定生死」，回归测试也发现不了。
 *
 * ⚠️ 知乎实测（2026-11-26，任务 #95，15:07:10）：粘贴正文会让编辑器立刻自动保存草稿
 *    并把地址从 `/write` 换成 `/p/<id>/edit`，紧接着页面上的一切都在重绘，底部那条
 *    「发布」按钮在这段时间里是**禁用**的，约 1 秒后才变回可点。旧代码在这一瞬间探测到
 *    `disabled` 就当场放弃，从「正文回填长度」到「发布按钮不可点」只隔 3 毫秒——
 *    用户看到的就是「知乎经常发布失败」，其实文章只是还没点下去。
 *
 * 所以禁用态要等：
 *   - `disabled`：页面在保存/重绘，等它自己变回可点（上限 `disabledMs`）；
 *   - `missing`：可能是刚跳转、DOM 还没挂上，也等一会儿（上限 `missingMs`），
 *     但比禁用态短——真的没有这个按钮时（如小红书走宿主回调）别白等。
 * 只有等待窗口内一直等不到，才把最终状态交回调用方去走「补选话题」那套补救。
 */

export type PublishButtonState = 'missing' | 'disabled' | 'ok'

export interface WaitPublishOptions {
  /** `disabled` 最多等多久，默认 8 秒（真机实测约 1 秒变可点，留足余量） */
  disabledMs?: number
  /** `missing` 最多等多久，默认 2 秒 */
  missingMs?: number
  /** 两次探测的间隔，默认 300ms */
  pollMs?: number
  /** 注入时钟与休眠，仅为离线用例可测 */
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/**
 * 反复探测，直到按钮可点或预算用尽。返回最后一次探测到的状态。
 *
 * 状态第一次发生变化时会写一条日志，让用户在发布记录里看得出「刚才在等什么」，
 * 而不是对着一段安静的执行过程猜。
 */
export async function waitForPublishButton(
  probe: () => Promise<PublishButtonState>,
  log: (message: string) => void = () => {},
  opts: WaitPublishOptions = {},
): Promise<PublishButtonState> {
  const disabledMs = opts.disabledMs ?? 8000
  const missingMs = opts.missingMs ?? 2000
  const pollMs = opts.pollMs ?? 300
  const now = opts.now ?? Date.now
  const pause = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  const startedAt = now()
  let announced: PublishButtonState | null = null
  for (;;) {
    const state = await probe()
    const elapsed = now() - startedAt
    if (state === 'ok') return 'ok'
    if (elapsed >= (state === 'disabled' ? disabledMs : missingMs)) return state
    if (announced !== state) {
      log(
        state === 'disabled'
          ? '「发布」按钮暂不可点（页面正在保存/重绘），稍等重试'
          : '「发布」按钮还没渲染出来，稍等重试',
      )
      announced = state
    }
    await pause(pollMs)
  }
}
