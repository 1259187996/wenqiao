export type PlatformKey =
  | 'zhihu'
  | 'baijiahao'
  | 'toutiaohao'
  | 'gongzhonghao'
  | 'csdn'
  | 'cnblogs'
  | 'juejin'
  | 'sohu'
  | 'netease'
  | 'xiaohongshu'
  | 'douyin'
  | 'weixin_channels'

/**
 * 统一内容载体（与主站 `workbench-contract.ts` / `publish-platforms.ts` 完全对齐）：
 *  - `article`：图文长文（纯文或正文内嵌插图的图文混排）
 *  - `image_text`：图集图文 / 图文分离（1~N 张有序图片 + 标题/配文）
 *  - `video`：短视频（视频文件 + 可选封面 + 标题/配文）
 *  - `answer`：问答回答（绑定或自动搜索目标问题 + 回答正文，支持文内插图）
 */
export type ContentCarrier = 'article' | 'image_text' | 'video' | 'answer'

export const CONTENT_CARRIER_LABELS: Record<ContentCarrier, string> = {
  article: '图文长文',
  image_text: '图集图文',
  video: '短视频',
  answer: '问答回答',
}

/** 各平台的硬性规则差异，用于「一次编辑、按平台派生」 */
export interface PlatformRules {
  /** 标题最大长度 */
  titleMax: number
  /** 标题最小长度 */
  titleMin: number
  /** 正文字数下限，低于此值平台可能拒绝 */
  contentMin: number
  /**
   * 发长文时的正文下限（字数）。未配置则用 `contentMin`。
   *
   * 抖音文章要求正文超过 100 字，而同一平台的图文/视频没有这个限制——
   * 用一个统一的下限会把短图文误拦，所以给长文单开一项。
   */
  articleContentMin?: number
  /** 最多标签数 */
  tagMax: number
  /**
   * 标签是否为平台必填（CSDN 不填标签会拒绝发布）。
   * 必填平台的标签由任务载荷提供；缺失时调用方应在开浏览器前拦住。
   */
  tagRequired?: boolean
  /**
   * 封面必须在「点发布后弹出的弹窗」里上传（搜狐号）。
   * 编辑器里的封面入口点不开，但发布时会自动弹出封面对话框。
   */
  coverOnPublish?: boolean
  /** 是否必须选择「话题」（知乎发布设置里的文章话题，缺了就发不出去） */
  topicRequired?: boolean
  /**
   * 图片必须在填写标题/正文之前上传（抖音图文：没有图片就没有标题框）。
   */
  coverFirst?: boolean
  /**
   * 该平台只收视频（抖音、视频号）。
   * 没有视频资产时直接拦下，不要开浏览器——开了也发不出去。
   */
  requiresVideo?: boolean
  /** 是否必须上传封面 */
  requireCover: boolean
  /** 是否需要填写摘要 */
  needSummary: boolean
}

/**
 * 页面元素选择器。
 *
 * 重要：下面各平台的 selector 是基于各创作中心常见 DOM 结构给出的**初始猜测**，
 * 首次接入时必须在真机上校准（打开窗口 → DevTools → 复制 selector → 回填此处）。
 * 每个 selector 都配了 fallback 数组，任一命中即成功，降低改版失效概率。
 */
