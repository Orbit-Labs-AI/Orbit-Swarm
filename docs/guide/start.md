# The first ten minutes

English | [简体中文](start.zh-CN.md) | [All tutorials](../README.md)

This tutorial walks through a live Orbit Swarm demo with scripted agents and real Git commits, tests, and merges, then starts your own empty board. By the end, you will have inspected a running swarm, answered an agent question, traced a failed test round, and launched a persistent local server.

| Item | Details |
| --- | --- |
| Time | ~10 minutes |
| Prerequisites | macOS or Linux shell (`curl` for release install, or Node 26+ from a source checkout) |
| Accounts / keys | None required for steps 1–4 |
| Previous / Next | None / [Connect your agents](connect.md) |

## 1. Install

Install the latest signed release:

```sh
curl -fsSL https://github.com/Orbit-Labs-AI/Orbit-Swarm/releases/latest/download/install.sh | sh
```

If the installer reports that `~/.local/bin` is missing from `PATH`, run the shell line it prints, then confirm the binary with `swarm version`. To run directly from a repository checkout instead, install Node 26 or later and replace `swarm` with `bin/swarm`.

> **Under the hood:** The installer verifies the signed release archive, unpacks it under `~/.orbit-swarm/versions/`, links `~/.orbit-swarm/current`, and exposes the `swarm` symlink in `~/.local/bin`. No external database daemon is installed: each board runs on Node's built-in `node:sqlite`.

## 2. Run the demo swarm

Start an isolated demonstration board:

```sh
swarm demo
```

Expected output:

```text
Orbit Swarm · Harbour map: http://127.0.0.1:54321/enter#…
Watch in terminal: SWARM_HOME="…" SWARM_ROOT="…" swarm top
Step into an agent: SWARM_HOME="…" SWARM_ROOT="…" swarm attach ada
No keys or accounts. Press Ctrl-C to stop the example and remove its temporary board.
```

The browser opens the board on an ephemeral local port. Scripted agents run a four-minute scenario (drawing a harbour map, compiling ferry times, and preparing a guided walk). Only the agent text is pre-written; the SQLite board, Git repository, test runs, and merges execute for real.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/began-en-dark.webp">
    <img src="../assets/steps/began-en-light.webp" alt="The Overview of the example with its four zones, Harbour walk, Map, Ferry timetable and Atlas, as galaxies. Tasks in progress are blue, finished ones gold; a red number stands beside For you, and the band of time runs below the sky, with the button that plays it." width="100%">
  </picture>
</p>

The **Overview** shows each task as a star (ice blue while active, gold once done) surrounded by orbiting agent markers. Each zone renders as a galaxy whose shape reflects its dependency graph: spiral arms for parallel chains, a ring for iterative or heavily concurrent modules, and a loose cluster when only a few tasks exist. Open the legend (`?`) below the sky for symbol definitions, click a star twice to open the task, and drag the time band to replay historical states.

For terminal monitoring, run the printed `swarm top` line; to open an agent's live conversation stream, run the printed `swarm attach ada` line.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/terminal-en-dark.webp">
    <img src="../assets/plates/terminal-en-light.webp" alt="Three windows. Above: swarm top with the agents at work, each with its task, its model, how long it has worked, its context and its cost; below them the chosen one with its last steps, and what waits for the person. Lower left: the command swarm task show T23 with its answer. Lower right: the same task on the page, done after one return, 36 of 36 checks passed." width="100%">
  </picture><br>
  <em>The same swarm from the terminal.</em>
</p>

> **Under the hood:** `swarm demo` isolates all state in a temporary `SWARM_HOME` and `SWARM_ROOT` and launches a real hub process plus keeper. Passing the printed environment variables ensures `swarm top` and `swarm attach` connect to the demo's Unix socket instead of your default board.

## 3. Answer a question

Within seconds, a red badge appears beside **For you** with two pending decisions:

1. Ada requests permission to publish the step-free boarding guide.
2. Pilot asks whether the afternoon walk starts at Bay or Cove, listing trade-offs and marking Bay as recommended.

