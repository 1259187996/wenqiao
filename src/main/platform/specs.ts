import type { PlatformSpec, PlatformKey } from './types'

/**
 * selector 约定（由 executor 解析）：
 *   'css 选择器'      → 直接 querySelector
 *   'text:按钮文案'   → 在 button / a / [role=button] 中按可见文本匹配
 *   'url:片段'        → 判定当前 URL 是否包含该片段（仅用于 successHint / loggedIn）
 *
 * ⚠️ 下列 selector 是基于各平台创作中心常见 DOM 的**初始猜测**，真机首次接入时
 *    必须校准：打开窗口 → 右键检查 → 复制 selector → 回填。fallback 数组按优先级排列。
 */

export const SPECS: Record<PlatformKey, PlatformSpec> = {
  zhihu: {
    key: 'zhihu',
    name: '知乎',
    supportedFormats: ['article', 'answer'],
    defaultFormat: 'article',
    loginUrl: 'https://www.zhihu.com/signin',
    editorUrl: 'https://zhuanlan.zhihu.com/write',
    // ⚠️ 知乎标题最少 5 个字：标题太短时平台不报错、只静默存草稿，
    //    表现为「点了发布却没发出去」，曾经排查了很久才定位到这里。
    rules: { titleMax: 100, titleMin: 5, contentMin: 1, tagMax: 5, topicRequired: true, requireCover: false, needSummary: false },
    editorKind: 'contenteditable',
    // 知乎的 Draft.js 编辑器直接改 DOM 会丢正文（实测 1668 字只存进 97 字），必须走粘贴通道
    // 实测（2026-10）：知乎点第 1 次「发布」= 建草稿 + 跳 /p/<id>/edit + 展开设置面板；
    // 点第 2 次才真正发表并跳 /p/<id>。只点一次 = 文章进草稿箱，发不出去。
    publishClicks: 2,
    // 粘贴通道只认段落：`<h2>`/`<ul>`/`<table>` 全被拍平，标签间的换行还会变成空段。
    // 实测已发布的那篇：175 个 <p>、122 个 <br>、0 个标题/列表/表格，每段后跟两个空段，
    // 3 列 × 8 行的表格被拆成一个个竖排的单格段落（2026-11-26 用户反馈「排版混乱」）。
    flatContent: true,
    selectors: {
      loginHint: ['url:/signin', 'url:zhihu.com/signin', 'url:/signup'],
      loggedIn: ['url:zhuanlan.zhihu.com', 'url:www.zhihu.com/creator', '.ColumnPageHeader', '.AppHeader-profile', 'text:写文章'],
      qrcode: ['.qrcode', 'img[alt*="二维码"]', 'canvas.qrcode'],
      title: ['textarea[placeholder*="标题"]', 'input[placeholder*="标题"]', '.WriteIndex-titleInput'],
      content: ['div[contenteditable="true"]', '.public-DraftEditor-content'],
      pasteContent: true,
      publishButton: ['text:发布', '.WriteIndex-publishButton'],
      // ⚠️ 实测：知乎点「发布」后**没有**确认弹窗，而是原地展开「发布设置」面板
      //    （未选择话题 / 无声明 / 添加话题 / 添加来源），再点一次「发布」才真发出去。
      //    所以这里不配 confirmButton，改用 publishClicks: 2。
      //    早期版本配了 confirmButton 等弹窗，永远等不到，文章只进草稿箱。
      // 草稿 URL 形如 /p/<id>/edit，与成功态 /p/<id> 只差后缀，必须显式排除
      draftHint: ['url:/edit', 'url:zhuanlan.zhihu.com/write'],
      successHint: ['url:zhuanlan.zhihu.com/p/', 'text:发布成功'],
      // ⚠️ 知乎要求至少一个「文章话题」，否则点发布只会停在编辑页
      topicButton: ['text:添加话题'],
      // 新闻类内容要声明信息来源，否则点发布也不发
      sourceButton: ['text:添加来源'],
      sourceOption: ['.Popover-content button', '.Popover-content [role="option"]'],
      // 只用 placeholder 精确匹配：否则会误命中页面上的「选择语言」等无关输入框
      topicInput: ['input[placeholder*="话题"]', 'input[placeholder*="搜索"]', 'input[placeholder*="输入"]'],
      // 知乎回答专用选择器（问题详情页 → 点「写回答」→ 填 Draft.js 编辑器 → 点「发布回答」）
      answer: {
        writeButton: ['button.QuestionHeader-writeAnswer', 'text:写回答', 'a[href*="#answer-form"]'],
        editor: ['.AnswerForm-editor div[contenteditable="true"]', '.public-DraftEditor-content', 'div[contenteditable="true"]'],
        submitButton: ['button.AnswerForm-submit', 'text:发布回答', 'text:提交回答'],
        alreadyAnsweredHint: ['text:查看我的回答', 'text:编辑回答', 'text:已回答'],
      },
    },
  },

  baijiahao: {
    key: 'baijiahao',
    name: '百家号',
    supportedFormats: ['article'],
    defaultFormat: 'article',
    loginUrl: 'https://baijiahao.baidu.com/',
    // 直接打开 ?type=news，避免无参访问 /builder/rc/edit 时触发百家号前端跳转中止初始导航（ERR_ABORTED -3）
    editorUrl: 'https://baijiahao.baidu.com/builder/rc/edit?type=news',
    contentListUrl: 'https://baijiahao.baidu.com/builder/rc/content?type=news',
    rules: { titleMax: 40, titleMin: 5, contentMin: 300, tagMax: 5, requireCover: true, needSummary: false },
    editorKind: 'contenteditable',
    selectors: {
      loginHint: ['url:/login', 'url:passport.baidu.com', 'url:wappass.baidu.com'],
      loggedIn: ['url:baijiahao.baidu.com/builder', '.user-info', 'text:我的百家号'],
      qrcode: ['.qrcode-img', 'img[src*="qrcode"]', '.login-qrcode'],
      // ⚠️ 实测（2026-10）：百家号标题**不是 input**，是 contenteditable div，
      //    外层容器 class 是稳定的 .client_components_titleInput，
      //    内层 class 是构建期生成的 hash（FeEditorApp-_xxxx-editor），不能直接写死。
      title: [
        '.client_components_titleInput [contenteditable="true"]',
        'div[class*="-editor"][contenteditable="true"]',
        'input[placeholder*="标题"]',
        '#title',
      ],
      // 正文在 ueditor 的 iframe 里（iframe name=ueditor_0，可编辑的是 body.view）。
      // ⚠️ 这里绝不能写 div[contenteditable="true"]：主 frame 里的标题就是这种元素，
      //    一旦命中就会把整篇正文灌进标题里。
      contentFrameHint: 'ueditor',
      // ⚠️ 绝不能把裸 body 列进来：一旦 ueditor frame 没定位到，就会命中主页面 body，
      //    把整个页面替换成文章 HTML，编辑器直接被毁（踩过）。
      content: ['body[contenteditable="true"]', 'body.view'],
      publishButton: ['text:发布', 'text:发布文章', '.publish-btn'],
      // ⚠️ 百家号封面必填（requireCover: true）：不设封面会在发布时被平台拦下，
      //    早期版本没有上传能力，所以 #26 一直卡在「确认弹窗未出现」。
      // 实测（2026-10-26 真机）：
      //   · 「设置封面」是个 label，点它没反应，**「选择封面」才是真入口**（顺序不能反）
      //   · 草稿里已经有封面时，入口文案会变成「更换」（不是「更换封面」），同样打开封面弹窗
      //   · 点开后弹出 .cheetah-modal，里面有 input[accept="image/*"]（隐藏在 .cheetah-upload 里）
      //   · 传完图会生成 blob: 预览（modal 内 img），此时「确定」按钮文案是「确定(1)」
      //     —— __textOf 只取直接文本节点，仍能精确命中「确定」
      coverButton: ['text:选择封面', 'text:更换', 'text:更换封面', 'text:设置封面'],
      cover: [
        '.cheetah-modal input[type="file"]',
        '[role="dialog"] input[type="file"]',
        '.cheetah-upload input[type="file"]',
      ],
      // 封面预览出现才算上传完成（modal 里除预览外没有别的 img）
      coverDone: ['.cheetah-modal img'],
      // 传完图要关掉封面弹窗，否则遮罩会挡住「发布」。找不到只记日志继续（best-effort）。
      coverDialog: ['.cheetah-modal', '[role="dialog"]', '.ant-modal-content'],
      coverConfirm: ['text:确定', 'text:完成'],
      // ⚠️ 实测（2026-11-20 真机）：新版编辑器点「发布」是**一步到位**的，没有确认弹窗，
      //    点完直接就跳到 /builder/rc/clue 的「提交成功，正在审核中...」。
      //    早期版本配了 confirmDialog/confirmButton，而这些选择器会命中**上一步封面上传
      //    残留的 cheetah 弹层**（里面有「确定(1)」按钮）：于是「等待发布确认弹窗」立刻返回，
      //    接着去点那个「确定」——点击被残留按钮吃掉，真正的发布动作再没发生，
      //    最后报「疑似只保存为草稿」。#60 就是这样失败的（日志里两步只隔 435ms，URL 没动）。
      //    既然一步到位，就不要确认步骤：留着 confirmButton 只会在残留弹层上点空。
      draftHint: ['url:/builder/rc/edit', 'url:action=edit'],
      // ⚠️ 实测（2026-11-19 真机）：新版百家号发完之后**不再**跳到内容列表，而是跳到
      //    /builder/rc/clue?from=news（"引导页"），页面上是「提交成功，正在审核中...」
      //    而不是旧版的「发布成功」。只认旧 URL 的话，一次成功的发布会被判成
      //    「确认弹窗未出现 → needs_review」，这正是 #55 那次误判的原因。
      successHint: [
        'url:baijiahao.baidu.com/builder/rc/content',
        'url:baijiahao.baidu.com/builder/rc/clue',
        'text:发布成功',
        'text:提交成功',
      ],
      // 发布成功后平台跳到引导页，按标题从内容管理列表回抓真实文章链接
      articleLink: ['a[href*="/s?id="]'],
    },
  },

  toutiaohao: {
    key: 'toutiaohao',
    name: '头条号',
    supportedFormats: ['article'],
    defaultFormat: 'article',
    loginUrl: 'https://mp.toutiao.com/',
    // ⚠️ 实测（2026-10）：profile_v4/index 只是创作首页，没有编辑器。
    //    写文章页是 /profile_v4/graphic/publish（从首页点「文章」跳过去）。
    editorUrl: 'https://mp.toutiao.com/profile_v4/graphic/publish',
    contentListUrl: 'https://mp.toutiao.com/profile_v4/manage/content/all',
    // ⚠️ 2026-11-21 真机：编辑页「展示封面」带红 `*`，是必填项。
    //    标题 placeholder 实测为「请输入文章标题（2～30个字）」（与 2026-12 调研对齐，titleMin=2）。
    rules: { titleMax: 30, titleMin: 2, contentMin: 300, tagMax: 5, requireCover: true, needSummary: false },
    editorKind: 'contenteditable',
    selectors: {
      loginHint: ['url:/login', 'url:mp.toutiao.com/auth', 'url:passport'],
      loggedIn: ['url:mp.toutiao.com/profile_v4', 'text:创作首页', '.byte-tabs'],
      qrcode: ['.qrcode', 'img[src*="qrcode"]', 'canvas'],
      // 实测：标题是 textarea，placeholder「请输入文章标题（2～30个字）」
      title: ['textarea[placeholder*="文章标题"]', 'input[placeholder*="标题"]', 'textarea[placeholder*="标题"]'],
      // 实测：正文是 ProseMirror 富文本；同 CSDN，必须走粘贴通道才被认账
      pasteContent: true,
      content: ['.ProseMirror', 'div[contenteditable="true"]'],
      // ⚠️ 实测：按钮文案是「预览并发布」，不是「发布」
      /**
       * 发布按钮（2026-11-21 真机 DOM 逐层确认）。
       *
       * 页面底部有三个按钮，结构是：
       *   DIV.garr-footer-publish-content.publish-footer-content
       *     ├─ BUTTON.byte-btn.byte-btn-default  预览
       *     ├─ BUTTON.byte-btn.byte-btn-default  定时发布
       *     └─ BUTTON.byte-btn.byte-btn-primary  预览并发布   ← 这个
       *
       * ⚠️ 不能只写 `text:预览并发布`：`__find` 会命中最内层的 `<span>`
       *    （宽只有 70px、没有任何 class），点它不触发按钮的处理器——
       *    用户看到的就是「窗口一直停在编辑界面，从来没进过预览页」。
       *    结构性选择器放前面，精确命中那个 primary 按钮。
       */
      publishButton: [
        'text:预览并发布',
        '.garr-footer-publish-content .byte-btn-primary',
        '.publish-footer .byte-btn-primary',
        'text:发布',
      ],
      // ⚠️ 2026-11-21 真机：这两个单选项都是红 `*` 必填，没选完「预览并发布」是禁用的。
      //    表现就是点了没反应，日志只报「确认按钮未命中」，实际卡在表单校验。
      //    选项按顺序取第一个存在的：广告选「不投放」，既满足必填也不替用户额外投放；
      //    封面选「单图」——它才会展开上传区，交给 uploadCover 传图。
      /**
       * ⚠️ 只保留「展示封面」这一组（2026-11-21 用户确认后修正）。
       *
       * 「投放广告」是红 `*` 必填，但平台**默认就选中了「投放广告赚收益」**，
       * 不需要我们动。之前这里配了「不投放广告」，反而把默认值改掉，触发了
       * 「该文章选择了"不投放广告"，将不会产生广告收益。[取消][确定]」这个
       * 二次确认框——而那个框点完之后发布并不能继续，于是流程卡死。
       *
       * 用户手动测试：点「预览并发布」→ 点「确认发布」，两步就直接发布成功，
       * 全程没有任何弹窗。所以这里绝不能替用户改广告选择。
       */
      publishOptions: [{ button: ['text:展示封面'], option: ['text:单图', 'text:无封面', 'text:三图'] }],
      // 封面入口：截图实测（2026-11-21）封面区是个带 `+` 的虚线方块。
      // ⚠️ 不能只点「展示封面」那行文字——那片区域点上去不会展开上传框，
      //    必须点在 `+` 方块本身（或它的父容器）。所以把结构性选择器放前面。
      // 封面入口（2026-11-21 用户提供真实 DOM 路径确认）：
      //   #app .add_content-wrap ... .el-dialog__wrapper.select-dialog .upload-area.no-file .upload-button
      // 流程是「点入口 → 打开 Element UI 弹窗 → 弹窗里点 .upload-button → 才出现 file input」，
      // 所以 cover 要指向弹窗内的控件，不能只看页面顶层。
      // 封面入口（2026-11-21 真机 DOM 实测，逐个排除后确认）：
      //   .pgc-edit-cell（含「展示封面」）> .article-cover > .article-cover-images-wrap
      //     > .article-cover-images > .byte-spin-container > .article-cover-add  ← 就是这个「+」
      // ⚠️ 别用 .show-dialog-btn：它文本是「预览」，只会打开图片预览浮层，不开上传弹窗。
      //    这也是之前反复「点了没反应」的真正原因。
      coverButton: ['.article-cover-add'],
      // 弹窗容器：uploadCover 的 findCoverInput 会在这层里找 input
      coverDialog: ['.el-dialog__wrapper.select-dialog', '.el-dialog__wrapper', '.el-dialog'],
      /**
       * 弹窗里的隐藏 file input。
       *
       * ⚠️ 优先匹配封面弹窗内的 file input，避免编辑器工具栏自带的正文插图 input
       *    抢先命中、把封面图误传到正文里。动态挂到 body 下的弹窗兜底用 accept*="image"。
       */
      cover: [
        '.el-dialog__wrapper input[type="file"]',
        '.el-dialog input[type="file"]',
        '.upload-area input[type="file"]',
        'input[type="file"][accept*="image"]',
      ],
      /**
       * 弹窗里的「本地上传」按钮（2026-11-21 用户截图确认）。
       *
       * 封面走的是一个 **图片选择弹窗**：上面四个 tab（上传图片/免费正版图片/
       * 热点图库/我的素材），右上「本地上传 / 扫码上传」，底部「取消 / 确定」。
       * file input 是隐藏的，点「本地上传」才会触发文件选择。
       *
       * ⚠️ 之前两次判断都错了：先配 `.upload-button`（那是弹窗里点开后的区域），
       *    又整个删掉（以为头条号不走弹窗）。正确的就是「本地上传」这一个入口。
       */
      coverUploadTab: ['text:本地上传', '.upload-btn', '[class*="local-upload"]'],
      // 封面选完要点「确定」关闭弹窗，否则遮罩会吃掉后面的发布点击。
      // 2026-11-21 用户提供的真实结构：弹窗底部是「取消 / 确定」，确定是主按钮。
      coverConfirm: [
        '.el-dialog__wrapper.select-dialog .el-dialog__footer .el-button--primary',
        '.el-dialog__footer .el-button--primary',
        'text:确定',
      ],
      // 判据（2026-11-21 用户提供的真实 DOM）：上传成功后弹窗里出现
      //   <span class="pic-select-image-item"><div class="img-wrap"><img ...><div class="success">
      // 之前配的是 .article-cover-images-wrap（编辑器里的缩略图容器），
      // 但那时弹窗还开着、缩略图还没渲染，所以永远等不到，白等 15 秒后判失败。
      coverDone: [
        '.pic-select-image-item .img-wrap img',
        '.pic-select-image-item img',
        '.article-cover-images-wrap .article-cover-images img',
      ],
      /**
       * ⚠️ 2026-11-27 真机：头条号的封面弹窗里，图片上传成功只是进了列表，
       *    **必须再点一下缩略图**才算「选中」，否则点「确定」后编辑器里仍然没有封面。
       *    之后点「预览并发布 → 确认发布」时平台才校验封面，缺封面就把弹窗重新弹出来，
       *    自动化就停在原地等超时——用户看到的是「卡在选封面」。
       */
      coverThumb: ['.pic-select-image-item', '.pic-select-image-item-wrap'],
      /** 封面真正落到编辑器：封面区里出现图片（而不是那个「+」占位块）。 */
      coverApplied: ['.article-cover-images-wrap img', '.article-cover-images img'],
      /**
       * 确认发布（2026-11-21 用户提供真实 DOM）：
       *   <button class="byte-btn byte-btn-primary ... publish-btn publish-btn-last">
       *     <span>确认发布</span></button>
       * 路径在 /html/body/div[1]/div/div[3]/section/main/... 里——也就是**预览页**，
       * 不是弹窗。点「预览并发布」会切到同一个 URL 下的预览界面（左边手机预览，
       * 底部「返回编辑 / 确认发布」）。
       *
       * ⚠️ confirmDialog 必须留空：以前配了 `[role="dialog"]`，页面上有别的元素
       *    命中它，然后在这层里找按钮——永远找不到，报「确认按钮点击失败」。
       *    这和 CSDN 是同一类错误：把不在弹窗里的按钮限定在弹窗里找。
       */
      confirmDialog: [],
      // ⚠️ 只认精确文案「确认发布」，绝不写 .publish-btn-last（它与「预览并发布」共用同一个 class，
      //    会导致确认阶段误把「预览并发布」当成「确认发布」点下去，真正变成「确认发布」后反而停住）。
      confirmButton: ['text:确认发布'],
      /**
       * ⚠️ 不配 postConfirm（2026-11-21 用户实测确认）。
       *
       * 正常流程只有两步：点「预览并发布」→ 点「确认发布」，然后**直接发布成功**，
       * 没有任何中转弹窗。之前配的那个「确定」是为了点掉「不投放广告」的提示框，
       * 而那个框本身就是我们改掉平台默认值才触发的——根因在 publishOptions，
       * 把广告选项恢复成平台默认之后，这个弹窗根本不会出现。
       *
       * 留着它反而危险：页面上别处也有「确定」，可能点错。
       */
      draftHint: ['url:graphic/publish', 'url:action=edit', 'url:/edit'],
      /**
       * 发布成功判据（2026-11-21）。
       *
       * 头条号点「确认发布」后通常跳到内容管理列表（profile_v4/manage），
       * 也可能原地弹「发布成功」。两类判据都要有——以前 looksPublished 只认
       * url: 前缀，text: 那条等于没配。
       */
      /**
       * 发布成功判据（2026-11-21 事故后重写）。
       *
       * 头条号点完「确认发布」后**页面不跳转、不弹提示**，URL 与草稿态完全相同，
       * 正向判据全都命中不了。那次直接导致本地判成「只保存为草稿」，然后被重发
       * 3 遍（同一篇文章在平台上出现 3 份）。
       *
       * 唯一可靠的信号是否定式的：退出预览态之后，底部那个
       * `.publish-btn-last`（确认发布）就不存在了。它只活在预览态里。
       * `looksPublished` 会连测两次，稳定消失才认——单次测不到可能只是页面重绘。
       */
      successHint: ['url:mp.toutiao.com/profile_v4/manage', 'text:提交成功', 'text:发布成功', 'text:已发布'],
      publishedGoneHint: ['text:确认发布'],
      articleLink: ['a[href*="toutiao.com/article/"]', 'a[href*="toutiao.com/item/"]', 'a[href*="preview_article"]'],
    },
  },

  gongzhonghao: {
    key: 'gongzhonghao',
    name: '微信公众号',
    supportedFormats: ['article', 'image_text'],
    defaultFormat: 'article',
    loginUrl: 'https://mp.weixin.qq.com/',
    // ⚠️ 必须带 token：公众号 /cgi-bin/* 页面缺 token 会直接返回「请重新登录」。
    //    token 登录后由服务端写在首页 URL 上，运行时先访问 tokenUrl 取到再拼进来。
    //    tokenUrl 用**根路径**而不是 /cgi-bin/home：实测裸访问 /cgi-bin/home
    //    会被公众号判为非法入口、直接给「请重新登录」；访问 / 才会重定向到
    //    /cgi-bin/home?...&token=<数字>。
    tokenUrl: 'https://mp.weixin.qq.com/',
    editorUrl:
      'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit&type=77&token={token}&lang=zh_CN',
    imagePostEditorUrl:
      'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77&createType=8&token={token}&lang=zh_CN',
    semiAutoPublish: true,
    rules: { titleMax: 64, titleMin: 1, contentMin: 0, tagMax: 0, requireCover: true, needSummary: true },
    editorKind: 'contenteditable',
    /**
     * 公众号编辑器会清洗粘贴内容：只留它认识的内联 style，`<h2>`/`<ul>` 的默认外观、
     * 行高、段间距全丢。不注入样式的话，粘完就是一坨等宽文字——用户反馈的
     * 「丢失排版」就是这个（2026-11-24）。
     */
    inlineStyle: true,
    selectors: {
      loginHint: ['url:/cgi-bin/login', 'url:passport.weixin', 'url:/cgi-bin/bizlogin'],
      loggedIn: [
        'url:mp.weixin.qq.com/cgi-bin/home',
        'url:mp.weixin.qq.com/cgi-bin/appmsg',
        'text:新的创作',
        '#js_editor_insert',
      ],
      qrcode: ['.login__type__container__scan__qrcode', 'img.js_qrcode_img', '.qrcode'],
      // ⚠️ 实测（2026-10）：公众号新版编辑器标题**不是 input**，
      //    是 div.ProseMirror[data-placeholder="请在这里输入标题"]。
      title: ['.ProseMirror[data-placeholder*="标题"]', '#title', 'input.js_title', 'input[placeholder*="标题"]'],
      // 正文也是 ProseMirror（没有 data-placeholder 的那个），靠 :not 区分标题与正文
      contentFrameHint: '',
      pasteContent: true,
      content: [
        'div.ProseMirror:not([data-placeholder])',
        '.edui-body-container',
        'div[contenteditable="true"]',
      ],
      summary: ['#js_description', '#digest', 'textarea.js_digest', 'textarea[placeholder*="摘要"]'],
      // 封面：公众号的封面在「发表」前的封面/摘要步骤里选，入口不在编辑器按钮上，
      // 暂时无法可靠自动定位 → 不配 selector，执行器会跳过并提示人工设置。
      // 校准后补 coverButton / cover 即可自动上传（不要配到正文图片上）。
      // ⚠️ 2026-11-21 真机：#js_submit 的文案是「保存为草稿」，#js_send 才是「发表」。
      //    以前 publishButton 首位写的是 #js_submit——点「发布」实际只存了草稿，
      //    然后去等一个永远不会出现的确认弹窗，最后报「确认按钮点击失败」。
      // 编辑页会弹「路线指南」等功能介绍浮层，盖住工具栏，先关掉再点发表。
      /**
       * 编辑页会弹「路线指南」等功能介绍浮层，盖住整个工具栏，先关掉再操作。
       *
       * ⚠️ 「我知道了」关不掉（2026-11-21 实测）：它的文本嵌在多层 span 里，
       *    `__find` 的 text: 匹配取的是最深文本节点，点上去不触发关闭。
       *    真正可靠的是右上角那个 X：`.weui-desktop-icon-btn`。
       */
      dismissTip: [
        '.weui-desktop-dialog .weui-desktop-icon-btn',
        '.weui-desktop-dialog__close-btn',
        'text:我知道了',
      ],
      publishButton: ['#js_send', 'text:发表'],
      // 公众号点「发表」后弹出群发确认（可能还有管理员扫码），需再点一次才真正群发
      confirmDialog: ['.weui-desktop-dialog', '.js_send'],
      confirmButton: ['#js_send', '.js_send', 'text:发表', '.weui-desktop-btn_primary'],
      draftHint: ['url:action=edit', 'url:appmsg_edit'],
      successHint: ['url:mp.weixin.qq.com/cgi-bin/appmsg', 'text:已发送', 'text:发表成功'],
    },
  },

  csdn: {
    key: 'csdn',
    name: 'CSDN',
    supportedFormats: ['article'],
    defaultFormat: 'article',
    loginUrl: 'https://passport.csdn.net/login',
    editorUrl: 'https://mp.csdn.net/mp_blog/creation/editor',
    contentListUrl: 'https://mp.csdn.net/mp_blog/manage/article',
    rules: { titleMax: 100, titleMin: 5, contentMin: 0, tagMax: 5, tagRequired: true, requireCover: false, needSummary: false },
    editorKind: 'contenteditable',
    selectors: {
      loginHint: ['url:passport.csdn.net', 'url:/login'],
      loggedIn: ['url:mp.csdn.net/mp_blog', 'text:创作中心', '.user-info'],
      qrcode: ['.login-code__qrt', 'img[src*="qrcode"]', '.qrcode-img'],
      // 实测（2026-10）：标题是 textarea#txtTitle，placeholder「请输入文章标题（5～100个字）」
      title: ['#txtTitle', 'textarea[placeholder*="文章标题"]', 'input[placeholder*="标题"]'],
      // 实测：正文在 CKEditor 的 iframe 里，可编辑元素是 body.htmledit_views
      contentFrameHint: 'cke',
      // ⚠️ CSDN 用 CKEditor：直接改 iframe DOM 编辑器状态不同步，
      //    提交时报「请输入文章内容」。必须走粘贴通道。
      pasteContent: true,
      content: ['body.htmledit_views', 'body[contenteditable="true"]', 'body'],
      // CSDN 标签是必填项，输入区要点「添加文章标签」才展开
      tagButton: ['.tag__btn-tag', 'text:添加文章标签', '.mark_selection .tag__btn-tag'],
      tag: [
        '.mark_selection_box input',
        '.el-popover input[placeholder*="Enter"]',
        '.el-popover input[placeholder*="搜索"]',
        'input[placeholder*="标签"]',
        'input[placeholder*="Enter"]',
        '.tag__input input',
        'input.tag-input',
        '.el-tag-input',
      ],
      // 实测：发布按钮是 div.pub-btn（不是 button），外层还有一堆同文案容器，用 CSS 最稳
      publishButton: ['.pub-btn', 'text:发布文章', '.btn-blog-publish'],
      // ⚠️ 实测（2026-10）：点顶部「发布文章」只是展开右侧发文设置面板，
      //    面板里的真正发布按钮文案是「**发布博客**」（还有保存草稿/定时发布）。
      //    早期版本拿「发布文章」当确认按钮，结果点回顶部那个 div，等于没点。
      //
      // ⚠️ 2026-11-21 真机：CSDN 的「发布博客」在编辑器右侧栏（.opt-box > .btn-box），
      //    **不在任何弹窗里**。这里刻意留空 confirmDialog：以前配了 `[role="dialog"]`，
      //    命中页面上 8 个抽屉/遮罩中的 .aside-draw-box，然后在这层里找按钮——永远找不到，
      //    报「确认按钮点击失败」。留空表示「就在页面里找」。
      confirmDialog: [],
      confirmButton: ['text:发布博客', '.btn-blog-publish'],
      draftHint: ['url:mp_blog/creation/editor'],
      successHint: ['url:mp.csdn.net/mp_blog/manage', 'text:发布成功'],
      // 只在内容列表里找公开详情页链接；成功页（creation/success）不是文章地址
      articleLink: ['a[href*="article/details"]'],
    },
  },

  cnblogs: {
    key: 'cnblogs',
    name: '博客园',
    supportedFormats: ['article'],
    defaultFormat: 'article',
    // ⚠️ 2026-11-21 实测：旧登录域 passport.cnblogs.com 已废弃，整站返回 502
    //    （nginx 的 Bad Gateway，博客园服务端自己的问题，不是网络或客户端）。
    //    站点已把登录迁到 account.cnblogs.com/signin，主站「登录」链接指的就是它。
    loginUrl: 'https://account.cnblogs.com/signin',
    editorUrl: 'https://i.cnblogs.com/posts/edit',
    contentListUrl: 'https://i.cnblogs.com/posts',
    rules: { titleMax: 200, titleMin: 1, contentMin: 0, tagMax: 10, requireCover: false, needSummary: false },
    editorKind: 'contenteditable',
    selectors: {
      // 两个登录域都认：旧域仍是「登录页」特征（万一被重定向回去），新域才是真正的入口。
      loginHint: ['url:account.cnblogs.com', 'url:passport.cnblogs.com', 'url:/user/signin', 'url:/signin'],
      loggedIn: ['url:i.cnblogs.com/posts', 'text:随笔', '#post-title'],
      qrcode: ['img[src*="qrcode"]', '.qrcode'],
      title: ['#post-title', 'input#Editor_Edit_txbTitle', 'input[placeholder*="标题"]'],
      // ⚠️ 实测（2026-10）：新版博客园默认是 **Markdown 编辑器 textarea#md-editor**，
      //    必须灌 Markdown 原文；灌 HTML 会把标签当正文显示。
      //    （老版富文本是 #Editor_Editor_EditorScreen，保留做兜底）
      content: ['#md-editor', '#Editor_Editor_EditorScreen', 'div[contenteditable="true"]'],
      tag: ['#Editor_Edit_lkbPostTags', 'input.tag-input', '#tags'],
      // ⚠️ 绝不能把「存为草稿」列进 publishButton，否则会直接存草稿还报成功
      publishButton: ['#Editor_Edit_lkbPost', 'text:发布'],
      draftHint: ['url:i.cnblogs.com/posts/edit'],
      successHint: ['url:i.cnblogs.com/posts', 'text:发布成功', 'text:修改成功'],
      articleLink: ['a.entry.post-title-appendix', 'a[href*="/p/"]', 'a[href*="/articles/"]'],
    },
  },

  juejin: {
    key: 'juejin',
    name: '稀土掘金',
    supportedFormats: ['article'],
    defaultFormat: 'article',
    loginUrl: 'https://juejin.cn/login',
    editorUrl: 'https://juejin.cn/editor/drafts/new?v=2',
    contentListUrl: 'https://juejin.cn/creator/content/article/essays',
    rules: {
      titleMax: 100,
      titleMin: 1,
      contentMin: 0,
      tagMax: 3,
      requireCover: false,
      needSummary: true,
    },
    editorKind: 'textarea',
    selectors: {
      loginHint: ['url:juejin.cn/login', '.auth-modal-box .login-body', '.login-card', 'text:登录掘金畅享更多权益'],
      loggedIn: [
        'url:juejin.cn/editor/drafts',
        'url:juejin.cn/creator',
        '.bytemd',
        'input.title-input',
        '.main-header .avatar',
        '.nav-item.menu .avatar',
        '.creator-header .avatar',
        '.avatar-wrapper',
        '.user-avatar',
        '.jj-avatar',
        'a[href*="/user/"] img',
      ],
      qrcode: ['.qrcode-img img', 'img[src*="qrcode"]', '.login-qrcode canvas', '.qrcode canvas', '.qrcode'],
      title: ['input.title-input', 'input[placeholder*="输入文章标题"]', 'input[placeholder*="标题"]'],
      content: ['.bytemd-editor .CodeMirror', '.bytemd-editor textarea', '.cm-content', 'textarea'],
      // 摘要与封面位于点击顶部「发布」后展开的 .panel 面板内，由 juejin-editor.ts 的 fillJuejinPublishPanel 统一填写
      publishButton: ['.publish-popup button.xitu-btn', 'header .right-box button.xitu-btn', 'button.xitu-btn', 'text:发布'],
      // 「确定并发布」仅存在于展开的发布面板内，直接定位确认按钮避免受面板外层类名改版影响
      confirmDialog: [],
      confirmButton: ['.publish-popup .panel .footer .ui-btn.btn.primary', '.panel .footer .ui-btn.btn.primary', '.panel button.primary', 'text:确定并发布'],
      draftHint: ['url:juejin.cn/editor/drafts'],
      successHint: ['url:juejin.cn/published', 'url:juejin.cn/post/'],
      articleLink: ['a[href*="juejin.cn/post/"]', 'a[href^="/post/"]'],
    },
  },

  // ⚠️ 以下四个平台是 2026-10 新增，selector 依据各平台现行控制台写成 best-guess，
  //    还没在真实登录态下校准过（工作台里还没有这些账号）。校准方法见 README「新增平台」。

  sohu: {
    key: 'sohu',
    name: '搜狐号',
    supportedFormats: ['article'],
    defaultFormat: 'article',
    loginUrl: 'https://mp.sohu.com/',
    editorUrl: 'https://mp.sohu.com/mpfe/v4/contentManagement/news/addarticle',
    /**
     * ⚠️ 必须从首页入口进（2026-11-21 实测）。
     *
     * 直接 loadURL(editorUrl) 会被平台重定向到 `contentManagement/first/page`
     * （内容列表页），随后「找不到标题输入框」而失败；
     * 而从首页点「发布内容」进去，URL 会带上 accountId / from=gate / spm 等参数，
     * 编辑器立刻可用（实测 1 秒内标题框就绪）。
     */
    editorEntry: {
      landingUrl: 'https://mp.sohu.com/',
      entryLink: ['a[href*="addarticle"]', 'a[href*="contentManagement"]'],
    },
    contentListUrl: 'https://mp.sohu.com/mpfe/v4/contentManagement/first/page?newsType=1',
    // 实测（2026-10）：标题 5-72 字，摘要 120 字，正文是 Quill（.ql-editor）——
    // 直接改 DOM 会丢内容，必须走粘贴通道（和 CSDN 同类问题）。
    rules: { titleMax: 72, titleMin: 5, contentMin: 0, tagMax: 5, requireCover: true, needSummary: true },
    editorKind: 'contenteditable',
    selectors: {
      pasteContent: true,
      loginHint: ['url:mp.sohu.com/static/login', 'url:passport.sohu.com', 'text:手机号登录'],
      // 扫码完成后搜狐停在首页（mp.sohu.com/）而不是 /mpfe，此时 URL 特征一条都不命中，
      // 登录会被判成 offline 并一直等到超时。首页已登录时会出现「发布内容 / 创作中心 /
      // 任务中心」这几个导航入口，补上它们让首页也能确认登录态。
      loggedIn: ['url:mp.sohu.com/mpfe', 'text:发布文章', 'text:文章排版新升级', 'text:创作中心', 'text:任务中心', 'text:发布内容'],
      qrcode: ['img[src*="qrcode"]', '.qrcode-img', '[class*="qrcode"]'],
      title: ['input[placeholder*="标题"]', 'input[placeholder*="5-72"]', 'input[placeholder*="72"]'],
      content: ['.ql-editor', 'div[contenteditable="true"]'],
      summary: ['textarea[placeholder*="摘要"]', 'textarea.abstract-main-textarea'],
      // 封面：点 div.cover-button 打开弹窗（点里面的 span 不触发），弹窗里是隐藏 file input
      // 封面入口在首屏下方 ~1000px，必须先 scrollIntoView 再点（内层 span 才触发弹窗）
      coverButton: ['.cover-button .upload-tip', '.upload-file.mp-upload'],
      cover: ['input[type="file"][accept*="image"]', '.el-dialog input[type="file"]'],
      coverUploadTab: ['.el-dialog .dialog-title h3:nth-child(2)'],
      coverDone: ['.el-dialog .board[contentpictures] img.upload-item'],
      coverDialog: ['.el-dialog'],
      coverConfirm: ['.board[contentpictures] .bottom-buttons .button:not(.disable-button):not(.negative-button)'],
      // ⚠️ 绝不能把「存草稿」列进 publishButton（li 按钮文案分别是 发布/存草稿/预览）
      /**
       * 创作声明是**必选项**（2026-11-21 用户实测确认）。
       *
       * 编辑器里有「创作声明」一组单选：
       *   DIV.statement-row > SPAN.statement-title「创作声明」
       *                     > LABEL.el-radio.info-radio-label > SPAN.el-radio__label「无需声明」
       *
       * 不选它，点「发布」不会真正发出去（文章留在草稿箱，且**不弹任何提示**）。
       * 之前完全没配这项，日志上正文/封面/发布全部成功，最后却卡在草稿——
       * 根因就在这里，而不是我一度以为的「确认弹窗」。
       *
       * 非 AI 稿件默认选「无需声明」；若上游载荷标记 `aiGenerated: true`，
       * `selectInlineDeclaration` 会优先匹配「含有 AI 生成内容 / AI 辅助创作」选项以符合 G3 法规，
       * 页面未提供 AI 选项时才兜底选「无需声明」避免卡死在草稿箱。
       */
      inlineDeclaration: ['text:无需声明', '.statement-row .info-radio-label', '.statement-row .el-radio__label'],
      publishButton: ['li.publish-report-btn.active[report-attr*="content-button-commit"]'],
      /**
       * ⚠️ **不配** confirmButton（2026-11-21 用户实测纠正）。
       *
       * 点完「发布」是**一步到位**的，不会弹确认框——我此前抓到的 `.alert-dialog`
       * 是「存草稿」或其它操作的提示框，误当成发布确认了。
       * 配了它反而会让流程停下来等一个永远不出现的弹窗，最后报
       * 「点了发布但确认弹窗未出现」。
       */
      draftHint: ['url:contentManagement/news/addarticle'],
      successHint: ['url:mp.sohu.com/mpfe/v4/contentManagement/news/list', 'text:发布成功'],
      articleLink: ['a[href*="sohu.com/a/"]'],
    },
  },

  netease: {
    key: 'netease',
    name: '网易号',
    supportedFormats: ['article'],
    defaultFormat: 'article',
    loginUrl: 'https://mp.163.com/',
    editorUrl: 'https://mp.163.com/#/article-publish',
    contentListUrl: 'https://mp.163.com/#/content-manage',
    rules: {
      titleMax: 64,
      titleMin: 5,
      contentMin: 0,
      tagMax: 5,
      requireCover: false,
      needSummary: false,
    },
    editorKind: 'contenteditable',
    selectors: {
      pasteContent: true,
      loginHint: ['url:mp.163.com/login', 'url:reg.163.com', 'text:网易号登录', 'text:手机号登录'],
      loggedIn: [
        'textarea.netease-textarea',
        '.public-DraftEditor-content',
        '.article-post__content',
        '.topBar__user',
        '.homeV4__userInfo__tname',
        'text:文章发布规范',
        'text:内容管理',
      ],
      qrcode: ['img[src*="qrcode"]', '.qrcode-img img', 'canvas', '[class*="qrcode"]'],
      title: [
        'textarea.netease-textarea',
        'textarea[placeholder*="请输入标题"]',
        'input[placeholder*="标题"]',
      ],
      content: [
        '.public-DraftEditor-content',
        'div[contenteditable="true"]',
      ],
      // 网易号封面由 netease-editor.ts 的 configureNeteaseCover 按「有封面上传单图 / 无封面切自动」处理
      publishButton: ['button.netease-button.primary_button', 'text:发布'],
      // 无图文章点「发布」后会弹出「正文无图… [确认发布][继续编辑]」，仅在弹窗出现时点击「确认发布」
      postConfirm: ['text:确认发布'],
      draftHint: ['url:article-publish'],
      successHint: ['url:content-manage', 'text:发布成功', 'text:提交成功'],
      articleLink: ['a[href*="163.com/dy/article/"]', 'a[href*="c.m.163.com/news/a/"]'],
    },
  },

  xiaohongshu: {
    key: 'xiaohongshu',
    name: '小红书',
    supportedFormats: ['image_text', 'video'],
    defaultFormat: 'image_text',
    loginUrl: 'https://creator.xiaohongshu.com/',
    editorUrl: 'https://creator.xiaohongshu.com/publish/publish',
    /**
     * 实测（2026-11-21 真机）：默认停在「上传视频」tab，与抖音同一类问题——
     * 图文必须切到「上传图文」，而且**切完还要先传图**，标题框和正文才会渲染出来。
     * 顺序是「切 tab → 传图 → 出现标题/正文」，少一步后面全空。
     */
    rules: { titleMax: 20, titleMin: 1, contentMin: 0, tagMax: 10, requireCover: true, needSummary: false, coverFirst: true },
    editorKind: 'contenteditable',
    selectors: {
      pasteContent: true,
      /**
       * 判据要同时覆盖「首页」和「编辑页」，因为 `checkStatus` 访问的是编辑页，
       * 而登录后的账号数据块（`.description-text`，形如「0关注数 0粉丝数 2获赞」）
       * 只在首页存在——只写它的话，编辑页永远判 offline，发布前那句「账号登录已失效」
       * 会把正常账号拦下来（2026-11-21 实测）。
       *
       * `.name-box` 两页都有，作为主判据；`.description-text` 留作加强。
       *
       * ⚠️ 别用 `.creator-info`：新版后台已不存在。
       * ⚠️ 别按昵称判「游客态」：曾以为「小红薯6B01EA86」是系统分配的游客名，
       *    其实是真实账号昵称（它有完整粉丝数），按昵称判会把正常账号判成未登录。
       */
      loggedIn: ['.name-box', '.description-text'],
      loginHint: ['url:creator.xiaohongshu.com/login', 'text:扫码登录', 'text:手机号登录'],
      qrcode: ['img[src*="qrcode"]', '[class*="qrcode"]', 'canvas'],
      // 默认 tab 是「上传视频」，必须先切到「上传图文」
      preClick: ['text:上传图文'],
      // 实测（2026-11-21）：placeholder 是「填写标题会有更多赞哦」，input 类名 d-text
      title: ['input[placeholder*="标题"]', 'input.d-text', '.title-input input'],
      // 实测：正文是 tiptap/ProseMirror，粘贴通道必须开，直接改 DOM 会丢内容
      content: ['div.tiptap.ProseMirror', 'div[contenteditable="true"]', '.ql-editor'],
      /**
       * 图文笔记必须至少一张图，且要在标题之前传。
       *
       * 实测切到「上传图文」后 input 的 accept 是 `.jpg,.jpeg,.png,.webp`（点号开头，
       * 不是 `image/`），所以不能用 `accept*="image"` 匹配。
       *
       * ⚠️ 末尾不能兜底写 `input[type="file"]`：视频 tab 的那个 input 也满足它，
       *    切 tab 还没完成时就会先命中视频控件，把图片塞进去（于是「封面已交给平台」
       *    却什么都没发生，标题框永远不出现）。宁可找不到，也不要传错地方。
       */
      cover: [
        'input[type="file"][accept*=".jpg"]',
        'input[type="file"][accept*=".jpeg"]',
        'input[type="file"][accept*=".png"]',
        'input[type="file"][accept*=".webp"]',
      ],
      /**
       * 视频上传入口。
       *
       * 实测（2026-11-21 真机）：默认 tab 就是「上传视频」，那个 input 的 accept 是
       * `.mp4,.mov,.flv,...,.ts`——同样以点号开头，所以用 `accept*=".mp4"` 而不是
       * `video/` 匹配。它和图文那个图片 input 是**同一个页面里两个不同元素**：
       * 视频 path 只认这一条，避免把视频塞进图片控件。
       *
       * 上传后页面会变成「视频文件 / 重新上传 test.mp4 / 检测为高清视频」，
       * 标题框与正文编辑器此时才出现，规则和图文一致。
       */
      video: [
        'input[type="file"][accept*=".mp4"]',
        'input[type="file"][accept*=".mov"]',
      ],
      coverButton: ['text:上传图片', 'text:上传图文', 'text:添加图片'],
      /**
       * 编辑页会弹「图片可以编辑啦，快来试试吧」的引导浮层，只有一个「我知道了」。
       *
       * 实测（2026-11-21）：它盖住底部操作区，发布点击落在浮层上——日志表现为
       * 「点击发布」之后 30 秒仍停在编辑页，最后报「疑似只保存为草稿」。
       */
      dismissTip: ['text:我知道了', 'text:知道了'],
      /**
       * 提交按钮在自定义元素 `<xhs-publish-btn>` 里，真实 DOM 是
       * `xhs-publish-btn > div > div > button.ce-btn.bg-red`（文案「发布」，
       * 旁边那个是「暂存离开」）。
       *
       * ⚠️ 顺序很重要：必须先按「在 xhs-publish-btn 内」限域。
       *    页面上另有三个同名「发布笔记」，全是左侧导航；不加限域就会点中导航，
       *    表现为「点了发布 → 页面跳回 /publish/publish?from=menu&target=video」，
       *    草稿箱 +1，笔记一篇没发出去（2026-11-21 实测）。
       *
       * ⚠️ 自动化窗口里这个自定义元素有时只渲染空壳（innerHTML 为空、无子节点），
       *    此时 CSS 找不到 button——最后一条按宿主元素本身兜底，由 realClick 走坐标点击。
       */
      publishButton: [
        'xhs-publish-btn button.ce-btn.bg-red',
        'xhs-publish-btn button.ce-btn',
      ],
      /**
       * 自动化窗口里 `<xhs-publish-btn>` 只渲染空壳（没有子节点），上面那两条 CSS
       * 永远命中不了。但它已经升级成真实的 Web Component 实例，自身挂着
       * `_onPublish()`——作用就是派发 `publish` 事件，由父组件接住后真正提交。
       *
       * 实测（2026-11-21 真机）：直接调它，笔记会进「审核中」并出现在笔记管理里。
       * 注意别调 `_onSave()`，那是「暂存离开」，只会把草稿箱越堆越多。
       */
      submitCallback: { host: 'xhs-publish-btn', method: '_onPublish' },
      /**
       * ⚠️ 草稿判据不能写 `url:publish/publish`：编辑页本身就在这个地址。
       *
       * 但也不能只写带 `?from=tab_switch` 的形式：点了「上传图文」之后地址就一直
       * 带着这个参数，于是**每一条**发布都会被判成「只存了草稿」，即使真的发出去了。
       * 这里的判据交给「发布后是否出现成功标识」，draftHint 只用于明确退回编辑态的
       * 极少数情况，因此刻意留空，避免误杀。
       */
      draftHint: [],
      successHint: [
        'url:creator.xiaohongshu.com/publish/success',
        'url:creator.xiaohongshu.com/notification',
        'text:发布成功',
        'text:笔记发布成功',
      ],
      articleLink: ['a[href*="xiaohongshu.com/explore/"]'],
    },
  },

  douyin: {
    key: 'douyin',
    name: '抖音',
    supportedFormats: ['image_text', 'video', 'article'],
    defaultFormat: 'image_text',
    loginUrl: 'https://creator.douyin.com/',
    editorUrl: 'https://creator.douyin.com/creator-micro/content/upload',
    contentListUrl: 'https://creator.douyin.com/creator-micro/content/manage',
    // 实测（2026-10）：抖音创作者中心有「发布视频 / 发布图文 / 发布文章」三个 tab，
    // 默认停在视频 tab。这里走图文：图片 + 标题 + 正文，不需要视频资产。
    /**
     * 抖音长文（「发布文章」）要求正文超过 100 字——实测点「发布」会弹窗提示
     * 「正文必须超过100字」。图文/视频没有这个限制，所以单开 `articleContentMin`。
     * 预检阶段就拦下来，避免白跑一趟浏览器。
     */
    rules: { titleMax: 30, titleMin: 1, contentMin: 0, articleContentMin: 101, tagMax: 5, requireCover: true, needSummary: false, coverFirst: true },
    editorKind: 'contenteditable',
    selectors: {
      loginHint: [
        'url:creator.douyin.com/login',
        'text:扫码登录',
        'text:验证码登录',
        'text:密码登录',
        'text:手机号登录',
        'text:抖音扫码登录',
        'text:立即登录',
        'text:我是创作者',
      ],
      // ⚠️ 不可用「发布视频 / 作品发布」这类宽泛文案：未登录的 creator.douyin.com 首页宣传区
      //    本身就包含这些词，会导致 monitorLogin 误判已登录并在 8 秒宽限期后直接关掉登录窗。
      loggedIn: ['url:creator.douyin.com/creator-micro', '#header-avatar'],
      qrcode: ['canvas', 'img[src*="qrcode"]', '[class*="qrcode"]'],
      // 默认是视频 tab，必须先切到图文
      preClick: ['text:发布图文'],
      /**
       * 长文入口：`发布文章` tab → 页面出现「我要发文」→ 点进去才是编辑器。
       *
       * 实测（2026-11-21 真机）：只点「发布文章」tab 会停在一个只有「我要发文 /
       * 上传视频」的空页，编辑器要再点一步才出现。
       */
      articlePreClick: ['text:发布文章', 'text:我要发文'],
      /**
       * 长文编辑页的封面入口（2026-11-21 用户提供真实 DOM + 实测）。
       *
       * 结构是 `.mycard-c48v6G` 里一个「+」虚线卡片，点它会**直接弹系统文件对话框**，
       * 页面里既没有 `input[type=file]`、点击后也不会插入——所以这里配的不是
       * input 而是「触发点」，由 chooseFileViaNativeDialog 用 CDP 拦截原生对话框。
       *
       * ⚠️ 内层那个带 svg 的 span 才是挂 onClick 的元素，容器放后面兜底。
       *    顺序反了会点在容器空白处，什么都不会发生。
       */
      articleCoverButton: [
        '.mycard-info-text-span-qfhmNK',
        '.mycard-c48v6G',
        'text:点击上传封面图',
        'text:选择封面',
      ],
      /**
       * 长文的「文章头图」：发布前必填的另一张图。
       *
       * 实测（2026-11-21）：填完标题正文点「发布」不跳转，页面提示
       * 「该内容会在推荐频道的视频中给用户展示，请上传与内容相关且高清的图片」。
       * 没配它就只能停在编辑页，报「疑似只保存为草稿」。
       *
       * ⚠️ 类名与封面卡片同构但不同名（`mycard-ixFFfp` / `mycard-info-Wx40e4`），
       *    所以按结构前缀 + 文案一起给，避免只认某一版的哈希类名。
       */
      articleHeadImageButton: [
        '.tooltipWrapper-eoS8_Y .mycard-info-Wx40e4',
        'text:点击上传图片',
        '[class*="mycard-ixFFfp"]',
      ],
      title: ['input[placeholder*="标题"]', 'textarea[placeholder*="标题"]', '.title-input input'],
      content: ['div[contenteditable="true"]', '[data-placeholder*="正文"]', '.zone-container'],
      // 发布前必须选「自主声明」，否则点发布不生效
      declarationButton: ['text:请选择自主声明', 'text:添加自主声明'],
      declarationOption: ['text:内容由AI生成', 'text:内容为个人观点或见解', 'text:无需添加自主声明'],
      declarationConfirm: ['text:确定'],
      /**
       * 图文必须有图，把封面塞进图片上传 input。
       *
       * 实测（2026-11-20 真机）：图文 tab 的 input 是
       * `accept="image/png,image/jpeg,image/jpg,image/bmp"`；视频 tab 的则是
       * `accept="video/..."`。两者都在同一个页面里，所以在图文区渲染出来之前
       * 按 `input[type="file"]` 找会先撞上视频那个——必须靠 accept 区分。
       */
      cover: [
        'input[type="file"][accept*="image"]',
        'input[type="file"][accept*="jpeg"]',
        'input[type="file"][accept*="png"]',
      ],
      /**
       * 视频上传入口。
       *
       * 实测（2026-11-21 真机）：默认 tab 就是「发布视频」，页面里那个可见的
       * input accept 是 `video/x-flv,video/mp4,...`，与图文的图片 input 同时存在于
       * 同一个 DOM 中。必须靠 accept 区分，不能只写 `input[type="file"]`。
       */
      video: [
        'input[type="file"][accept*="video/mp4"]',
        'input[type="file"][accept*="video"]',
      ],
      /**
       * 提交按钮。
       *
       * ⚠️ 不能写 `button[class*="publish"]`：长文编辑器里那个类名会命中顶部导航的
       *    「作品发布」（`douyin-creator-master-button`），点它等于回首页。
       *    真正的提交按钮实测是 `button.primary-cECiOJ`（文案「发布」）——
       *    类名带构建哈希会随版本变，所以按 `primary-` 前缀匹配。
       *
       * ⚠️ 也不能只写 `text:发布`：导航里也有同文案的容器，`__find` 取最深节点
       *    在长文页正好选中那个。
       */
      publishButton: ['button[class*="primary-"]', 'text:发布'],
      /** 长文编辑页：`.../content/post/article`。图文/视频仍是 `content/upload`。 */
      draftHint: ['url:content/upload', 'url:content/post/article'],
      summary: ['input[placeholder*="摘要"]', 'textarea[placeholder*="摘要"]'],
      /**
       * 只认文案，不认「跳到内容管理」这个 URL。
       *
       * 实测（2026-11-21）：点发布后页面会先跳 /content/upload、再自动跳
       * /content/manage——那是平台**放弃这次提交**的表现，作品列表里根本没多出东西。
       * 原来把 content/manage 当成功标识，于是每次失败都被判成 success，
       * 回执里 url 却是 null（回抓不到链接），是个彻底的假成功。
       */
      successHint: ['text:发布成功', 'text:投稿成功', 'url:creator.douyin.com/creator-micro/content/manage?enter_from=publish'],
      articleLink: ['a[href*="douyin.com/note/"]', 'a[href*="douyin.com/video/"]', 'a[href*="douyin.com/article/"]'],
    },
  },

  weixin_channels: {
    key: 'weixin_channels',
    name: '视频号',
    supportedFormats: ['video'],
    defaultFormat: 'video',
    loginUrl: 'https://channels.weixin.qq.com/',
    editorUrl: 'https://channels.weixin.qq.com/platform/post/create',
    contentListUrl: 'https://channels.weixin.qq.com/platform/post/list',
    // ⚠️ 视频号同样只收视频；短标题官方硬限 6–16 字（与 2026-12 调研对齐）
    rules: {
      titleMax: 16,
      titleMin: 6,
      contentMin: 0,
      tagMax: 5,
      requireCover: false,
      needSummary: false,
      requiresVideo: true,
    },
    editorKind: 'contenteditable',
    selectors: {
      loginHint: ['url:channels.weixin.qq.com/platform/login', 'text:微信扫码登录'],
      loggedIn: ['url:channels.weixin.qq.com/platform', 'text:发表动态'],
      qrcode: ['img[src*="qrcode"]', 'canvas', '[class*="qrcode"]'],
      title: ['input[placeholder*="描述"]', 'textarea[placeholder*="描述"]', '.post-desc'],
      content: ['div[contenteditable="true"]', '.input-editor', '.post-desc'],
      /**
       * 视频上传入口。
       *
       * ⚠️ 未真机校准。视频号的后台是自研组件，上传控件常见形态是
       *    `input[type=file][accept*="video"]`，但它在弹层里、且需要先点中间的
       *    「上传视频」大按钮才会出现在 DOM 中。首次接入时必须用
       *    `probe_distribution` / `account eval` 核对真实 selector 再回填。
       *
       * 配置在这里的直接意义：让 `validateFor` 不再对视频号给出
       * 「暂不支持视频发布」，也让执行器有地方塞文件——否则它只能报错。
       */
      videoButton: ['text:上传视频', '.upload-content', '.post-upload-wrap'],
      video: [
        'input[type="file"][accept*="video/mp4"]',
        'input[type="file"][accept*="video"]',
        'input[type="file"]',
      ],
      publishButton: ['text:发表', 'text:发布'],
      draftHint: ['url:platform/post/create'],
      successHint: ['url:channels.weixin.qq.com/platform/post/list', 'text:发表成功'],
      articleLink: ['a[href*="channels.weixin.qq.com/platform/post/"]'],
    },
  },
}

export const PLATFORM_KEYS = Object.keys(SPECS) as PlatformKey[]
