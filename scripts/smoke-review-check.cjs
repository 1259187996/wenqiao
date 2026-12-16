/**
 * 审核状态分类、CSDN 规范化链接与公开页可达性校验冒烟测试。
 */
const assert = require('node:assert/strict')
const { canonicalArticleUrl, isArticleUrl } = require('../dist/main/platform/article-url')
const {
  classifyPlatformReviewStatus,
  extractCsdnArticleId,
  verifyPublicArticleUrl,
} = require('../dist/main/platform/review-check')

async function main() {
  // 1. CSDN URL 规范化（去掉 sharetype 等分享参数）
  assert.equal(
    canonicalArticleUrl(
      'csdn',
      'https://blog.csdn.net/a1259187996/article/details/171866780?sharetype=blogdetail&sharerId=171866780',
    ),
    'https://blog.csdn.net/a1259187996/article/details/171866780',
  )
  assert.equal(canonicalArticleUrl('csdn', 'https://blog.csdn.net/a1259187996/article/details/171866780'), null)
  assert.equal(
    canonicalArticleUrl(
      'toutiaohao',
      'https://www.toutiao.com/item/7715377742061093385/?enter_from=click_creation_center&gd_ext_json=%7B%7D',
    ),
    'https://www.toutiao.com/article/7715377742061093385/',
    '头条号 item 链接应剥离创作者后台追踪参数并规范为干净 article 链接',
  )
  assert.equal(isArticleUrl('csdn', 'https://blog.csdn.net/a1259187996/article/details/171866780'), true)
  assert.equal(extractCsdnArticleId('https://mp.csdn.net/mp_blog/creation/success/171866780'), '171866780')
  assert.equal(extractCsdnArticleId('https://blog.csdn.net/a1259187996/article/details/171866780'), '171866780')

  // 2. 平台审核状态归类（必须先判驳回，避免「审核未通过」误判为「审核中」）
  assert.equal(classifyPlatformReviewStatus('审核未通过'), 'rejected')
  assert.equal(classifyPlatformReviewStatus('审核不通过'), 'rejected')
  assert.equal(classifyPlatformReviewStatus('未通过'), 'rejected')
  assert.equal(classifyPlatformReviewStatus('已下架'), 'rejected')
  assert.equal(classifyPlatformReviewStatus('内容违规'), 'rejected')
  assert.equal(classifyPlatformReviewStatus('审核中'), 'pending')
  assert.equal(classifyPlatformReviewStatus('正在审核中'), 'pending')
  assert.equal(classifyPlatformReviewStatus('待审核'), 'pending')
  assert.equal(classifyPlatformReviewStatus('已发布'), 'approved')
  assert.equal(classifyPlatformReviewStatus('已发表'), 'approved')
  assert.equal(classifyPlatformReviewStatus(''), 'unknown')

  // 3. 公开链接可达性校验
  const mockFetch = (status, body = '', finalUrl) => async (u) => ({
    status,
    ok: status >= 200 && status < 300,
    url: finalUrl || u,
    text: async () => body,
  })

  assert.equal(
    await verifyPublicArticleUrl('csdn', 'https://blog.csdn.net/u/article/details/171866780', {
      fetchImpl: mockFetch(404, '<title>404</title>'),
    }),
    'not_live',
    'CSDN 404 必须判为 not_live',
  )
  assert.equal(
    await verifyPublicArticleUrl('csdn', 'https://blog.csdn.net/u/article/details/171866780', {
      fetchImpl: mockFetch(200, '<html><head><title>审核中 - CSDN</title></head><body>该文章正在审核中</body></html>'),
    }),
    'not_live',
    '正文或标题提示审核中必须判为 not_live',
  )
  assert.equal(
    await verifyPublicArticleUrl('csdn', 'https://blog.csdn.net/u/article/details/171866780', {
      fetchImpl: mockFetch(200, '<html><head><title>官网对AI不可读 - CSDN博客</title></head><body>正常正文内容</body></html>'),
    }),
    'live',
    '正常 200 文章页应判为 live',
  )
  assert.equal(
    await verifyPublicArticleUrl('zhihu', 'https://zhuanlan.zhihu.com/p/123456', {
      fetchImpl: mockFetch(403, 'forbidden'),
    }),
    'inconclusive',
    '知乎 403 反爬应判为 inconclusive 而不误杀',
  )
  assert.equal(
    await verifyPublicArticleUrl('csdn', 'https://blog.csdn.net/u/article/details/171866780', {
      fetchImpl: mockFetch(200, '<html><body>redirected</body></html>', 'https://www.csdn.net/'),
    }),
    'not_live',
    'CSDN 重定向离详情页应判为 not_live',
  )

  console.log('smoke-review-check: ok')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
