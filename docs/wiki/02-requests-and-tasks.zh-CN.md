# 2. 需求与任务

[English](02-requests-and-tasks.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

写给想知道自己的需求会经历什么，或者想自己写计划的人。读完以后，你看得懂计划，知道任务为什么等待或退回，也会写一个重复到数值达标为止的任务。网页上的操作见[提出需求并跟到底](../guide/request.zh-CN.md)。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/task-zh-dark.svg">
    <img src="../assets/diagrams/task-zh-light.svg" alt="六个状态从左到右：等待前置、可开始、进行中、测试中、合入中、已完成。有一条条件不成立，就从测试退回作者，进入下一轮；和主线对不上，从合入退回；事后补充条件，已完成的任务会重新测试。没有结束的任务都可以转为已暂停或已取消：三轮不成或预算用完时暂停，原因消除后从原处继续。" width="100%">
  </picture><br>
  <em>任务沿一条线前进，三种情况会使它退回。</em>
</p>

## 从需求到任务

需求保留你的原话。每一行是一条要求，每次修改都有新的版本。规划的 Agent 写一份任务书，每个任务都写明它为哪几条要求工作。任务书生效之前，服务器会先读一遍：有一条要求没有任务负责、任务在等它自己，或者有一个条件谁也没法检查，都不会被接受，并指出在哪一行。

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

`###` 表示顶层任务或模块，`####` 表示该模块下的子任务。`swarm guide swarm-plan` 会显示完整的格式。人也可以自己写任务书，先用 `swarm plan check book.md --request T2` 检查（出错时退出码为 2），再用 `swarm plan load book.md --request T2` 载入。所有要求一完成，就会立刻提供验收。

## 任务为什么不动

不动的任务总会写明原因，在它的页面上能看到，用 `swarm dispatch show T34` 也能查：要等另一个任务，没有账户空出位置，只有某个模型可以做，或者你让它停下了。往回走的路和往前走的路一样明确。有条件不成立，任务就带着发现的问题退回给作者，进入下一轮；和主线合不到一起，也从那里退回；事后补充了条件，已经完成的任务会重新检查。

## 重复做，直到达标

一个任务或一整组任务可以重复做，直到某个条件成立。在海港地图里，就是要在 200 毫秒内算出路线：

```text
### fast: A route within 200 ms
until: speed.p95 < 200ms
most: 4
budget: $30
```

每一轮都留下数值。最后一轮还不达标，它就停下来问你，不会一直做下去。任务之间的箭头从不往回指，所以先后顺序、最长的链和进度任何时候都算得出来。

## 和计划有关的命令

```sh
swarm task list
swarm task graph
swarm task chain T35
swarm module list
swarm task add "连续放大两次以后比例不对" --zone core --type fix --tags bug
```

```text
35 open tasks, 3 steps deep
The longest chain: T34 → T35 → T36
Can begin now:
- T34 [ready] key: Explain the legend, 6 behind it
```

在网页上点一个任务，它前后的任务都会亮起来；点标题才打开。按模块、按分区、按 Agent、按状态和按单条链看到的，是同一批任务。标签写明是哪类工作，[自己写的类型](../guide/types.zh-CN.md)还可以要求填写更多内容。
