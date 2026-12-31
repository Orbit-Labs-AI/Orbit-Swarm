# 参与开发

[English](CONTRIBUTING.md) | 简体中文 | [Orbit Swarm](README.zh-CN.md)

本页定义 Orbit Swarm 的开发规范、协作流程、防投毒约束与本地校验命令。决策权限见 [GOVERNANCE.zh-CN.md](GOVERNANCE.zh-CN.md)，社区行为准则见 [CODE_OF_CONDUCT.zh-CN.md](CODE_OF_CONDUCT.zh-CN.md)，安全漏洞私密报告流程见 [SECURITY.zh-CN.md](SECURITY.zh-CN.md)。

## 从源码运行

Orbit Swarm 需要 Node 26 及以上版本与 Git，无需安装依赖或执行构建步骤。

```sh
git clone https://github.com/Orbit-Labs-AI/Orbit-Swarm.git
cd Orbit-Swarm
export PATH="$PWD/bin:$PATH"
export SWARM_ROOT="$(mktemp -d)"
export SWARM_PORT=4790
swarm demo
```

设置 `SWARM_ROOT` 与 `SWARM_PORT` 可让试验环境与日常看板隔离。调试网页界面时可运行 `node test/trial.mjs lively`；`web/` 目录下的改动刷新浏览器即可生效。

## 目录结构

| 目录 | 职责 |
| --- | --- |
| `core/` | 共享内核：SQLite WAL 存储、调度事务、事件账本、权限、guard、规则引擎、后台作业、时钟、备份恢复与 TLS 多机同步 |
| `modules/` | 注册于 `core/modules.mjs` 的 36 个声明式功能模块（任务、消息、检查、代码库、会话、调度、上下文、成员、统计、遥测、故障与守护等） |
| `harness/` | Agent 适配器（专用：`claude`、`codex`、`pi`；通用 ACP：`acp.mjs` 与 `acp.json`） |
| `host/` | 进程监管、PTY 辅助程序、隔离包装脚本（`agent.sh`）与钥匙串/凭据存储 |
| `surface/` | 入口与离线工具：CLI 语法、HTTP/SSE 服务、MCP 服务、客户端 SDK、安装与更新、帮助与诊断 |
| `types/` | 内置 JSON Schema 定义（消息、任务、角色、检查、通知、上下文、环境、资源与标签） |
| `web/` | 零构建网页界面（桌面与手机端）及双语文案表 |
| `guide/` | 角色指南与[编写模块](guide/module.md) |
| `skills/` | 内置 Agent Skill 定义 |
| `test/` | 确定性单元与集成测试（`test/*.test.mjs`）及长流程测试集（`test/slow/*.test.mjs`） |
| `tools/` | 文档生成校验（`tools/docs.mjs`）、功能注册表校验（`tools/features.mjs`）、guard 提交门禁（`tools/check-guard-commit.mjs`）、图表渲染（`tools/pictures/`）及发布打包与签名工具 |

依赖严格单向向下：`surface/` 调用 `modules/`，`modules/` 调用 `core/`。模块一次声明数据表、写操作、读操作与事件，帮助文本、HTTP 路由与权限校验均据此自动生成。架构详情见[编写模块](guide/module.md)与 [Wiki 第 1 章](docs/wiki/01-structure.zh-CN.md)。

## 开发规范

### 单进程 SQLite WAL 内核不变量

调度服务在 `core/store.mjs` 管理的单个 SQLite 数据库（`board.db`）中持有全部持久状态。任何涉及存储、事务或并发的改动都必须保持以下不变量：

- **独占单写者：** 非只读连接通过 `hub.lock` 的 `BEGIN EXCLUSIVE` 获取独占锁，并将进程号写入 `hub.pid`。Agent 进程绝不直接打开 `board.db`，而是经由会话 Unix 套接字（`.door/socket`）、标准管道或运行记录与调度服务通信。
- **持久性与安全参数：** `core/store.mjs` 启用防御模式（`enableDefensive(true)`），并设置 `journal_mode=WAL`、`secure_delete=ON`、`synchronous=NORMAL`（检查点时为 `FULL`）、`fullfsync=ON`、`checkpoint_fullfsync=ON`、`journal_size_limit=8 MiB`、`trusted_schema=OFF` 与 `mmap_size=0`。不得放宽这些参数或绕过事务。
- **原子提交：** 每个写命令的状态变更、领域事件、投递回执与 `--once` 幂等响应均在同一个 SQLite 事务内提交。
- **架构版本下限保护：** `PRAGMA user_version` 阻止旧版本程序写入新版本数据库。破坏性架构变更必须附带明确的迁移方案与评审。

