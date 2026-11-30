---
name: wenqiao-dispatch
description: Use when an Agent needs 文桥/wenqiao-dispatch for local article drafts, platform accounts, publishing, scheduled distribution, status checks, or recovery across Chinese content platforms, with or without an MCP connector.
---

# 文桥文章分发

文桥管理本机文章、平台账号和发布任务。默认用本 Skill 自带 CLI，通过本机 HTTP API 操作文桥；无需配置 MCP。MCP 仍可选用。每次读取真实返回值再决定下一步，不猜 ID 或公开链接。

## 启动与调用

先启动**更新后的文桥桌面客户端**并保持运行。Skill 本身不安装或启动客户端。Agent 必须能在客户端所在电脑执行本地命令并读取 Skill 附带文件；只有云端工具、无法访问本机的宿主不能直接使用。

定位**本 Skill 实际安装目录**，保留完整 `scripts/`。不要假设当前工作目录或写死开发者路径。macOS/Linux 用 `sh "<Skill绝对目录>/scripts/wenqiao.sh" status`；Windows 用 `"<Skill绝对目录>\scripts\wenqiao.cmd" status`（PowerShell 前加 `&`）。下文 `WQ` 表示该启动命令，执行时展开为实际路径，不能直接把 WQ 当可执行文件。

启动器优先使用客户端生成的 Electron 运行时入口，用户通常不用另装 Node；开发环境可回退到 Node ≥18。`RUNTIME_UNAVAILABLE` 时先启动/更新客户端；`CLIENT_UNAVAILABLE` 时确认客户端已更新并运行。不要转而要求用户配置 MCP、自动启动另一份服务或反复重试写操作。`WQ help` 给出全部命令。

CLI 从用户数据目录的 `muyu-port.json` 找端口，并核验服务身份；默认 17890 起探测 20 个本地端口。调试可设置 `MUYU_DATA_DIR` 或 `MUYU_API=http://127.0.0.1:<端口>`；不要为正常用户猜目录或改配置。标准输出为 `{"ok":true,"data":...}`；错误在标准错误输出，退出码非零。退出码 0 仅表示命令完成。

## 标准流程

1. **明确目标**：区分仅保存草稿、填充后人工发、立即发布、定时发布。列出文章/账号，多个候选有歧义才询问；“最近那篇”“已选账号”不等于已知 ID。用户已明确授权发布时无需重复确认。
2. **账号**：`WQ accounts list` → `WQ accounts check <账号ID>`。未绑定才 `accounts add --platform <平台key> --note "备注"`；未登录才 `accounts wait-login <ID>`，用户在官方窗口扫码后重新检测。不重复建账号、不跳过登录。
3. **文章**：`articles list` → `articles get <ID>` 核对正文/封面/标签；用户提供新正文时才创建。正文优先保存 UTF-8 Markdown 文件，再 `articles create --title "标题" --content-file "绝对路径"`，避免 shell 解释正文。封面用本机可读图片绝对路径；平台规则查 `platforms`。建草稿不代表已发布。
4. **去重和预检**：`distributions list --article <ID>`，已有 pending/running/success 先核对，禁止重复创建。CLI `distributions create` **在入队前**自动按服务端规则预检并检测账号，失败则不入队。缺封面、标签等必须先补。不要为了校验而先创建任务。
5. **入队就是发布授权**：`distributions create --article <ID> --accounts <ID,ID>` 会创建 pending 任务；桌面客户端约每分钟自动执行到期任务，可能很快开始发布。只有目标和发布授权明确时才能创建。`retry` 也会重新入队。仅保存草稿时只用 `articles create/update`。
6. **执行与定时**：立即发布入队后先查状态；仅仍为 pending 且应立即发布时才 `distributions run <任务ID>`。未来定时传 `--scheduled-at <未来毫秒时间戳>`：将相对时间解析为明确日期、时区和带偏移的时间，展示给用户；时区有歧义才询问。不要提前 run。客户端必须在到期时运行，关机/退出/休眠无法保证准时；此时只报告“已安排”，不能承诺必定按时发布。
7. **核对**：`distributions list --article <ID>` 逐条检查任务。pending/running/本地草稿都不是公开发布。success 且有真实公开链接才能报告“已发布”；success 无链接要说明未获得公开链接，需核实。某个账号成功不代表整批成功。

## 命令速查

| 目的 | WQ 后面的参数 |
| --- | --- |
| 连通性/平台规则 | `status` / `platforms` |
| 账号/现场 | `accounts list` / `accounts check ID` / `accounts inspect ID` |
| 文章 | `articles list` / `articles get ID` / `articles update ID --cover "绝对路径" --tags "标签1,标签2"` |
| 任务/校验 | `distributions list --article ID` / `distributions validate ID` |
| 恢复/取消 | `distributions retry ID` / `distributions cancel ID` |
| 人工接管 | `distributions fill ID`，会打开窗口并填写，不点击发布；须用户已明确要求人工接管 |

例：用户已授权立即发布，并已核实文章 ID=12、账号 ID=3 后：

```sh
sh "/实际安装目录/wenqiao-dispatch/scripts/wenqiao.sh" distributions create --article 12 --accounts 3
# 用返回任务 ID 查状态；示例数字不可照抄。不能把入队响应当发布成功。
sh "/实际安装目录/wenqiao-dispatch/scripts/wenqiao.sh" distributions list --article 12
```

## 故障与边界

- `REQUEST_UNCERTAIN`/超时：写操作可能已执行，先查文章/任务和平台现场，不直接重放 create/run/retry。
- `VALIDATION_FAILED`、`LOGIN_REQUIRED`、`DUPLICATE_TASK`、`NOT_DUE` 都是停止条件，修复原因后再继续。warnings 向用户说明；problems 非空不得发布。
- 失败先查错误与状态；确认未实际发布、原因已修复，才有限重试 failed/canceled。验证码、扫码、滑块、权限、审核、选择器失效交给用户在官方窗口处理；不得绕过验证或无限快速重试。
- 人工接管前查任务，避免与 running 任务同时操作。不要通过重建任务绕过失败；不要随意取消其他用户任务。
- 可选 MCP：已连接时按实际暴露 schema 调用 list/get/check 等工具。`dispatch_article` 同样会入队并可能自动执行，不能先建再校验来替代入队前检查；需要带自动预检的创建时用 CLI。`run_due_distributions` 会执行全部到期任务，单篇请求不得调用。`probe_distribution` 会打开编辑器并点击首个发布按钮，只供明确授权的调试，不能当公开发布。

每次报告文章标题/ID、账号、任务 ID、逐条状态、阻断原因及下一步人工动作。绝不编造 URL，不把队列、填充完成或命令成功冒充公开发布。
