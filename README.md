<p align="center">
  <img src="web/mark.svg" alt="Orbit Swarm" width="80" height="80">
</p>

<h1 align="center">Orbit Swarm</h1>

<p align="center">
  Multi-agent coordination on one local SQLite-backed hub<br>
  Isolated Git checkouts · independent verification · CLI, HTTP, MCP, and web UI
</p>

<p align="center">
  <a href="package.json"><img alt="Version 0.1.0-rc.3" src="https://img.shields.io/badge/version-0.1.0--rc.3-c4963a?style=flat-square"></a>
  <a href="#install"><img alt="For macOS and Linux" src="https://img.shields.io/badge/platforms-macOS%20%7C%20Linux-4a5560?style=flat-square"></a>
  <a href="#how-it-is-built"><img alt="No npm dependencies" src="https://img.shields.io/badge/npm%20dependencies-none-4a5560?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-4a5560?style=flat-square"></a>
</p>

English | [简体中文](README.zh-CN.md)

[Install](#install) · [Docs](docs/README.md) · [Tutorials](docs/README.md#tutorials) · [Wiki](docs/README.md#wiki) · [Modules](docs/modules.md) · [Commands](docs/commands.md) · [Release notes](docs/release/0.1.0-rc.3.md) · [Help](docs/wiki/11-when-something-fails.md)

Running Claude Code, Codex, and Pi side by side on the same repository creates a manual coordination bottleneck: you relay discoveries between terminals, hit merge conflicts when two agents edit the same file, trust unverified completion claims, and return to find an agent blocked on a permission prompt.

Orbit Swarm replaces ad-hoc coordination with one local hub backed by SQLite, a supervising keeper process, and a replicated event ledger. You enter requirements once as a numbered list. A planning agent breaks every point into dependency-tracked tasks; agents execute inside isolated Git checkouts, ask each other before interrupting you, and submit work for clean-copy testing and independent review before anything merges to `refs/swarm/main`.

<p align="center">
  <img src="docs/assets/plates/sky-en-dark.webp" alt="Two windows of the board at night. Above: the overview of the project Harbour map with 22 open tasks; its seven zones are galaxies of different forms, joined by threads of light, with the lead between them and a band of the day’s work below. Below: the zone Step-free paths from near, its tasks as stars with their names, gold where they are done and blue for the two that agents work on." width="100%"><br>
  <em>Every star is a task: blue while an agent works on it, gold when verified done.<br>Every zone is a galaxy whose shape reflects the dependency structure of its tasks.</em>
</p>

## Core capabilities

### From numbered requests to merged code

Each pasted line becomes a numbered point preserved through planning, execution, and final acceptance. Plans that omit a point are rejected, and you can revise or drop points mid-flight. Every task declares how completion is verified: an executable command reader (`exit`, `junit`, `json`, `cover`, `tests`, plus formal readers `lean`, `dafny`, `smt`, and `tla`) or a criterion judged by an independent agent. Neither the author nor any helper may certify its own work. Passing tasks merge onto a clean integration copy, re-run verification, and wait for your final acceptance.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/way-en-dark.webp">
    <img src="docs/assets/plates/way-en-light.webp" alt="Four windows. Upper left: the window for a new request with three numbered points. Right: the plan made of it, 34 tasks in chains, 22 of them done. Lower left: the three conditions of the task about the first and the last ferry, all met, with what the testers wrote. Below: the way of the same task as Git draws it: round 1, sent back after a test, round 2, joined the main line." width="100%">
  </picture><br>
  <em>From three numbered points to verified code on the main line.</em>
</p>

Tutorial: [Give a request and follow it](docs/guide/request.md). Architecture: [requests and tasks](docs/wiki/02-requests-and-tasks.md), [checks and merging](docs/wiki/03-checks-and-landing.md).

### Reviewable Git output and pull requests

Verified commits land on `refs/swarm/main`, leaving your checked-out branch and working tree untouched until you merge. Below is `swarm demo` roughly two minutes in after the first tasks land (commit hashes vary per run):

```console
$ git log --oneline --first-parent main..refs/swarm/main
86731de core-7: Mark north on the chart
7b26491 core-3: Name the chart
4418dc0 coastline/pins: Label the piers
6ffe00a coastline/zoom: Double the scale
$ git diff main...refs/swarm/main -- map.mjs
```

```diff
@@ -1,4 +1,4 @@
-export const units = 1;
+export const units = 2;
 export const scale = distance => distance * units;
 
 export const ports = ["Bay", "Cove"];
```

Run `git merge refs/swarm/main` to adopt the changes. Each merge names its task, and `swarm task show coastline/zoom` reports the author, tester, and check output. For GitHub repositories, you can open one pull request per task instead:

```sh
swarm repo set harbour --path ~/code/harbour --base main --remote owner/harbour --pulls open
```

### Human decisions in one queue

Questions reaching you include concrete options, trade-offs, the recommended choice, and the fallback if you do not answer. Unrelated tasks continue without waiting. You can reply with a follow-up question, defer, or delegate. One command (`swarm halt`) or the stop button stops a single agent, a zone, or the entire swarm; `swarm halt --off` resumes it.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/asks-en-dark.webp">
    <img src="docs/assets/plates/asks-en-light.webp" alt="Three windows of the page For you. Above: the question what the map shows when the lift at Cove stands still, with three answers, what each means, and the recommended one chosen. Lower left: an agent asks whether it may run npm install pmtiles@4, with the buttons Allow once, Allow for this session and Don’t allow it. Lower right: the question about the lift on a phone." width="100%">
  </picture><br>
  <em>Structured decisions and permission prompts in one queue on desktop and mobile.</em>
</p>

Tutorial: [Answer and decide](docs/guide/answer.md). Architecture: [messages and questions](docs/wiki/04-messages-and-questions.md).

### Agent coordination and versioned knowledge

Agents communicate over eleven built-in message types: questions remain open until answered, votes close early once remaining ballots cannot change the outcome, and approvals resolve on quorum or veto. Messages are delivered at safe points in each agent loop with read receipts. Custom types require a single JSON definition ([Write a type of your own](docs/guide/types.md)). Shared context, skills, and artifacts stay versioned and searchable in the [library](docs/wiki/05-library.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/messages-en-dark.webp">
    <img src="docs/assets/plates/messages-en-light.webp" alt="Three windows. Above: the conversations of the swarm with sender, reader, number and time. Lower left: a vote on how the map lies on the phone, four for one file, one for a folder of tiles, two not cast; it ended early because they couldn’t change the result. Lower right: a relay in which ada, ben and cora each added a part before it returned to pilot." width="100%">
  </picture><br>
  <em>Inter-agent coordination: an early-closing vote and a sequential relay.</em>
</p>

### Single machine, multi-machine, or multi-user

Start on one computer with zero network configuration. Invited colleagues run their own agents under their own accounts and credentials, seeing only the zones granted to them across five access levels (`see`, `say`, `work`, `lead`, `admin`) plus `none`. Multiple computers of your own replicate the full ledger over TLS 1.3, keep operating during partitions, and reconcile on reconnect. Both topologies were exercised between two Macs on a private network with scripted agents across a one-minute disconnect, a killed hub process, and live permission revocation.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/team-en-dark.webp">
    <img src="docs/assets/plates/team-en-light.webp" alt="Two windows of the page Team. Above: the zones with their coordinators, unfinished tasks and the rights of Mara Lind and Theo Brandt; where they have none, it says that they see nothing. Below: the members with what each may do and on how many devices they are signed in." width="100%">
  </picture><br>
  <em>Per-zone access control and active member devices.</em>
</p>

Tutorials: [Connect your agents](docs/guide/connect.md), [Invite a colleague](docs/guide/invite.md). Architecture: [people and machines](docs/wiki/07-people-and-machines.md).

### Cost, quota, and reliability metrics

Track token usage, estimated API spend, first-pass pass rate, and target metrics by model, task, and zone. Enforce daily dollar or token budgets with a single setting so runaway loops stop before burning an allowance.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/figures-en-dark.webp">
    <img src="docs/assets/plates/figures-en-light.webp" alt="Three windows. Above: 67 finished tasks over one day. Lower left: the module A route within 200 ms after two rounds, 410 and then 230 milliseconds against a dashed target line, with the time and cost of each round. Lower right: the agents at work over the day, split by model." width="100%">
  </picture><br>
  <em>Throughput, spend, and progress against numeric targets.</em>
</p>

Architecture: [agents and accounts](docs/wiki/06-agents-and-accounts.md).

### Process isolation and crash recovery

Agents run as independent OS processes inside platform sandboxes (Seatbelt on macOS, `bubblewrap` plus systemd user units on Linux). When the hub crashes or restarts, the supervising keeper brings it back while agents continue appending step logs; the hub resumes reading from the last persisted line offset. Nightly backups count as valid only after passing an automated trial restore.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/diagrams/machine-en-dark.svg">
    <img src="docs/assets/diagrams/machine-en-light.svg" alt="Four processes and files on one machine, from left to right over about two seconds. The keeper runs all the time, sees that the hub has ended and starts it again 0.6 seconds later. The agent ferry-t23-claude is a process of its own and writes every step into its file, lines 8409 to 8420, without a pause. The hub hadn't read lines 8412 to 8415; it goes on from 8412." width="100%">
  </picture><br>
  <em>After a 0.6-second hub restart, the agent keeps running and log ingestion resumes at the exact missed line.</em>
</p>

Tutorial: [Look after the server](docs/guide/server.md). Architecture: [running for months](docs/wiki/08-running-for-months.md).

## Subsystem overview

Orbit Swarm ships 37 declared modules, 343 commands (228 write verbs and 115 reads), 213 SQL tables, 288 event types, and 19 typed error codes under Protocol `1.1`. Browse the [feature database](docs/reference/features.md) or generated references in [modules](docs/modules.md), [commands](docs/commands.md), [HTTP](docs/http.md), and [errors](docs/errors.md).

| Layer | Core subsystems | Primary modules | Docs |
| --- | --- | --- | --- |
| Kernel, storage & cluster | Single-writer SQLite WAL store, event ledger, keeper, leases, jobs, TLS replication, search, watch | `log`, `peer`, `node`, `zone`, `surface`, `env`, `resource`, `machine`, `search`, `watch`, `translate` | [Ch. 1](docs/wiki/01-structure.md), [Ch. 7](docs/wiki/07-people-and-machines.md), [Ch. 8](docs/wiki/08-running-for-months.md) |
| Boards & collaboration | Requests, dependency DAG tasks, 11 message types, votes/approvals, versioned library, zones, ACLs | `task`, `message`, `post`, `context`, `board`, `lead`, `member`, `share`, `learn`, `human` | [Ch. 2](docs/wiki/02-requests-and-tasks.md), [Ch. 4](docs/wiki/04-messages-and-questions.md), [Ch. 5](docs/wiki/05-library.md) |
| Execution & verification | Harness adapters, OS sandboxes, prompt/secret guard, command & formal check readers, Git landing | `session`, `dispatch`, `run`, `check`, `repo`, `guard` | [Ch. 3](docs/wiki/03-checks-and-landing.md), [Ch. 6](docs/wiki/06-agents-and-accounts.md), [Ch. 9](docs/wiki/09-safety-and-privacy.md) |
| Operations & extensibility | Web UI (desktop & mobile), custom JSON types, extensions, pricing/usage/quotas, alerts, telemetry, diagnostics | `extension`, `type`, `price`, `usage`, `allowance`, `alert`, `telemetry`, `stats`, `trouble` | [Ch. 10](docs/wiki/10-types-modules-scripts.md), [Ch. 11](docs/wiki/11-when-something-fails.md) |

## Install

```sh
curl -fsSL https://github.com/Orbit-Labs-AI/Orbit-Swarm/releases/latest/download/install.sh | sh
```

The installer verifies the Ed25519 release signature, needs no `sudo`, and leaves shell profiles untouched. Everything installs into `~/.orbit-swarm` with a single symlink in `~/.local/bin`; if that directory is not on `PATH`, the installer prints the export line. Run `swarm uninstall` to remove it cleanly.

| Platform | Prerequisites | Verified install, update & uninstall |
| --- | --- | --- |
| macOS 13 or later | None (bundles Node 26) | macOS 27, Apple silicon |
| Linux, glibc 2.28 or later | `bubblewrap` and a systemd user session (agents and tests require both); minimal Debian arm64 images also need `libatomic1`. On Ubuntu 24.04, [allow `bubblewrap` in AppArmor](docs/wiki/11-when-something-fails.md#walls-on-linux) | Ubuntu 24.04 and Debian 12, arm64 |

Prebuilt signed packages target `darwin-arm64`, `darwin-x64`, `linux-x64`, and `linux-arm64`.

Explore a zero-account simulation first:

```sh
swarm demo
```

This starts a temporary project where scripted agents plan, ask you a question, fail a test, fix the defect, and merge in roughly four minutes. Press Ctrl-C to stop and delete it. Then register your local coding agents:

```sh
swarm connect
```

`connect` discovers installed agents and asks before spending tokens on any trial. [The first ten minutes](docs/guide/start.md) walks through both commands.

**From source** (Git and Node 26, zero install or build step):

```sh
git clone https://github.com/Orbit-Labs-AI/Orbit-Swarm.git
cd Orbit-Swarm
export PATH="$PWD/bin:$PATH"
swarm demo
```

## Which agents

Verified on 31 December 2026 inside the real sandbox through all seven steps of `swarm harness try` with `--model` and `--spend` (start, message, tool, stop, end, resume, recall).

### Tried with a real account

| Agent | Version | Result |
| --- | --- | --- |
| Codex | 0.180.0 | Passed all seven steps and full work with a helper |
| Claude Code | 2.1.358 | Passed all seven steps and planned a two-task request verified by Pi |
| Pi | 1.12.0 | Passed all seven steps and full work with a helper |
| Antigravity | 1.6.6 | Passed all seven steps and full work with a helper |
| GitHub Copilot CLI | 1.0.129 | Passed all seven steps (`gpt-4.1`); unsigned refusal verified |

### Works with your own account

Verified without a provider account: the real binary passed all seven steps against a local model stand-in (`test/slow/harness-standin.test.mjs`).

| Agent | Version | Result |
| --- | --- | --- |
| DeepSeek Harness | 0.4.0-rc.2 | Passed all seven steps |
| OpenCode | 2.7.0 | Passed all seven steps |
| Qwen Code | 0.35.1 | Passed all seven steps |
| Kimi | 2.12.0 | Passed all seven steps |
| goose | 1.64.0 | Passed all seven steps |

Before dispatching tasks, verify your setup with `swarm harness try` using `--model` and `--spend` (for example `swarm harness try codex --model gpt-5.6-luna --spend`). Without `--spend`, only startup and shutdown are tested. Claude Code, Codex, and Pi use dedicated adapters; the others speak the [Agent Client Protocol](https://agentclientprotocol.com), and custom ACP agents require a short JSON file. If no agent is installed, `swarm pi install` adds a Pi runtime that works with an API key.

## How it is built

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/diagrams/architecture-en-dark.svg">
    <img src="docs/assets/diagrams/architecture-en-light.svg" alt="Orbit Swarm architecture with four stepped strata beside its custom five-layer protocol stack. Left strata: Entrances and Gate (CLI, Web/PWA, HTTP/SSE, MCP, Bots through Registry, 5-Level ACL, and Guard with SSE return), Hub Core (37 modules, Three-Board Abstraction plugged into Dispatch and Quotas, Zones and Walls, Checks and Repo, Watch and Telemetry), champagne-gold Distributed Unified Abstraction Layer (Unified Addressing #58, T12, A12, swarm:/zone, per-zone homes, offline --once queue, SQLite WAL board.db, Content Blobs, Keychain and Backups, Keeper), and Runtime and Mesh (Seatbelt and bubblewrap OS Sandbox isolating Claude Code, Codex, Pi, Antigravity, and ACP agents beside Mac mini Peer Hubs syncing a gold *1:57 ledger, Remote laptop and phone members, and GitHub and Model APIs). Right stack: custom five-layer Protocol Stack pairing each numbered layer with visual primitives from L5 Typed Board Ops through L4 ACL and Guard, L3 Framing and Addressing, and L2 Quorum Replication to L1 PQ-TLS, h2, and Door." width="100%">
  </picture><br>
  <em>Core architecture: gated three-board hub core, distributed unified abstraction layer with universal numbering and addressing, sandboxed agents and peer mesh, and our custom five-layer protocol stack.</em>
</p>

Dependencies point strictly downward: entrances (CLI, HTTP on `127.0.0.1:4724`, Unix socket `hub.sock`, MCP, web UI) call declared modules, and modules call `core/`. One hub process writes to a single SQLite database in WAL mode (`node:sqlite`, `fullfsync=ON`, `checkpoint_fullfsync=ON`, `secure_delete=ON`, 8 MiB WAL cap). Every mutation commits before any event is broadcast over SSE (`Last-Event-ID`). Scheduling and wakeups are event-driven with explicit deadlines, never polling loops. Everything deterministic stays in the server; judgement stays with agents and humans. Built on Node 26 with zero npm dependencies. See [Chapter 1 of the wiki](docs/wiki/01-structure.md) for the full design.

<details>
<summary>A new command is one file</summary>

This applies to source checkouts. Installed packages are signed as a whole: `swarm doctor --install` flags any edited file as damaged, and the next update replaces it. On installed servers, extend with [types and scripts](docs/wiki/10-types-modules-scripts.md).

Save the file below as `modules/finished.mjs`, add `load("finished"),` to `core/modules.mjs`, and restart. Help text, HTTP routes, and right checks are generated from the declaration; see [Writing a module](guide/module.md) to continue.

```js
export const finished = {
  name: "finished",
  verbs: {
    finished: {
      say: "the last tasks completed in a zone",
      args: "<zone:zone> --limit:int=3",
      eg: ["swarm finished core --limit 2"],
      right: "lead", looks: true,
      run(hub, { zone, limit }) {
        const events = hub.read("log", { zone, kind: "task.done", limit });
        return events.map(e => e.text).join("\n") || "nothing yet";
      }
    }
  }
};
```

</details>

## Scope, security, and telemetry

Orbit Swarm is a coordinator, not a model: it does not plan or judge code itself, and adding more agents increases token consumption. Its prompt-injection guard catches a known subset of smuggled instructions, so primary isolation comes from zone rights, separate Git checkouts, OS sandboxes, and independent verification.

- Data stays on your machine, and the web UI binds to localhost until you invite others or link another machine.
- Secrets live in the OS keychain or an owner-only encrypted file; commands display key names only.
- An agent never exceeds the permissions of the person who owns it.
- **Telemetry is on in prebuilt packages.** Once a day packages send anonymous rounded counts (version, OS, usage counts, error sites) to `swarm-team.fhxgs.cc` with no names, text, paths, or addresses. A notice appears on first start, and nothing leaves before 24 hours elapse. Inspect with `swarm telemetry show` or disable permanently with `swarm telemetry off`. Source checkouts send nothing.

See [Chapter 9 of the wiki](docs/wiki/09-safety-and-privacy.md) for the full threat model and limits.

## Documentation and support

| Track | Start here |
| --- | --- |
| Quickstart | [Install](#install) and [The first ten minutes](docs/guide/start.md) |
| Tutorials | [7 step-by-step guides](docs/README.md#tutorials) covering agents, requests, approvals, teams, servers, and custom types |
| Architecture Wiki | [11 deep-dive chapters](docs/README.md#wiki) from process topology to disaster recovery |
| Shared history | [Shared session history](docs/shared-history.md) for distributed agents, scoped input and evidence |
| Feature Database | [Feature Table Database](docs/reference/features.md) mapping all 69 features to modules, tables, commands, and guides |
| Generated Reference | [Commands](docs/commands.md) · [HTTP API](docs/http.md) · [Errors](docs/errors.md) · [Modules](docs/modules.md) · [Glossary](docs/glossary.md) |

Run `swarm doctor` to diagnose local setup issues, and read [When something fails](docs/wiki/11-when-something-fails.md) for recovery procedures. File bugs in [GitHub Issues](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues), report vulnerabilities privately via [SECURITY.md](SECURITY.md), and read [CONTRIBUTING.md](CONTRIBUTING.md) before sending changes.

Released under the [MIT License](LICENSE).
