# Give a request and follow it

English | [简体中文](request.zh-CN.md) | [All tutorials](../README.md)

This tutorial takes a request from numbered points through automated planning, execution, verification, mid-flight revision, branch integration, and final acceptance. Example responses come from `swarm demo`.

| Item | Details |
| --- | --- |
| Time | ~15 minutes |
| Prerequisites | A running board with [connected agents](connect.md) and a local Git repository |
| Previous / Next | [Connect your agents](connect.md) / [Answer and decide](answer.md) |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/way-en-dark.webp">
    <img src="../assets/plates/way-en-light.webp" alt="Four windows. Upper left: the window for a new request with three numbered points. Right: the plan made of it, 34 tasks in chains, 22 of them done. Lower left: the three conditions of one task, all met, with what the testers wrote. Below: the way of that task as Git draws it: round 1, sent back after a test, round 2, joined the main line." width="100%">
  </picture><br>
  <em>From three pasted points to code on the main line.</em>
</p>

## 1. Create a zone and bind a repository

Open a project zone and attach it to your Git repository:

```sh
swarm zone open harbour "Harbour map" --goal "A map from the ferry into town"
swarm repo set harbour --path ~/code/harbour --base main
```

Expected output:

```text
harbour is open: Harbour map
harbour/default tracks main
```

> **Under the hood:** A zone groups tasks, files, permissions, and agents. Agents never edit your working tree directly: the hub creates isolated Git worktrees from the tracked base branch and merges results onto `refs/swarm/main`.

## 2. Register and approve a verification check

Add a shell check command and explicitly approve it:

```sh
swarm check add 'unit: `npm test` → failed == 0 (read tests)' --zone harbour
swarm check allow C1
```

This command runs on a clean checkout of every candidate change before merge. Explicit approval is required because the command executes on your computer. After approval, the hub runs three baseline checks in the background before moving the check state from `new` to `on` (verify with `swarm check list`). Projects without automated tests can skip this step and rely on independent agent judgement.

## 3. Submit a numbered request

In the web UI, press `N` and paste a numbered list; each line becomes an individually tracked requirement point:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/points-en-dark.webp">
    <img src="../assets/steps/points-en-light.webp" alt="The window for a new request with three numbered lines pasted into it; below them the three points that it becomes, and the button Hand it in." width="768">
  </picture>
</p>

From the terminal:

```sh
swarm order "1. Double the map scale.
2. Label the markers.
3. Explain the legend." --zone harbour
```

Expected output:

```text
T2 goes to the planner
```

Describe desired outcomes rather than implementation steps, keeping separately judged items on separate lines. Omit `--zone` to let the planner select or open zones from the task book. Add `--look` to inspect the proposed plan and new zones before work starts.

## 4. Read and validate the plan

Steps 4–6 inspect the completed `swarm demo` board (zones `core` and `atlas`, request `T2`, task `T32`, chain `T36`). On the `harbour` board from step 1, your first request is `T1`, its plan lives at `harbour:/plans/T1.md`, and you can list your IDs with `swarm task list --all`.

```sh
swarm read core:/plans/T2.md
swarm task list --all --chain T36
```

Expected output:

```text
T2   done  core   Double the map scale.
T34  done  atlas  Explain the legend     atlas-t34-play
T35  done  atlas  Check the route        atlas-t35-play
T36  done  atlas  Make a pocket index    atlas-t36-play
```

In `swarm demo`, the planner stores the book under `core` and assigns legend tasks to `atlas`. When the first draft omitted a task for point 3, the hub rejected it with `no task covers point 3`. You can also author a task book manually, validate it with `swarm plan check book.md --request T2` (exits `2` on missing coverage or invalid lines), and submit it with `swarm plan load book.md --request T2`.

Work begins immediately once a plan passes validation. On the web UI, **Tasks** shows the request as dependency chains:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/plan-en-dark.webp">
    <img src="../assets/steps/plan-en-light.webp" alt="The tasks of a request with three points: 22 of 34 done. The chains of the zone Step-free paths stand below each other: finished tasks with a gold mark, one that is being tested, and behind it two that wait for the person's answer." width="100%">
  </picture>
</p>

## 5. Inspect task evidence

Inspect a task record and its verification proof (replace `T32` with an ID from `swarm task list --all` on your own board; run numbers such as `R5` vary):

```sh
swarm task show T32
swarm proof show T32
```

Expected output:

```text
P6  met  task/T32  round 2
unit: node unit.mjs
  pass  hub  R5
clear: A reader can tell how distances are converted.
  pass  core-t32-play-2  Three grid squares now span six map units; the multiplier reads directly as the scale.  map.mjs:2
```