### 零运行时 npm 依赖

`package.json` 不包含任何 `dependencies` 或 `devDependencies`。Orbit Swarm 仅依赖 Node 26 内置模块（如 `node:sqlite`、`node:crypto`、`node:http` 与 `node:test`）。不得新增 npm 包、锁文件、转译器或构建步骤。

### 规范优先与生成契约

模块声明是 CLI 命令、HTTP 端点、错误码与模块拓扑的唯一事实来源：

| 产物 | 用途 | 生成 / 校验方式 |
| --- | --- | --- |
| [docs/commands.md](docs/commands.md) | 全部 CLI 命令、参数与示例 | `node tools/docs.mjs --installed` / `--check` |
| [docs/http.md](docs/http.md) | 协议 `1.1` HTTP/SSE 路由清单 | `node tools/docs.mjs --installed` / `--check` |
| [docs/errors.md](docs/errors.md) | 稳定错误码及对应的 HTTP 状态码与退出码 | `node tools/docs.mjs --installed` / `--check` |
| [docs/modules.md](docs/modules.md) | 已注册模块表、事件与跨模块引用关系 | `node tools/docs.mjs --installed` / `--check` |
| [docs/reference/features.json](docs/reference/features.json) | 驱动 [features.zh-CN.md](docs/reference/features.zh-CN.md) 的单源双语功能注册表 | `node tools/features.mjs` / `--check` |

不要手工编辑自动生成的参考文档。应修改模块声明或 `docs/reference/features.json`，重新生成并将源码与生成结果一并提交。破坏性变更、协议升级或新增模块须先使用 `.github/ISSUE_TEMPLATE/feature.yml` 提交 RFC Issue 再开始实现。

### 中英文双语对齐

- 所有面向用户的文案须保持英文与简体中文同步，术语遵循[术语表](docs/glossary.md)。
- 成对文档（`*.md` 与 `*.zh-CN.md`）必须保持相同的标题层级、一致的 `swarm` 命令序列、有效的相对链接与标题锚点，以及双语对应的图表与截图。
- 改动文档截图对应的页面后，按[图片的统一规范](docs/assets/STYLE.zh-CN.md)重新生成配图。

### 确定性离线测试

所有测试必须完全离线运行，不得联网或调用真实模型：

- **状态隔离：** 测试文件引入 `./home.mjs`，将 `HOME`、`SWARM_HOME`、`SWARM_ROOT` 及相关会话环境变量重定向至退出即删的临时目录。
- **随机空闲端口：** 一律使用 `SWARM_PORT=0` 或通过 `net.createServer().listen(0, "127.0.0.1")` 获取空闲回环端口，严禁硬编码端口。
- **彻底清理：** 即使测试失败也要按进程号结束全部子进程并清理临时目录，不得遗留后台进程。
- **受控时钟与分层：** 使用受控时钟而非真实休眠；单条耗时超过 2 秒的测试放入 `test/slow/` 并附一行原因说明。
- **回归保护：** 每个缺陷修复都必须附带不修即失败的回归测试。

## 协作与合并请求流程

1. **Fork 与分支：** Fork `Orbit-Labs-AI/Orbit-Swarm`，同步 `main` 并从 `main` 切出聚焦单一主题的特性分支，禁止直接向 `main` 提交。
2. **简洁提交：** 使用简短的英文祈使句约定式提交，如 `fix(core): preserve WAL checkpoint limit` 或 `docs(security): document offline signature checks`。提交信息与作者元数据中不得包含个人姓名、本机路径、邮箱或凭据。
3. **向 `main` 发起合并请求：** 按 `.github/PULL_REQUEST_TEMPLATE.md` 填写内容，关联对应 Issue 或 RFC，用一句话说明对用户的影响，并附上验证命令结果。
4. **通过 CI 与评审：** 等待必选检查全部通过并处理所有评审讨论。涉及受保护路径的改动必须通过 `@Orbit-Labs-AI/maintainers`（定义于 `.github/CODEOWNERS`）的代码所有者评审。
5. **线性合入：** 维护者优先采用 squash 合并保持 `main` 历史线性清晰，合并后的特性分支会自动删除。

### 分支保护、标签保护与发布节奏

`Orbit-Labs-AI/Orbit-Swarm` 在 GitHub 上启用了以下三条生效中的规则集：

