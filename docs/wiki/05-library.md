# 5. The library

English | [简体中文](05-library.zh-CN.md) | [All chapters](../README.md#wiki)

For whoever wants knowledge to outlast a conversation. Afterwards you can find what the agents have written, change it together with them without anybody losing a line, and decide what every agent is given to read.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/library-en-dark.webp">
    <img src="../assets/plates/library-en-light.webp" alt="Two windows of the library. Above: the file How the timetable is read; one paragraph exists in versions 4 and 5, with the buttons Keep both, Use version 4, Use version 5 and Write it yourself; beside it the five versions with author and time. Below: the list of files with type, title, origin and time." width="100%">
  </picture><br>
  <em>Two versions of one paragraph stand side by side until somebody chooses.</em>
</p>

## What lies in it

Task books, reports, decisions, evidence, handovers, lessons, skills, pictures and links. Each thing has an address such as `quay:/tides.md`: the part before the colon is the zone, and who may see the zone may see it. `A12` is the same thing by its number.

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

The last words say why, and they are asked for each time, because in a month nobody remembers.

## When two change the same thing

`--base` names the version that somebody has read. If another one has been written meanwhile, the two are joined as long as they changed different places. If they changed the same place, both wordings stay side by side, as in the picture, until somebody chooses with `swarm file accept` or `swarm file decline`. Nothing is overwritten silently.

## Find something

```sh
swarm find tide --of file
swarm file list --zone quay
swarm talk find "steep at low tide"
```

The first searches the words of files, tasks and messages; the last searches the whole conversations of your agents, which stay on the computer where they were held. It compares words, not meanings.

## What every agent gets to read

When an agent starts, it gets a short text from which it works: the general rules, those of its zone and its role, its task, and the skills that belong to it.

```sh
swarm kit show ben
swarm skill list
```

```text
instruction/common    program:/kit/instruction/common.md
instruction/research  program:/kit/instruction/research.md
skill/swarm-context   program:/kit/skill/swarm-context/SKILL.md
```

You add to it by writing an entry of the type `instruction` or `skill` into a zone. When something learned in one task has helped in several others, an agent makes a skill of it, somebody else looks at it, and the server counts whether it helps. What was changed is visible, and `swarm file undo` takes back what one author has written since a certain time.

## Private things

An isolated zone keeps to itself: nobody outside sees its entries, not even in a search or as a number. To give one of them out, a person has to read it and release it with `swarm file release survey:/raw.md --to core:/summary.md "Read, nothing private in it"`.