Allow Ada's request once, then pick one of Pilot's options (or enter your own reply).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/waits-en-dark.webp">
    <img src="../assets/steps/waits-en-light.webp" alt="The page For you with two things that wait: Ada asks whether she may publish the step-free boarding directions, and the question where the afternoon walk should start, Bay or Cove, is open, with two choices, “Start at Bay” (recommended) and “Start at Cove”, and the button Send answer." width="804">
  </picture>
</p>

Pilot resumes immediately and writes the updated note under **Library**:

```text
Afternoon walk: meet at Bay. Follow the rail to the water.
```

> **Under the hood:** Human decisions are stored as append-only events in the hub's SQLite transaction and immediately wake blocked agents. Sensitive permissions stay gated until explicitly approved; silence never grants permission.

## 4. Inspect a failed test

Open **Tasks** and select "Double the scale". In round 1, the author added the new scale factor instead of multiplying by it. The verification check caught the defect and returned the task for rework. Its failure output appears under **Operations**, **Test runs**:

```text
AssertionError [ERR_ASSERTION]: Three grid squares must span three map units.

5 !== 6
```

In round 2, the test passes, a separate agent reviews the diff, and the change merges alongside "Label the piers". The task page retains the full timeline:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/failed-en-dark.webp">
    <img src="../assets/steps/failed-en-light.webp" alt="How the task Double the scale went, line by line with the time: built, sent back because the unit test failed, reworked by multiplying instead of adding, and passed." width="513">
  </picture>
</p>

Press Ctrl-C in the terminal when finished. The demo server stops and removes its temporary directory.

> **Under the hood:** Every task merges only after automated checks run on a clean checkout and independent reviewers pass non-command conditions. Failed rounds remain in the ledger alongside their run logs so later agents see why an approach was rejected.

## 5. Start your own board

Launch a persistent personal board:

```sh
swarm
```

Expected output:

```text
Orbit Swarm is running in the background.
Open the board (one-time link): http://127.0.0.1:4724/enter#…
Open a fresh link anytime: swarm open   ·   Stop the server: swarm down

Four ways to begin:
  1. Connect existing Claude Code / Codex:  swarm connect
  2. Install built-in Pi with an API key:   swarm pi install && swarm key add anthropic
  3. Try with zero accounts or keys:        swarm demo
  4. Join a teammate's server:              swarm join swarm1-...
```

This starts an empty, owner-only board that persists after you close the terminal. Open the one-time link to sign in, or run `swarm open` later for a fresh link. Stop the server with `swarm down` and restart it with `swarm up`.

On release installations, the first run prints a one-time notice stating that anonymous daily usage and fault counts are enabled (with at least 24 hours before the first report leaves). Inspect the pending payload with `swarm telemetry show`, or disable telemetry immediately with `swarm telemetry off`, `DO_NOT_TRACK=1`, or `SWARM_TELEMETRY=0`.

Always run owner commands (`swarm`, `swarm up`, `swarm connect`, `swarm demo`) from a regular terminal. Inside an agent's shell (where `PI_SESSION_ID` or `SWARM_ZONE` is set), `swarm` runs as that agent and requires its assigned `SWARM_DOOR` socket.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `swarm: command not found` | `~/.local/bin` is not on `PATH` | Run the `export PATH=...` line printed by the installer and open a new shell |
| Owner command fails inside an agent shell | `PI_SESSION_ID` or `SWARM_ZONE` selects agent identity | Run owner commands in a regular terminal outside agent sessions |
| Demo browser tab does not open | Headless or SSH session | Open the printed `http://127.0.0.1:.../enter#...` URL via port forwarding, or use `swarm top` |
| Any startup or environment error | Missing Node version, port clash, or stale lock | Run `swarm doctor` to inspect each subsystem |

## Next steps

- **Next tutorial:** [Connect your agents](connect.md) to register Claude Code, Codex, Pi, or API keys.
- **Core workflow:** [Give a request and follow it](request.md) to plan, verify, and merge a Git request.
- **Architecture:** [Chapter 1: How it fits together](../wiki/01-structure.md) explains the hub, keeper, SQLite store, and local sockets.
- **CLI reference:** [Commands](../commands.md) and [Errors](../errors.md).
