# 3. 检查与合并

[English](03-checks-and-landing.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

本章说明 Orbit Swarm 如何用不可变依据确认“已完成”，如何先验证检查项本身的稳定性再将其用于门禁，如何调度耗时测试槽位、以最多 8 个任务为一批合并，以及如何在不改写历史的前提下安全撤回改动。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/proof-zh-dark.svg">
    <img src="../assets/diagrams/proof-zh-light.svg" alt="上方：检查命令 node --test ferry 处于新建状态。经人允许运行后，需在同一状态连续通过三次，才会启用并守护 ferry 目录。代码里植入的小故障测出检出率：10 个中发现 9 个。下方：ferry-t23-claude 的成果与当天主线在空目录中合并，36 个测试在此运行，再由另一模型的 Agent 判断命令无法衡量的条件。两者共同构成依据：哪份状态、哪项检查、哪次运行、谁的结论。任一文件改动后依据即作废，测试失败会带原因退回。" width="100%">
  </picture><br>
  <em>检查项必须先证明自身稳定，才能守护合入；每份依据都严格绑定到提交时的文件状态。</em>
</p>

## 依据是什么

只有任务条件单上的每一条都具备针对当前提交状态的通过结论，任务才会进入 `landing`。每张条件单最多包含 30 条顶层条件（展开评分细则后最多 200 条叶子条件）。

| 条件类型 | 执行位置 | 独立性规则 |
| --- | --- | --- |
| 命令条件 | 计算槽位上的干净隔离副本 | 从不在开发者工作树内运行 |
| 文字条件 | 评审会话（必要时由人评审） | 排除作者与相邻任务作者；除非开启 `single` 模式，否则必须使用不同模型家族 |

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

缺失结论绝不默认视为通过。人工强行放行未通过条件必须写明理由，且记录仍标记为覆盖放行，不会变成“通过”。通过 `--saw` 附带的证据引用在通过时保留 14 天，失败时保留 365 天。

## 增加一项检查

```sh
swarm check add 'unit: `npm test` → failed == 0 (read tests)' --zone harbour --covers src/
swarm check allow C1
swarm check list
```

```text
C1  unit  on  land  harbour
```

### 检查稳定性状态机

`modules/check/steady.mjs` 会按独立的运行 ID 和随机种子追踪每次结果，防止不稳定测试静默阻塞合入或掩盖真实回归：

| 状态 | 进入条件 | 退出条件 |
| --- | --- | --- |
| `new` | 新增并经 `swarm check allow` 允许 | 在同一环境摘要与输入下连续 3 次独立通过后转为 `on` |
| `on` | 启用为覆盖路径的合入门禁 | 7 天内发生 3 次翻转，或 10 次以上采样翻转率超过 20% 时转入 `aside`（30 天） |
| `aside` | 隔离观察，暂不阻塞合入 | 在同一环境摘要下连续 20 次独立通过后恢复为 `on` |
| `off` | 人工停用 | 需显式重新启用 |

使用 `swarm check try C1` 向 `--covers` 覆盖的源文件植入小故障以评估检出率，并用 `swarm check show C1 --faults` 查看结果。合入分支失败时，调度服务用 Fisher 精确检验对比合并候选与基线主线的独立运行结果，区分新回归与主线固有波动。

### 输出解析器

`modules/check/store.mjs` 为常见测试与形式化验证工具提供结构化指标解析器：

| 解析器 | 提取指标 |
| --- | --- |
| `tests` / `junit` | 结构化通过、失败与跳过用例数 |
| `cover` | `lines`、`branches`、`changed` 覆盖率 |
| `lean` | `required`、`axioms`、`foreign` 证明审计指标 |
| `tla` | `states`、`distinct`、`depth`、`left`、`broken` 模型检验指标 |
| `smt` | `unsat`、`sat`、`open`、`consistent` 求解器指标 |

## 运行耗时的命令

```sh
swarm run --minutes 5 --memory 4 -- npm test
swarm run list
```

```text
R4  failed  core  1 s
R3  passed  core  3 s
```

`swarm run` 根据声明的处理器、内存和时长限制申请槽位，资源已满时排队，超限时终止整个进程组。二十个并发 Agent 会排队共享机器算力，不会同时启动二十套测试套件。

## 怎样合并

通过验证的任务进入按代码库划分的合入队列（`modules/repo/queue.mjs`）。调度服务在空目录中将最多 8 个兼容任务与最新目标分支合并，运行覆盖检查，全部通过后才推进目标分支。

| 队列规则 | 行为 |
| --- | --- |
| 默认批大小 | 最多将 8 个任务合在一起测试 |
| 受保护代码库 | `single` 模式每次仅合入 1 个任务 |
| 批次失败 | 二分定位问题任务，仅退回该任务至 `doing` |
| 写入目标 | 本地更新 `refs/swarm/main`，或在 GitHub 创建合并请求 |

```sh
swarm repo set harbour --path ~/code/harbour --base main --remote owner/harbour --pulls open
swarm repo show --zone harbour
```

接入 GitHub 需将个人访问令牌保存为密钥 `github` 并授权给对应代码库：

| 令牌类型 | 所需权限 |
| --- | --- |
| 经典 PAT | `repo` |
| 细粒度 PAT | `Contents`（读写）、`Pull requests`（读写）、`Issues`（读写）、`Checks`（只读）、`Commit statuses`（只读），保护分支另需 `Administration`（只读） |

```sh
swarm key add github --unchecked
swarm secret allow github --zone harbour --for repo/harbour/default/github
```

可用 `swarm task set T12 --line 'before: ci and approved >= 1'` 要求合并请求先通过外部审查或 CI。

## 撤回改动

```sh
swarm repo revert T32 "The old scale was right after all"
```

撤回会生成一个反向提交并走完同样的检查与合入流程，不会强推或改写历史。
