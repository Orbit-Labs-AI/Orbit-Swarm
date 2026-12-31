# Contributing to Orbit Swarm

English | [简体中文](CONTRIBUTING.zh-CN.md) | [Orbit Swarm](README.md)

This guide defines the development standards, collaboration workflow, anti-poisoning controls, and local checks required to contribute to Orbit Swarm. Read [GOVERNANCE.md](GOVERNANCE.md) for decision authority, [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community expectations, and [SECURITY.md](SECURITY.md) for private vulnerability reporting.

## Run from source

Orbit Swarm requires Node 26 or later and Git. There is no package install or build step.

```sh
git clone https://github.com/Orbit-Labs-AI/Orbit-Swarm.git
cd Orbit-Swarm
export PATH="$PWD/bin:$PATH"
export SWARM_ROOT="$(mktemp -d)"
export SWARM_PORT=4790
swarm demo
```

Setting `SWARM_ROOT` and `SWARM_PORT` isolates experiments from your live board. To inspect web interface changes live, run `node test/trial.mjs lively`; edits under `web/` take effect on browser refresh.

## Repository layout

| Directory | Responsibility |
| --- | --- |
| `core/` | Shared kernel: SQLite WAL store, hub transactions, ledger, rights, guard, rule engine, jobs, clock, backup/restore, and TLS peer sync |
| `modules/` | 36 declared feature modules registered in `core/modules.mjs` (tasks, messages, checks, repos, sessions, dispatch, context, members, stats, telemetry, trouble, watch, and more) |
| `harness/` | Agent adapters (dedicated: `claude`, `codex`, `pi`; generic ACP: `acp.mjs` and `acp.json`) |
| `host/` | OS process supervision, PTY helper, sandbox wrapper (`agent.sh`), and keychain/credential storage |
| `surface/` | Entrances and offline tools: CLI grammar, HTTP/SSE server, MCP server, client SDK, installer/updater, help, and diagnostics |
| `types/` | Built-in JSON schemas for message, task, role, check, notice, context, environment, resource, and tag types |
| `web/` | Zero-build browser interface (desktop and mobile) and bilingual string tables |
| `guide/` | Role guides and [Writing a module](guide/module.md) |
| `skills/` | Built-in agent skill definitions |
| `test/` | Deterministic unit and integration tests (`test/*.test.mjs`) and longer suites (`test/slow/*.test.mjs`) |
| `tools/` | Doc generator (`tools/docs.mjs`), feature registry check (`tools/features.mjs`), guard commit gate (`tools/check-guard-commit.mjs`), diagram renderers (`tools/pictures/`), and release pack/sign tools |

Dependencies flow strictly downward: `surface/` calls `modules/`, and `modules/` call `core/`. Modules declare tables, verbs, reads, and events once; CLI help, HTTP routes, and right checks are generated from that declaration. See [Writing a module](guide/module.md) and [Wiki Chapter 1](docs/wiki/01-structure.md) for architectural details.

## Development standards

### Single-process SQLite WAL kernel invariants

The hub owns all persistent state inside one SQLite database (`board.db`) managed by `core/store.mjs`. Any change touching storage, transactions, or concurrency must preserve these invariants:

- **Exclusive single writer:** Non-read-only connections acquire `hub.lock` via `BEGIN EXCLUSIVE` and record the holder PID in `hub.pid`. Agent processes never open `board.db`; they talk to the hub over the session Unix socket (`.door/socket`), standard pipe, or transcript log.
- **Durability and safety pragmas:** `core/store.mjs` enables defensive mode (`enableDefensive(true)`) and sets `journal_mode=WAL`, `secure_delete=ON`, `synchronous=NORMAL` (`FULL` on checkpoint), `fullfsync=ON`, `checkpoint_fullfsync=ON`, `journal_size_limit=8 MiB`, `trusted_schema=OFF`, and `mmap_size=0`. Do not weaken these settings or bypass transactions.
- **Atomic commits:** Every mutating command executes state changes, emitted domain events, delivery receipts, and `--once` idempotency replies inside one SQLite transaction.
- **Fail closed on schema floor:** `PRAGMA user_version` prevents older builds from mutating newer databases. Breaking schema changes require an explicit migration plan and review.

### Zero runtime npm dependencies

`package.json` has zero `dependencies` and zero `devDependencies`. Orbit Swarm runs strictly on Node 26 built-ins (including `node:sqlite`, `node:crypto`, `node:http`, and `node:test`). Do not add npm packages, lockfiles, transpilers, or build steps.

### Specification-first and generated contracts

Every module declaration is the single source of truth for its CLI commands, HTTP endpoints, error codes, and module map:

| Artifact | Purpose | Regenerate / verify |
| --- | --- | --- |
| [docs/commands.md](docs/commands.md) | Live CLI commands, options, and examples | `node tools/docs.mjs --installed` / `--check` |
| [docs/http.md](docs/http.md) | Protocol `1.1` HTTP/SSE routes | `node tools/docs.mjs --installed` / `--check` |
| [docs/errors.md](docs/errors.md) | Stable error codes mapped to HTTP status and exit code | `node tools/docs.mjs --installed` / `--check` |
| [docs/modules.md](docs/modules.md) | Registered module table, events, and cross-module references | `node tools/docs.mjs --installed` / `--check` |
| [docs/reference/features.json](docs/reference/features.json) | Single-source bilingual feature registry backing [features.md](docs/reference/features.md) | `node tools/features.mjs` / `--check` |

Do not hand-edit generated reference files. Update the module declaration or `docs/reference/features.json`, regenerate, and commit source and generated output together. For breaking changes, protocol updates, or new modules, open an RFC issue using `.github/ISSUE_TEMPLATE/feature.yml` before implementing.

### Bilingual English and Chinese parity

- Keep every user-facing string in English and Simplified Chinese synchronized, following [the glossary](docs/glossary.md).
- Every paired documentation page (`*.md` and `*.zh-CN.md`) must keep identical heading levels, exact `swarm` command sequences, valid relative links and heading anchors, and matching diagrams/plates in both languages.
- When changing a UI view captured in documentation screenshots, regenerate its plates according to [the visual style guide](docs/assets/STYLE.md).

### Deterministic offline tests

All tests run offline with no network access and no real model calls:

- **Isolated state:** Tests import `./home.mjs`, which redirects `HOME`, `SWARM_HOME`, `SWARM_ROOT`, and related session variables into a fresh temporary directory removed on exit.
- **Ephemeral ports:** Always bind with `SWARM_PORT=0` or a free loopback port from `net.createServer().listen(0, "127.0.0.1")`. Never hardcode ports.
- **Clean teardown:** Stop every spawned process by PID and delete temporary directories even on failure. Never leave background processes running.
- **Controlled time and placement:** Use a controlled clock instead of real sleeps. Single tests taking longer than 2 seconds belong in `test/slow/` with a short comment explaining why.
- **Regression coverage:** Every bug fix must include a test that fails without the fix.

## Collaboration and PR workflow

1. **Fork and branch:** Fork `Orbit-Labs-AI/Orbit-Swarm`, sync `main`, and create a focused branch from `main` (one concern per pull request). Never commit directly to `main`.
2. **Commit concisely:** Write short, imperative, English conventional commits such as `fix(core): preserve WAL checkpoint limit` or `docs(security): document offline signature checks`. Keep commits free of personal names, local paths, email addresses, and secrets.
3. **Open a PR against `main`:** Fill out `.github/PULL_REQUEST_TEMPLATE.md`, link the related issue or RFC, summarize the user-visible change in one sentence, and attach verification output.
4. **Pass CI and review:** Wait for required checks to pass and address every review thread. Pull requests touching protected paths require code-owner review from `@Orbit-Labs-AI/maintainers` (configured in `.github/CODEOWNERS`).
5. **Merge cleanly:** Maintainers prefer squash merges to keep `main` linear and readable; merged feature branches are deleted automatically.

### Branch protection, tag protection, and release cadence

Active repository rulesets on `Orbit-Labs-AI/Orbit-Swarm` enforce the following controls on GitHub:

| Ruleset | Target | Enforced rules |
| --- | --- | --- |
| `Guard: main forward-only, no extra branches` | All branches | Blocks branch creation, deletion, and non-fast-forward updates on the upstream repository |
| `Guard: no accidental tags` | All tags | Blocks tag creation, update, and deletion without repository admin bypass |
| `Main: PR review, code owners & CI gate` | `main` | Requires pull request, 1 approving review, code-owner review, stale-review dismissal on new pushes, resolved review threads, extra approval for unattributed changes, and up-to-date required CI checks |

Required status checks currently enforced on `main` are `test (ubuntu-latest, 0..3)`, `test (macos-15, 0..3)`, `Signed install on linux-x64`, and `Signed install on darwin-arm64`. The CI workflow (`.github/workflows/test.yml`) also executes the 2-OS × 4-part `slow` suite and the remaining signed-install targets (`linux-arm64` and `darwin-x64`) on every pull request.

Releases follow a prerelease-to-stable cadence: prerelease candidates such as `v0.1.0-rc.1` and `v0.1.1-rc.1` validate reproducible four-target builds before stable tags (the first published stable release is `v0.1.0`, and `docs/reference/features.json` tracks `0.1.1-rc.1` as the next release target). Pushing a `v*` tag triggers `.github/workflows/release.yml`, which builds unsigned archives twice per target to verify byte-for-byte reproducibility and uploads a draft release only; signing and publication happen offline as described in [GOVERNANCE.md](GOVERNANCE.md).

## Anti-poisoning and supply-chain rules

- **No unpinned packages or remote shell pipes:** Never add unpinned third-party packages, runtime downloads, or `curl ... | sh` commands in source code or tests. Release installation uses Ed25519-verified artifacts documented in [SECURITY.md](SECURITY.md).
- **SHA-pinned GitHub Actions:** Every `uses:` reference in `.github/workflows/` must be pinned to a full 40-character commit SHA (enforced by GitHub repository policy `sha_pinning_required`). Default workflow permissions are read-only, `GITHUB_TOKEN` cannot approve pull requests, and every `actions/checkout` step must set `persist-credentials: false`. Weekly action updates arrive through `.github/dependabot.yml`.
- **Fork PR approval gate:** GitHub Actions requires maintainer approval before running workflows from any external contributor (`all_external_contributors`). Maintainers inspect workflow edits and code diffs before approving runs.
- **Guard separation and prompt-injection hygiene:** Never modify `guard` rule files (`core/guard*.mjs`, `core/guard.json`) and sealed evaluation sets (`*sealed*.jsonl`) in the same commit. `tools/check-guard-commit.mjs` enforces this gate in CI and optionally via the local hook `tools/hooks/pre-commit`. Never disable `guard`, weaken secret redaction, or embed prompt-injection instructions outside dedicated test fixtures.
- **Two-family independent verification:** High-risk changes touching `core/`, `modules/guard/`, `modules/member/`, `host/`, migrations, external network traffic, credentials, or release packaging/signing require review and verification by an independent reviewer (and, for automated workflows, a second model family separate from the author) before landing.
- **Zero PII and zero credentials:** Never commit API keys, tokens, session transcripts, personal email addresses, local user paths, agent cache paths, or `.local` / `.internal` hostnames. GitHub secret scanning with push protection and the L1 check in `test/docs.test.mjs` enforce this boundary.

## Local verification commands

Run targeted tests while iterating, then run the verification suite matching your change before opening a pull request. On constrained machines, add `--test-concurrency=2`.

```sh
node --test --test-force-exit test/task.test.mjs
npm test
node --test --test-timeout=60000 --test-force-exit test/slow/*.test.mjs
node tools/docs.mjs --check
node tools/features.mjs --check
node tools/check-guard-commit.mjs
node --test test/docs.test.mjs test/doc-labels.test.mjs test/features-doc.test.mjs test/pictures.test.mjs
```

To enable the local `guard` commit-separation hook once in your checkout:

```sh
git config core.hooksPath tools/hooks
```

When changing `core/`, `modules/`, `surface/`, or `docs/reference/features.json`, regenerate references with `node tools/docs.mjs --installed` or `node tools/features.mjs` before running `--check`. Report security vulnerabilities privately following [SECURITY.md](SECURITY.md), and propose major changes in an [issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues).
