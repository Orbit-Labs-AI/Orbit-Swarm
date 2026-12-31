# 3. 检查与合并

[English](03-checks-and-landing.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

写给想知道“完成”到底靠不靠得住的人。读完以后，你知道依据由什么组成，怎样增加自己的检查，以及合并之后怎样撤回。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/proof-zh-dark.svg">
    <img src="../assets/diagrams/proof-zh-light.svg" alt="上面：检查 node --test ferry 是新登记的。先要有人允许它运行，再在同一状态下连续三次通过，这才算数，开始守护 ferry 文件夹。往代码里植入小缺陷，可以看出它有多灵敏：10 处找出 9 处。下面：ferry-t23-claude 的成果在空文件夹里与当天的主线合并，检查在那里运行 36 项测试，命令判断不了的由另一种模型的 Agent 判断。两者合起来就是证明：哪个状态、哪项检查、哪次运行、谁的结论。有一个文件改动，证明就作废。没有通过就带着原因退回。" width="100%">
  </picture><br>
  <em>一项检查先要证明自己可靠，才能用来证明别的。</em>
</p>

## 依据是什么

每个条件对交上来的那个状态都有通过的结论，任务才算完成。条件要么是一条命令，要么是一句话。命令在干净的副本上运行，从不在作者的文件夹里运行。那句话由没有参与这项工作的 Agent 来判断，尽可能用另一家的模型，而且要写明看到了什么、在哪里看到的：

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

没有结论不等于通过。有条件不成立而你仍然接受时，会连同你的理由记下来，不会因此变成通过。

## 增加一项检查

```sh
swarm check add 'unit: `npm test` → failed == 0 (read tests)' --zone harbour --covers src/
swarm check allow C1
swarm check list
```

```text
C1  unit  on  land  harbour
```

新的检查先处于 `new` 状态，必须在同一个状态上连续通过三次才会变为 `on` 开始算数，因为偶尔失败的测试会掩盖真正有问题的那一个。`swarm check try C1` 会往 `--covers` 指定的源文件里植入小缺陷，看它能发现几个（用 `swarm check show C1 --faults` 查看结果）。括号里的词写明怎样读输出：普通的测试输出、JUnit、JSON、覆盖率，或者 Lean、TLA+、Dafny 和 SMT 证明工具的答案。

## 运行耗时的命令

```sh
swarm run --minutes 5 --memory 4 -- npm test
swarm run list
```

```text
R4  failed  core  1 s
R3  passed  core  3 s
```

每次运行按你写的限度占用机器上的一个位置，没有空位就等，超出限度就结束。这样，二十个 Agent 不会同时启动二十套测试。

## 怎样合并

通过的任务排成一队。服务器每次最多取八个，在空文件夹里和最新的主线合在一起，对合并后的结果运行检查，然后才移动主线。整组没有通过时，它会找出合不来的那个任务，只退回这一个。成果放在你仓库的 `refs/swarm/main` 里，也可以在 GitHub 上做成合并请求，由分区的设置决定：

```sh
swarm repo set harbour --path ~/code/harbour --base main --remote owner/harbour --pulls open
swarm repo show --zone harbour
```

连接 GitHub 需要把个人访问令牌存为密钥 `github` 并授权给该仓库使用（经典令牌需 `repo` 权限；细粒度令牌需 `Contents` 读写、`Pull requests` 读写、`Issues` 读写、`Checks` 与 `Commit statuses` 只读；若启用受保护分支，另需 `Administration` 只读）：

```sh
swarm key add github --unchecked
swarm secret allow github --zone harbour --for repo/harbour/default/github
```

任务还可以要求合并请求得到批准，或者 GitHub 的检查全部通过：`swarm task set T12 --line 'before: ci and approved >= 1'`。

## 撤回改动

```sh
swarm repo revert T32 "原来的比例是对的"
```

这会产生一个抵消原改动的新改动，它同样要通过检查。历史不会被改写。
