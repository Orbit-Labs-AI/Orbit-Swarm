# 3. Checks and merging

English | [简体中文](03-checks-and-landing.zh-CN.md) | [All chapters](../README.md#wiki)

This chapter explains how Orbit Swarm verifies "done" through immutable proofs, qualifies new checks for stability before trusting them, gates heavy test runs, batches merges up to eight tasks at a time, and reverts safely without rewriting history.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/proof-en-dark.svg">
    <img src="../assets/diagrams/proof-en-light.svg" alt="Above: the check node --test ferry is new. Somebody allows it to run, and it has to pass three times in a row on the same state; only then it counts and guards the folder ferry. Small faults planted in the code show how much it notices: it finds 9 of 10. Below: the work of ferry-t23-claude is joined with today’s main line in an empty folder, the check runs there with 36 tests, and an agent of another model judges what no command can. Together they are the proof: which state, which check, which run, whose word. If one file changes, it is void. A test that fails sends the work back with its reason." width="100%">
  </picture><br>
  <em>A check must prove stability before gating merges; every proof binds verdicts to the exact submitted state.</em>
</p>

## What a proof is

A task transitions to `landing` only when every condition on its sheet has a passing verdict tied to the exact submitted state. Condition sheets accept up to 30 top-level conditions (200 expanded leaves with rubrics).

| Condition kind | Executed where | Independence rule |
| --- | --- | --- |
| Command condition | Clean isolated checkout on a compute slot | Never runs inside the author's worktree |
| Sentence condition | Reviewer session (or human when required) | Excludes the author and adjacent-task authors; uses a different model family unless `single` mode is enabled |

```sh
swarm proof show T32
```

```text
P6  met  task/T32  round 2
unit: node unit.mjs
  pass  hub  R5
clear: A reader can tell how distances are converted.
  pass  core-t32-play-2  Three grid squares now span six map units; the multiplier reads directly as the scale.  map.mjs:2
```

A missing verdict never defaults to pass. Overriding a failing condition requires a recorded human reason, and the proof remains marked as an override rather than a pass. Evidence references passed via `--saw` are pinned for 14 days on pass and 365 days on fail.

## Add a check

```sh
swarm check add 'unit: `npm test` → failed == 0 (read tests)' --zone harbour --covers src/
swarm check allow C1
swarm check list
```

```text
C1  unit  on  land  harbour
```

### Check stability lifecycle

`modules/check/steady.mjs` tracks every independent run (distinct run ID and seed) so flaky tests cannot silently block merges or mask real regressions:

| State | Entry condition | Exit condition |
| --- | --- | --- |
| `new` | Registered and approved via `swarm check allow` | Transitions to `on` after 3 consecutive independent passes on the same environment digest and input |
| `on` | Active merge gate for covered paths | Moves to `aside` (30 days) after 3 flip incidents within 7 days, or flip rate above 20% across 10+ runs |
| `aside` | Quarantined from blocking merges | Returns to `on` after 20 consecutive independent passes on the same environment digest |
| `off` | Manually disabled | Re-enabled explicitly |

Use `swarm check try C1` to plant small faults in files matched by `--covers` and measure detection rate; inspect results with `swarm check show C1 --faults`. When a joined branch fails a check, the hub compares candidate runs against control runs on the base tip using Fisher's exact test to separate regressions from trunk flakiness.

### Output readers

`modules/check/store.mjs` defines typed fact readers for common test and formal-verification tools:

| Reader | Extracted facts |
| --- | --- |
| `tests` / `junit` | Structured test pass/fail/skip counts |
| `cover` | `lines`, `branches`, `changed` coverage metrics |
| `lean` | `required`, `axioms`, `foreign` proof-audit metrics |
| `tla` | `states`, `distinct`, `depth`, `left`, `broken` model-check stats |
| `smt` | `unsat`, `sat`, `open`, `consistent` solver metrics |

## Run something heavy

```sh
swarm run --minutes 5 --memory 4 -- npm test
swarm run list
```

```text
R4  failed  core  1 s
R3  passed  core  3 s
```

`swarm run` reserves a machine slot against declared CPU, memory, and wall-time limits, queues when the host is saturated, and terminates the process group if limits are exceeded. Twenty concurrent agents share host capacity instead of launching twenty overlapping test suites.

## How changes are merged

Verified tasks enter a per-repository merge queue (`modules/repo/queue.mjs`). The hub integrates up to 8 compatible tasks onto the latest target branch inside a clean workspace, runs covered checks on the combined tree, and advances the target only if every check passes.

| Queue rule | Behavior |
| --- | --- |
| Default batch size | Up to 8 tasks joined and tested together |
| Protected repositories | `single` mode integrates 1 task at a time |
| Batch failure | Splits and isolates the offending task; only that task returns to `doing` |
| Output target | Writes `refs/swarm/main` locally or opens GitHub pull requests |

```sh
swarm repo set harbour --path ~/code/harbour --base main --remote owner/harbour --pulls open
swarm repo show --zone harbour
```

For GitHub integration, store a personal access token as secret `github` and bind it to the repository scope:

| Token type | Required scopes |
| --- | --- |
| Classic PAT | `repo` |
| Fine-grained PAT | `Contents` (RW), `Pull requests` (RW), `Issues` (RW), `Checks` (R), `Commit statuses` (R), `Administration` (R for protected branches) |

```sh
swarm key add github --unchecked
swarm secret allow github --zone harbour --for repo/harbour/default/github
```

Tasks can gate merging on external review or CI state with `swarm task set T12 --line 'before: ci and approved >= 1'`.

## Undo a change

```sh
swarm repo revert T32 "The old scale was right after all"
```

Reverting creates a new compensating commit and sends it through the normal check and merge pipeline. History is never force-pushed or rewritten.