export interface PlatformSelectors {
  /** 登录态判定：命中则说明处于已登录创作者页 */
  loggedIn: string[]
  /**
   * 未登录页特征（登录页 / passport / signin），命中即判定 offline，优先级最高。
   *
   * ⚠️ 必须有这一层：知乎登录页 https://www.zhihu.com/signin?next=http%3A%2F%2Fzhuanlan.zhihu.com%2Fwrite
   *    的 next 参数里带着创作页域名，只靠 loggedIn 做子串匹配会被骗成「已登录」。
   */
  loginHint?: string[]
  /** 登录页：二维码容器（用于截图给用户扫） */
  qrcode?: string[]
  /** 编辑器：标题输入框 */
  title: string[]
  /** 编辑器：正文区（contenteditable 或 textarea） */
  content: string[]
  /**
   * 正文所在 frame 的 URL 特征（如公众号把编辑器放在 ueditor 的 iframe 里）。
   *
   * ⚠️ 公众号的正文 iframe 里编辑器就是 `body`，而主页面也有 `body`。
   *    不指定 frame 的话会先命中主页面 body，把整篇 HTML 灌进页面骨架里。
   */
  contentFrameHint?: string
  /**
   * 正文用「系统剪贴板 + Ctrl+V」灌入，而不是直接改 DOM。
   * CKEditor（CSDN）、ProseMirror（头条号）必须走这条路，否则平台状态不同步，
   * 提交时照样报「请输入文章内容」。
   */
  pasteContent?: boolean
  /** 编辑器：标签/话题输入 */
  tag?: string[]
  /** 展开标签输入区的按钮（CSDN 不点这个标签框根本不出现） */
  tagButton?: string[]
  /** 编辑器：摘要输入 */
  summary?: string[]
  /**
   * 封面上传入口（file input）。命中后直接把本地图片塞进该 input。
   *
   * ⚠️ 这个 selector 允许命中**隐藏**元素（`display:none` 的上传 input 才是常态），
   *    解析走 `__findAny` 而不是 `__find`。
   * ⚠️ 必须写窄：百家号正文里也有 `input[type=file]`（插图用），
   *    宽泛 selector 会把封面塞成正文图片。优先用弹窗/封面容器作用域。
   */
  cover?: string[]
  /** 视频上传入口（file input）。 */
  video?: string[]
  /** 触发视频上传弹窗/区域的按钮（部分平台如视频号需先点击才出现 file input）。 */
  videoButton?: string[]
  /** 视频上传完成的判据（出现预览播放器 / 进度到 100%）。未配置则交给发布阶段判断。 */
  videoDone?: string[]
  /** 编辑器内嵌正文插图的 file input 兜底入口（剪贴板贴图不可用时启用）。 */
  inlineImageInput?: string[]
  /** 展开封面设置弹窗的入口按钮（如百家号「设置封面」），不配则直接找 file input */
  coverButton?: string[]
  /** 文件赋值前必须切换的上传面板（如搜狐默认停在正文图片）。 */
  coverUploadTab?: string[]
  /** 页面内直接选择的创作声明，无需弹窗。 */
  inlineDeclaration?: string[]
  /**
   * 封面就位判据（预览图 / 「更换封面」按钮等）。
   *
   * 未配置时只要文件已交给 input 就按成功处理——宁可让平台在发布阶段报错，
   * 也不要用猜测的判据误判失败、把本来能发的任务拦住。校准后再填。
   */
  coverDone?: string[]
  /**
   * 封面弹窗容器 + 确认按钮。
   *
   * ⚠️ 百家号点「设置封面」会打开弹窗，传完图必须点「确定」关掉，
   *    否则遮罩会挡住后面的「发布」按钮。这里按 best-effort 处理：
   *    找不到就只记日志继续，绝不因此中止（真正的成败交给发布阶段判定）。
   */
  coverDialog?: string[]
  coverConfirm?: string[]
  /**
   * 选图弹窗里「已经上传成功的那张图」的缩略图。
   *
   * ⚠️ 头条号（2026-11-27 真机）：文件传上去只是进了弹窗的图片列表，**还要点一下
   *    这张图才算选中**，否则点「确定」关掉弹窗后编辑器里仍然没有封面；平台在
   *    「确认发布」时才校验，于是又把这个弹窗弹回来——用户看到的就是「卡在选封面」。
   *    配了这个字段，uploadCover 会先点一下缩略图再点确定。
   */
  coverThumb?: string[]
  /**
   * 封面真正落到编辑器后的判据（编辑器里的封面缩略图）。
   *
   * 与 `coverDone` 的区别：`coverDone` 判的是「弹窗里出现了刚上传的图」，
   * 那是上传成功、不是设成封面。两个都配上才能真正确认封面生效。
   */
  coverApplied?: string[]
  /**
   * 进入编辑器后**先点**这些入口（再填内容）。
   * 抖音这类平台默认停在「发布视频」tab，必须切到「发布图文」才有图片与正文编辑器。
   */
  preClick?: string[]
  /**
   * 发长文时的入口链，按顺序逐个点击。
   *
   * 抖音长文要两步：「发布文章」tab → 页面出现「我要发文」→ 点进去才是编辑器。
   * 与 `preClick`（图文用）并列而不是复用：同一个页面里两个 tab 都在，
   * 混在一起会把 tab 点两遍、最后停在错误的那一个。
   */
  articlePreClick?: string[]
  /** 长文编辑页的封面触发点（可能不是 file input，而是点开原生对话框的卡片）。 */
  articleCoverButton?: string[]
  /** 长文编辑页的「文章头图」触发点；发布前必填。 */
  articleHeadImageButton?: string[]
  /**
   * 点发布前要关掉的纯提示浮层（「我知道了」「知道了」之类）。
   *
   * 公众号编辑页会弹「路线指南」功能介绍框，盖住工具栏，
   * 导致「发表」点击落在浮层上、表现为没反应。只放纯提示类按钮，
   * 绝不能放任何会改变内容的控件。
   */
  dismissTip?: string[]
  /**
   * 提交按钮包在自定义元素里时的兜底通道。
   *
   * 小红书的提交按钮在 `<xhs-publish-btn>` 内部，而该元素在自动化窗口里
   * 只渲染空壳（`children.length === 0`、`innerHTML` 为空），却又已升级成
   * 真实的 Web Component 实例——同一个页面里的其他 Vue 组件都渲染正常。
   * 换句话说 CSS 永远点不到那个按钮。
   *
   * 好在这个实例自己挂着 `_onPublish()` / `_onSave()`，作用只是派发
   * `publish` / `save` 自定义事件，由父组件接住后执行真正的提交。
   * 这里声明「宿主选择器 + 要调的回调名」，执行器在常规点击全部失败时直接调用它。
   *
   * 只在点击落空时使用：能点就不绕过 UI，避免跳过平台自己的校验。
   */
  submitCallback?: { host: string; method: string; event?: string }
  /** 「自主声明」入口（抖音发布前必须选择一项） */
  declarationButton?: string[]
  /** 声明类型选项（按顺序取第一个存在的） */
  declarationOption?: string[]
  /** 声明弹窗的确认按钮 */
  declarationConfirm?: string[]
  /**
   * 发布前必须选中的**单选项**，按顺序逐个处理。
   *
   * 头条号 2026-11-21 实测：编辑页下方「展示封面」「投放广告」都是红 `*` 必填，
   * 没选完「预览并发布」按钮就是禁用的（灰的）。点了毫无反应，日志里只看到
   * 「确认按钮未命中」——真正的原因在更前面：表单根本没通过校验。
   *
   * 每一组都是「点开入口 → 选一个选项」，选项按数组顺序取第一个存在的，
   * 所以把「安全默认」（如不投放广告）放前面。
   */
  publishOptions?: Array<{ button: string[]; option: string[] }>
  /** 发布/投稿按钮（第一步） */
  publishButton: string[]
  /**
   * 二次确认按钮：点「发布」后弹出的设置弹窗里的最终确认按钮。
   *
   * ⚠️ 知乎 / 公众号 / CSDN 等主流平台都是**两步流程**：
   *    点「发布」只打开设置弹窗，必须再点「确认发布」才真正发出去。
   *    只做第一步的结果是文章进了草稿箱，而 URL 往往同时满足 successHint，
   *    于是被误判为成功——这是「显示成功却没发出去」的根因。
   */
  /** 二次确认弹窗的容器（先定位弹窗，再在其内部找 confirmButton，避免点到遮罩下的旧按钮） */
  confirmDialog?: string[]
  confirmButton?: string[]
  /**
   * 点完 confirmButton 之后又弹出的**中转提示框**上要点的按钮。
   *
   * 头条号（2026-11-21）：确认发布后会弹「该文章选择了"不投放广告"，将不会产生
   * 广告收益。[取消][确定]」。不点掉它，文章就停在预览页，最后被误判成
   * 「只保存为草稿」。这里只放「确定」这类继续按钮，**绝不放「取消」**。
   */
  postConfirm?: string[]
  /** 发布成功后的成功标识元素或 URL 片段 */
  successHint: string[]
  /**
   * 发布成功后**应当消失**的元素（按钮/入口）。
   *
   * 头条号（2026-11-21）最难判：点完「确认发布」页面不跳转、不弹成功提示，
   * URL 与草稿态完全相同。唯一可靠的信号是底部那个「确认发布」按钮没有了
   * ——它只存在于预览态，提交后预览态退出。
   *
   * 这是**否定式判据**，只在这个平台的分辨率下使用：元素消失 ≠ 一定发布成功，
   * 所以它必须配合「提交已经发生过」（markSubmission）一起看，不能单独当成功依据。
   */
  publishedGoneHint?: string[]
  /** 内容管理列表里文章链接的 selector（配合 contentListUrl 回抓公开链接） */
  articleLink?: string[]
  /** 「添加话题」入口（知乎发布设置面板里） */
  topicButton?: string[]
  /** 话题搜索框 */
  topicInput?: string[]
  /** 「添加来源」入口（知乎发布设置里的内容来源声明） */
  sourceButton?: string[]
  /** 来源选项（Popover 里的按钮/选项） */
  sourceOption?: string[]
  /** 问答载体专用选择器（如知乎回答页的「写回答」按钮、编辑器与「发布回答」按钮）。 */
  answer?: {
    writeButton: string[]
    editor: string[]
    submitButton: string[]
    alreadyAnsweredHint?: string[]
  }
  /**
   * 草稿态标识：命中即说明**没有真正发布**，文章停在草稿箱。
   *
   * 优先级高于 successHint。例如知乎草稿 URL 为 `/p/<id>/edit`，
   * 它同样包含 successHint 里的 `url:/p/`，若不做排除就会被判定成功。
   */
  draftHint?: string[]
}

