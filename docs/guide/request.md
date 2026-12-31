# Give a request and follow it

English | [简体中文](request.zh-CN.md) | [All tutorials](../README.md#tutorials)

For whoever has [connected an agent](connect.md) and has a project in Git. Afterwards your request has been planned, worked on, checked and merged, you have changed your mind about one point on the way, and the result is in your own branch. The answers shown here are those of the request in `swarm demo`.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/way-en-dark.webp">
    <img src="../assets/plates/way-en-light.webp" alt="Four windows. Upper left: the window for a new request with three numbered points. Right: the plan made of it, 34 tasks in chains, 22 of them done. Lower left: the three conditions of one task, all met, with what the testers wrote. Below: the way of that task as Git draws it: round 1, sent back after a test, round 2, joined the main line." width="100%">
  </picture><br>
  <em>From three pasted points to code on the main line.</em>
</p>

## 1. Give the project a place

```sh
swarm zone open harbour "Harbour map" --goal "A map from the ferry into town"
swarm repo set harbour --path ~/code/harbour --base main
```

```text
harbour is open: Harbour map
harbour/default tracks main
```

A zone is a part of the work with agents of its own. The second line says which repository belongs to it. The server works on a copy: your own checkout stays as it is.

## 2. Say how the project is checked

```sh
swarm check add 'unit: `npm test` → failed == 0 (read tests)' --zone harbour
swarm check allow C1
```

This command runs on a clean copy of every change before it is merged. You allow it, because it is run on your computer. After you allow it, the server runs three baseline checks in the background before its state moves from `new` to `on` (check with `swarm check list`). Projects without tests can do without; then other agents judge what was done.

## 3. Write what you want

On the page press N and paste your list; each line becomes a point with a number:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/points-en-dark.webp">
    <img src="../assets/steps/points-en-light.webp" alt="The window for a new request with three numbered lines pasted into it; below them the three points that it becomes, and the button Hand it in." width="768">
  </picture>
</p>

In the terminal:

```sh
swarm order "1. Double the map scale.
2. Label the markers.
3. Explain the legend." --zone harbour
```

```text
T2 goes to the planner
```

Write what you want to have, not how it is made, and put things that you will judge separately on lines of their own. You can also omit `--zone` and let the planner choose or open zones from the task book; pass `--look` if you want to review the plan and any new zones before work starts.

## 4. Read the plan

```sh
swarm read core:/plans/T2.md
swarm task list --all --chain T36
```

```text
T2   done  core   Double the map scale.
T34  done  atlas  Explain the legend     atlas-t34-play
T35  done  atlas  Check the route        atlas-t35-play
T36  done  atlas  Make a pocket index    atlas-t36-play
```

The commands above read the example request in `swarm demo`, where the planner puts its book under `core` and adds legend tasks in `atlas`. On the `harbour` board from step 1, your first request is `T1` and its book lives at `harbour:/plans/T1.md`. The first draft in the demo had no task for the third point, and the server refused it: “no task covers point 3”. You can also write a book yourself, check it with `swarm plan check book.md --request T2` (which exits 2 if a point is missing or a line is invalid), and load it with `swarm plan load book.md --request T2`. Work begins as soon as the plan is accepted. You don't have to approve it, but you can read along and object. On the page, **Tasks** shows a request as chains, so that you see what is done, who is at work and what waits for what:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/plan-en-dark.webp">
    <img src="../assets/steps/plan-en-light.webp" alt="The tasks of a request with three points: 22 of 34 done. The chains of the zone Step-free paths stand below each other: finished tasks with a gold mark, one that is being tested, and behind it two that wait for the person's answer." width="100%">
  </picture>
</p>

## 5. Look at one task

```sh
swarm task show T32
swarm proof show T32
```

```text
P6  met  task/T32  round 2
unit: node unit.mjs
  pass  hub  R5
clear: A reader can tell how distances are converted.
  pass  core-t32-play-2  Three grid squares now span six map units; the multiplier reads directly as the scale.  map.mjs:2
```

This is the second round. In the first the test had failed, and the task went back to its author with the reason. The second condition can't be tested by a command, so another agent read the change and says at which line he saw it. On the page of a task this stands under **Done when**:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/proved-en-dark.webp">
    <img src="../assets/steps/proved-en-light.webp" alt="The conditions of a task, three of three met: the unit tests by a command, 36 passed, and two sentences judged by a tester, each with what he saw." width="460">
  </picture>
</p>

## 6. Change your mind

```sh
swarm point set T2 3 "Explain the legend and both symbols." --base 1
swarm order "Say when the kiosk opens" --request T2
swarm point drop T2 2 "The labels stay as they are" --base 1
```

```text
core-2 point 3@2 updated
```

The first line changes a point, the second adds one, the third strikes one. All three work both before and after a plan is loaded, and `swarm task show T2` immediately reflects the updated points and versions. `--base` is the version you have read, so that you don't overwrite what somebody else has just changed. Tasks that serve the point hear of it, finished ones are flagged for review against the new wording, and any open acceptance notice is withdrawn until the revised work finishes. Once a point has been accepted, `point set` and `point drop` refuse to alter it silently: send it back for changes with `swarm point reopen T2 3 "…" --base 2` or add a new point with `swarm order "…" --request T2`. On the page of the request you write it below the points:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/changed-en-dark.webp">
    <img src="../assets/steps/changed-en-light.webp" alt="The points of a request in the words of the person who wrote them, each with how it stands and how many of its tasks are done, and below them a field to add a point or to say what changes." width="608">
  </picture>
</p>

## 7. Take the result over

What has passed is merged together. **Operations**, **Repositories** shows what is still on a branch of its own and what has joined the main line:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/joined-en-dark.webp">
    <img src="../assets/steps/joined-en-light.webp" alt="The repository of the zone Map: its main line, whose checks pass, the branches beside it, and below them what joined the main line, with the seconds that the checks took." width="788">
  </picture>
</p>

It lies in your repository, beside your own branches. Look at it like at the branch of a colleague, and take it when you are content:

```sh
git log --oneline --graph refs/swarm/main
git diff main...refs/swarm/main
git merge refs/swarm/main
```

```text
*   c875f9f core-7: Mark north on the chart
*   7eb3a78 core-3: Name the chart
*   7a06484 coastline/zoom: Double the scale
* 4183e6b Start a map
```

If you want your own branch to move forward by itself whenever it is not checked out in any worktree and has not diverged, say so with `swarm repo set harbour --path ~/code/harbour --base main --into main`. While `main` is checked out, the server still updates `refs/swarm/main` without touching your working directory and reminds you to run `git merge --ff-only refs/swarm/main`. Run `swarm repo show --zone harbour` at any time to check the path, target ref and delivery status. For a project on GitHub, `--remote owner/name --pulls open` makes pull requests of the tasks instead.

## 8. Accept it

As soon as every requirement point is done, the request stands under **For you** without waiting for unrelated subtasks. You accept all points or send one back with a sentence; then only this one is worked on again. The figures beside a point say how many of its checks hold.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/accepted-en-dark.webp">
    <img src="../assets/steps/accepted-en-light.webp" alt="The finished request under For you: its three points, each with the checks that hold and an arrow to send it back, a field for a word of one's own, and the buttons Accept, Ask back, Later and Pass on." width="804">
  </picture>
</p>

You can also inspect and accept finished work from an interactive local terminal:

```sh
swarm notice show N1
swarm settle N1 accept
```

To send one point back instead, write its number and reason: `swarm settle N1 back --point "1=Explain both symbols"`. Sensitive approvals (such as spending, outbound sends, or permissions) are confirmed in the signed-in browser (`swarm open N1`), or with `swarm agent allow` for a local permission request.

[Chapter 2](../wiki/02-requests-and-tasks.md) explains tasks and plans, [chapter 3](../wiki/03-checks-and-landing.md) checks and merging.