| 规则集 | 作用域 | 强制规则 |
| --- | --- | --- |
| `Guard: main forward-only, no extra branches` | 全部分支 | 禁止在上游代码库新建分支、删除分支与非快进推送 |
| `Guard: no accidental tags` | 全部标签 | 未经仓库管理员绕过时禁止创建、修改与删除标签 |
| `Main: PR review, code owners & CI gate` | `main` | 要求经合并请求合入、至少 1 人批准、代码所有者评审、有新推送时撤销旧批准、解决全部评审讨论、未归属改动需额外批准，且必选检查须基于最新提交 |

当前 `main` 上的必选状态检查为 `test (ubuntu-latest, 0..3)`、`test (macos-15, 0..3)`、`Signed install on linux-x64` 与 `Signed install on darwin-arm64`。CI 工作流（`.github/workflows/test.yml`）同时会在每个合并请求上执行双系统四分片 `slow` 测试集以及其余两个目标平台（`linux-arm64` 与 `darwin-x64`）的签名安装验证。

发布遵循预发布到稳定版的节奏：`v0.1.0-rc.1`、`v0.1.1-rc.1` 等候选版本先验证四平台可复现构建，再打稳定版标签（首个公开发布的稳定版为 `v0.1.0`，`docs/reference/features.json` 中追踪的下一目标为 `0.1.1-rc.1`）。推送 `v*` 标签会触发 `.github/workflows/release.yml`，在四个平台分别构建两次未签名产物以核对字节级可复现性，并仅上传为草稿发布；签名与正式发布严格在离线环境中完成，详见 [GOVERNANCE.zh-CN.md](GOVERNANCE.zh-CN.md)。

## 防投毒与供应链规范

- **禁止未锁定包与远程管道脚本：** 源码和测试中严禁引入未锁定版本的第三方包、运行时下载或 `curl ... | sh` 管道。发布安装包采用 Ed25519 签名并在安装前离线核验，见 [SECURITY.zh-CN.md](SECURITY.zh-CN.md)。
- **GitHub Actions 锁定完整 SHA：** `.github/workflows/` 下每条 `uses:` 引用必须锁定为 40 位完整提交 SHA（由仓库策略 `sha_pinning_required` 强制执行）。默认工作流权限为只读，`GITHUB_TOKEN` 无权批准合并请求，每个 `actions/checkout` 步骤必须配置 `persist-credentials: false`。每周更新由 `.github/dependabot.yml` 提交 SHA 锁定 PR。
- **Fork 合并请求人工放行：** 任何外部贡献者的合并请求工作流均须经维护者人工批准后方可运行（`all_external_contributors`）。维护者在放行前须审阅工作流改动与代码差异。
- **guard 规则隔离与提示词注入防护：** 严禁在同一提交中同时修改 `guard` 规则文件（`core/guard*.mjs`、`core/guard.json`）与封存评测集（`*sealed*.jsonl`）。`tools/check-guard-commit.mjs` 在 CI 中强制执行该门禁，也可通过本地钩子 `tools/hooks/pre-commit` 提前拦截。不得关闭 `guard`、弱化凭据脱敏或在专用测试夹具之外写入提示词注入指令。
- **双家族独立验证：** 涉及 `core/`、`modules/guard/`、`modules/member/`、`host/`、数据迁移、外部网络通信、凭据或发布打包与签名的高风险改动，合入前必须经独立评审者验证（在自动化协作流程中须由与作者不同的另一模型家族执行交叉核查）。
- **零个人隐私与零凭据：** 严禁提交 API 密钥、令牌、会话记录、个人邮箱、本机用户路径、Agent 缓存路径以及 `.local` / `.internal` 主机名。GitHub 密钥扫描与推送保护以及 `test/docs.test.mjs` 中的 L1 扫描共同守卫此边界。

## 本地验证命令

开发期间可只运行相关测试文件；提交合并请求前请跑完与改动匹配的校验集。资源受限的机器可附加 `--test-concurrency=2`。

```sh
node --test --test-force-exit test/task.test.mjs
npm test
node --test --test-timeout=60000 --test-force-exit test/slow/*.test.mjs
node tools/docs.mjs --check
node tools/features.mjs --check
node tools/check-guard-commit.mjs
node --test test/docs.test.mjs test/doc-labels.test.mjs test/features-doc.test.mjs test/pictures.test.mjs
```

在本地检出中启用 `guard` 提交隔离钩子：

```sh
git config core.hooksPath tools/hooks
```

改动 `core/`、`modules/`、`surface/` 或 `docs/reference/features.json` 后，先运行 `node tools/docs.mjs --installed` 或 `node tools/features.mjs` 重新生成文档，再运行 `--check`。安全漏洞请按 [SECURITY.zh-CN.md](SECURITY.zh-CN.md) 流程私下报告，重大改动请先提交 [Issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues) 讨论。
