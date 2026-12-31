# 5. The library

English | [简体中文](05-library.zh-CN.md) | [All chapters](../README.md#wiki)

This chapter explains how Orbit Swarm stores durable team knowledge across sessions, resolves concurrent edits without silent overwrites, indexes text and transcripts separately, assembles agent startup context kits, and gates releases from isolated zones.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/library-en-dark.webp">
    <img src="../assets/plates/library-en-light.webp" alt="Two windows of the library. Above: the file How the timetable is read; one paragraph exists in versions 4 and 5, with the buttons Keep both, Use version 4, Use version 5 and Write it yourself; beside it the five versions with author and time. Below: the list of files with type, title, origin and time." width="100%">
  </picture><br>
  <em>Conflicting versions of a paragraph remain side by side until explicitly resolved.</em>
</p>

## What lies in it

The library stores task books, reports, decisions, evidence, handovers, lessons, skills, images, and links. Every entry has both a zone-scoped path (for example `quay:/tides.md`) and a stable numeric handle (for example `A12`). Visibility follows the owning zone: anyone permitted to see the zone sees its entries.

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

Every write requires a rationale string so later readers know why a document changed without digging through chat history. File payloads are content-addressed under `state/objects/` (each unique SHA-256 digest stored once).

## When two change the same thing

Writes use optimistic concurrency via `--base`, referencing the version read before editing:

| Concurrent edit case | Hub behavior | Resolution |
| --- | --- | --- |
| No newer version exists | Advances head atomically | Complete |
| Disjoint lines modified | Three-way merges both edits into a new version | Complete |
| Same lines modified | Stores both wordings side by side without overwriting | `swarm file accept` or `swarm file decline` |

No edit is silently dropped. Author-level mistakes can also be reversed with `swarm file undo`, which rolls back entries written by a given author since a chosen timestamp.

## Find something

| Command | Searches | Index location | Matching mode |
| --- | --- | --- | --- |
| `swarm find tide --of file` | Library files (omit `--of file` to include tasks, messages, and sessions) | Hub SQLite database | Literal / full-text term matching |
| `swarm file list --zone quay` | Entry metadata in one zone | Hub SQLite database | Filter by zone, type, or state |
| `swarm talk find "steep at low tide"` | Full agent conversation transcripts | Local machine storing the transcript | Literal term matching |

Search matches exact words rather than embeddings, keeping results deterministic and local. Transcript text stays on the machine where the conversation ran.

## What every agent gets to read

When a session starts, the hub builds a compact context kit from layered sources:

| Layer | Example entry | Scope |
| --- | --- | --- |
| Common instructions | `instruction/common` (`program:/kit/instruction/common.md`) | Every session on the board |
| Role instructions | `instruction/research` (`program:/kit/instruction/research.md`) | Sessions serving that role |
| Zone instructions | Entry with type `instruction` written to a zone | Sessions inside that zone |
| Skills | `skill/swarm-context` (`program:/kit/skill/swarm-context/SKILL.md`) | Matched by role or zone |
| Task brief | Assigned task specification, decisions, and prior round findings | That session only |

```sh
swarm kit show --zone quay --role research
```

```text
instruction/common  program:/kit/instruction/common.md
instruction/research  program:/kit/instruction/research.md
skill/swarm-context  program:/kit/skill/swarm-context/SKILL.md
…
```

Pass a running session name (`swarm kit show <agent>`) to audit the exact snapshot delivered to that session, and run `swarm skill list` to list zone-added skills. Reusable lessons promoted into skills go through independent review, and the hub tracks whether each skill helps subsequent tasks.

## Private things

Isolated zones keep entries invisible outside the zone across lists, counts, searches, and error responses. Publishing an entry across the boundary requires an explicit human review and copy:

```sh
swarm file release survey:/raw.md --to core:/summary.md "Read, nothing private in it"
```