export interface PlatformSpec {
  key: PlatformKey
  name: string
  /** 该平台支持的内容载体列表（由能力矩阵驱动校验与路由）。 */
  supportedFormats: ContentCarrier[]
  /** 未显式指定载体时的默认发布载体。 */
  defaultFormat: ContentCarrier
  /** 登录入口 */
  loginUrl: string
  /** 创作中心 / 写文章页。可含 `{token}` 占位符，运行时用 tokenUrl 取到的 token 替换 */
  editorUrl: string
  /** 平台独立图集图文编辑页（如公众号图片消息/小绿书 `createType=8`）。 */
  imagePostEditorUrl?: string
  /**
   * 取 token 的落地页（如公众号首页）。
   *
   * ⚠️ 微信公众号所有 /cgi-bin/* 页面都必须带 `token=xxx`，token 由服务端在登录后
   *    写进首页 URL。直接访问写死的编辑器 URL 会因缺 token 返回「请重新登录」，
   *    表现为「明明扫码登录了，校验却说未登录」。
   */
  tokenUrl?: string
  /**
   * 从**首页/后台入口**进入编辑器，而不是直接访问 editorUrl。
   *
   * 搜狐号（2026-11-21 实测）：直接 `loadURL(editorUrl)` 会被平台重定向到
   * `contentManagement/first/page`（内容列表），因为编辑器页依赖 URL 上那些
   * 由入口链接带出来的参数（accountId / from=gate / spm 等）。从首页点
   * 「发布内容」进去则完全正常，编辑器立刻可用。
   *
   * 配置后流程变成：打开 `landingUrl` → 找到 `entryLink` 指向的地址 →
   * 导航过去。只在这个字段存在时才这么走，其余平台行为不变。
   */
  editorEntry?: {
    /** 首页或后台首页（能拿到入口链接的页面）。 */
    landingUrl: string
    /** 入口链接的 CSS 选择器，取它的 href 作为真正的编辑器地址。 */
    entryLink: string[]
  }
  rules: PlatformRules
  selectors: PlatformSelectors
  /**
   * 需要连点几次「发布」才真正发出去（默认 1 次）。
   *
   * ⚠️ 知乎实测为 2 次：第一次只建草稿并跳转到 /p/<id>/edit、原地展开
   *    「发布设置」面板（话题/声明/来源），此时文章还在草稿箱；
   *    第二次点同一个「发布」按钮才真正发表并跳到 /p/<id>。
   *    只点一次的表现就是「执行了但只进草稿箱」。
   */
  publishClicks?: number
  /** 正文编辑器类型，决定注入方式 */
  editorKind: 'contenteditable' | 'textarea'
  /**
   * 是否需要给正文 HTML 注入内联排版样式。
   *
   * 微信公众号（2026-11-24 反馈「丢失排版」）的编辑器会对粘贴内容做清洗：
   * 只保留它认识的标签和**内联 style**，`<h2>`/`<ul>` 的默认外观、行高、
   * 段间距全部丢弃，粘完只剩一坨等宽文字。
   *
   * 打开这个开关后，转换器会给每个元素带上具体的 style（字号/行高/间距/颜色），
   * 这些是平台会保留的，排版才站得住。对不搞清洗的平台（CSDN / 博客园）没有副作用，
   * 但没必要开——保持输出精简。
   */
  inlineStyle?: boolean
  /**
   * 正文 HTML 只输出**段落**，不使用块级标签（h1-h6 / ul / table）。
   *
   * 知乎的 Draft.js 编辑器会把粘贴内容拍平：块级标签一律退化成普通段落，
   * 我们 HTML 里标签之间的字面换行还会各自变成一次换段——发出去的正文
   * 每段后面多两个空行、表格被拆成一格一段（2026-11-26 用户反馈「排版混乱」）。
   *
   * 打开这个开关后，标题变成「加粗的段首」、列表变成「· 前缀」、
   * 表格变成「列名：值」的行，且标签之间不含换行。
   */
  flatContent?: boolean
  /**
   * 半自动发布模式（如微信公众号）：
   * 平台强制要求管理员微信扫码确认发布、或封面需在发表前人工核对，无法全自动点完。
   * 开启后，自动任务在填完标题/正文/摘要并关闭提示浮层后，直接置顶交接给人工扫码发表，
   * 并在后台自动侦测发表完成、回填文章链接与关闭窗口——不再硬点发布后撞 30 秒超时报错。
   */
  semiAutoPublish?: boolean
  /**
   * 内容管理列表地址。发布结束后若拿不到公开文章链接，
   * 会打开这个列表按标题回抓刚发出去的那一篇。
   */
  contentListUrl?: string
}

