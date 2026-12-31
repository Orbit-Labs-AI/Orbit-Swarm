# 提出需求并跟到底

[English](request.md) | 简体中文 | [全部教程](../README.zh-CN.md)

本教程带你走完一条需求的完整生命周期：创建分区、绑定代码库、配置自动检查、提交编号需求、校验计划、查看验证证据、中途修改需求、合并分支并完成验收。示例输出取自 `swarm demo`。

| 项目 | 说明 |
| --- | --- |
| 用时 | 约 15 分钟 |
| 前置条件 | 已[接入 Agent](connect.zh-CN.md)的运行中看板，以及一个本地 Git 代码库 |
| 上一篇 / 下一篇 | [接入你的 Agent](connect.zh-CN.md) / [回答与决定](answer.zh-CN.md) |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/way-zh-dark.webp">
    <img src="../assets/plates/way-zh-light.webp" alt="四个窗口。左上：新建需求的窗口，里面有三条编号的需求。右：由此生成的计划，34 个任务排成链，已完成 22 个。左下：其中一个任务的三条完成条件，全部满足，附测试员的说明。下：这个任务的经过，像 Git 那样画出：第 1 轮，测试后退回，第 2 轮，合入主线。" width="100%">
  </picture><br>
  <em>从粘贴的三条需求，到合入主线的代码。</em>
</p>

## 1. 创建分区并绑定代码库

打开一个项目分区，并将其绑定到 Git 代码库：

```sh
swarm zone open harbour "海港地图" --goal "从渡轮走到镇上的地图"
swarm repo set harbour --path ~/code/harbour --base main
```

预期输出：

```text
harbour is open: 海港地图
harbour/default tracks main
```

> **内部机制：** 分区把任务、资料、权限与 Agent 组织在同一边界内。Agent 从不直接改动你的工作目录：调度服务基于目标基准分支创建隔离的 Git worktree，并把通过检查的改动合入 `refs/swarm/main`。

## 2. 添加并批准验证检查

注册一条检查命令并显式批准：

```sh
swarm check add 'unit: `npm test` → failed == 0 (read tests)' --zone harbour
swarm check allow C1
```

每次候选改动合入前，调度服务都会在干净的工作副本上运行该命令。由于命令会在你的机器上执行，必须由你显式批准。批准后，后台会先跑三次基线检查，通过后状态才从 `new` 变为 `on`（用 `swarm check list` 查看）。没有自动测试的项目可以跳过这一步，改由独立 Agent 评审。

## 3. 提交带编号的需求

在网页上按 `N` 并粘贴编号清单，每一行都会成为一条独立跟踪的要求：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/points-zh-dark.webp">
    <img src="../assets/steps/points-zh-light.webp" alt="新建需求的窗口，里面贴了三行带编号的内容，下面列出将拆成的三条要求，还有“提交需求”按钮。" width="768">
  </picture>
</p>

在终端提交：

```sh
swarm order "1. 把地图比例尺放大一倍。
2. 标注码头。
3. 解释图例。" --zone harbour
```

预期输出：

```text
T2 goes to the planner
```

描述想要达成的结果，不要指定实现细节；需要分开验收的事项各自占一行。省略 `--zone` 时，规划员会按任务书选择或新建分区；加上 `--look` 可在开工前先审查计划和拟新建的分区。

## 4. 查看并校验计划

第 4 至第 6 步查看的是已完成的 `swarm demo` 看板（分区 `core` 与 `atlas`、需求 `T2`、任务 `T32`、任务链 `T36`）。在第 1 步创建的 `harbour` 看板上，你的第一条需求是 `T1`，任务书位于 `harbour:/plans/T1.md`，可用 `swarm task list --all` 查询编号。

```sh
swarm read core:/plans/T2.md
swarm task list --all --chain T36
```

预期输出：

```text
T2   done  core   把地图比例尺放大一倍。
T34  done  atlas  解释图例  atlas-t34-play
T35  done  atlas  核对路线  atlas-t35-play
T36  done  atlas  做一份袖珍索引  atlas-t36-play
```

在 `swarm demo` 中，规划员把任务书保存在 `core`，并在 `atlas` 中创建图例任务。第一稿漏掉了第 3 条要求，调度服务直接拒绝并返回 `no task covers point 3`。你也可以手工编写任务书，用 `swarm plan check book.md --request T2` 校验（缺少覆盖或语法无效时返回退出码 `2`），再用 `swarm plan load book.md --request T2` 载入。

计划通过校验后立即开工。网页上可在**任务**中按依赖链查看进度：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/plan-zh-dark.webp">
    <img src="../assets/steps/plan-zh-light.webp" alt="一份有三条要求的需求，34 个任务完成了 22 个。“无障碍路线”分区的几条链上下排开：完成的任务带金色标记，一个正在测试，后面两个在等人的答复。" width="100%">
  </picture>
</p>

## 5. 查看任务验证证据

查看任务详情与验证记录（在自己的看板上将 `T32` 替换为 `swarm task list --all` 中的编号；`R5` 等运行编号会随历史递增）：

```sh
swarm task show T32
swarm proof show T32
```

预期输出：

```text
P6  met  task/T32  round 2
unit: node unit.mjs
  pass  hub  R5
clear: 读者看得出距离是怎样换算的。
  pass  core-t32-play-2  三个方格现在是六个地图单位，乘数就是比例，一看就懂。  map.mjs:2
```

