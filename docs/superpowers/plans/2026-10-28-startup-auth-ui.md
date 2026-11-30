# 启动登录/注册界面 Implementation Plan

> **For agentic workers:** Use inline execution with checkpoints. Each step produces a testable increment.

**Goal:** 在本地桌面应用和浏览器预览中加入文桥风格的启动登录/注册演示页，并能进入或返回现有工作台。

**Architecture:** 新增 renderer 页面组件 `AuthScreen`，仅管理演示表单状态；`App` 持有是否进入工作台的会话状态。认证表单只做前端格式和一致性校验，不产生身份、token、用户数据或网络请求；原有平台账号服务、数据库和 IPC 保持不变。

**Tech Stack:** React 19、TypeScript、Vite、现有 CSS 和 Icon 组件；现有 npm typecheck/build/smoke 脚本，桌面 GUI 使用 bsk 验证。

---

## 文件结构

- Create `src/renderer/src/pages/AuthScreen.tsx`：登录/注册切换、输入、校验、演示进入回调。
- Modify `src/renderer/src/App.tsx`：认证门状态与工作台退出演示入口。
- Modify `src/renderer/src/index.css`：双栏认证页、表单状态、窄屏适配。
- Create `scripts/smoke-auth-ui.cjs`：检查源码中认证边界与关键 UI 接线，避免误接 API。

## Task 1：实现登录/注册演示组件

**Files:**
- Create `src/renderer/src/pages/AuthScreen.tsx`
- Create `scripts/smoke-auth-ui.cjs`
- Modify `package.json` 增加 `smoke:auth` 命令

- [ ] 实现 `AuthScreen({ onAuthenticated }: { onAuthenticated: () => void })`，本地 state 包括 mode=`login|register`、email、password、confirmPassword、agreement、passwordVisible、error、busy。
- [ ] 登录和注册复用邮箱/密码字段；注册额外要求确认密码和勾选用户协议。登录和注册都检查邮箱格式、必填字段、密码至少 8 字符；注册确认密码必须一致。
- [ ] 密码眼睛按钮切换 `type=password|text`，模式按钮切换表单并清理错误；提交有效时只显示短暂“演示模式已进入工作台”状态再回调，不调用 `call()`、fetch、IPC，也不保存凭据。
- [ ] “忘记密码”按钮给出演示模式暂不提供找回服务的说明；协议说明只告知此页不创建真实账户。
- [ ] `scripts/smoke-auth-ui.cjs` 使用 Node `assert` 和源码读取检查组件导出、邮箱/密码/确认密码校验、注册协议条件、成功回调，并断言组件没有 `fetch(` 或 `call(` 网络/API 调用。
- [ ] 增加 npm script `smoke:auth: node scripts/smoke-auth-ui.cjs`。

## Task 2：接入启动门与退出演示

**Files:**
- Modify `src/renderer/src/App.tsx`
- Modify `src/renderer/src/pages/AuthScreen.tsx`

- [ ] `App` 新增 `authenticated` 初始 `false`；未进入时渲染 `<AuthScreen onAuthenticated={() => setAuthenticated(true)} />`，toast context 仍可用于错误/说明。
- [ ] 进入工作台后在 footer 增加“退出演示”；点击将 `authenticated` 设为 false，使应用回到认证页。
- [ ] 所有现有文章、账号和发布组件只在已进入工作台时渲染；没有认证状态时绝不挂载业务页面。
- [ ] 保持退出演示只改 React state，不调用账号退出、不删数据库、不清 Cookie。

## Task 3：样式和响应式

**Files:**
- Modify `src/renderer/src/index.css`

- [ ] 添加认证外层全屏布局，桌面端左品牌介绍与右表单卡片双栏；移动断点下隐藏长说明并将表单卡片收为单栏。
- [ ] 为模式切换、输入框、checkbox、密码显隐、提交按钮和错误提示添加明确 hover/focus/disabled/error 状态，复用现有颜色、边框和按钮 token。
- [ ] `label` 与输入项关联，图标按钮提供 aria-label，错误提示用 `role=alert`，状态反馈可被读屏识别。

## Task 4：验证与桌面重载

**Files:**
- No additional files

- [ ] 运行 `npm run smoke:auth`，预期全部断言通过。
- [ ] 运行 `npm run typecheck`、`npm run build`、`npm run smoke` 与 `node scripts/smoke-account-tags.cjs`，预期退出码 0。
- [ ] 启动/刷新当前桌面客户端并验证默认认证页；在 bsk 预览中验证登录与注册切换、邮箱/密码错误、密码显示切换、确认密码/协议、有效进入工作台、退出演示回认证页。
- [ ] 验证账号页仍可加载且数据库没有新增 users/auth 表或 auth HTTP/IPC 请求；最后运行 `git diff --check`。
