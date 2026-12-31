# 1. How it fits together

English | [简体中文](01-structure.zh-CN.md) | [All chapters](../README.md#wiki)

This chapter explains the layered architecture of Orbit Swarm, the processes that run on a machine, how state is stored in one SQLite database, and how every call is processed atomically. Use it as the mental model for the rest of the wiki.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/layers-en-dark.svg">
    <img src="../assets/diagrams/layers-en-light.svg" alt="The layers lie like the shells of a planet: entrances, work, shared ground, record. Blue: the command swarm send vote arrives, rights allow it to go to the app zone, guard finds no secret in it, messages keep it as number 13, delivery writes seven receipts, the page shows four votes for one file. Gold: three points are pasted into the page, tasks and plan make 34 tasks of them, dispatch chooses model, account and machine, the harness adapter starts Claude Code, checks test each condition, the repository joins the result to the main line." width="100%">
  </picture><br>
  <em>Four layers, each resting on the one below: blue traces a vote from CLI to UI; gold traces a request to landed code.</em>
</p>

## Four layers

Every client reaches the same core operations through one dispatch path. A button in the web UI has the exact same authorization, validation, and side effects as a CLI command, an HTTP request, or an MCP tool call.

| Layer | Responsibility | Installed modules (`core/modules.mjs`) |
| --- | --- | --- |
| **Entrances** | Translate transport input into authenticated hub calls | `surface` (CLI, HTTP, WebSocket, MCP, client SDK), `board` (read models for web UI), `node` (member-machine bridge) |
| **Work** | Own domain tables, state machines, and workflows | `task`, `message`, `post`, `context`, `run`, `check`, `repo`, `human`, `trouble`, `stats`, `search`, `learn`, `translate` |
| **Shared ground** | Enforce rules shared by every domain module | `member`, `zone`, `session`, `guard`, `type`, `env`, `dispatch`, `allowance`, `price`, `usage`, `alert`, `machine`, `resource`, `share`, `lead`, `watch`, `extension`, `telemetry` |
| **Record** | Persist committed state, append-only events, and replication | `core/store.mjs`, `core/hub.mjs`, `log`, `peer` |

Each module registers its own tables, verbs, reads, events, reactions, and declared `needs` dependencies in `core/modules.mjs` (36 modules total; registration order sets command check, event preparation, and startup order). Modules reach one another only through declared operations and events.

### Call execution pipeline

Every mutating call executes through six ordered steps inside a single database transaction:

1. **Authenticate**: resolve caller identity (local terminal owner, invited device, agent session door, program token, or guest).
2. **Authorize**: enforce zone visibility and minimum right (`see`, `say`, `work`, `lead`, `admin`).
3. **Screen**: run `guard` rules on text entering from agents or external sources.
4. **Execute**: run the module verb against declared tables.
5. **Record**: append domain events and store the idempotency reply in the same SQLite commit.
6. **Fan out**: deliver receipts, wake affected sessions, and push deltas to connected clients.

Replaying a call with the same `--once` key returns the stored reply without executing step 4 again. A conflicting payload under the same key fails with `again` (HTTP `409`, exit `5`).

## The processes on one computer

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/machine-en-dark.svg">
    <img src="../assets/diagrams/machine-en-light.svg" alt="Four processes and files on one machine, from left to right over about two seconds. The keeper runs all the time, sees that the hub has ended and starts it again 0.6 seconds later. The agent ferry-t23-claude is a process of its own and writes every step into its file, lines 8409 to 8420, without a pause. The hub hadn't read lines 8412 to 8415; it goes on from 8412." width="100%">
  </picture><br>
  <em>The hub restarted in 0.6 seconds while the agent kept writing; on resume, the hub continued reading from line 8412.</em>
</p>

| Process | Cardinality | Crash or stop behavior |
| --- | --- | --- |
| Keeper | 1 per host | Restarted by the OS service manager when enabled via `swarm service on` |
| Server (hub) | 1 per board | Restarted by the keeper within roughly one second; resumes from durable cursors |
| Agent session | 1 per conversation | Keeps running independently; reattaches to the hub from its transcript offset |
| Test runs, backups | On demand | Interrupted run releases its slot, is marked lost, and can be retried cleanly |

Agents never open `board.db`. Each agent communicates with the hub over three isolated channels:

| Channel | Direction | Purpose |
| --- | --- | --- |
| Standard pipe | Hub to agent | Delivers queued messages and wake signals |
| Transcript log | Agent to hub | Append-only record of steps; the hub checkpoints its read offset |
| Unix socket (`.door/socket`) | Agent to hub | Carries authenticated CLI/MCP commands for that session only |

Because storage access stays inside the hub process, you can restart or upgrade the hub without stopping active agent sessions.

## Where everything lies

| Path | Contents |
| --- | --- |
| `~/.orbit-swarm/current` | Active installed program bundle, including its pinned Node runtime |
| `~/.orbit-swarm/data/state/board.db` | Primary SQLite database: tasks, messages, events, metadata, idempotency keys |
| `~/.orbit-swarm/data/state/objects` | Content-addressed blob store (each file digest stored once) |
| `~/.orbit-swarm/data/state/backups` | Verified local snapshots (last 7 daily + 4 Sunday snapshots) |
| `~/.orbit-swarm/data/wt` | Per-task Git worktrees used by agents |
| `~/.local/bin/swarm` | Symlink to the active `swarm` CLI binary |

Set `SWARM_ROOT` to isolate a second board's data directory and `SWARM_PORT` to bind a port other than `4724`.

## Why a single file

Splitting state across a separate database, message broker, and cache creates failure windows where two stores disagree after a crash. A single SQLite database with one writer eliminates cross-store drift: every state mutation, emitted event, delivery receipt, and idempotency response commits atomically.

`core/store.mjs` opens `board.db` with strict durability and safety pragmas:

| PRAGMA | Value | Guarantee |
| --- | --- | --- |
| `journal_mode` | `WAL` | Readers proceed concurrently while the single writer appends |
| `synchronous` | `NORMAL` (`FULL` on checkpoint) | Crash-safe durability without per-write sync overhead on every step |
| `fullfsync` / `checkpoint_fullfsync` | `ON` | Flushes storage write caches on macOS and strict filesystems |
| `journal_size_limit` | `8 MiB` | Bounds WAL file growth during normal operation |
| `secure_delete` | `ON` | Zeroes freed pages so erased records do not linger in free lists |
| `trusted_schema` / `mmap_size` | `OFF` / `0` | Prevents untrusted SQL triggers and avoids silent SIGBUS crashes |

For teams that outgrow one hub, Orbit Swarm replicates the ledger across linked machines and assigns each zone to a single writer; see [chapter 7](07-people-and-machines.md). Long-running operations and backups are covered in [chapter 8](08-running-for-months.md).

Generated reference tables extracted directly from the live build: [feature database](../reference/features.md), [commands](../commands.md), [HTTP](../http.md), [errors](../errors.md), [modules](../modules.md), and [glossary](../glossary.md).
