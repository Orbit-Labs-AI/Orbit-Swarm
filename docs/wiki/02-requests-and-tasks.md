# 2. Requests and tasks

English | [简体中文](02-requests-and-tasks.zh-CN.md) | [All chapters](../README.md#wiki)

This chapter documents how a human request becomes a validated task graph, the 8-state task lifecycle, iterative refinement loops, and dependency inspection commands. For step-by-step UI usage, see [Give a request and follow it](../guide/request.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/task-en-dark.svg">
    <img src="../assets/diagrams/task-en-light.svg" alt="Six states from left to right: waiting, ready, in progress, in test, landing, done. A condition that fails sends it from the test back to its author for the next round. If it no longer fits the main line, it goes back from landing. If somebody adds a condition later, a finished task is tested again. Any state that isn't over can turn into on hold or dropped: on hold after three rounds or when its budget is used up, and it goes on from the same place when the reason is gone." width="100%">
  </picture><br>
  <em>Tasks advance along one DAG-ordered path; failed checks, merge conflicts, or new conditions return them cleanly.</em>
</p>

## From the request to the tasks

A request stores your exact words as versioned points; editing a line bumps that point's version. A planner turns those points into a task book where every task declares the points it covers. Before loading a book, the hub validates it statically and rejects uncovered points, dependency cycles, or unverifiable conditions with the exact line number.

```text
### coastline: Print the harbour map
why: Keep map distances and labels in step.
done: chart: Both piers can be located without a key.
#### zoom: Double the scale
areas: map.mjs
tags: feature
budget: 200k tokens, 2 h
why: Make nearby piers easier to tell apart.
covers: 1
done when:
- check: unit
- clear: A reader can tell how distances are converted.
```

| Directive | Scope | Purpose |
| --- | --- | --- |
| `### id: title` | Top-level | Declares a module or parent task |
| `#### id: title` | Nested | Declares a subtask inside the enclosing `###` block |
| `why:` | Task | Rationale preserved for reviewers and future rounds |
| `areas:` | Task | Files or directories the task expects to touch |
| `tags:` | Task | Labels used by dispatch preference rules |
| `budget:` | Task | Token, time, or dollar ceiling for this item |
| `covers:` | Subtask | Request point number(s) satisfied when done |
| `done:` / `done when:` | Task | Machine-run checks or independent sentence conditions |
| `until:` / `most:` | Loop | Stopping expression and maximum iteration count |

Run `swarm guide swarm-plan` for the complete grammar. To author and load a book manually, run `swarm plan check book.md --request T2` (exit `2` on validation errors) followed by `swarm plan load book.md --request T2`. When every point reaches `done`, the request enters human acceptance.

### Task state machine

`modules/task.mjs` defines eight task states. Dependencies form a strict directed acyclic graph (DAG), so topological order, critical path, and completion ratios are always well-defined.

| State | Meaning | Normal next state | Return / exit path |
| --- | --- | --- | --- |
| `waiting` | One or more prerequisite tasks are incomplete | `ready` | `held`, `dropped` |
| `ready` | Prerequisites met; eligible for dispatch | `doing` | `held`, `dropped` |
| `doing` | Assigned to an author session | `verify` | `held`, `dropped` |
| `verify` | Submitted; running command checks and independent review | `landing` | `doing` (failed condition), `held`, `dropped` |
| `landing` | Queued for integration into the zone's target branch | `done` | `doing` (merge conflict or batch failure), `held` |
| `done` | Proof met and merged (when repository-backed) | — | `verify` (new condition added later) |
| `held` | Paused pending budget, retry limit, or human decision | Resumes prior state | `dropped` |
| `dropped` | Cancelled permanently; retained for audit history | — | — |

## Why a task stands still

Blocked tasks always expose a deterministic explanation on their page and through `swarm dispatch show T34`.

| Common cause | Where it appears | Typical resolution |
| --- | --- | --- |
| Unfinished prerequisite | Task dependency view and `dispatch show` | Finish or drop the blocking task |
| No eligible account or quota | Dispatch report and **Operations** | Wait for window reset or add an account |
| Model or preference restriction | `swarm prefer list` | Adjust rule or connect a matching harness |
| Retry or budget ceiling hit | State `held` and notice under **For you** | Inspect findings, raise ceiling, or resume |
| Explicit halt | `swarm halt list` | Clear with `swarm halt --off` |

On return from `verify` or `landing`, the task keeps its round counter and attaches the exact failure output or conflict summary so the next attempt builds directly on what failed.

## Repeat until it is good enough

A task or parent group can iterate against a quantitative target until its expression evaluates true or its cap stops it:

```text
### fast: A route within 200 ms
until: speed.p95 < 200ms
most: 4
budget: $30
```

Each round records its measured metrics and cost. If `most` or `budget` is reached before `until` passes, the task transitions to `held` and escalates rather than looping indefinitely. Because DAG edges never point backward, iteration stays scoped inside the task node.

## Commands for the plan

```sh
swarm task list
swarm task graph
swarm task chain T35
swarm module list
swarm task add "The scale is off after zooming twice" --zone core --type fix --tags bug
```

```text
35 open tasks, 3 steps deep
The longest chain: T34 → T35 → T36
Can begin now:
- T34 [ready] key: Explain the legend, 6 behind it
```

On the task graph page, selecting a task highlights its full upstream and downstream chain; clicking its title opens its specification, rounds, and proof. Modules, zones, agents, states, and single chains are projections over the same table. Custom [task types](../guide/types.md) can enforce additional required fields and acceptance rules.