export interface ArticlePayload {
  title: string
  /** 作者名（如微信公众号「作者」输入框，可选；缺省由调用方传入品牌名/账号名） */
  author?: string
  /** Markdown 正文（可包含内嵌图片语法 `![alt](src)`） */
  content: string
  summary?: string
  tags?: string[]
  /** 统一内容载体（优先级高于旧版 `form`）。 */
  format?: ContentCarrier
  coverPath?: string
  /** 图集图文（`image_text`）的有序本地图片绝对路径列表。 */
  imagePaths?: string[]
  /**
   * 正文内嵌图片映射：`{ [markdown中的原始src]: 本地绝对路径 }`。
   * 供块级图文混排执行器直接通过剪贴板图片或文件上传注入各平台编辑器。
   */
  inlineImages?: Record<string, string>
  /**
   * 视频的本地绝对路径。
   *
   * 只传路径、不走 HTTP：视频动辄几十上百 MB，base64 进 JSON 会撞上 Fastify
   * 默认 1MB 的 bodyLimit，而且白白多两次编解码。远程 URL 在进入这里之前
   * 就已经被下载成本地文件（见 hub/media.ts 的 `downloadVideoToTemp`）。
   */
  videoPath?: string
  /** 问答载体目标问题 URL（如 `https://www.zhihu.com/question/xxxx`）；留空时自动搜索。 */
  targetUrl?: string
  /** 问答载体自动搜索问题的关键词；留空时回退到标题。 */
  targetQuery?: string
  /** 是否为 AI 辅助/生成内容（用于支持 AI 声明的平台按 G3 合规要求优先勾选 AI 声明）。 */
  aiGenerated?: boolean
  /**
   * 兼容旧版「发哪种形态」字段。
   * 新代码统一使用 `format`（`article | image_text | video | answer`）。
   */
  form?: 'image' | 'video' | 'article'
}

export interface PublishResult {
  url?: string
  platformArticleId?: string
  /** 平台明确表示「审核中」或公开链接尚未生效，需等待审核通过后再回填真实链接。 */
  pendingReview?: boolean
  /** 审核中说明（便于日志与状态提示）。 */
  reviewNote?: string
}

export interface LoginState {
  online: boolean
  /** offline | online | login-page | expired */
  reason?: string
  nickname?: string
  /** 判定时所在页面（含 query），排查「明明显示已登录却发不出去」的关键证据 */
  url?: string
}
