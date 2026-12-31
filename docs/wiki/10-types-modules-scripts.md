# 10. Types, modules and scripts

English | [简体中文](10-types-modules-scripts.zh-CN.md) | [All chapters](../README.md#wiki)

Orbit Swarm provides three extension surfaces with increasing power and lifecycle weight. Choose the lightest surface that fits your requirement.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/fit-en-dark.svg">
    <img src="../assets/diagrams/fit-en-light.svg" alt="Three files on their way through the server. The type walk.json is checked and lies below Relay, from which it comes; the page gets a form with a field From. The script nightly.mjs runs outside, comes in through the gate as bot, and sends the message The nightly build is green. The module finished.mjs lies in the server itself after a restart and brings the command swarm finished core. Beside each stands the command that takes it back." width="100%">
  </picture><br>
  <em>Three extension paths: a JSON type lives in the board, a script enters through the door, a module runs inside the hub.</em>
</p>

| Goal | Mechanism | Restart needed | Scope |
| --- | --- | --- | --- |
| Custom message, task, file, or check schema | Type (JSON file) | No | Declarative fields, forms, and stopping rules |
| CI integration, automation, external agent bridge | Script (`orbit-swarm/client`, CLI `--json`, or MCP) | No | Calls any hub verb/read allowed to its program identity |
| New SQLite tables, verbs, or in-transaction reactions | Module (ES module) | Yes | Full in-process access via declared `needs` and events |

## A type

Follow [Write a type of your own](../guide/types.md) to build and register a schema step by step. Types can attach completion rules evaluated by the hub:

```sh
swarm type add examples/types/speedup.json
swarm type show task/speedup
```

Rule expressions support `and`, `or`, `not`, comparisons, and arithmetic (for example `speed.p95 < 200ms` or `replies.yes >= 2`). Evaluation uses three-valued logic: an unknown fact is neither true nor false, so an unrun test never satisfies a condition. Expressions are guaranteed to terminate, produce no side effects, and cannot bypass rights or guard rules.

## A script

Create a dedicated program identity so audit logs trace its actions and access can be revoked independently:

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

Every CLI command supports `--json`. Pass `--once KEY` on mutating calls so retries return the original result without duplicating effects. Using the JavaScript client:

```mjs
import { connect } from "orbit-swarm/client";

const client = await connect({ door: process.env.SWARM_DOOR });
const tasks = await client.read("task.list", { zone: "harbour" });
await client.do("say", { text: "@lead The nightly build is green.", zone: "harbour" }, { once: "build-1" });
for await (const event of client.follow({ zone: "harbour", kind: "task.done", limit: 5 })) console.log(event.text);
```

Tool hosts without a shell connect over MCP by configuring `swarm mcp` as their server command.

## A module

A module declares its tables, verbs, reads, events, and reactions once; the hub automatically generates CLI help, HTTP routes, permission checks, and backup coverage. See the minimal example in the README and the full guide in [Writing a module](../../guide/module.md).

Pause or re-enable an extension safely without deleting its code or tables:

```sh
swarm extension list
swarm extension off translate "Looking for a slow query"
swarm extension on translate
```

Generated reference documentation from the live build: [commands](../commands.md), [HTTP](../http.md), [errors](../errors.md), and [modules](../modules.md).
