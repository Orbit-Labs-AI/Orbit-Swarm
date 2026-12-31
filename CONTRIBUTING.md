# Contributing to Orbit Swarm

English | [简体中文](CONTRIBUTING.zh-CN.md) | [Orbit Swarm](README.md)

This guide covers running Orbit Swarm from source, navigating its architecture, verifying changes, and submitting contributions.

## Run from source

Requires Node 26 or later and Git. There is no install or build step.

```sh
git clone https://github.com/Orbit-Labs-AI/Orbit-Swarm.git
cd Orbit-Swarm
export PATH="$PWD/bin:$PATH"
export SWARM_ROOT="$(mktemp -d)"
export SWARM_PORT=4790
swarm demo
```

Setting `SWARM_ROOT` and `SWARM_PORT` isolates trials from your live board. To inspect web UI changes live, run `node test/trial.mjs lively`; edits under `web/` are served immediately on refresh.

## Repository layout

| Directory | Responsibility |
| --- | --- |
| `core/` | Shared kernel: SQLite WAL store, hub transactions, ledger, rights, guard, rule engine, jobs, clock, backup/restore, and TLS peer sync |
| `modules/` | 36 declared feature modules (such as tasks, messages, checks, repos, sessions, dispatch, context, members, stats, telemetry, trouble, and watch) |
| `harness/` | Agent adapters (dedicated: `claude`, `codex`, `pi`; generic ACP: `acp.mjs` + `acp.json`) |
| `host/` | OS process supervision, PTY helper, sandbox wrapper (`agent.sh`), and keychain/credential handling |
| `surface/` | Entrances and offline tools: CLI grammar, HTTP/SSE server, MCP server, client SDK, installer/updater, help, and diagnostics |
| `types/` | Built-in JSON schemas for message, task, role, check, notice, context, env, resource, and tag types |
| `web/` | Zero-build browser UI (desktop and mobile) and bilingual string tables |
| `guide/` | Role guides and [Writing a module](guide/module.md) |
| `skills/` | Built-in agent skill definitions |
| `test/` | Deterministic unit/integration tests (`test/*.test.mjs`) and longer suites (`test/slow/*.test.mjs`) |
| `tools/` | Doc generator (`tools/docs.mjs`), diagram/plate renderers (`tools/pictures/`), and release signing tools |

Dependencies flow strictly downward: `surface/` calls `modules/`, and `modules/` call `core/`. Modules declare tables, verbs, reads, and events once; CLI help, HTTP routes, and right checks are generated from that declaration. See [Writing a module](guide/module.md) and [Wiki Chapter 1](docs/wiki/01-structure.md) for details.

## Verification

```sh
node --test --test-force-exit test/task.test.mjs
npm test
node --test --test-timeout=60000 --test-force-exit test/slow/*.test.mjs
```

Run the test files matching your change during development, and run the relevant suites before opening a pull request. On constrained machines, pass `--test-concurrency=2`. Tests must run offline with no real model calls and a controlled clock. Every bug fix requires a regression test that fails without the fix.

When editing documentation or visual assets, also verify:

```sh
node tools/docs.mjs --check
node --test test/docs.test.mjs test/doc-labels.test.mjs test/pictures.test.mjs
```

## Contribution standards

- Keep each change focused on one subject, and include a sentence explaining what changes for users.
- Add no npm dependencies, and do not introduce a second implementation for behavior that already exists.
- Maintain bilingual parity (English and Simplified Chinese) for all user-facing text, following [the glossary](docs/glossary.md).
- After changing commands, HTTP routes, errors, or modules, regenerate reference docs with `node tools/docs.mjs --installed`.
- After changing a UI view captured in documentation screenshots, regenerate its plates per [the visual style guide](docs/assets/STYLE.md).

Open an [issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues) before starting large architectural changes. Report security vulnerabilities privately as described in [SECURITY.md](SECURITY.md).
