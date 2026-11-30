# 文桥 CLI Skill 接入 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让支持执行本地 Skill 脚本的 Agent 无需配置 MCP，即可通过 `wenqiao-dispatch` CLI 安全调用正在运行的文桥本地 API，同时保留 MCP 入口。

**Architecture:** 新增一个零依赖 Node ESM CLI，复用文桥现有 HTTP API，不复制数据库或发布业务。CLI 读取 `MUYU_API`、端口文件或默认端口，执行请求并统一输出 JSON/结构化错误；Skill 的 `scripts/wenqiao.mjs` 作为平台无关入口，`wenqiao.sh` 与 `wenqiao.cmd` 只负责转发到 Node，便于 WorkBuddy 执行。CLI 默认只读操作，写入/执行操作使用明确子命令，脚本不负责绕过登录、验证码或客户端。

**Tech Stack:** Node.js 18+ built-in `fetch`, ESM `.mjs`, Fastify HTTP API, Node child-process smoke tests, Markdown Skill。

---

### Task 1: CLI 合约与失败测试

**Files:**
- Create: `wenqiao-dispatch/scripts/wenqiao.mjs`
- Create: `wenqiao-dispatch/scripts/wenqiao.sh`
- Create: `wenqiao-dispatch/scripts/wenqiao.cmd`
- Create: `scripts/smoke-cli.cjs`

- [ ] **Step 1: Write the failing smoke test**

测试启动隔离 API，调用未来 CLI 的 `platforms`、`articles create/list`、`accounts list`，并验证 API 未启动时返回非零退出码和可读 JSON 错误；测试不会调用真实账号或发布。

- [ ] **Step 2: Run the smoke test to verify it fails**

Run: `node scripts/smoke-cli.cjs`
Expected: FAIL，因为 `wenqiao-dispatch/scripts/wenqiao.mjs` 尚不存在。

- [ ] **Step 3: Define the CLI command contract**

```text
wenqiao.mjs platforms
wenqiao.mjs accounts list
wenqiao.mjs accounts check <id>
wenqiao.mjs accounts wait-login <id> [timeoutMs]
wenqiao.mjs articles list [status]
wenqiao.mjs articles get <id>
wenqiao.mjs articles create --title <title> [--content <markdown>] [--summary <text>] [--tags <csv>] [--cover <absolute-path>]
wenqiao.mjs distributions list [--article <id>] [--status <status>]
wenqiao.mjs distributions create --article <id> --accounts <id,id,...> [--scheduled-at <ms>]
wenqiao.mjs distributions validate <id>
wenqiao.mjs distributions run <id>
wenqiao.mjs distributions retry <id>
wenqiao.mjs distributions fill <id>
wenqiao.mjs status
```

所有成功输出为 JSON；错误输出到 stderr 为 `{"ok":false,"error":"...","code":"..."}`，进程退出码非零。`run`、`retry`、`fill` 不绕过 API 的登录及风控边界。

- [ ] **Step 4: Run the test again after implementation**

Run: `node scripts/smoke-cli.cjs`
Expected: PASS。

---

### Task 2: Skill 脚本与入口发现

**Files:**
- Modify: `wenqiao-dispatch/SKILL.md`
- Modify: `README.md`
- Modify: `package.json`

- [ ] **Step 1: Add script usage and safety rules**

文档说明优先执行 `<skill>/scripts/wenqiao.sh` 或 `wenqiao.cmd`；macOS/Linux 可直接执行 `.sh`，Windows 用 `.cmd`；CLI 自动读取 `MUYU_API`、`muyu-port.json`、默认端口；文桥未启动时停止并让用户启动桌面端；发布前必须先查账号、文章、重复任务并 validate，成功只以真实 URL 为准。

- [ ] **Step 2: Preserve MCP compatibility**

README 同时保留 MCP 配置，并明确 CLI Skill 只适用于允许本地命令执行的 Agent；纯云端 Agent 继续使用 MCP。

- [ ] **Step 3: Verify static and integration checks**

Run: `npm run typecheck && node scripts/smoke-cli.cjs && npm run smoke`
Expected: typecheck 和全部 CLI/既有冒烟通过；任何失败都定位后修复。

---

### Task 3: Final review

**Files:**
- Review: `wenqiao-dispatch/scripts/wenqiao.mjs`
- Review: `wenqiao-dispatch/SKILL.md`
- Review: `README.md`

- [ ] **Step 1: Check script portability**

验证 `node --check wenqiao-dispatch/scripts/wenqiao.mjs`、shell 语法检查，并确认 Windows `.cmd` 不使用 Unix-only 命令。

- [ ] **Step 2: Check working tree safety**

运行 `git diff --check`，确认不改动用户未提交的业务文件，也不接触生产数据库。

- [ ] **Step 3: Document self-start commands**

交付中给出 macOS/Linux、Windows、仅 API 联调三种启动命令，并强调真实发布必须启动桌面客户端。
