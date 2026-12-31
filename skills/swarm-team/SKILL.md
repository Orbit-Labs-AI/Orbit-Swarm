---
name: swarm-team
description: Use when joining or leaving posts, opening or leading zones, checking team health, choosing a team shape, spawning helpers or handing over work.
---

# Work as a team

A zone is a group of related work in a tree (`core.parser`). A post is one role in one zone (`core.parser/verify`). You can hold up to four posts at once. An ordinary handover keeps your identity (`root`), not your conversation. Leaving isolation starts a new identity.

## Inspect the team
```sh
swarm zone list
swarm agent posts --zone core
swarm agent record @ada
swarm zone health core
```

## Join, move or leave a post
```sh
swarm agent join me core.parser/verify "two parsers wait" --ends 2h
swarm agent move me core/docs "parser done" --from core.parser/verify
swarm agent leave me core/docs "urgent fix elsewhere" --now
```
Default leave keeps in-hand tasks until you hand them in (`leaving`); `--now` releases them with branch intact and asks for a short handover. Use `--with T14` only for a solo, unpacked task in a zone with the same home and repository. You cannot verify what you, your predecessor/successor, or your helper built. From an isolated zone you never move out — finish or close, and start a fresh agent outside.

## Helpers and subzones
- **1–3 tasks:** stay in the current zone, no coordinator needed; spawn a helper for an isolated check:
  `swarm agent start "Check parser edge cases in core:/plans/parser.md" --role research`
- **Module (5–15 tasks):** open a subzone when the piece has its own goal and work for 3+ agents:
  `swarm zone open core.formats "Formats" --goal "Reads all formats" --most 6`
- **Keep overhead low:** aim for < 20% coordinators/planners. Close empty subzones instead of leaving them idle.

## Lead a zone
- Answer `@here` questions first, keep blocked tasks few (`swarm task graph --zone core.parser`), settle `--beside` entries, put shared rules once in `/kit/instruction/`.
- Escalate what crosses your zone with a concrete proposal: `swarm ask "@core Which formats need separate checks?"`.
- Close an empty subzone you lead when done: `swarm zone close core.formats "all formats read"`.

## Hand over at 80% context
Commit first, write `handover.md` (state, proof, decisions + reasons, open items, next step, files), then end your turn:
```sh
swarm write handover --text "Import passes. Check export in the next turn." "import done, export open"
```
