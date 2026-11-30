/**
 * 发布失败的固定分类。
 *
 * 原先这套分类是为「上报工作台」写的，但分类本身和传输方向无关：
 * 网页要知道一条失败是「该重新登录」还是「选择器坏了」，才能决定推给用户还是推给我们。
 * 所以它留在 hub 这一层，作为对网页的错误语义。
 */

/** 对网页公开的错误码。改这里等于改协议，网站侧要同步。 */
export type HubErrorCode =
  | 'login_expired'
  | 'verification_required'
  | 'content_rejected'
  | 'selector_broken'
  | 'internal_error'

export type RequestDisposition = 'not_sent' | 'sent' | 'unknown'

export interface ClassifiedFailure {
  /**
   * `failed` = 确定没发出去，可以安全重试；
   * `uncertain` = 无法断言平台侧没收到，重试可能重复发布。
   */
  status: 'failed' | 'uncertain'
  errorCode: HubErrorCode
  requestDisposition: RequestDisposition
}

/**
 * 按错误文案归类。
 *
 * ⚠️ 这里只做**保守**判断：任何无法确证「没发出去」的情形都归 `uncertain`，
 * 因为重复发一篇比少发一篇更难向用户解释。
 */
export function classifyPublishError(message: string | null | undefined): ClassifiedFailure {
  const text = message ?? ''
  if (/未登录|登录态已失效|重新登录|login-page/i.test(text)) {
    return { status: 'failed', errorCode: 'login_expired', requestDisposition: 'not_sent' }
  }
  if (/人机验证|安全验证|拖动左侧滑块/.test(text)) {
    // 验证弹层出现在提交前后不定，无法断言平台侧没收到，按不确定处理
    return { status: 'uncertain', errorCode: 'verification_required', requestDisposition: 'unknown' }
  }
  if (/内容不满足|发布要求|标题\s*\d*\s*字|正文\s*\d*\s*字/.test(text)) {
    return { status: 'failed', errorCode: 'content_rejected', requestDisposition: 'not_sent' }
  }
  if (/只保存为草稿|疑似|未真正发布/.test(text)) {
    return { status: 'uncertain', errorCode: 'internal_error', requestDisposition: 'sent' }
  }
  if (/未找到|未出现|未命中|selector/i.test(text)) {
    return { status: 'failed', errorCode: 'selector_broken', requestDisposition: 'not_sent' }
  }
  return { status: 'uncertain', errorCode: 'internal_error', requestDisposition: 'unknown' }
}

/**
 * 结合分发记录本身的状态判定。
 *
 * 人工交接 / 待核对 / 已取消这些终态**不能**因为错误文案看起来像失败就变成可重试：
 * 它们的语义是「这件事已经出过手，要不要再发一次由人决定」。
 */
export function classifyDispatchFailure(result: {
  status: string
  submissionDisposition?: string | null
  error?: string | null
}): ClassifiedFailure {
  const classified = classifyPublishError(result.error)
  if (result.status !== 'failed' || result.submissionDisposition !== 'not_sent') {
    return { status: 'uncertain', errorCode: classified.errorCode, requestDisposition: 'unknown' }
  }
  return classified
}
