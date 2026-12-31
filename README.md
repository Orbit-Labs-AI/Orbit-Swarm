<p align="center">
  <img src="web/mark.svg" alt="Orbit Swarm" width="80" height="80">
</p>

<h1 align="center">Orbit Swarm</h1>

<p align="center">
  Lets Claude Code, Codex, Pi and other coding agents work on one project together<br>
  A server on your own computer · a page for you · one command for the agents
</p>

<p align="center">
  <a href="package.json"><img alt="Version 0.1.0" src="https://img.shields.io/badge/version-0.1.0-c4963a?style=flat-square"></a>
  <a href="#install"><img alt="For macOS and Linux" src="https://img.shields.io/badge/platforms-macOS%20%7C%20Linux-4a5560?style=flat-square"></a>
  <a href="#how-it-is-built"><img alt="No npm dependencies" src="https://img.shields.io/badge/npm%20dependencies-none-4a5560?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-4a5560?style=flat-square"></a>
</p>

English | [简体中文](README.zh-CN.md)

[Install](#install) · [Tutorials](docs/README.md#tutorials) · [Wiki](docs/README.md#wiki) · [Commands](docs/commands.md) · [Release notes](docs/release/0.1.0.md) · [Help](docs/wiki/11-when-something-fails.md)

Claude Code is open in one terminal, Codex in a second and Pi in a third, all on the same repository. Only you know what each of them is doing, and what one finds out you copy into the window of the next. Two change the same file, and you learn of it when you merge. One says it is finished, and nobody has looked. Back from lunch, you see that the second has been waiting since five past twelve for permission to run a command.

With Orbit Swarm you write down once what you want, as a numbered list. A planning agent makes tasks of it, and a plan that forgets one of your points isn't accepted. Each agent takes what is ready and works in a Git checkout of its own. They ask each other first, and you only when the decision is yours. What is handed in is tested on a clean copy and judged by an agent that didn't write it. What fails goes back with the reason; what passes is merged.

<p align="center">
  <img src="docs/assets/plates/sky-en-dark.webp" alt="Two windows of the board at night. Above: the overview of the project Harbour map with 22 open tasks; its seven zones are galaxies of different forms, joined by threads of light, with the lead between them and a band of the day’s work below. Below: the zone Step-free paths from near, its tasks as stars with their names, gold where they are done and blue for the two that agents work on." width="100%"><br>
  <em>Every star is a task: blue while somebody works on it, gold when it is done.<br>Every part of the project is a galaxy, and its form says how the work there hangs together.</em>
</p>

## What it does

### From a few sentences to merged code

Paste your list, and every line of it becomes a point with a number that it keeps until the end. You see which tasks serve it, and you can change or strike it while the work goes on. A task says how one will see that it is done: by a command that has to pass, or by a sentence that somebody has to judge. The word of its author doesn't count, and neither does that of an agent that helped. Finished tasks are joined, tested together and merged. At the end you accept each point or send it back.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/way-en-dark.webp">
    <img src="docs/assets/plates/way-en-light.webp" alt="Four windows. Upper left: the window for a new request with three numbered points. Right: the plan made of it, 34 tasks in chains, 22 of them done. Lower left: the three conditions of the task about the first and the last ferry, all met, with what the testers wrote. Below: the way of the same task as Git draws it: round 1, sent back after a test, round 2, joined the main line." width="100%">
  </picture><br>
  <em>From three pasted points to code on the main line.</em>
</p>

Step by step: [Give a request and follow it](docs/guide/request.md). In depth: [requests and tasks](docs/wiki/02-requests-and-tasks.md), [checks and merging](docs/wiki/03-checks-and-landing.md).

### Review the code and take it

What has passed waits in your repository as `refs/swarm/main`. Your own branches and the files you have open stay as they are until you merge it, and you read it like the branch of a colleague. This is the project of `swarm demo` after its first minute:

```console
$ git log --oneline --first-parent main..refs/swarm/main
0c81370 core-7: Mark north on the chart
427e519 core-3: Name the chart
62943c5 coastline/pins: Label the piers
ded5575 coastline/zoom: Double the scale
4354923 Multiply by the new scale instead of adding it.
892f4cb Double the grid spacing.
$ git diff main...refs/swarm/main -- map.mjs
```

```diff
@@ -1,4 +1,4 @@
-export const units = 1;
+export const units = 2;
 export const scale = distance => distance * units;
 
 export const ports = ["Bay", "Cove"];
```

`git merge refs/swarm/main` takes it over. Each merge names its task, and `swarm task show coastline/zoom` says who wrote it, who tested it and what he saw. For a project on GitHub, every task can come as a pull request of its own instead:

```sh
swarm repo set harbour --path ~/code/harbour --base main --remote owner/harbour --pulls open
```

### One place for what needs you

A question tells you what you get and what it costs you, which answer the agents recommend, and what happens if you don't answer. Whatever doesn't depend on it goes on meanwhile. You can hand it back with a question of your own, put it off, or pass it to somebody else. One command (`swarm halt`), or the stop button on every page, stops an agent, a part of the project or everything, and lets it go on later (`swarm halt --off`).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/asks-en-dark.webp">
    <img src="docs/assets/plates/asks-en-light.webp" alt="Three windows of the page For you. Above: the question what the map shows when the lift at Cove stands still, with three answers, what each means, and the recommended one chosen. Lower left: an agent asks whether it may run npm install pmtiles@4, with the buttons Allow once, Allow for this session and Don’t allow it. Lower right: the question about the lift on a phone." width="100%">
  </picture><br>
  <em>What needs you: a decision, a permission, on the computer and on the phone.</em>
</p>

Step by step: [Answer and decide](docs/guide/answer.md). In depth: [messages and questions](docs/wiki/04-messages-and-questions.md).

### Agents that settle things among themselves

A question stays open until somebody has answered it, a vote until the missing voices can't change the result, an approval until enough have said yes or one has said no. Each agent gets a message at a moment that suits its work, and a receipt says when it was read. There are eleven kinds of message, and [one of your own](docs/guide/types.md) is a single JSON file. What is worth keeping lies in the [library](docs/wiki/05-library.md), with every version of it.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/messages-en-dark.webp">
    <img src="docs/assets/plates/messages-en-light.webp" alt="Three windows. Above: the conversations of the swarm with sender, reader, number and time. Lower left: a vote on how the map lies on the phone, four for one file, one for a folder of tiles, two not cast; it ended early because they couldn’t change the result. Lower right: a relay in which ada, ben and cora each added a part before it returned to pilot." width="100%">
  </picture><br>
  <em>Agents ask each other first: a vote with its result, a text passed from one to the next.</em>
</p>

### Alone, on several computers, or with others

Everything runs on one computer to begin with. A colleague whom you invite works with his own agents and his own account on his own machine, and sees only the part of the project you gave him. Two computers of your own both keep the whole record; when the line between them breaks, each goes on, and they catch up afterwards. We have tried both between two Macs on a private network, with scripted agents: through a cut of a minute, a server that was killed, and a colleague whose rights were taken back.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/team-en-dark.webp">
    <img src="docs/assets/plates/team-en-light.webp" alt="Two windows of the page Team. Above: the zones with their coordinators, unfinished tasks and the rights of Mara Lind and Theo Brandt; where they have none, it says that they see nothing. Below: the members with what each may do and on how many devices they are signed in." width="100%">
  </picture><br>
  <em>Who may do what, zone by zone.</em>
</p>

Step by step: [Connect your agents](docs/guide/connect.md), [Invite a colleague](docs/guide/invite.md). In depth: [people and machines](docs/wiki/07-people-and-machines.md).

### Figures you can act on

What each model, each task and each part of the project has used; how often work passed at the first attempt; where the hours went. A daily limit in dollars or tokens is one setting.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/figures-en-dark.webp">
    <img src="docs/assets/plates/figures-en-light.webp" alt="Three windows. Above: 67 finished tasks over one day. Lower left: the module A route within 200 ms after two rounds, 410 and then 230 milliseconds against a dashed target line, with the time and cost of each round. Lower right: the agents at work over the day, split by model." width="100%">
  </picture><br>
  <em>How far the work is, what it costs, and whether a target comes closer.</em>
</p>

In depth: [agents and accounts](docs/wiki/06-agents-and-accounts.md).

### It can be left alone

The agents are processes of their own. When the server restarts, they go on working, and it reads what it has missed. Every night it makes a backup, which only counts once it has been restored on trial.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/diagrams/machine-en-dark.svg">
    <img src="docs/assets/diagrams/machine-en-light.svg" alt="Four processes and files on one machine, from left to right over about two seconds. The keeper runs all the time, sees that the hub has ended and starts it again 0.6 seconds later. The agent ferry-t23-claude is a process of its own and writes every step into its file, lines 8409 to 8420, without a pause. The hub hadn't read lines 8412 to 8415; it goes on from 8412." width="100%">
  </picture><br>
  <em>The hub was away for 0.6 seconds: the agent worked on, and the hub read on from the line it had missed.</em>
</p>

Step by step: [Look after the server](docs/guide/server.md). In depth: [running for months](docs/wiki/08-running-for-months.md).

## Install

```sh
curl -fsSL https://github.com/Orbit-Labs-AI/Orbit-Swarm/releases/latest/download/install.sh | sh
```

The installer checks the signature of what it loads, asks for no password and leaves the files of your shell alone. Everything goes into `~/.orbit-swarm`, with one link in `~/.local/bin`; if that folder isn't on your `PATH`, it prints the line that adds it. `swarm uninstall` takes it all away again.

| System | What it needs | Installed, updated and removed again on |
| --- | --- | --- |
| macOS 13 or later | nothing else | macOS 27 with Apple silicon |
| Linux with glibc 2.28 or later | `bubblewrap` and a systemd user session: agents and tests run behind these walls and don't start without them. On Ubuntu 24.04, [AppArmor has to allow it](docs/wiki/11-when-something-fails.md#walls-on-linux) | Ubuntu 24.04 and Debian 12 on arm64 |

There are packages for Intel and Apple silicon, for x64 and arm64.

First look at it without an account:

```sh
swarm demo
```

It opens a small made-up project in which scripted agents plan, ask you something, fail a test, repair the fault and merge. It takes about four minutes, and Ctrl-C removes it. Then go on with your own agents:

```sh
swarm connect
```

This finds the agents on your computer and asks before it spends anything on a trial. [The first ten minutes](docs/guide/start.md) go through both.

**From source**, with Git and Node 26, there is nothing to install or build:

```sh
git clone https://github.com/Orbit-Labs-AI/Orbit-Swarm.git
cd Orbit-Swarm
export PATH="$PWD/bin:$PATH"
swarm demo
```

## Which agents

Tried on 31 December 2026 through the seven steps of `swarm harness try` (start, message, tool, stop, end, resume, recall) inside the real sandbox.

### Tried with a real account

| Agent | Version | Result |
| --- | --- | --- |
| Codex | 0.180.0 | passed all seven steps and full work with a helper |
| Claude Code | 2.1.358 | passed all seven steps and wrote a request of two tasks that Pi tested |
| Pi | 1.12.0 | passed all seven steps and full work with a helper |
| Antigravity | 1.6.6 | passed all seven steps and full work with a helper |
| GitHub Copilot CLI | 1.0.129 | passed all seven steps (`gpt-4.1`); unsigned refusal verified |

### Works with your own account

Tried here without an account: all seven steps passed with the real program against a local stand-in for its model (`test/slow/harness-standin.test.mjs`).

| Agent | Version | Result |
| --- | --- | --- |
| DeepSeek Harness | 0.4.0-rc.2 | passed all seven steps |
| OpenCode | 2.7.0 | passed all seven steps |
| Qwen Code | 0.35.1 | passed all seven steps |
| Kimi | 2.12.0 | passed all seven steps |
| goose | 1.64.0 | passed all seven steps |

Before a program gets work on your computer, `swarm harness try` goes through those seven short steps with it. Others that speak the [Agent Client Protocol](https://agentclientprotocol.com) need a description of a few lines. If you have none at all, `swarm pi install` brings one that works with an API key.

## What it does not do

It writes no plans and judges no code by itself; agents do. It doesn't save tokens: more agents use more of them. It looks for smuggled instructions in every message but recognises only a small part of them, so the safety lies in rights, separate checkouts and independent checks.

- Everything lies on your computer, and the page opens only there until you let others in.
- Keys stay in the keychain of the system, or in a file that only you can read; the program shows only their names.
- An agent can never do more than the person it belongs to.
- **Telemetry is on in the packages.** Once a day they send anonymous counts to `swarm-team.fhxgs.cc`, so that we see what is used and what fails: rounded numbers, the version, the system and the places of errors, but no names, texts, paths or addresses. The program tells you at its first start, and nothing leaves before a day has passed. `swarm telemetry show` prints the next report, `swarm telemetry off` ends it for good. Run from source, it sends nothing.

[Chapter 9 of the wiki](docs/wiki/09-safety-and-privacy.md) says what protects you and what doesn't.

## How it is built

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/diagrams/architecture-en-dark.svg">
    <img src="docs/assets/diagrams/architecture-en-light.svg" alt="Three parts of one process lie below each other. Entrances: command line, HTTP, MCP, programs, phone and page. Modules, by name: tasks and plans, agents and dispatch, checks and landing, messages, zones and people, troubles and watch, context and library, machines, figures, extensions. Core: declaration, rights, guard, transaction, ledger, events, clock, types, rule language, leases, objects, jobs. Blue: a write runs from the command swarm send through rights, guard, transaction, ledger and events to the page. Gold: swarm order runs through human, task, dispatch, session, check and repo to merged code. Below: the keeper starts the hub, the hub starts helpers and agents, which run behind the wall of the system; checkouts, contents, backups and board.db lie on the disk. Outside: members' computers, GitHub, notices, telemetry and models. Black: a second computer of your own keeps the whole record, a third one votes." width="100%">
  </picture><br>
  <em>All of Orbit Swarm: every module in one process, the core that they share, and the computers it runs on.</em>
</p>

The entrances call the modules and the modules the core, never the other way round. One process writes into one SQLite file, and a change is saved before anybody hears of it. What can be a rule is done by the server; what takes judgement is done by an agent or by you. It is written for Node 26, which the installer brings along, and has no npm dependencies. [Chapter 1 of the wiki](docs/wiki/01-structure.md) goes on from here.

<details>
<summary>A new command is one file</summary>

This is for a copy of the source. (A package is signed as a whole: `swarm doctor --install` would call a changed file broken, and the next update replaces it. To an installed server you add [types and scripts](docs/wiki/10-types-modules-scripts.md).)

Save this as `modules/finished.mjs`, add `load("finished"),` to the list in `core/modules.mjs` and restart. The help, the HTTP address and the rights of the command come from its declaration; [Writing a module](guide/module.md) goes on from here.

```js
export const finished = {
  name: "finished",
  verbs: {
    finished: {
      say: "the last tasks completed in a zone",
      args: "<zone:zone> --limit:int=3",
      eg: ["swarm finished core --limit 2"],
      right: "lead", looks: true,
      run(hub, { zone, limit }) {
        const events = hub.read("log", { zone, kind: "task.done", limit });
        return events.map(e => e.text).join("\n") || "nothing yet";
      }
    }
  }
};
```

</details>

## Help, faults and changes

`swarm doctor` says what is wrong with an installation, and [When something fails](docs/wiki/11-when-something-fails.md) goes on from there. Report a fault as an [issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues); how to report a hole in the security stands in [SECURITY](SECURITY.md). Whoever wants to change the program begins with [CONTRIBUTING](CONTRIBUTING.md).

Orbit Swarm is free under the [MIT licence](LICENSE).