> **内部机制：** 验证记录同时绑定确定性命令结果（由调度服务直接运行）和定性评审结论（选派评审员时排除作者本人及其模型家族）。每轮失败与行级证据都会保留，后续复核能看到完整的返工依据。

网页上这些条件显示在任务页的**完成条件**下：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/proved-zh-dark.webp">
    <img src="../assets/steps/proved-zh-light.webp" alt="一个任务的完成条件，三条全部满足：单元测试由命令检查，36 项通过；另外两句话由测试员判断，各自写明看到了什么。" width="332">
  </picture>
</p>

## 6. 中途修改需求

修改现有要求、追加新要求或划掉一条要求（以 `swarm demo` 的 `T2` 为例；在 `harbour` 上替换为 `T1`）：

```sh
swarm point set T2 3 "解释图例和两种符号。" --base 1
swarm order "注明售货亭几点开门" --request T2
swarm point drop T2 2 "标注保持现在的样子" --base 1
```

预期输出：

```text
core-2 point 3@2 updated
```

以上三条命令在计划载入前后都可执行，`swarm task show T2` 会立刻反映最新内容与版本号。

> **内部机制：** `--base` 提供乐观并发控制，防止并发编辑静默覆盖彼此。受影响的进行中任务会收到变更通知，已完成任务会标记需重新核对，已发出的验收通知会自动撤回直到修订完成。已验收的要求不可用 `point set` 或 `point drop` 静默改动；请改用 `swarm point reopen T2 3 "…" --base 2` 重开，或用 `swarm order "…" --request T2` 追加新要求。

网页上直接在需求页的要求列表下方编辑：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/changed-zh-dark.webp">
    <img src="../assets/steps/changed-zh-light.webp" alt="需求页上的三条要求，保留提出者的原话，各自写明现在进行到哪一步、几个任务里完成了几个；下面一栏可以增加一条，或者写明要改什么。" width="860">
  </picture>
</p>

## 7. 将完成的结果合并到你的分支

通过验证的任务会按顺序合入 Swarm 集成分支引用。在**运行**的**代码库**中可同时查看待合分支与已合提交：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/joined-zh-dark.webp">
    <img src="../assets/steps/joined-zh-light.webp" alt="“地图”分区的代码库：主线的检查全部通过，旁边是各个分支，下面是已经合入主线的任务，以及检查用了几秒。" width="788">
  </picture>
</p>

像审阅同事分支一样查看并合并 `refs/swarm/main`：

```sh
git log --oneline --graph refs/swarm/main
git diff main...refs/swarm/main
git merge refs/swarm/main
```

预期输出：

```text
*   c3e9367 core-7: 标出地图北向
*   f04a884 core-3: 为地图命名
*   d880bf3 coastline/zoom: 把比例尺放大一倍
* 4183e6b 开始画地图
```

如果希望目标分支在未被任何工作目录检出且未分叉时自动快进，执行 `swarm repo set harbour --path ~/code/harbour --base main --into main`。当 `main` 正被检出时，调度服务仍只更新 `refs/swarm/main`，并提示运行 `git merge --ff-only refs/swarm/main`。随时运行 `swarm repo show --zone harbour` 查看状态；需要生成 GitHub 合并请求时加上 `--remote owner/name --pulls open`。

## 8. 验收已完成的需求

所有要求完成后，需求会立刻出现在**待你处理**中，不必等待未关联要求的子任务结束。你可以整单接受，或附带说明退回某一条（每条旁边的数字表示已满足的检查数）：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/accepted-zh-dark.webp">
    <img src="../assets/steps/accepted-zh-light.webp" alt="“待你处理”里已经完成的需求：三条要求，各自写着有几项检查成立，右边的箭头可以退回这一条，下面可以补充说明，按钮是通过、反问、稍后和转给别人。" width="804">
  </picture>
</p>

也可以在交互式本地终端查看并验收：

```sh
swarm notice show N1
swarm settle N1 accept
```

单独退回某条要求：`swarm settle N1 back --point "1=说明两种符号"`。涉及支出、对外发送或权限等敏感批准项需在已登录的浏览器确认（`swarm open N1`），本地权限请求也可用 `swarm agent allow` 处理。

## 常见问题排查

| 现象 | 原因 | 处理方式 |
| --- | --- | --- |
| 检查添加后停留在 `new` | 尚未批准，或基线检查仍在运行 | 执行 `swarm check allow <编号>` 并用 `swarm check list` 查看状态 |
| 计划被拒并报 `no task covers point N` | 有要求缺少对应任务 | 补全任务行后运行 `swarm plan check book.md --request <编号>` 复核 |
| `point set` 报版本不匹配 | 其他编辑已递增该条版本号 | 运行 `swarm task show <编号>`，用当前版本号填入 `--base` |
| 合入后 `main` 未前进 | 目标分支正被检出或已分叉 | 运行 `git merge --ff-only refs/swarm/main` 或手工处理分叉 |

## 下一步

- **上一篇 / 下一篇：** [接入你的 Agent](connect.zh-CN.md) / [回答与决定](answer.zh-CN.md)。
- **架构原理：** [Wiki 第 2 章：需求与任务](../wiki/02-requests-and-tasks.zh-CN.md)与[第 3 章：检查与合入](../wiki/03-checks-and-landing.zh-CN.md)。
- **接口参考：** [命令清单](../commands.md)与[HTTP 地址](../http.md)。
