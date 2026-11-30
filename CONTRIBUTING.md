# 贡献指南

## 开发环境

- Node.js 20+
- macOS / Windows / Linux 均可开发；发布功能需要图形界面（Electron）

```bash
npm install
npm run build        # 编译主进程 + 渲染层
npm start            # 启动桌面客户端
npm run typecheck        # 主进程类型检查
npm run typecheck:renderer   # 渲染层类型检查
```

## 改动前请先读

- `README.md` 的「已知坑」「为什么只存了草稿」「已知边界」三节记录了大量真机踩坑结论，
  很多看似冗余的等待和重试都是为了避免重复发布或误判成功。
- 发布相关代码的所有「不确定就报待核对」的分支**都是刻意的**。不要把它改成「失败就重试」——
  重复发一篇比少发一篇难解释得多。

## 提交前

请在本地确认这两条通过（CI 也会跑）：

```bash
npm run typecheck && npm run typecheck:renderer
npm run smoke:dispatch
```

`smoke:dispatch` 覆盖发布生命周期、迁移、界面契约、MCP 与平台适配的回归。
它使用系统临时目录作为数据目录，不会碰你本机的真实数据。

## 新增平台

见 `README.md` 的「新增平台」一节。核心步骤是在 `src/main/platform/specs.ts` 里加配置，
再补对应的选择器和冒烟脚本。务必在真机上验证一次完整发布。

## Pull Request

- 一个 PR 一件事，附带说明「为什么」而不只是「改了什么」
- 涉及发布行为的改动，请在描述里写清在哪个平台、什么条件下验证过
- 不要在 PR 里提交 `dist/`、`release/`、数据库文件或任何凭据
