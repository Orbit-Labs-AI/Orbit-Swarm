# 参与开发

[English](CONTRIBUTING.md) | 简体中文 | [Orbit Swarm](README.zh-CN.md)

本页说明如何从源码运行 Orbit Swarm、理解目录分工、验证改动并提交贡献。

## 从源码运行

需要 Node 26 及以上版本与 Git，无需安装依赖或执行构建。

```sh
git clone https://github.com/Orbit-Labs-AI/Orbit-Swarm.git
cd Orbit-Swarm
export PATH="$PWD/bin:$PATH"
export SWARM_ROOT="$(mktemp -d)"
export SWARM_PORT=4790
swarm demo
```

设置 `SWARM_ROOT` 与 `SWARM_PORT` 可让试验环境与日常看板隔离。调试网页界面时可运行 `node test/trial.mjs lively`；`web/` 目录下的改动刷新页面即可生效。

## 目录结构

| 目录 | 职责 |
| --- | --- |
| `core/` | 共享内核：SQLite WAL 存储、调度事务、事件账本、权限、guard、规则引擎、后台作业、时钟、备份恢复与 TLS 多机同步 |
| `modules/` | 36 个声明式功能模块（如任务、消息、检查、代码库、会话、调度、上下文、成员、统计、遥测、故障与守护等） |
| `harness/` | Agent 适配器（专用：`claude`、`codex`、`pi`；通用 ACP：`acp.mjs` 与 `acp.json`） |
| `host/` | 进程监管、PTY 辅助程序、隔离包装脚本（`agent.sh`）与钥匙串/凭据管理 |
| `surface/` | 入口与离线工具：CLI 语法、HTTP/SSE 服务、MCP 服务、客户端 SDK、安装与更新、帮助与诊断 |
| `types/` | 内置 JSON Schema 定义（消息、任务、角色、检查、通知、上下文、环境、资源、标签） |
| `web/` | 零构建网页界面（桌面与手机端）及双语文案表 |
| `guide/` | 角色指南与[编写模块](guide/module.md) |
| `skills/` | 内置 Agent Skill 定义 |
| `test/` | 确定性单元/集成测试（`test/*.test.mjs`）与长流程测试（`test/slow/*.test.mjs`） |
| `tools/` | 文档生成校验（`tools/docs.mjs`）、图表与截图渲染（`tools/pictures/`）及发布签名工具 |

依赖严格单向向下：`surface/` 调用 `modules/`，`modules/` 调用 `core/`。模块一次声明数据表、写操作、读操作与事件，帮助文本、HTTP 路由与权限校验均据此自动生成。详情见[编写模块](guide/module.md)与 [Wiki 第 1 章](docs/wiki/01-structure.zh-CN.md)。

## 验证与测试

```sh
node --test --test-force-exit test/task.test.mjs
npm test
node --test --test-timeout=60000 --test-force-exit test/slow/*.test.mjs
```

开发期间运行与改动相关的测试文件，提交合并请求前跑完相关测试集；资源受限的机器可加 `--test-concurrency=2`。测试不得联网或调用真实模型，且必须使用受控时钟。修复缺陷时需补充不修即失败的回归用例。

修改文档或图片资源后，同时运行：

```sh
node tools/docs.mjs --check
node --test test/docs.test.mjs test/doc-labels.test.mjs test/pictures.test.mjs
```

## 贡献规范

- 每次改动聚焦单一主题，并用一句话说明对使用者的变化。
- 不引入任何 npm 依赖，不为已有功能添加第二套实现。
- 所有面向用户的文字保持中英文同步，术语遵循[术语表](docs/glossary.md)。
- 改动命令、HTTP 路由、错误码或模块后，执行 `node tools/docs.mjs --installed` 更新自动生成的参考文档。
- 改动文档截图对应的页面后，按[图片的统一规范](docs/assets/STYLE.zh-CN.md)重新生成配图。

重大架构改动请先开 [Issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues) 讨论。安全漏洞请按 [SECURITY.zh-CN.md](SECURITY.zh-CN.md) 流程私下报告。
