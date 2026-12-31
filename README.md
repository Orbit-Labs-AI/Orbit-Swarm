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
  <a href="#install"><img alt="For macOS, Linux and WSL2" src="https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20WSL2-4a5560?style=flat-square"></a>
  <a href="#how-it-is-built"><img alt="No npm dependencies" src="https://img.shields.io/badge/npm%20dependencies-none-4a5560?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-4a5560?style=flat-square"></a>
</p>

English | [简体中文](README.zh-CN.md)

[Install](#install) · [Tutorials](docs/README.md#tutorials) · [Wiki](docs/README.md#wiki) · [Commands](docs/commands.md) · [Help](docs/wiki/11-when-something-fails.md)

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
    <img src="docs/assets/plates/way-en-light.webp" alt="Four windows. Upper left: the window for a new request with three numbered points. Right: the plan made of it, 34 tasks in chains, 22 of them done. Lower left: the three conditions of one task, all met, with what the testers wrote. Below: the way of that task as Git draws it: round 1, sent back after a test, round 2, joined the main line." width="100%">
  </picture><br>
  <em>From three pasted points to code on the main line.</em>
</p>

For the steps, see [Give a request and follow it](docs/guide/request.md). [Chapter 2](docs/wiki/02-requests-and-tasks.md) and [chapter 3 of the wiki](docs/wiki/03-checks-and-landing.md) explain how it works.

### One place for what needs you

A question tells you what you get and what it costs you, which answer the agents recommend, and what happens if you don't answer. Whatever doesn't depend on it goes on meanwhile. You can hand it back with a question of your own, put it off, or pass it to somebody else. One command, or one button on every page, stops an agent, a part of the project or everything, and lets it go on later.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/asks-en-dark.webp">
    <img src="docs/assets/plates/asks-en-light.webp" alt="Three windows of the page For you. Above: the question what the map shows when the lift at Cove stands still, with three answers, what each means, and the recommended one chosen. Lower left: an agent asks whether it may run npm install pmtiles@4, with the buttons Allow once, Allow for this session and Don’t allow it. Lower right: the question about the lift on a phone." width="100%">
  </picture><br>
  <em>What needs you: a decision, a permission, on the computer and on the phone.</em>
</p>

For the steps, see [Answer and decide](docs/guide/answer.md). [Chapter 4 of the wiki](docs/wiki/04-messages-and-questions.md) explains how it works.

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

Everything runs on one computer to begin with. A colleague whom you invite works with his own agents and his own account on his own machine, and sees only the part of the project you gave him. So far this has been tried between servers on one machine, not yet between separate ones.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/team-en-dark.webp">
    <img src="docs/assets/plates/team-en-light.webp" alt="Two windows of the page Team. Above: the zones with their coordinators, unfinished tasks and the rights of Mara Lind and Theo Brandt; where they have none, it says that they see nothing. Below: the members with what each may do and on how many devices they are signed in." width="100%">
  </picture><br>
  <em>Who may do what, zone by zone.</em>
</p>

For the steps, see [Connect your agents](docs/guide/connect.md) and [Invite a colleague](docs/guide/invite.md). [Chapter 7 of the wiki](docs/wiki/07-people-and-machines.md) explains how it works.

### Figures you can act on

What each model, each task and each part of the project has used; how often work passed at the first attempt; where the hours went. A daily limit in dollars or tokens is one setting.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/plates/figures-en-dark.webp">
    <img src="docs/assets/plates/figures-en-light.webp" alt="Three windows. Above: 67 finished tasks over one day. Lower left: the module A route within 200 ms after two rounds, 410 and then 230 milliseconds against a dashed target line, with the time and cost of each round. Lower right: the agents at work over the day, split by model." width="100%">
  </picture><br>
  <em>How far the work is, what it costs, and whether a target comes closer.</em>
</p>

[Chapter 6 of the wiki](docs/wiki/06-agents-and-accounts.md) explains how accounts, prices and limits work.

### It can be left alone

The agents are processes of their own. When the server restarts, they go on working, and it reads what it has missed. Every night it makes a backup, which only counts once it has been restored on trial.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/diagrams/machine-en-dark.svg">
    <img src="docs/assets/diagrams/machine-en-light.svg" alt="Four processes and files on one machine, from left to right over about two seconds. The keeper runs all the time, sees that the hub has ended and starts it again 0.6 seconds later. The agent ferry-t23-claude is a process of its own and writes every step into its file, lines 8409 to 8420, without a pause. The hub hadn't read lines 8412 to 8415; it goes on from 8412." width="100%">
  </picture><br>
  <em>The hub was away for 0.6 seconds: the agent worked on, and the hub read on from the line it had missed.</em>
</p>

For the steps, see [Look after the server](docs/guide/server.md). [Chapter 8 of the wiki](docs/wiki/08-running-for-months.md) explains how it works.

## Install

```sh
curl -fsSL https://github.com/Orbit-Labs-AI/Orbit-Swarm/releases/latest/download/install.sh | sh
```

It needs macOS 13 or Linux with glibc 2.28, or later; on Windows, use WSL2. The installer asks for no password, leaves the files of your shell alone and puts everything into `~/.orbit-swarm`, with one link in `~/.local/bin`. If the installer says `~/.local/bin` is not on your `PATH`, run the `export PATH="$HOME/.local/bin:$PATH"` line it prints (or add that line to `~/.zshrc` or `~/.bashrc` for future shells). `swarm uninstall` takes it away again.

Then look at it without an account, and connect your own agents:

```sh
swarm demo
swarm connect
```

`swarm demo` opens a small made-up project in which scripted agents plan, ask you something, fail a test, repair the fault and merge. It takes about four minutes, and Ctrl-C removes it. `swarm connect` finds the agents on your computer and asks before it spends anything on a trial. [The first ten minutes](docs/guide/start.md) go through both.

## Which agents

Tried on 31 December 2026, each with its cheapest model. To pass, an agent had to read its first message, call `swarm` by itself, hand in a task, get a piece of work back from a helper of another make, and still know the helper's words after it had been closed and opened again.

| Agent | Version | Result |
| --- | --- | --- |
| Codex | 0.180.0 | passed |
| Pi | 1.12.0 | passed |
| Antigravity | 1.6.6 | passed |
| OpenCode | 1.19.6 | passed |
| Claude Code | 2.1.358 | verified so far up to reading its first message |
| DeepSeek Harness | 0.4.0-rc.2 | experimental, not yet fully verified |
| Gemini CLI | 0.74.1 | experimental, not yet fully verified |

Others that speak the [Agent Client Protocol](https://agentclientprotocol.com) need a description of a few lines. If you have none at all, `swarm pi install` brings one that works with an API key.

## What it does not do

It writes no plans and judges no code by itself; agents do. What has been merged waits in your repository as `refs/swarm/main`, and your own checkout stays as it is until you take it over. It doesn't save tokens: more agents use more of them. It looks for smuggled instructions in every message but recognises only a small part of them, so the safety lies in rights, separate checkouts and independent checks.

- Everything lies on your computer, and the page opens only there until you let others in.
- Keys stay in the keychain of the system; the program shows only their names.
- Anonymous usage and fault counts are on by default in release builds once the first-run notice has been shown, and wait a full day before the first report leaves. They hold rounded counts and numbered error sites — never names, texts, paths or addresses. Run `swarm telemetry show` to inspect the exact next report, `swarm telemetry off` (or the switch on the page, `DO_NOT_TRACK=1` or `SWARM_TELEMETRY=0`) to turn it off at once; demos, tests, CI, self-built copies and member devices send nothing.
- An agent can never do more than the person it belongs to.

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

Save this as `modules/finished.mjs`, add `load("finished"),` to `core/modules.mjs` and restart. The help, the HTTP address and the rights of the command come from its declaration; [Writing a module](guide/module.md) explains the rest.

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
