# 文桥桌面端 A「精致工作台」实施计划

> 执行方式：subagent-driven-development；用户已在 2026-11-02 确认设计并授权开始开发，不再追加审批环节。

**目标：**将所有桌面工作页统一到已选 A 方案，不改变业务请求、品牌归属和发布/检测安全行为。
**技术：**现有 React 19 + TypeScript + Vite + Electron；无新依赖，无外部字体/CDN。设计依据为 `docs/superpowers/specs/2026-11-02-desktop-visual-redesign-design.md`。
**工作区：**继续当前 `feat/geo-local-closed-loop`，因为既有 GEO 与发布基础为未提交实现，创建干净 worktree 会丢失实现上下文。保留所有既有与并发变更，不提交、reset 或 stash。

## 验证策略

- 纯视觉布局采用截图、真实浏览器计算样式和几何断言；不伪称 CSS 是业务 TDD。所有新增可测业务行为必须先 RED，原则上本轮不新增业务行为。
- 基线已验证：`npm run build` + 六组品牌/配置/问题/资源/发布 React 回归，共 98/98 通过；Vite 原有 CommonJS 配置警告无失败。
- 前端改动冻结后一次完整 build，再运行隔离 Electron，避免多个构建覆盖相同产物。
- 临时 SQLite、真实编译 renderer、受控 IPC / shell / 发布 stub；无真实账号登录、付费采样、发文或客户端重启。原有证据查看器/导出/引用安全验收保留。

## Task 1：统一基础样式与工作台外壳

文件：`src/renderer/src/index.css`、`src/renderer/src/brands.css`、`src/renderer/src/App.tsx`、`src/renderer/src/components/BrandSwitcher.tsx`。

- [x] 以 A tokens 重整基础样式而非无界追加覆盖：背景 #f7f8fa、白面板、侧栏 #f0f2f5、文字 #20252d、靛蓝 #4655c6；深灰主按钮。
- [x] 208px 侧栏、清晰导航分组、紧凑品牌切换、柔和当前项、统一面包屑/页头/页脚；保持全部导航和 key/挂载行为。
- [x] Avenir Next/PingFang、正文 13–14px、说明至少 12px、10px 面板/6–8px 控件；可见焦点与 reduced-motion。
- [x] 1280/1440 完整，1024 收紧，<=768 紧凑导航，品牌切换和创建仍可用；表格内部滚动。
- [x] 登录、表格、按钮、输入、弹窗等旧通用样式统一；原有行为测试通过。

## Task 2：品牌诊断与设置页面结构

文件：`src/renderer/src/pages/Brands.tsx`、`src/renderer/src/components/BrandPlatformSettings.tsx`、`src/renderer/src/pages/BrandQuestions.tsx`、`src/renderer/src/pages/Settings.tsx`、新增 `src/renderer/src/brand-pages.css`。

- [x] 总览重排为摘要、近期诊断/检测与资源入口；仅已有真实数据，不硬编码演示 6/4/24、不新增请求。
- [x] 列表与独立回答详情统一页头、清晰元信息、长文阅读与来源区；保持所有数据、分页和归属保护。
- [x] 平台设置改为结构化行/小屏堆叠；保留 provider/model/repeats/enable/readiness 的真实字段与标签、CAS/草稿/保存中状态。
- [x] 问题库精简行级编辑层级、保留版本/子集/只读计划；远程连接独立分组。
- [x] 全部相关 React 与竞争分析回归通过。

## Task 3：内容、账号与发布视觉统一

文件：`src/renderer/src/pages/Articles.tsx`、`src/renderer/src/pages/Accounts.tsx`、`src/renderer/src/pages/BrandDispatch.tsx`、`src/renderer/src/components/ResourceLinks.tsx`、新增 `src/renderer/src/resource-pages.css`。

- [x] 页头、筛选、表格、空态、编辑器与关联/账号弹窗统一 A 风格；保留编辑面积和原有资源恢复行为。
- [x] 发布任务视觉层级、风险提示和操作分组清晰；填入/重新打开/人工确认/重试/停止全部保留。
- [x] 不更改 attemptId、duplicateRiskAcknowledged、独立停止锁、pendingCreated、归属和未保存/在途保护。
- [x] 资源、品牌发布和旧发布回归通过；不改 unrouted LegacyDispatch 或后端。

## Task 4：两阶段审查

- [x] 独立规格审查：与已批准 A 方案比对，覆盖所有页面、无演示数据与范围外改动。
- [x] 规格通过后独立质量审查：CSS 层级、可维护性、无行为变化、可访问性/窄屏；修复后复查。

## Task 5：构建与隔离视觉/功能验收

文件：`scripts/smoke-geo-desktop-electron.cjs`（保留现有断言，必要时仅调整展示选择器）、新增 `scripts/smoke-desktop-visual.cjs`、`output/desktop-visual/`。

- [x] 完整 build、前端核心与发布手工/停止/风险/导航回归通过。
- [x] 现有真实 Electron 夹具全部通过，包括品牌隔离、引用、不可变报告查看与六文件导出、foreign IPC 拒绝、0 外部请求。
- [x] 1440/1280/1024/窄屏，长品牌/长错误/长回答/弹窗检查页面无横向溢出，表格可独立滚动；检查计算字号/对比度/焦点。
- [x] 输出总览、设置、回答、内容/账号/发布、问题库截图并实际审图；有问题先修复再复验。

## Task 6：交付记录

- [x] 更新设计状态与实施清单，记录真实构建/测试/截图和局限。
- [x] 交付可直接查看的真实 renderer 截图，不以静态草案冒充实现。
- [x] 明确已构建产物与用户当前正在运行客户端的区别；不自动重启、不更新 Skill/离线历史报告。

## 执行回执（2026-11-03）

- 13 个前端文件实施 A 风格；`App.tsx` 仅检查、未为本轮改版编辑；原有 Electron 功能脚本也未改动。
- 最终 build 通过；九组重点回归 145/145；原有 Electron 功能/引用/导出/隔离验收通过。
- 新视觉脚本真实执行五档视口，89 项页面/状态检查，92 张精确尺寸截图；含 26 次表格滚动证明、长答案末尾/引用可达性、长错误、焦点及 reduced-motion。
- 独立规格审查通过；独立质量审查的表格按钮 hover 低对比度已修复并复查关闭；验收脚本审查发现的断言/隔离/范围声明问题已补齐并复查。
- 20 个受保护文件哈希不变，`git diff --check` 通过。截图为离线夹具，不代表客户结果；未做全量可访问性或真实发布认证，两个旧静态脚本仍有历史匹配失败，不宣称全仓测试通过。
- 详细结果、指纹、实际截图及旧进程说明见 [视觉改版验收](<../../geo/09-desktop-visual-redesign-acceptance.md>)。
