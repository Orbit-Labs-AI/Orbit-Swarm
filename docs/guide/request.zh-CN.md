# 提出需求并跟到底

[English](request.md) | 简体中文 | [全部教程](../README.zh-CN.md#教程)

写给已经[接入 Agent](connect.zh-CN.md)、项目放在 Git 里的人。照做以后，你的需求有了计划，做完了，检查过，也合并了；中途你改过一次主意，最后的成果在你自己的分支里。这里显示的答复来自 `swarm demo` 里的那份需求。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/way-zh-dark.webp">
    <img src="../assets/plates/way-zh-light.webp" alt="四个窗口。左上：新建需求的窗口，里面有三条编号的需求。右：由此生成的计划，34 个任务排成链，已完成 22 个。左下：其中一个任务的三条完成条件，全部满足，附测试员的说明。下：这个任务的经过，像 Git 那样画出：第 1 轮，测试后退回，第 2 轮，合入主线。" width="100%">
  </picture><br>
  <em>从粘贴的三条需求，到合入主线的代码。</em>
</p>

## 1. 给项目一个分区

```sh
swarm zone open harbour "海港地图" --goal "从渡轮走到镇上的地图"
swarm repo set harbour --path ~/code/harbour --base main
```

```text
harbour is open: 海港地图
harbour/default tracks main
```

分区是工作的一部分，有自己的 Agent。第二行写明它对应哪个仓库。服务器在副本上工作，你自己的工作目录保持原样。

## 2. 写明项目怎样检查

```sh
swarm check add 'unit: `npm test` → failed == 0 (read tests)' --zone harbour
swarm check allow C1
```

每次改动合并之前，都会在干净的副本上运行这条命令。它在你的电脑上执行，所以要由你允许。允许之后，服务器会在后台跑三次基线检查，通过后状态才会从 `new` 变为 `on`（可以用 `swarm check list` 查看）。没有测试的项目也可以不写，这时由别的 Agent 来判断。

## 3. 写下你想要什么

在网页上按 N，把清单贴进去，每一行就成为一条带编号的要求：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/points-zh-dark.webp">
    <img src="../assets/steps/points-zh-light.webp" alt="新建需求的窗口，里面贴了三行带编号的内容，下面列出将拆成的三条要求，还有“提交需求”按钮。" width="768">
  </picture>
</p>

在终端里：

```sh
swarm order "1. 把地图比例尺放大一倍。
2. 标注码头。
3. 解释图例。" --zone harbour
```

```text
T2 goes to the planner
```

写你想得到什么，不必写怎样做；打算分开验收的内容，各写一行。也可以省略 `--zone`，让规划 Agent 按任务书选择或新建分区；如果想在开工前先看计划和将要新建的分区，加上 `--look`。

## 4. 读计划

```sh
swarm read core:/plans/T2.md
swarm task list --all --chain T36
```

```text
T2   done  core   把地图比例尺放大一倍。
T34  done  atlas  解释图例  atlas-t34-play
T35  done  atlas  核对路线  atlas-t35-play
T36  done  atlas  做一份袖珍索引  atlas-t36-play
```

上面的命令读取的是 `swarm demo` 里的示例需求，规划 Agent 把任务书放在 `core`，并在 `atlas` 里添加了图例任务。在第 1 步建好的 `harbour` 看板上，你的第一条需求是 `T1`，任务书在 `harbour:/plans/T1.md`。演示里的第一稿没有任务负责第三条，服务器拒绝了它：“no task covers point 3”。你也可以自己写任务书，先用 `swarm plan check book.md --request T2` 检查（漏掉要求或有语法错误时会返回退出码 2），再用 `swarm plan load book.md --request T2` 载入。计划一被接受，工作就开始。你不必批准，但可以随时阅读和提出意见。在网页上，**任务**把一份需求画成一条条链，看得出哪些已经完成，谁在工作，什么在等什么：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/plan-zh-dark.webp">
    <img src="../assets/steps/plan-zh-light.webp" alt="一份有三条要求的需求，34 个任务完成了 22 个。“无障碍路线”分区的几条链上下排开：完成的任务带金色标记，一个正在测试，后面两个在等人的答复。" width="100%">
  </picture>
</p>

## 5. 看一个任务

```sh
swarm task show T32
swarm proof show T32
```

```text
P6  met  task/T32  round 2
unit: node unit.mjs
  pass  hub  R5
clear: 读者看得出距离是怎样换算的。
  pass  core-t32-play-2  三个方格现在是六个地图单位，乘数就是比例，一看就懂。  map.mjs:2
```

这是第二轮。第一轮测试没有通过，任务带着原因退回给作者。第二个条件没法用命令测试，所以由另一个 Agent 读过改动，并写明在哪一行看到的。在任务页上，这些写在**完成条件**里：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/proved-zh-dark.webp">
    <img src="../assets/steps/proved-zh-light.webp" alt="一个任务的完成条件，三条全部满足：单元测试由命令检查，36 项通过；另外两句话由测试员判断，各自写明看到了什么。" width="332">
  </picture>
</p>

## 6. 改主意

```sh
swarm point set T2 3 "解释图例和两种符号。" --base 1
swarm order "注明售货亭几点开门" --request T2
swarm point drop T2 2 "标注保持现在的样子" --base 1
```

```text
core-2 point 3@2 updated
```

第一行修改一条要求，第二行增加一条，第三行划掉一条。计划载入前后都可以直接执行这三条命令，`swarm task show T2` 会立刻显示最新的要求和版本号。`--base` 是你读过的版本，这样就不会覆盖别人刚做的修改。相关的任务会收到通知，已经完成的任务会提醒负责人按新要求核对，已打开的验收通知也会自动撤回，等修订完成后再重新发给你。已经验收的要求不能被 `point set` 或 `point drop` 静默改动：请用 `swarm point reopen T2 3 "…" --base 2` 退回修改，或用 `swarm order "…" --request T2` 新增一条要求。在网页上，直接写在需求页那几条要求的下面：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/changed-zh-dark.webp">
    <img src="../assets/steps/changed-zh-light.webp" alt="需求页上的三条要求，保留提出者的原话，各自写明现在进行到哪一步、几个任务里完成了几个；下面一栏可以增加一条，或者写明要改什么。" width="860">
  </picture>
</p>

## 7. 把成果拿过来

通过的成果会合并在一起。**运行**的**代码库**里，看得到哪些还在各自的分支上，哪些已经合入主线：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/joined-zh-dark.webp">
    <img src="../assets/steps/joined-zh-light.webp" alt="“地图”分区的代码库：主线的检查全部通过，旁边是各个分支，下面是已经合入主线的任务，以及检查用了几秒。" width="788">
  </picture>
</p>

它们放在你的仓库里，和你自己的分支分开。像看同事的分支那样看一遍，满意了再合并：

```sh
git log --oneline --graph refs/swarm/main
git diff main...refs/swarm/main
git merge refs/swarm/main
```

```text
*   c3e9367 core-7: 标出地图北向
*   f04a884 core-3: 为地图命名
*   d880bf3 coastline/zoom: 把比例尺放大一倍
* 4183e6b 开始画地图
```

如果希望自己的分支在没有被任何工作目录检出且未分叉时自动快进，就用 `swarm repo set harbour --path ~/code/harbour --base main --into main` 说明。当 `main` 正被检出时，服务器仍只更新 `refs/swarm/main` 而不改动你的工作目录，并提醒你运行 `git merge --ff-only refs/swarm/main`。随时可以运行 `swarm repo show --zone harbour` 查看路径、目标引用和送达状态。项目在 GitHub 上时，`--remote owner/name --pulls open` 会把任务变成合并请求。

## 8. 验收

只要所有要求都已完成，这份需求就会立刻出现在**待你处理**里，不必等其他未关联要求的子任务结束。可以全部接受，也可以写一句话退回其中一条，之后只重做这一条。每条要求旁边的数字，是它的检查里有几项成立。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/accepted-zh-dark.webp">
    <img src="../assets/steps/accepted-zh-light.webp" alt="“待你处理”里已经完成的需求：三条要求，各自写着有几项检查成立，右边的箭头可以退回这一条，下面可以补充说明，按钮是通过、反问、稍后和转给别人。" width="804">
  </picture>
</p>

也可以在交互式本地终端里直接查看并验收：

```sh
swarm notice show N1
swarm settle N1 accept
```

如果只退回其中一条，写上编号和原因：`swarm settle N1 back --point "1=说明两种符号"`。涉及支出、对外发送或权限等敏感批准项仍在已登录的浏览器中确认（`swarm open N1`），本地权限请求也可以用 `swarm agent allow` 处理。

任务和计划见 [Wiki 第 2 章](../wiki/02-requests-and-tasks.zh-CN.md)，检查和合并见[第 3 章](../wiki/03-checks-and-landing.zh-CN.md)。
