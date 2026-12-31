# 10. 类型、模块与脚本

[English](10-types-modules-scripts.md) | 简体中文 | [全部章节](../README.md#wiki)

Orbit Swarm 提供三种能力递增、生命周期重量各异的扩展方式。请优先选择能满足需求的最轻量路径。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/fit-zh-dark.svg">
    <img src="../assets/diagrams/fit-zh-light.svg" alt="三个文件进入服务器的路径。类型 walk.json 通过检查后落在接力之下，网页自动多出带出发地字段的表单。脚本 nightly.mjs 在外部运行，以 bot 身份从门进来，发出消息每夜构建通过。模块 finished.mjs 重启后运行在服务器内部，新增命令 swarm finished core。旁边各有对应的撤回命令。" width="100%">
  </picture><br>
  <em>三种扩展方式：JSON 类型保存在看板内，脚本经门禁调用，模块在调度服务进程内运行。</em>
</p>

| 目标 | 方式 | 是否需重启 | 能力范围 |
| --- | --- | --- | --- |
| 自定义消息、任务、文件或检查模式 | 类型（JSON 文件） | 否 | 声明字段、网页表单与停止条件规则 |
| CI 集成、外部自动化、无终端桥接 | 脚本（`orbit-swarm/client`、CLI `--json` 或 MCP） | 否 | 在程序身份权限内调用全部公开读写操作 |
| 新增数据表、命令或事务内事件反应 | 模块（ES 模块） | 是 | 进程内通过 `needs` 与事件协同工作 |

## 类型

按[编写自定义类型](../guide/types.zh-CN.md)逐步创建并加载模式定义。类型可附带由调度服务计算的完成规则：

```sh
swarm type add examples/types/speedup.json
swarm type show task/speedup
```

规则表达式支持 `and`、`or`、`not`、比较与算术运算（例如 `speed.p95 < 200ms` 或 `replies.yes >= 2`）。求值采用三值逻辑：未知事实既非真也非假，未运行的测试绝不会被当作通过。规则保证可终止、无副作用，也无法绕过权限或 guard 审查。

## 脚本

为外部脚本创建独立的程序身份，使操作可审计且可单独吊销：

```sh
swarm program add bot --zone harbour --right say
swarm task list --zone harbour --state ready --json
swarm wait --for "T12.state == 'done'" --timeout 60
```

```text
id: bot
ends: 03-31 14:13
door: ~/.orbit-swarm/data/agents/bot/.door/socket
```

所有 CLI 命令均支持 `--json`。写操作附带 `--once KEY` 可确保重试只生效一次。JavaScript 客户端示例：

```mjs
import { connect } from "orbit-swarm/client";

const client = await connect({ door: process.env.SWARM_DOOR });
const tasks = await client.read("task.list", { zone: "harbour" });
await client.do("say", { text: "@lead The nightly build is green.", zone: "harbour" }, { once: "build-1" });
for await (const event of client.follow({ zone: "harbour", kind: "task.done", limit: 5 })) console.log(event.text);
```

不具备终端能力的工具宿主可在配置中将 `swarm mcp` 设为 MCP 服务器。

## 模块

模块一次声明数据表、写操作、读操作、事件与反应，调度服务自动生成 CLI 帮助、HTTP 路由、权限校验和备份覆盖。最小示例见 README，完整说明见[编写模块](../../guide/module.md)。

如需暂停扩展而不移除其代码或数据表：

```sh
swarm extension list
swarm extension off translate "Looking for a slow query"
swarm extension on translate
```

从当前程序生成的完整参考：[命令](../commands.md)、[HTTP](../http.md)、[错误](../errors.md)和[模块](../modules.md)。
