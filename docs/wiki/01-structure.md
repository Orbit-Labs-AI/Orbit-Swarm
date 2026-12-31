# 1. How it fits together

English | [简体中文](01-structure.zh-CN.md) | [All chapters](../README.md#wiki)

For whoever wants to know what runs on his computer and why it is built this way. Afterwards you know which processes there are, what survives when one of them ends, and where everything lies.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/layers-en-dark.svg">
    <img src="../assets/diagrams/layers-en-light.svg" alt="The layers lie like the shells of a planet: entrances, work, shared ground, record. Blue: the command swarm send vote arrives, rights allow it to go to the app zone, guard finds no secret in it, messages keep it as number 13, delivery writes seven receipts, the page shows four votes for one file. Gold: three points are pasted into the page, tasks and plan make 34 tasks of them, dispatch chooses model, account and machine, the harness adapter starts Claude Code, checks test each condition, the repository joins the result to the main line." width="100%">
  </picture><br>
  <em>Four layers, each resting on the one below: blue is the way of a vote, gold the way of a request to landed code.</em>
</p>

## Four layers

The **entrances** are the page, the command `swarm`, HTTP and MCP, the programs of the agents, and the devices of members. They all call the same functions; a command isn't allowed more than a button, and the other way round. Below them lies the **work**: tasks, messages, library, checks, repositories, team, faults and figures. Each of these parts keeps its own tables and asks the others through functions. What all of them need is the **shared ground**: rights, guard, types, delivery and the choice of who does what. The **record** at the bottom writes everything down.

A call always goes the same way: who is it, may he, is the text harmless, do it, write it down, then tell the others. The change, the event that tells of it and the answer are saved in one step. Whoever calls again with the same key because the answer got lost gets the first answer, and nothing happens twice.

## The processes on one computer

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/machine-en-dark.svg">
    <img src="../assets/diagrams/machine-en-light.svg" alt="Four processes and files on one machine, from left to right over about two seconds. The keeper runs all the time, sees that the hub has ended and starts it again 0.6 seconds later. The agent ferry-t23-claude is a process of its own and writes every step into its file, lines 8409 to 8420, without a pause. The hub hadn't read lines 8412 to 8415; it goes on from 8412." width="100%">
  </picture><br>
  <em>The hub was away for 0.6 seconds: the agent worked on, and the hub read on from the line it had missed.</em>
</p>

| Process | How many | If it ends |
| --- | --- | --- |
| Keeper | one | the system starts it again, if `swarm service on` has been said |
| Server, called hub | one | the keeper starts it again within about a second |
| Agent | one for each conversation | it is taken up again where it stood |
| Test runs, backups | as needed | the run counts as lost, gives back its place and is repeated |

An agent is connected to the hub by three things: a pipe through which it gets messages, a file into which it writes every step, and a socket for its commands. It never opens the database. That is why the hub can be restarted or updated while agents work.

## Where everything lies

| Place | What |
| --- | --- |
| `~/.orbit-swarm/current` | the program in use, with its own Node |
| `~/.orbit-swarm/data/state/board.db` | the record: tasks, messages, events |
| `~/.orbit-swarm/data/state/objects` | the contents of files, each kept once |
| `~/.orbit-swarm/data/state/backups` | the backups |
| `~/.orbit-swarm/data/wt` | the checkouts of the agents |
| `~/.local/bin/swarm` | the link to the command |

`SWARM_ROOT` names another folder for the data and `SWARM_PORT` another port than 4724, so that several boards can run beside each other.

## Why a single file

A server with a database, a queue and a cache of its own would need three things to look after, and between them there would always be a moment in which one knows more than the other. One SQLite file with one writer has no such moment. It is enough for a team: each command is a short step, and long work runs beside it. If one server is no longer enough, zones move to a second one; see [chapter 7](07-people-and-machines.md).

All commands, addresses, errors and modules are listed from the program itself: [commands](../commands.md), [HTTP](../http.md), [errors](../errors.md), [modules](../modules.md).
