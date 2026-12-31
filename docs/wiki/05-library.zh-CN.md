# 5. 资料库

[English](05-library.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

本章说明 Orbit Swarm 如何跨会话沉淀团队知识、在不静默覆盖的前提下处理并发编辑、分离文件索引与本机对话检索、组装 Agent 启动资料包，以及管控隔离分区的内容外发。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/library-zh-dark.webp">
    <img src="../assets/plates/library-zh-light.webp" alt="资料库的两个窗口。上方：文件《时刻表怎么读》，其中一段并存版本 4 与版本 5，带保留两份、用版本 4、用版本 5 和自己写四个按钮，旁边列出五个版本的作者与时间。下方：文件清单，含类型、标题、来源与时间。" width="100%">
  </picture><br>
  <em>同一段出现版本冲突时两份文本并排保留，直到人工明确选定。</em>
</p>

## 里面有什么

资料库保存任务书、报告、决定、证据、交接记录、经验、技能、图片和链接。每份条目同时拥有分区路径（如 `quay:/tides.md`）和稳定编号（如 `A12`）。可见性与所属分区一致：有权查看该分区的人才能访问其条目。

```sh
swarm zone open quay "Quay"
swarm write quay:/tides.md --text "High tide at 16:40." "The ramp is steepest at low tide."
swarm write quay:/tides.md --text "High tide at 16:52." --base 1 "Measured again."
swarm file log quay:/tides.md
swarm read quay:/tides.md --diff 1
```

```text
@2  head  user  Measured again.
@1  head  user  The ramp is steepest at low tide.
@@ 1 @@
-High tide at 16:40.
+High tide at 16:52.
```

每次写入都要求附带修改理由，避免日后回溯时翻查聊天记录。文件内容按 SHA-256 摘要存放在 `state/objects/` 下，相同内容只存一份。

## 两个人改了同一份

写入通过 `--base` 指定编辑前读取的版本号，实现乐观并发控制：

| 并发编辑情况 | 调度服务行为 | 处理方式 |
| --- | --- | --- |
| 无更新版本 | 原子推进最新版本 | 完成 |
| 修改了不同位置 | 自动三方合并为新版本 | 完成 |
| 修改了同一位置 | 并排保留两份表述，不做覆盖 | `swarm file accept` 或 `swarm file decline` |

任何修改都不会被静默丢弃。如需回退某个作者在某时刻之后的改动，可执行 `swarm file undo`。

## 查找

| 命令 | 检索范围 | 索引位置 | 匹配方式 |
| --- | --- | --- | --- |
| `swarm find tide --of file` | 资料库文件（去掉 `--of file` 可同时查任务、消息和会话） | 调度服务 SQLite | 关键词 / 全文匹配 |
| `swarm file list --zone quay` | 指定分区条目元数据 | 调度服务 SQLite | 按分区、类型或状态筛选 |
| `swarm talk find "steep at low tide"` | Agent 完整对话转录 | 存放转录的本机 | 关键词字面匹配 |

检索按字面词项而非语义向量匹配，结果确定且完全在本地完成。完整对话转录始终留在运行该会话的机器上。

## 每个 Agent 会读到什么

会话启动时，调度服务按层级拼装精简的启动资料包：

| 层级 | 示例条目 | 作用范围 |
| --- | --- | --- |
| 通用指令 | `instruction/common`（`program:/kit/instruction/common.md`） | 看板上的全部会话 |
| 角色指令 | `instruction/research`（`program:/kit/instruction/research.md`） | 承担该角色的会话 |
| 分区指令 | 写入分区的 `instruction` 类型条目 | 该分区内的会话 |
| 技能 | `skill/swarm-context`（`program:/kit/skill/swarm-context/SKILL.md`） | 按角色或分区匹配 |
| 任务背景 | 当前任务说明、相关决定与上轮失败记录 | 仅当前会话 |

```sh
swarm kit show --zone quay --role research
```

```text
instruction/common  program:/kit/instruction/common.md
instruction/research  program:/kit/instruction/research.md
skill/swarm-context  program:/kit/skill/swarm-context/SKILL.md
…
```

传入运行中的会话名（`swarm kit show <agent>`）可检查它实际收到的快照；`swarm skill list` 列出分区新增的技能。从任务经验提炼的新技能需经独立复核，并由系统统计其对后续任务的效果。

## 不公开的内容

隔离分区对外完全不可见，不会出现在列表、计数、检索或报错提示中。跨边界共享内容必须经人工阅读后显式放行：

```sh
swarm file release survey:/raw.md --to core:/summary.md "Read, nothing private in it"
```