> **Under the hood:** Proof records bind both deterministic command output (executed directly by the hub) and qualitative reviews (assigned by excluding the task's author and author model family). Every round remains recorded, so reviewers see prior failures and line-level evidence.

In the web UI, these conditions appear on the task page under **Done when**:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/proved-en-dark.webp">
    <img src="../assets/steps/proved-en-light.webp" alt="The conditions of a task, three of three met: the unit tests by a command, 36 passed, and two sentences judged by a tester, each with what he saw." width="332">
  </picture>
</p>

## 6. Revise requirements mid-flight

Update an existing point, append a new one, or strike one (using `T2` from `swarm demo`, or `T1` on `harbour`):

```sh
swarm point set T2 3 "Explain the legend and both symbols." --base 1
swarm order "Say when the kiosk opens" --request T2
swarm point drop T2 2 "The labels stay as they are" --base 1
```

Expected output:

```text
core-2 point 3@2 updated
```

All three commands work before or after a plan loads, and `swarm task show T2` displays the updated wording and version immediately.

> **Under the hood:** `--base` enforces optimistic concurrency control so concurrent edits never overwrite each other silently. Affected active tasks receive revision notices, completed tasks are flagged for re-verification, and open acceptance notices are withdrawn until revised work finishes. Accepted points cannot be changed with `point set` or `point drop`; reopen them with `swarm point reopen T2 3 "…" --base 2` or append a new point with `swarm order "…" --request T2`.

In the web UI, edit points directly below the requirement list on the request page:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/changed-en-dark.webp">
    <img src="../assets/steps/changed-en-light.webp" alt="The points of a request in the words of the person who wrote them, each with how it stands and how many of its tasks are done, and below them a field to add a point or to say what changes." width="860">
  </picture>
</p>

## 7. Merge finished work into your branch

Verified tasks merge sequentially onto the swarm's integration ref. Under **Operations**, **Repositories**, inspect open task branches alongside merged commits:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/joined-en-dark.webp">
    <img src="../assets/steps/joined-en-light.webp" alt="The repository of the zone Map: its main line, whose checks pass, the branches beside it, and below them what joined the main line, with the seconds that the checks took." width="788">
  </picture>
</p>

Review and merge `refs/swarm/main` like any colleague branch:

```sh
git log --oneline --graph refs/swarm/main
git diff main...refs/swarm/main
git merge refs/swarm/main
```

Expected output:

```text
*   c875f9f core-7: Mark north on the chart
*   7eb3a78 core-3: Name the chart
*   7a06484 coastline/zoom: Double the scale
* 4183e6b Start a map
```

To let the hub fast-forward your target branch automatically when it is not checked out anywhere and has not diverged, run `swarm repo set harbour --path ~/code/harbour --base main --into main`. While `main` is checked out, the hub updates only `refs/swarm/main` and reminds you to run `git merge --ff-only refs/swarm/main`. Inspect repository state anytime with `swarm repo show --zone harbour`. For GitHub pull requests, add `--remote owner/name --pulls open`.

## 8. Accept the finished request

Once every requirement point finishes, the request appears under **For you** without waiting for unrelated subtasks. Accept all points or return individual points with feedback (figures beside each point indicate satisfied checks):

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/accepted-en-dark.webp">
    <img src="../assets/steps/accepted-en-light.webp" alt="The finished request under For you: its three points, each with the checks that hold and an arrow to send it back, a field for a word of one's own, and the buttons Accept, Ask back, Later and Pass on." width="804">
  </picture>
</p>

To inspect and accept from an interactive local terminal:

```sh
swarm notice show N1
swarm settle N1 accept
```

To send a single point back for rework: `swarm settle N1 back --point "1=Explain both symbols"`. Sensitive approvals (spending, outbound sends, permissions) require confirmation in the signed-in browser (`swarm open N1`), or `swarm agent allow` for local permission prompts.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Check stays in `new` after adding | Not yet approved, or baseline runs still in progress | Run `swarm check allow <id>` and check status with `swarm check list` |
| Plan rejected with `no task covers point N` | One or more request points lack an assigned task | Add the missing task line and validate with `swarm plan check book.md --request <id>` |
| `point set` fails with version mismatch | Another edit incremented the point version | Run `swarm task show <id>` and pass the current version to `--base` |
| `main` did not advance after merge | Branch is currently checked out or has diverged | Run `git merge --ff-only refs/swarm/main` or resolve divergence manually |

## Next steps

- **Previous / Next:** [Connect your agents](connect.md) / [Answer and decide](answer.md).
- **Architecture:** [Chapter 2: Requests and tasks](../wiki/02-requests-and-tasks.md) and [Chapter 3: Checks and merging](../wiki/03-checks-and-landing.md).
- **API reference:** [Commands](../commands.md) and [HTTP addresses](../http.md).
