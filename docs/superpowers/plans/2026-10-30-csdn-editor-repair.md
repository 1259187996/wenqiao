# CSDN 正文填写卡住排查（2026-10-30）

## 范围与数据安全

- 使用用户指定的《资质三件套怎么标：编号、发证机构、有效期》，沿用文章 2、账号 9、任务 2。
- 原任务最后日志停在 10:36:33「填写正文」，原进程已退出，任务仍为 running。
- 核对账号 9 已发布列表无同名文章后，停机备份 SQLite，仅恢复该任务至 failed；其他任务记录保持不变，不取消未来定时任务。
- 不新建文章/发布任务，不修改账号 10，不因网络超时自动再次提交。

## 已确认的事实与限制

1. 旧 CSDN 正文路径逐个检查 iframe，调用 executeJavaScript 未设置等待期限；其中任一调用不返回都可能使整个发布一直停留在 running。
2. 独立 Electron 页面中的无名 CKEditor 风格 iframe 能正常执行脚本，因此「无名 iframe 必定卡住」不是已证实根因；不能仅凭名字或 javascript: URL 作此结论。
3. 实际编辑器支持 `CKEDITOR.instances.editor.setData(html, { callback })`；经账号窗口的 `WebContents.executeJavaScript(code, true)` 路径写入，能够立即回读完整正文。
4. 第一版 helper 使用 WebFrameMain 路径，在实际完整填写中超时。该 API 路径与成功的诊断路径不同，现已对齐；没有隔离证明 userGesture 标志本身就是根因。
5. `document.readyState === 'complete'` 不表示应用及 CKEditor 已初始化完成。实测导航后曾没有标题框及 CKEDITOR，稍后才出现。运行于页面内的长等待 Promise 也可能跨初始化失效；短快照在主进程中轮询更稳健。

## 修复

- 新增 CSDN 专用编辑器 helper；其他平台正文逻辑不变。
- 在标题填写前，使用主进程轮询短快照，等待正确页面、标题框、ready/wysiwyg CKEditor、可读正文对象，以及同一实例稳定 500ms。实例按真实对象引用分代，避免同 ID 替换被误认为稳定。
- 就绪轮询每次执行最多等待 1s，总时长受 stepTimeout 限制；页面上下文被替换后重新读取。
- 使用已实测成功的 WebContents 主页面接口调用 CKEditor 原生 setData；回调触发 change、updateElement，并校验 HTML 与正文回读非空。
- 正文写入同时受渲染端与主进程超时保护。失败直接中止，不回退到可能挂起的 iframe 路径，不继续点击发布。

## 验证

- 新增回归先失败后修复：缺少就绪等待、同 ID 实例替换均有失败证据。
- 回归覆盖初始化延迟、实例替换、首个快照不返回后恢复、WebContents/gesture 接口约束、回调超时、执行超时、空回读、实际 executor 不进入挂起的正文 iframe，以及超时不点击发布。
- typecheck、完整构建、原 136 项 smoke、新 CSDN 回归、完整内容同步回归、git diff --check 通过。
- 实际账号窗口 helper 校验通过：HTML 4,114 字符、正文 3,228 字符，Python 校验代码、转义 script 示例和最后一段均存在。
- 重启载入修复后，`/api/distributions/2/fill` 返回 200；标题、完整正文、必填标签已填入。
- 原任务单次发布回执：任务 2 返回 success，publishedAt=1793331791153；实际页面标题「发布成功」，正文明确显示 **「发布成功！正在审核中」**。此为提交成功，不能称为已公开可见。
- 平台「查看文章」实际提供 `https://blog.csdn.net/u010608305/article/details/169548715?...`，规范文章地址 `https://blog.csdn.net/u010608305/article/details/169548715`。本地现有流程记录的是创建成功页 `https://mp.csdn.net/mp_blog/creation/success/169548715`；没有把该页当成公开文章地址提供给用户。
- 提交前后台列表为 3 篇且无同名；提交后已发表列表暂未含新稿，与审核中回执相符。没有据此重试、重复发布或改动其他任务，脚本逐行比对其他分发记录保持不变。
