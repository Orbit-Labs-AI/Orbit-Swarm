# 5. 资料库

[English](05-library.md) | 简体中文 | [全部章节](../README.zh-CN.md#wiki)

写给希望知识不随对话结束而消失的人。读完以后，你找得到 Agent 写下的内容，能和它们一起修改而不丢一行，也能决定每个 Agent 工作前会读到什么。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/library-zh-dark.webp">
    <img src="../assets/plates/library-zh-light.webp" alt="资料库的两个窗口。上：文件《如何读取时刻表》，其中一段有第 4 版和第 5 版两种写法，可以两段都留、用第 4 版、用第 5 版或自己写；右侧是五个版本的作者和时间。下：文件列表，标明类型、标题、来源和时间。" width="100%">
  </picture><br>
  <em>同一段话的两个版本并排摆着，等人来选。</em>
</p>

## 里面有什么

计划、报告、决策、依据、交接、经验、Skill、图片和链接。每一份都有地址，例如 `quay:/tides.md`：冒号前面是分区，能看这个分区的人就能看它。`A12` 是同一份内容的编号。

```sh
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

最后一句写的是理由。每次都要写，因为一个月以后没有人还记得。

## 两个人改了同一份

`--base` 写明你读过的是哪个版本。这期间如果有别人写了新版本，只要改的不是同一处，两边会合在一起。改到了同一处，两种写法就并排保留，像图里那样，直到有人用 `swarm file accept` 或 `swarm file decline` 选定。不会悄悄覆盖任何内容。

## 查找

```sh
swarm find tide --of file
swarm file list --zone quay
swarm talk find "steep at low tide"
```

第一条查找文件、任务和消息里的词；最后一条查找你的 Agent 的完整对话，对话留在当时那台电脑上。它比较的是词，不是意思。

## 每个 Agent 会读到什么

Agent 启动时会得到一段简短的文字，据此开始工作：通用的规则、所在分区和岗位的规则、它的任务，以及相关的 Skill。

```sh
swarm kit show ben
swarm skill list
```

```text
instruction/common    program:/kit/instruction/common.md
instruction/research  program:/kit/instruction/research.md
skill/swarm-context   program:/kit/skill/swarm-context/SKILL.md
```

想增加内容，就在分区里写一份类型为 `instruction` 或 `skill` 的资料。在一个任务里学到的东西，如果在另外几个任务里也有帮助，会有 Agent 把它写成 Skill，再由别人看过，服务器统计它是否真的有用。改了什么都看得见，`swarm file undo` 可以收回某个作者从某个时间起写的内容。

## 不公开的内容

隔离的分区只属于自己：外面的人看不到里面的内容，搜索不到，也数不到。要把其中一份给出去，必须由人读过，再用 `swarm file release survey:/raw.md --to core:/summary.md "读过，没有不能公开的内容"` 放行。
