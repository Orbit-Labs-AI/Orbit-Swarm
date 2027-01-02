# Documentation

English | [简体中文](README.zh-CN.md) | [Orbit Swarm](../README.md)

Orbit Swarm documentation is organized into four tracks: a quickstart path, step-by-step tutorials, an eleven-chapter architecture wiki, and references generated directly from the running program.

## Learning tracks

| If you want to | Start with |
| --- | --- |
| Evaluate Orbit Swarm with zero accounts | `swarm demo`, then [The first ten minutes](guide/start.md) |
| Run daily work with your own agents and repository | [Connect your agents](guide/connect.md), [Give a request and follow it](guide/request.md), and [Answer and decide](guide/answer.md) |
| Operate a team hub across colleagues or machines | [Invite a colleague](guide/invite.md), [Look after the server](guide/server.md), and [Wiki Ch. 7–8](wiki/07-people-and-machines.md) |
| Review architecture, verification, and security guarantees | [Wiki Ch. 1](wiki/01-structure.md), [Ch. 3](wiki/03-checks-and-landing.md), and [Ch. 9](wiki/09-safety-and-privacy.md) |
| Extend schemas, scripts, or core modules | [Write a type of your own](guide/types.md), [Wiki Ch. 10](wiki/10-types-modules-scripts.md), and [Writing a module](../guide/module.md) |

## Tutorials

Each tutorial walks through one workflow end to end with exact commands and expected state changes. Tutorials 1 and 4 run inside `swarm demo` without accounts; the others require your own agent or repository.

| Tutorial | Prerequisites | Outcome |
| --- | --- | --- |
| [The first ten minutes](guide/start.md) | Installed `swarm` or source checkout | Watch a demo swarm execute and answer one of its questions |
| [Connect your agents](guide/connect.md) | At least one supported coding agent | Agents discovered, sandbox-tested, and bounded by your limits |
| [Give a request and follow it](guide/request.md) | Connected agent and Git repository | Numbered request planned, checked, merged, and ready on your branch |
| [Answer and decide](guide/answer.md) | `swarm demo` or active board | One queue for questions and permissions, plus instant halt and resume |
| [Invite a colleague](guide/invite.md) | Running hub | A collaborator working in one granted zone with their own agents |
| [Look after the server](guide/server.md) | Running hub | Automatic startup via launchd or systemd, plus verified off-host backup |
| [Write a type of your own](guide/types.md) | Running hub | Custom form, command, and list view backed by one JSON file |

## Wiki

Each chapter answers one architectural or operational question and explains the underlying mechanism, state transitions, and limits.

| Chapter | Area | Question answered |
| --- | --- | --- |
| [1. How it fits together](wiki/01-structure.md) | Foundations | Which processes run on the machine, what survives restarts, and where state lives |
| [2. Requests and tasks](wiki/02-requests-and-tasks.md) | Execution loop | How requests become task graphs, and why tasks wait, repeat, or return |
| [3. Checks and merging](wiki/03-checks-and-landing.md) | Execution loop | What proves completion, how checks run, and how merged work is reverted |
| [4. Messages and questions](wiki/04-messages-and-questions.md) | Execution loop | How agents coordinate, how votes/approvals close, and when humans are interrupted |
| [5. The library](wiki/05-library.md) | Execution loop | How knowledge is versioned, searched, and delivered into agent context |
| [6. Agents and accounts](wiki/06-agents-and-accounts.md) | Scale & ops | How dispatch selects an agent, tracks spend, and enforces account limits |
| [7. People and machines](wiki/07-people-and-machines.md) | Scale & ops | How per-zone ACLs isolate colleagues and how two machines replicate the ledger |
| [8. Running for months](wiki/08-running-for-months.md) | Scale & ops | How retention, nightly trial-restored backups, and hardware replacement work |
| [9. Safety and privacy](wiki/09-safety-and-privacy.md) | Guarantees | What sandboxes, rights, guard, keys, and telemetry protect, and where they stop |
| [10. Types, modules and scripts](wiki/10-types-modules-scripts.md) | Extension | How to adapt data types, rules, scripts, and modules without fighting upgrades |
| [11. When something fails](wiki/11-when-something-fails.md) | Recovery | How to diagnose hub, agent, Linux sandbox, and update failures |

## Reference

Core API and module tables below are generated directly from the live registry via `node tools/docs.mjs --installed` (in English only); the bilingual [Feature Table Database](reference/features.md) is generated via `node tools/features.mjs`. Terminal help such as `swarm help demo` respects `LANG` and `SWARM_LANG`.

| Document | Contents |
| --- | --- |
| [Shared session history](shared-history.md) | Retention, causal reads, task context and input evidence across Hubs |
| [Feature database](reference/features.md) | Bilingual matrix mapping all 69 features to 37 modules, 29 core tables, 343 commands, and guides |
| [Commands](commands.md) | All 343 CLI commands (228 write verbs and 115 reads) with options and examples |
| [HTTP API](http.md) | Protocol `1.1` endpoints (`POST /do/NAME`, `GET /api/NAME`, SSE stream, object staging) |
| [Errors](errors.md) | All 19 error codes mapped to HTTP status, exit code, and meaning |
| [Modules](modules.md) | All 37 registered modules in boot order with 213 SQL tables, 288 events, and dependencies |
| [Glossary](glossary.md) | Canonical English-to-Chinese terms used across docs and UI |
| [Release notes (0.1.0-rc.3)](release/0.1.0-rc.3.md) | Cluster dispatch fixes for unzoned requests, linked-peer interactive scheduling, full model-ID routing rules, and coordinator `swarm wait` hang guard |
| [Release notes (0.1.0-rc.2)](release/0.1.0-rc.2.md) | Multi-machine visibility, windowed statistics authorizer fix, Pi ask extensions, and release peer bootstrap fixes |
| [Release notes (0.1.0-rc.1)](release/0.1.0-rc.1.md) | First public release candidate: architecture, platforms, signing key, verified agents, and test scope |
| [Writing a module](../guide/module.md) | End-to-end guide for adding a source-level server module |
| [Visual style guide](assets/STYLE.md) | Shared colors, icons, and layout conventions for diagrams and screenshots |
