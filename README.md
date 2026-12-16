# 文桥 Wenqiao

本地桌面文章分发工具：**平台账号管理 + 文章管理 + 一键/定时分发**。所有数据留在本机，不经过任何云端服务。

支持 12 个平台：知乎、百家号、头条号、微信公众号、视频号、CSDN、博客园、搜狐号、网易号、稀土掘金、小红书、抖音。

支持四大内容载体：**图文长文（`article`）**、**图集图文（`image_text`）**、**问答回答（`answer`，支持知乎问题直答与自动搜题）**、**短视频（`video`）**，并内置发布后自动审核状态核实与公开链接回填。

三种用法：

- **桌面界面**：自己写文章、传封面、选标签，绑定账号后一键发布
- **技能包**：作为 Skill 给宿主 Agent（WorkBuddy、Claude 等）调用
- **MCP / CLI**：让任意支持 MCP 的 Agent 控制本机发布

> **免责声明**：本项目通过真实浏览器驱动平台后台完成发布，不是官方 API。请遵守各平台的服务条款；
> 账号风险（包括但不限于限流、封禁）由使用者自行承担。平台改版可能导致自动化失效，需要校准选择器。

---

## 赞助与致谢

本项目由 [**木羽GEO**](https://www.rumudeyi.com) 团队开发并开源。

木羽GEO 是一个**全链路 GEO（生成式引擎优化）工具**：追踪你的品牌在豆包、DeepSeek、通义千问、腾讯元宝、Kimi、文心一言这些 AI 回答里被如何提及与引用，并给出可执行的优化建议。

- 官网：<https://www.rumudeyi.com>
- 在线体验：<https://ai.rumudeyi.com>（注册后免费跑通第一次品牌诊断）

文桥原本是木羽GEO 的**本地发布端**：诊断出「AI 引用缺口，需要补一篇对比稿」之后，由文桥把文章真正发到各内容平台。
现在它作为独立工具开源——你自己写文章、自己绑定账号、自己发布，不需要注册木羽GEO 也能用。

两者可以配合使用，也可以完全分开。若你需要「诊断 → 写作 → 发布 → 复测」的完整闭环，可以看看木羽GEO。

---


## 架构

```
┌─────────────── Electron 主进程 ───────────────┐
│  services/  article · account · dispatch      │
│  platform/  specs(配置) · executor(通用执行)   │
│             session-manager(多账号隔离)        │
│  db/        SQLite (better-sqlite3 + drizzle)  │
│  server/    Fastify 本地 API  127.0.0.1:17890  │
└──────────────────────┬────────────────────────┘
                       │ HTTP
        ┌──────────────┴──────────────┐
   渲染层 UI (React)              MCP 桥 (server.mjs)
   走 IPC，不直连 HTTP            ← WorkBuddy / 其他 Agent
```

- **应用与服务标识**：`wenqiao-dispatch`；现有数据目录、数据库文件及 `MUYU_*` 调试变量保留兼容，避免改名后丢失账号登录态和文章。
- **数据**：`%APPDATA%\muyu-dispatch\muyu-dispatch.db`，4 张表（`articles` / `accounts` / `distributions` / `settings`）
- **多账号隔离**：每个账号一个 `persist:acct_<id>` session partition，同平台多号可同时在线
- **自动化方式**：真实浏览器 + DOM 注入（非 API 对接），抗风控强，代价是平台改版需校准 selector

## 快速开始

```bash
npm install       # 安装依赖
npm run build     # 编译主进程 + 渲染层
npm start         # 启动桌面客户端
```

Windows 双击即可：`start-client.bat`（自动构建并启动，且会清掉可能导致启动失败的 `ELECTRON_RUN_AS_NODE`）。

只想先在浏览器里看界面：`start-preview.bat`，然后开 `http://127.0.0.1:5180`。
注意预览模式下**弹不出扫码登录窗**，绑定账号仍然要用桌面客户端。

客户端起来后：
1. **账号管理** → 新增账号 → 弹登录窗 → 扫码 → 点「检测」确认 online（支持 12 平台，每账号独立 Cookie 分区）
2. **文章管理** → 新建内容（支持图文长文 / 图集图文 / 问答回答 / 短视频四载体；支持封面、正文插图、多图图集与知乎自动搜题）
3. **发布中心** → 选文章 + 选账号 → 立即分发或定时发布；提交后支持审核状态自动核实与公开链接回填（也可通过 CLI `--scheduled-at` 或 MCP `scheduledAt` 控制）

无 GUI 环境只跑服务：

```bash
npm run serve     # 仅启动本地 API，不开窗口
```

## 平台内容列表（第一期）

在 **账号 → 已发布内容** 打开该账号的本地缓存，支持头条号、百家号和 CSDN：

- 首次打开只读本地缓存；点击「刷新最新」读取平台第一页，点击「加载更多」继续读取缓存或下一平台页。
- 展示标题、内容类型、平台原始状态、发布时间和原文链接。头条号、百家号保留内容管理列表的原始状态，不能把所有条目都理解为公开发布成功；CSDN 读取「已发布」分页。
- 同步失败保留已有缓存、成功时间和下一页游标，不把登录失效或未知响应当成空列表；同步只读，不会发布或删除平台内容。
- 仅支持上述三个平台，不导入正文或运营指标，不自动抓取全量历史，也不会改变本地文章状态。需保持桌面客户端运行并登录对应平台。
- 每条本地账号记录应固定对应同一平台身份；切换为另一个平台账号请新增本地账号。当前缓存以本地账号 ID 隔离，不提供远程身份变更后的缓存迁移。

接口为 `GET /api/accounts/:id/content?offset=N`、`POST /api/accounts/:id/content/sync`（`{ "more": false }` 刷新，`true` 继续）和 `POST /api/content/open`（仅允许官方 HTTPS 原文地址）。缓存表为 `published_contents` / `content_sync_states`，与本地文章表分开存储。开发验证运行 `npm run smoke:content`，测试使用隔离数据库及脱敏页面夹具，不会发布真实内容。

## Agent Skill 接入

为 WorkBuddy 等 Agent 提供 [`wenqiao-dispatch`](./wenqiao-dispatch/SKILL.md) Skill，默认通过附带 CLI 调用本机 API，**不用配置 MCP**：

1. 启动更新后的文桥桌面客户端并保持运行。
2. 将整个 `wenqiao-dispatch` 目录导入 Agent，包含 `SKILL.md` 和 `scripts/`，不要只上传 Markdown。
3. Agent 必须能在同一台电脑执行本地命令。先让它“用文桥查看平台和账号”，验证连通性，再测试草稿和发布。

macOS/Linux：`sh "/Skill安装路径/scripts/wenqiao.sh" status`；Windows：`"C:\Skill安装路径\scripts\wenqiao.cmd" status`（PowerShell 前加 `&`）。启动器优先使用客户端生成的运行时入口，通常不用另外安装 Node；源码开发环境也可用 Node ≥18 执行 `scripts/wenqiao.mjs`。默认读取本机端口文件并验证服务身份，不需要用户填写端口。云端 Agent 若不能访问本机文件/执行命令，则不能仅凭此 Skill 连接本机文桥。

`distributions create` 会在入队前复用服务端规则预检并检查登录、重复任务；**入队后客户端约每分钟自动执行到期任务**。`retry` 也会重新入队；仅存草稿请用 `articles create`。定时任务需要客户端在到期时运行，退出/休眠不能保证准时。请求中断后先查状态，不能直接重发。

本地导入和试用不依赖上架市场；是否允许第三方 Skill、目录/压缩包导入方式和公开上架审核，取决于 WorkBuddy 当前版本与具体入口。MCP 继续保留，已有连接器仍可使用下节配置。

## MCP 接入（让 WorkBuddy 控制它）

已写入 `~/.workbuddy/mcp.json`：

```json
{
  "mcpServers": {
    "wenqiao-dispatch": {
      "command": "node",
      "args": ["/absolute/path/to/wenqiao/mcp/server.mjs"]
    }
  }
}
```

> 首次使用需在 WorkBuddy 连接器管理页右上角「自定义连接器」里点「信任」启用。

21 个工具：

| 分类 | 工具 |
| --- | --- |
| 平台/账号 | `list_platforms` `list_accounts` `add_account` `check_account` `wait_for_login` `inspect_account` `eval_account` |
| 文章 | `list_articles` `get_article` `create_article` `update_article` `delete_article` |
| 分发 | `dispatch_article` `list_distributions` `run_distribution` `cancel_distribution` `retry_distribution` `fill_distribution` `run_due_distributions` `validate_distribution` `probe_distribution` |

`create_article` / `update_article` 支持 `coverPath`（本地图片绝对路径），百家号、公众号等必填封面的平台靠它。

端口发现：客户端把真实端口写进 `%APPDATA%\muyu-dispatch\muyu-port.json`，MCP 自动读取；读不到会在 17890 起扫 20 个端口兜底。所以**端口被占用自动顺延也不会断连**。

## 可选：对接你自己的网页工作台

文桥的 hub 通道（`/api/hub/*`）是**可选能力**：本地建文章、本地发布、MCP 与 CLI 驱动都不需要它。
未配置站点地址时，客户端**不会挂载**这条路由，也就没有任何网页能通过浏览器驱动这台机器。

如果要接入自己的网页工作台，在启动客户端前配置：

```bash
export HUB_ISSUER=https://your-workbench.example.com   # 站点基址，同时用作 JWT 的 iss/aud
export HUB_ALLOWED_ORIGINS=https://your-workbench.example.com,http://localhost:3000
```

- 客户端始终是**服务端**：浏览器不能开监听端口，所以由本机进程监听 `127.0.0.1`，网页主动来连。
- 身份不靠配对码：网页向自己的后端要一枚**短效 JWT**，客户端用该站点的 JWKS **离线验签**。
  客户端因此不需要用户登录，也不保存任何长期凭据。
- 只有 `/api/hub/*` 这一条前缀做 Origin 白名单 + 验签；既有的 `/api/*`（本机脚本/MCP 用）不受影响。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/hub/health` | 端口发现：不需要令牌，但仍受 Origin 白名单约束 |
| POST | `/api/hub/command` | 网页所有动作的唯一入口 |
| GET | `/api/hub/events` | SSE 长连接，账号/发布状态变化实时推给网页 |

`dispatch.changed` 事件的 `reason` 只是「为什么推」，**一律以 `distribution.status` 为准**；
`safeToRetry` 为 true 才表示确定没发出去，`needsReview` 为 true 时必须先核对平台再重试，否则会重复发布。

## 测试

```bash
npm run smoke      # 封面/校验/状态回写 + API 18 + MCP 17 + frame + 发布判定 + 登录判定
npm run smoke:hub  # 本地 hub 契约 60 项：端口发现 / Origin 白名单 / 令牌校验 / 命令 / 幂等 / 封面 / 分发语义 / SSE
```

冒烟脚本会把 `MUYU_DATA_DIR` 指向系统临时目录，**不会写生产库**（`%APPDATA%\muyu-dispatch`）。
要针对生产库联调，自己设 `MUYU_DATA_DIR` 覆盖。

## 封面（百家号 / 公众号必填）

`rules.requireCover` 为 true 的平台没有封面就发布，结果是平台打回、文章进草稿箱。
所以封面分三层处理：

1. **开浏览器前就拦**：`validateFor` 检查封面是否为本地可用图片（jpg/png/webp/gif，≤10MB，
   文件存在且非空）。缺封面、路径不存在、格式不支持都会直接中止，不白开一次浏览器。
2. **自动上传**：执行器读文件 → 在页面里构造 `File` + `DataTransfer` 赋给平台的
   `input[type=file]` 并派发 `input/change`。封面 input 基本都是隐藏的，查找走 `__findAny`
   （不要求可见）。必填平台上传失败会中止，非必填平台只记日志继续。
3. **人工兜底**：「填充后人工发」通道带上 `softCover`，封面失败也继续把内容填好、把窗口亮出来，
   由你自己选封面后点发布。

⚠️ 目前只有**百家号**校准了封面上传（已真机验证通过，2026-10-26）。现场实测要点：

- 入口文案是「选择封面」；草稿里已有封面时变成「**更换**」。旁边的「设置封面」是个 label，点了没反应。
- 点开后是 `.cheetah-modal`，图片上传控件是里面隐藏的 `input[accept="image/*"]`（在 `.cheetah-upload` 里）。
- 传完图平台会生成 `blob:` 预览，`coverDone: ['.cheetah-modal img']` 就是拿它当「上传完成」判据。
- 「确定」按钮文案实际是「确定(1)」（带数量角标），`__textOf` 只取直接文本节点，所以仍能精确命中。
- 点完「确定」必须等弹窗真的关掉再继续，否则遮罩会吃掉后面的「发布」点击。
- 平台侧单图上限是 **5MB**（我们这边预检放宽到 10MB，超 5MB 会由平台报错）。

公众号的封面入口在「发表」前的封面步骤里，还没定位到，`selectors.cover` 故意留空 → 执行器会跳过并提示人工设置。
校准方式：用 `probe_distribution` / `inspect_account` 看现场，把真实 selector 填进 `cover` /
`coverButton` / `coverConfirm` / `coverDialog`，再按需补 `coverDone`（封面预览判据）。
`coverConfirm` 是 best-effort 的：点不到也只记日志，不会把任务判失败。

## 人机验证（滑块/拼图）

平台风控会在发布时弹出全屏验证遮罩（百家号是百度安全验证，`.passMod_dialog-mask`，
文案「拖动左侧滑块使图片为正」）。遮罩一出现，**所有点击都会打在遮罩上**，
表现为「点了发布没反应 / 一直停在发布中」。

执行器现在会显式识别它并立即中止，给出可执行提示：

> 发布被「百度安全验证」拦截（平台风控人机验证，滑块/拼图需真人操作）…请完成验证后点「重试」。

处理方式：在已打开的账号窗口里手动完成验证（或扫码验证），然后点该任务的「重试」；
也可以用「填充后人工发」把内容填好，自己拖滑块、自己点发布。**不要**试图自动化验证码。

连续快速重试会显著提高触发风控的概率，验证通过后建议隔一会儿再发。

## 文章状态

分发成功后会把文章从 `draft` 提升为 `published`（只升不降，已归档的不动，也不改 `updated_at`）。
多个账号分发时，第一个成功就会提升状态——它代表「这篇文章已经发出去了」。

## 加一个新平台

只需在 `src/main/platform/specs.ts` 加一份配置，执行器与 UI 全部复用：

```ts
jianhu: {
  key: 'jianhu',
  name: '简书',
  loginUrl: 'https://www.jianshu.com/sign_in',
  editorUrl: 'https://www.jianshu.com/writer#/notebooks/xxx/notes/new',
  rules: { titleMax: 100, titleMin: 1, contentMin: 0, tagMax: 5, requireCover: false, needSummary: false },
  editorKind: 'contenteditable',
  selectors: {
    loggedIn: [...], qrcode: [...], title: [...],
    content: [...], publishButton: [...], successHint: [...],
  },
}
```

selector 语法：
- `css 选择器` → 直接 querySelector
- `text:按钮文案` → 在 button/a/[role=button]/div/span 中按可见文本匹配（自动跳过隐藏与超长文本节点）
- `url:片段` → 判定当前 URL 包含该片段（只用于 `loggedIn` / `successHint`）

数组按顺序 fallback，**命中第一个即用**。

⚠️ 现有 6 个平台的 selector 是基于各创作中心常见 DOM 的初始猜测，真机首次接入必须校准：
打开登录窗 → 在编辑器页右键「检查」→ 复制真实 selector → 回填数组首位。

## 排查登录 / 发布失败

日志落盘在 `%APPDATA%\muyu-dispatch\logs\YYYY-MM-DD.log`（超过 4MB 自动切分）。
界面底部有「打开日志目录」按钮。

典型场景：

| 现象 | 日志里看什么 |
| --- | --- |
| 点了「新增并扫码登录」没反应 | `打开登录窗失败` —— 通常是没在 Electron 里跑 |
| 扫码后校验仍是「未登录」 | `校验登录态` → `页面就绪 url=` → 看实际停在哪个页面 |
| 不知道被挡在哪 | `未登录，页面片段` —— 会打出来页面可见文本前 300 字 |
| 点了发布没反应 / 一直「发布中」 | `被人机验证拦截` —— 平台弹了滑块验证，去窗口里手动过验证再「重试」 |
| 封面这一步失败 | `点击后仍未出现上传控件，现场：{"modal":…,"modalInputs":…}` —— 弹窗没开是入口问题，开了但没控件是 selector 问题 |
| 发布卡住 | `标题输入框未出现` / `未找到发布按钮`，错误里会列出尝试过的 selector 和当前 URL |
| 报成功但文章只在草稿箱 | `疑似只保存为草稿` —— 见下方「为什么只存了草稿」 |

校验失败时界面会直接弹出原因（含当前页面 URL 与页面片段），不用去翻日志。

## 为什么只存了草稿（发布是两步流程）

主流平台点「发布」只是**打开设置弹窗**，必须在弹窗里再点一次「确认发布」才真正发出去。
只点第一步的结果是文章进了草稿箱，而草稿 URL（如知乎 `/p/<id>/edit`）往往又恰好能匹配
成功标识 `/p/`，于是被误判为成功。

执行器的三道防线：

1. **`confirmDialog` + `confirmButton`**：点完发布后先定位弹窗容器，再在容器内找确认按钮并点击。
2. **`draftHint`**：草稿/编辑态 URL 片段，命中即判定「没发出去」，优先级高于成功标识。
   未配置时用 `/edit`、`action=edit`、`/draft`、`zhuanlan.zhihu.com/write` 兜底。
3. **人工兜底**：自动发布失败时会把窗口显示出来，内容通常已填好，手动点「发布」即可收尾。
   也可以主动点分发记录里的「填充后人工发」——只填充、不点发布。

⚠️ 绝不要把「存为草稿」类文案写进 `publishButton`。

## 已知坑（都在真机上踩过）

- **滚动后立刻取坐标 = 点到视口外**。`scrollIntoView` 之后必须等一帧再量位置，
  否则 `smooth` 滚动时拿到的是旧坐标，`sendInputEvent` 打在空白处，表现为「点了没反应」。
  曾同时导致封面入口和发布按钮点不动。
- **合成鼠标事件可能完全不被接收**。百家号实测：`mouseMove` 能触发 hover 提示，
  但 `mouseDown/mouseUp` 页面毫无反应。所以点完要**验证有没有效果**：
  比对「页面指纹」（URL + 正文长度 + 弹层数量），没变化才补一次程序化点击；
  有变化就不能再点，避免重复发布。
- **`text:` 选择器必须取最深的匹配节点**。同一段文案会在祖先链上重复命中
  （`item > spin > default > content > text`），命中外层容器后点击不触发任何处理器。
- **注入的辅助函数会被拼进每一次页面执行**（`FIND_FN` / `SET_VALUE_FN`），
  所以注释里不要出现 `.click()` 这类字面量：测试 mock 和某些页面判断靠子串匹配，会被误伤。
- **隐藏的 file input 不能用带可见性判断的查找**，要走 `__findAny`。

## 已知边界

- **主进程不依赖 V8 字节码保护**，源码可读可改。
- **发布需要真人在客户端扫码登录**，MCP 无法代跑登录。登录态失效后任务会标记 `failed`，重新扫码即可。
- **selector 会随平台改版失效**，属于持续维护项。
- **封面上传只校准了百家号**（已真机验证），公众号 / 头条号的封面仍需人工设置。
- **发布可能被风控滑块拦住**，这是设计上交给人工的一步，不自动化。
- 知乎 / CSDN / 博客园已验证可发布；**百家号已端到端跑通**（填充 + 封面上传 + 发布 + 文章状态回写，2026-10-26 真机）。
- 百家号发布成功后会跳到「发布成功」引导页（`/builder/rc/clue?...`），
  所以分发记录里的 `url` 是那个引导页，而不是文章链接；文章链接要去内容管理里拿
  （形如 `https://baijiahao.baidu.com/s?id=<id>`）。
- 冒烟测试覆盖 API / MCP / 判定逻辑（79 项），但不覆盖真实平台的 DOM。

## 发布回执的真实链接

平台发布成功后经常停在引导页/成功页（百家号 `/builder/rc/clue`、CSDN `/mp_blog/creation/success/<id>`），
这些都不是文章地址。executor 的 `finish()` 会在链接不像文章页时，用 `contentListUrl` 打开内容管理列表，
按标题前缀找到刚发出去的那一篇并回到真实链接（`a[href*="/s?id="]` / `a[href*="article/details"]`）。
抓不到就原样返回，上层如实报 `uncertain`，绝不编造 URL。

## 知乎的话题门槛

知乎发布设置要求至少一个「文章话题」，否则点发布只停编辑页。执行器在两段式发布的第一次点击后
插入「选话题」：真实鼠标点开 `添加话题` → 在 `搜索话题...` 输入候选词 → 点 `.Popover-content button` 的建议项。
关键词按任务标签依次重试（品牌名常常不是知乎话题，`GEO` 才是）。正文必须走粘贴通道，
直接改 DOM 会让 Draft.js 只保留最后一小段。

## 新增平台

1. 在 `src/main/platform/types.ts` 的 `PlatformKey` 加机器键，`specs.ts` 加一条 `PlatformSpec`（登录页、编辑器、标题/正文/标签/封面 selector、草稿与成功标识、内容管理列表）。
2. 在 geo 的 `PUBLISH_PLATFORMS`（`packages/config/src/publish-platforms.ts`）里加同名机器键 + 中文名。两边词表必须一致，否则网页建的平台账号到客户端会对不上平台。
3. 工作台里挂上该平台账号并扫码登录，然后逐项校准 selector：先用 `/api/accounts/:id/eval` 探 DOM，再用「填充后人工发」确认编辑器类型（`contenteditable` 还是 `textarea`、是否必须 `pasteContent`）。
4. 只有视频的平台（抖音 `douyin`、视频号 `weixin_channels`）在 `rules` 里写 `requiresVideo: true`：没有视频资产时客户端会直接拒绝，不会开浏览器。

## 账号页：编辑、批量校验、自动巡检

- **编辑备注**：账号行点「编辑」就地改备注（回车保存，Esc 取消）。备注会作为网页侧的目标显示名，
  保存后立刻通过 SSE 推一次账号状态，不用等下一次巡检。
- **全部校验**：一次串行校验所有账号（并发开窗既吃内存又容易触发风控）。
- **自动巡检**：每 5/10/30 分钟（可关闭）在后台跑一遍登录校验；**状态有变化时立刻推给网页**，
  避免账号页长时间停留在过期状态。
- 巡检与发布互斥：有分发任务在执行时自动跳过本轮，不会抢同一账号的浏览器窗口。

相关实现：`src/main/services/login-watch.ts`（定时器 + 变更广播）、
`POST /api/accounts/check-all`、`GET|POST /api/settings/login-watch`、
`GET /api/hub/events`（SSE，变更推给网页）。