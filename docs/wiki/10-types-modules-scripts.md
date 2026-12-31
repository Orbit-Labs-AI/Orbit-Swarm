# 10. Types, modules and scripts

English | [简体中文](10-types-modules-scripts.zh-CN.md) | [All chapters](../README.md#wiki)

For whoever wants the board to fit his way of working. Afterwards you know which of three ways is the right one, and have a first example of each.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/fit-en-dark.svg">
    <img src="../assets/diagrams/fit-en-light.svg" alt="Three files on their way through the server. The type walk.json is checked and lies below Relay, from which it comes; the page gets a form with a field From. The script nightly.mjs runs outside, comes in through the gate as bot, and sends the message The nightly build is green. The module finished.mjs lies in the server itself after a restart and brings the command swarm finished core. Beside each stands the command that takes it back." width="100%">
  </picture><br>
  <em>Three files of your own: a type lies in the board, a script comes in by the door, a module runs inside the server.</em>
</p>

| You want | Write | It takes |
| --- | --- | --- |
| a kind of message, task, file or check of your own | a type, a JSON file | ten minutes, no restart |
| to use the board from a program or from CI | a script with the client | a few lines |
| a new table, command or reaction in the server itself | a module | a file and a restart |

## A type

[Write a type of your own](../guide/types.md) goes through one step by step. A type can also carry a rule for when something is over. This one is a task that is repeated until something is as fast as it has to be:

```sh
swarm type add examples/types/speedup.json
swarm type show task/speedup
```

Rules compare facts with `and`, `or`, `not` and simple arithmetic, for example `speed.p95 < 200ms` or `replies.yes >= 2`. A fact that isn't known yet is neither true nor false, so a test that hasn't run never counts as passed. Rules always end, and can neither change anything nor get past rights or guard.

## A script

Give it an identity of its own, so that everybody sees who acts and you can end it:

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

Every command takes `--json`. With `--once KEY` a call that is repeated has its effect once. In JavaScript:

```mjs
import { connect } from "orbit-swarm/client";

const client = await connect({ door: process.env.SWARM_DOOR });
const tasks = await client.read("task.list", { zone: "harbour" });
await client.do("say", { text: "@lead The nightly build is green.", zone: "harbour" }, { once: "build-1" });
for await (const event of client.follow({ zone: "harbour", kind: "task.done", limit: 5 })) console.log(event.text);
```

An agent without a terminal reaches the same functions through MCP: `swarm mcp` is the server to name in its settings.

## A module

A module declares its tables, commands and reactions, and the server makes help, rights, HTTP addresses and backups of them. The README has the smallest one that does something; [Writing a module](../../guide/module.md) explains the rest. You can let one rest without taking it out:

```sh
swarm extension list
swarm extension off translate "Looking for a slow query"
swarm extension on translate
```

Lists made from the program itself: [commands](../commands.md), [HTTP](../http.md), [errors](../errors.md).
