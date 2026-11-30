/**
 * 视频发布能力冒烟。
 *
 * 覆盖纯逻辑（不需要 Electron / 真机登录）：
 *   1. prepareVideo：视频文件校验（不存在 / 空文件 / 格式 / 超限 / 正常）
 *   2. validateFor：视频平台（requireVideo）缺视频必须拦、给了坏视频也要拦；
 *      不支持视频的平台给了视频同样拦下，别白开浏览器
 *   3. SPECS 接线：声明了 requiresVideo 的平台必须配了 video selector，
 *      否则执行器根本没地方塞文件
 *
 * ⚠️ 用 MUYU_DATA_DIR 指向临时目录，绝不写生产库。
 * 用法：node scripts/smoke-video.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'muyu-video-'))
process.env.MUYU_DATA_DIR = TMP

const ROOT = path.join(__dirname, '..')
const { prepareVideo } = require(path.join(ROOT, 'dist/main/platform/executor.js'))
const { SPECS } = require(path.join(ROOT, 'dist/main/platform/specs.js'))
const { validateFor } = require(path.join(ROOT, 'dist/main/services/dispatch-validation.js'))

let failed = 0
function check(label, condition, detail = '') {
  if (condition) {
    console.log(`  PASS  ${label}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

/** 造一个临时视频文件；size 用 content 控制。 */
function videoFile(name, bytes = 1024) {
  const p = path.join(TMP, name)
  fs.writeFileSync(p, Buffer.alloc(bytes, 7))
  return p
}

console.log('[1] prepareVideo：文件校验')

const good = videoFile('ok.mp4', 2048)
const goodPrep = prepareVideo(good)
check('正常 mp4 通过', goodPrep.ok === true, goodPrep.error)
check('返回 size/name/mime', goodPrep.size === 2048 && goodPrep.name === 'ok.mp4' && goodPrep.mime === 'video/mp4')

check('未设置视频 → 失败', prepareVideo('').ok === false)
check('未设置视频（null）→ 失败', prepareVideo(null).ok === false)

const missing = path.join(TMP, 'nope.mp4')
const missingPrep = prepareVideo(missing)
check('文件不存在 → 失败并说明路径', missingPrep.ok === false && /不存在/.test(missingPrep.error ?? ''))

const empty = videoFile('empty.mp4', 0)
check('空文件 → 失败', prepareVideo(empty).ok === false)

const txt = videoFile('note.txt', 1024)
const txtPrep = prepareVideo(txt)
check('不支持的格式 → 失败', txtPrep.ok === false && /不支持/.test(txtPrep.error ?? ''))

const mov = videoFile('clip.mov', 1024)
check('mov 通过', prepareVideo(mov).ok === true)
check('mov 的 mime 正确', prepareVideo(mov).mime === 'video/quicktime')

// 超限：用稀疏文件占位，不真的写 500MB 字节
const huge = path.join(TMP, 'huge.mp4')
const fd = fs.openSync(huge, 'w')
fs.ftruncateSync(fd, 501 * 1024 * 1024)
fs.closeSync(fd)
const hugePrep = prepareVideo(huge)
check('超过 500MB → 失败', hugePrep.ok === false && /上限/.test(hugePrep.error ?? ''), hugePrep.error)

console.log('\n[2] validateFor：视频规则')

const videoPlatform = Object.values(SPECS).find((s) => s.rules.requiresVideo)
check('存在 requiresVideo 平台', Boolean(videoPlatform), '若没有，第 2 组无法验证')

if (videoPlatform) {
  const key = videoPlatform.key
  const base = { title: '标题', content: '正文内容' }

  const noVideo = validateFor(base, key)
  check(
    `${videoPlatform.name} 缺视频 → 拦截`,
    noVideo.some((e) => /只收视频/.test(e)),
    JSON.stringify(noVideo),
  )

  const withVideo = validateFor({ ...base, videoPath: good, coverPath: good }, key)
  check(
    `${videoPlatform.name} 有视频 → 不因视频报错`,
    !withVideo.some((e) => /只收视频|视频不可用/.test(e)),
    JSON.stringify(withVideo),
  )

  const badVideo = validateFor({ ...base, videoPath: txt, coverPath: good }, key)
  check(
    `${videoPlatform.name} 坏视频 → 拦截`,
    badVideo.some((e) => /视频不可用/.test(e)),
    JSON.stringify(badVideo),
  )
}

// 抖音：非 requiresVideo，但确实支持视频
const dyProblems = validateFor({ title: '标题', content: '正文', videoPath: good, coverPath: good }, 'douyin')
check(
  '抖音有视频 → 不报「不支持视频」',
  !dyProblems.some((e) => /暂不支持视频发布/.test(e)),
  JSON.stringify(dyProblems),
)

// 不支持视频的平台给了视频，必须在开浏览器前拦住
const zhihuProblems = validateFor({ title: '这是一个足够长的标题', content: '正文内容', videoPath: good }, 'zhihu')
check(
  '知乎给了视频 → 提示不支持',
  zhihuProblems.some((e) => /暂不支持视频发布/.test(e)),
  JSON.stringify(zhihuProblems),
)

const zhihuNoVideo = validateFor({ title: '这是一个足够长的标题', content: '正文内容' }, 'zhihu')
check(
  '知乎没给视频 → 不受影响',
  !zhihuNoVideo.some((e) => /视频/.test(e)),
  JSON.stringify(zhihuNoVideo),
)

console.log('\n[3] SPECS 接线')

for (const spec of Object.values(SPECS)) {
  if (!spec.rules.requiresVideo) continue
  check(
    `${spec.name}（requiresVideo）配了 video selector`,
    Array.isArray(spec.selectors.video) && spec.selectors.video.length > 0,
    '没有它执行器无处塞文件，只能报错',
  )
}

const dy = SPECS.douyin
check('抖音配了 video selector', Array.isArray(dy.selectors.video) && dy.selectors.video.length > 0)
check(
  '抖音 video selector 用 accept 区分（不撞图片控件）',
  (dy.selectors.video ?? []).every((s) => s.includes('accept')),
  JSON.stringify(dy.selectors.video),
)
check(
  '抖音封面与视频 selector 不重叠',
  JSON.stringify(dy.selectors.cover ?? []) !== JSON.stringify(dy.selectors.video ?? []),
)

fs.rmSync(TMP, { recursive: true, force: true })

console.log(failed === 0 ? '\n===== 通过 =====' : `\n===== 失败 ${failed} 项 =====`)
process.exit(failed === 0 ? 0 : 1)
