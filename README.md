# 文桥 Wenqiao

由 [**木羽GEO**](https://www.rumudeyi.com) 团队开发并开源的本地桌面多平台内容分发与 **GEO（生成式引擎优化）** 自主发稿工具：**多账号隔离管理 + 四载体内容管理 + 一键 / 定时分发 + 审核状态核实与公开链接回填**。

所有文章、账号 Cookie 与发布记录均保存在本机，**完全独立运行，不依赖任何云端账号或服务端**；适合不想找代运营、希望自己动手跑通品牌 GEO 与多平台内容分发的独立开发者、一人公司、中小团队与企业市场部。

三种用法：

- **桌面界面**：全新 TDesign 桌面工作台，支持图文长文、图集图文、知乎问答与短视频四载体创作与分发
- **Agent Skill**：作为本地 Skill 给宿主 Agent（WorkBuddy、Claude 等）通过 CLI 控制本机发布
- **MCP / 本地 HTTP API**：让任意支持 MCP 或 HTTP 的 Agent / 脚本控制本机多平台发布

> **免责声明**：本项目通过真实浏览器驱动平台创作者后台完成发布，不是官方 API。请遵守各平台的服务条款；
> 账号风险（包括但不限于限流、封禁）由使用者自行承担。平台改版可能导致自动化失效，需要校准选择器。

---

## 支持平台与四载体能力矩阵（12 平台）

| 平台 | 标识 (`key`) | 支持载体 | 默认载体 | 必填封面 | 已发布内容同步 |
| --- | --- | --- | --- | :---: | :---: |
| 知乎 | `zhihu` | 图文长文 (`article`)、问答回答 (`answer`) | `article` | 否 | 支持 |
| 百家号 | `baijiahao` | 图文长文 (`article`) | `article` | 是 | 支持 |
| 头条号 | `toutiaohao` | 图文长文 (`article`) | `article` | 是 | 支持 |
| 微信公众号 | `gongzhonghao` | 图文长文 (`article`)、图集图文 (`image_text`) | `article` | 是 | 支持 |
| CSDN | `csdn` | 图文长文 (`article`) | `article` | 否 | 支持 |
| 博客园 | `cnblogs` | 图文长文 (`article`) | `article` | 否 | 支持 |
| 稀土掘金 | `juejin` | 图文长文 (`article`) | `article` | 否 | 支持 |
| 搜狐号 | `sohu` | 图文长文 (`article`) | `article` | 是 | 支持 |
| 网易号 | `netease` | 图文长文 (`article`) | `article` | 否 | 支持 |
| 小红书 | `xiaohongshu` | 图集图文 (`image_text`)、短视频 (`video`) | `image_text` | 是 | 支持 |
| 抖音 | `douyin` | 图集图文 (`image_text`)、短视频 (`video`)、图文长文 (`article`) | `image_text` | 是 | 支持 |
| 微信视频号 | `weixin_channels` | 短视频 (`video`) | `video` | 否 | 支持 |

四大统一内容载体说明：

- **`article`（图文长文）**：支持 Markdown 撰写、正文内嵌图片混排、封面图上传与标签/摘要填充。
- **`image_text`（图集图文）**：支持 1～18 张有序图片上传 + 标题与配文（小红书图文、抖音图文、公众号图片消息）。
- **`answer`（问答回答）**：适配知乎回答，支持指定问题 URL 直答，或留空由执行器按关键词自动搜索高相关未答问题。
- **`video`（短视频）**：支持本地 MP4 / MOV 视频文件与标题简介发布（抖音、视频号、小红书视频）。

---

## 核心特性

- **多账号硬隔离**：每个账号独享 `persist:acct_<id>` Electron Session 分区，同平台可同时在线托管多个账号，不串号、不上传 Cookie。
- **发布后自动审核核实与公开链接回填**：提交后进入 `pending_review` / `needs_review` 的稿件（如掘金、头条号、搜狐号、百家号、抖音等），客户端可自动巡检创作者后台内容列表，识别平台驳回并回填真实公开链接。
- **微信公众号半自动发表闭环**：自动完成标题、作者、正文、图片库封面上传与裁剪确认，唤起扫码发表弹窗，并在扫码完成后自动侦测完结与回填文章链接。
- **人工兜底与安全重放边界**：支持「填充后人工发」半自动模式、显式风险确认重试与人工核对结果回填，避免重复发稿或假成功误判。
- **账号定时巡检**：支持每 5 / 10 / 30 / 60 分钟后台校验登录态，与发布任务互斥，避免抢占同一账号窗口。
- **Electron 45 稳定性加固**：统一使用安全导航封装（`safeLoadURL`）处理平台 `ERR_ABORTED` 重定向，防止窗口销毁或跳转触发原生崩溃；优化抖音、公众号等平台登录窗自动前置聚焦与状态识别。

---

## 赞助与致谢（木羽GEO 全链路生态）

本项目由 [**木羽GEO**](https://www.rumudeyi.com)（深圳市茹木得易科技有限公司）团队开发并开源。

木羽GEO 是面向国内与出海品牌的**双旗舰全链路自助 GEO（生成式引擎优化）平台**，合计覆盖全球 12 大主流 AI 搜索，支持网页工作台与 **WorkBuddy / 豆包工作 / 千问办公 / 标准 MCP** 协同：

- **木羽GEO 官网**：<https://www.rumudeyi.com>
- **木羽GEO SaaS 版（国内市场）**：<https://ai.rumudeyi.com> — 覆盖豆包、DeepSeek、通义千问、腾讯元宝、Kimi、文心一言 6 大国内 AI，无月费年费，按算力按量使用并提供体验额度，支持自己动手跑通「诊断 → 内容生产审校 → 多平台分发 → 同口径复测」全链路。
- **木羽GEO 外贸版（出海与英文独立站）**：<https://global.rumudeyi.com>（介绍页：<https://www.rumudeyi.com/overseas>）— 覆盖 ChatGPT、Google AI Mode、Perplexity、Gemini、Claude、Grok 6 大海外 AI，内置独立站 GEO 体检、Google（GSC/GA4）流量归因、多语种合规审校，已同步上架 WorkBuddy 外贸版应用，支持注册即享免费预览模式。

文桥原本是木羽GEO 的**本地自有账号发布端**：诊断出「AI 引用缺口，需要补一篇对比稿或实操指南」之后，由文桥把文章真正发到 12 个主流内容平台并回填公开链接。
现在它作为独立工具开源——你自己写文章、自己绑定账号、自己发布，不需要注册木羽GEO 也能免费用。

两者可以配合使用，也可以完全分开。若你需要「多引擎真实监测 → 内容与合规审校 → 全域发布 → 同口径复测」的完整自助闭环，可以看看木羽GEO。

---

## 架构

```text
┌──────────────────── Electron 主进程 ────────────────────┐
│  services/  article · account · dispatch · review-check │
│  platform/  specs(12 平台配置) · executor(通用执行器)    │
│             wechat / juejin / netease / csdn / zhihu    │
│             session-manager(多账号独立分区)              │
│  db/        SQLite (better-sqlite3 + drizzle)           │
│  server/    Fastify 本地 API  127.0.0.1:17890           │
└──────────────────────────┬──────────────────────────────┘
                           │ HTTP / IPC
         ┌─────────────────┴─────────────────┐
  渲染层 UI (React + TDesign)        MCP 桥 (mcp/server.mjs)
  走 preload IPC，不直连 HTTP         ← WorkBuddy / Claude 等 Agent
```

- **应用与服务标识**：`wenqiao-dispatch`；现有数据目录、数据库文件及 `MUYU_*` 调试变量保留兼容，避免升级后丢失账号登录态与历史文章。
- **本地存储**：`%APPDATA%\muyu-dispatch\muyu-dispatch.db`（Windows）或对应系统 `userData` 目录，包含 `articles` / `accounts` / `distributions` / `settings` / `published_contents` / `content_sync_states` 等本地表。
- **自动化方式**：真实浏览器 + DOM 注入与真实鼠标/剪贴板事件（非官方 API），抗风控能力强，代价是平台改版需校准 selector。

---

## 快速开始

要求 **Node.js ≥ 20**（推荐 Node 22/24）：

```bash
npm install       # 安装依赖
npm run build     # 编译主进程 + 渲染层
npm start         # 启动桌面客户端
```

- **Windows 一键启动**：双击 `start-client.bat`（自动清理可能影响 Electron 的 `ELECTRON_RUN_AS_NODE` 环境变量并构建启动）。
- **浏览器预览 UI**：运行 `start-preview.bat` 后打开 `http://127.0.0.1:5180`（预览模式无法弹出平台扫码登录窗，绑定账号与真机发布请使用桌面客户端）。
- **无 GUI 仅启动本地 API**：`npm run serve`。
- **打包桌面安装包**：`npm run pack:win`（Windows NSIS 安装包） / `npm run pack:mac`（macOS DMG）。

基本使用流程：
1. **账号管理** → 新增账号 → 弹出独立登录窗扫码 → 点「检测」确认 `online`。
2. **文章管理** → 新建内容（选择图文长文 / 图集图文 / 问答回答 / 短视频载体，按需配置封面、正文插图、多图图集或知乎问题链接/搜题词）。
3. **发布中心** → 选择文章与账号 → 立即分发或定时发布；提交后可自动核实审核状态与回填公开链接。

---

## 平台已发布内容列表

在 **账号管理 → 已发布内容** 可查看各账号的本地只读缓存，已覆盖 **12 个平台**（头条号、百家号、CSDN、知乎、微信公众号、博客园、稀土掘金、搜狐号、网易号、小红书、抖音、视频号）：

- 首次打开只读本地缓存；点击「刷新最新」抓取平台第一页，点击「加载更多」按游标继续分页。
- 保留平台原始状态、标题、内容类型、发布时间与经白名单校验的官方 HTTPS 原文链接；同步为纯只读操作，不会修改或删除平台内容，同步失败保留既有缓存与游标。
- 对应本地 API：`GET /api/accounts/:id/content?offset=N`、`POST /api/accounts/:id/content/sync`、`POST /api/content/open`。

---

## Agent Skill 接入（CLI 方式）

仓库自带 [`wenqiao-dispatch`](./wenqiao-dispatch/SKILL.md) Skill，宿主 Agent 可直接通过附带 CLI 调用本机 API，**无需配置 MCP**：

1. 启动文桥桌面客户端并保持运行。
2. 将整个 `wenqiao-dispatch` 目录（包含 `SKILL.md` 与 `scripts/`）导入支持本地命令执行的 Agent（如 WorkBuddy、Claude Code 等）。
3. 在同一台电脑上直接测试：
   - macOS / Linux：`sh "/Skill安装路径/scripts/wenqiao.sh" status`
   - Windows：`"C:\Skill安装路径\scripts\wenqiao.cmd" status`（PowerShell 前加 `&`）

CLI 自动读取客户端写入的本机端口文件并校验服务身份，不需要手填端口。`distributions create` 入队前会自动执行载体与规则预检，入队后客户端约每分钟自动扫描到期任务。

---

## MCP 接入

可在支持 MCP 的客户端（如 WorkBuddy、Claude Desktop、Cursor 等）配置本地 stdio 服务：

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

内置 21 个本地工具：

| 分类 | 工具 |
| --- | --- |
| 平台 / 账号 | `list_platforms` `list_accounts` `add_account` `check_account` `wait_for_login` `inspect_account` `eval_account` |
| 文章 | `list_articles` `get_article` `create_article` `update_article` `delete_article` |
| 分发 | `dispatch_article` `list_distributions` `run_distribution` `cancel_distribution` `retry_distribution` `fill_distribution` `run_due_distributions` `validate_distribution` `probe_distribution` |

客户端会将实际监听端口写入 `%APPDATA%\muyu-dispatch\muyu-port.json`，MCP 自动读取（读不到则从 `17890` 起顺延探测），端口冲突顺延也不会断连。

---

## 可选：对接你自己的网页工作台（Hub 通道）

文桥的 `/api/hub/*` 是**可选能力**；未配置 `HUB_ISSUER` 时不会挂载任何网页通道路由，完全零暴露。

若需从自有网页工作台驱动本机客户端，启动前设置环境变量：

```bash
export HUB_ISSUER=https://your-workbench.example.com
export HUB_ALLOWED_ORIGINS=https://your-workbench.example.com,http://localhost:3000
```

- 本机始终作为服务端仅监听 `127.0.0.1`，通过 `Origin` 白名单 + JWKS 离线校验短效 JWT，不保存长期凭据。
- 端点：`GET /api/hub/health`（端口发现）、`POST /api/hub/command`（指令入口）、`GET /api/hub/events`（SSE 状态推送）。

---

## 本地测试与验证

所有冒烟脚本默认将 `MUYU_DATA_DIR` 隔离到临时目录，**不会污染本机生产数据库**：

```bash
npm run typecheck           # 主进程 TypeScript 校验
npm run typecheck:renderer  # 渲染层 TypeScript 校验
npm run smoke:carriers      # 12 平台 × 4 载体矩阵、SQLite 新字段、图文混排、知乎搜题
npm run smoke:juejin        # 稀土掘金编辑器与发布回归
npm run smoke:netease       # 网易号编辑器与发布回归
npm run smoke:review        # 发布后自动审核状态核实与链接回填
npm run smoke:settings      # 设置页本地状态与零凭据落盘校验
npm run smoke:content       # 12 平台已发布内容同步与缓存回归
npm run smoke:hub           # 可选 Hub 通道契约测试
```

---

## 常见问题与排障

### 1. 封面上传与公众号发表
- `requireCover: true` 的平台（百家号、头条号、公众号、搜狐号、小红书、抖音）会在打开浏览器前先做本地图片预检（格式、大小、存在性）。
- **百家号、微信公众号**均已完成真机 DOM 封面上传校准；若平台偶发改版导致自动上传失败，可使用「填充后人工发」将正文与标题填好后手动选图收尾。

### 2. 人机验证（滑块 / 拼图 / 扫码风控）
- 执行器会显式识别平台风控遮罩（如百度安全验证）并立刻暂停提示人工介入，**不会**尝试绕过验证码。在弹出的账号窗口中完成验证后点「重试」即可。

### 3. 日志排查
- 日志默认落盘在 `%APPDATA%\muyu-dispatch\logs\YYYY-MM-DD.log`（超 4MB 自动切分），可在客户端 **设置 → 打开日志目录** 一键查看。

### 4. 如何新增平台
1. 在 `src/main/platform/types.ts` 增加 `PlatformKey`，在 `src/main/platform/specs.ts` 注册 `PlatformSpec`（登录页、编辑器地址、载体支持列表、字数与封面规则、DOM 选择器与内容列表页）；如有独立编辑器交互，可在 `src/main/platform/` 下新增专用适配器（参考 `juejin-editor.ts` / `netease-editor.ts` / `wechat-editor.ts`）。
2. 如需支持已发布内容列表，在 `src/shared/published-content-policy.ts` 及对应 `published-content-*.ts` 中补充白名单与解析器。
3. 在 `src/renderer/public/platform-icons/` 放入平台图标并在 `PlatformMark.tsx` 注册。

---

## 参与贡献与开源协议

欢迎提交 Issue 或 PR（尤其是各平台改版后的选择器校准与新平台适配），请参见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

本项目基于 [MIT License](./LICENSE) 开源。
