# 2. Requests and tasks

English | [简体中文](02-requests-and-tasks.zh-CN.md) | [All chapters](../README.md#wiki)

For whoever wants to know what happens to his request, or writes a plan himself. Afterwards you can read a plan, know why a task waits or comes back, and can write one that is repeated until a figure is reached. The steps on the page are in [Give a request and follow it](../guide/request.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/task-en-dark.svg">
    <img src="../assets/diagrams/task-en-light.svg" alt="Six states from left to right: waiting, ready, in progress, in test, landing, done. A condition that fails sends it from the test back to its author for the next round. If it no longer fits the main line, it goes back from landing. If somebody adds a condition later, a finished task is tested again. Any state that isn't over can turn into on hold or dropped: on hold after three rounds or when its budget is used up, and it goes on from the same place when the reason is gone." width="100%">
  </picture><br>
  <em>A task moves along one line; three things send it back.</em>
</p>

## From the request to the tasks

A request keeps your words. Each line is a point, and each point gets a version whenever it is changed. The planner writes a task book, in which every task names the points it serves. The server reads the book before it counts: a point without a task, a task that waits for itself or a condition that nobody can check is refused, with the line where it stands.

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

`###` introduces a top-level task or module, and `####` introduces a task inside that module. `swarm guide swarm-plan` prints the whole format. A person can write such a book too, check it with `swarm plan check book.md --request T2` (exit code 2 on errors), and load it with `swarm plan load book.md --request T2`. As soon as every point is done, the request is offered for acceptance.

## Why a task stands still

A task that doesn't move always says why, on its page and with `swarm dispatch show T34`: it needs another task first, no account has room, only a certain model may do it, you have halted it. The way back is as well defined as the way forward. If a condition fails, the task returns to its author for the next round, with what was found. If it no longer fits the main line, it returns from there. If you add a condition later, a finished task is checked again.

## Repeat until it is good enough

A task or a whole group can be repeated until a condition holds. In the harbour map this is the route that has to be found within 200 milliseconds:

```text
### fast: A route within 200 ms
until: speed.p95 < 200ms
most: 4
budget: $30
```

Every round leaves its figure. After the last one it stops and asks, instead of going on for ever. The arrows between tasks never lead back, so that the order, the longest chain and the progress can always be worked out.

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

On the page, click a task to light up everything before and after it; click its title to open it. Modules, zones, agents, states and single chains are different views of the same tasks. Tags say what kind of work it is, and a [type](../guide/types.md) of your own can ask for more.
