# 7. People and machines

English | [简体中文](07-people-and-machines.zh-CN.md) | [All chapters](../README.md#wiki)

For whoever isn't alone on a board, or has a second computer. Afterwards you know what a zone keeps apart, what a member's computer holds, and what goes on when a line breaks. The steps are in [Invite a colleague](../guide/invite.md). On 31 December 2026 this was tried between two Macs on a private network, with scripted agents: both kept the same record, worked on while the line was cut for a minute and caught up afterwards; when the lead was killed, the other took over and shut the old one out as it came back; a member's agents ran on his own machine, saw only his zone, and lost it within a second when it was taken from him.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/reach-en-dark.svg">
    <img src="../assets/diagrams/reach-en-light.svg" alt="Left: one laptop with the record and its agents. Middle: a Mac mini and a laptop, each with the whole record; the mini looks after the zones ferry and map, the laptop after app, and they fill each other in through their logs. Right: a team server keeps the only record; the laptops of Mara and Theo hold only their own agents, and a phone is for looking and answering." width="100%">
  </picture><br>
  <em>One program in three sizes: what differs is which machine keeps the whole record.</em>
</p>

## Zones and rights

A project is divided into zones, and a zone can have zones below it. Agents, tasks, messages and files belong to one. A right is given for a zone and holds for everything below it, except for isolated zones: those need a right of their own.

```sh
swarm zone open harbour.signs "Signs on the map"
swarm zone open survey "Survey data" --isolated
swarm member grant mara lead --zone harbour
swarm member who harbour
```

The five rights are `see`, `say`, `work`, `lead` and `admin`, each including the ones before. What somebody may not see is left out of lists, counts, search results and error messages alike, so that nothing hints at it. No agent can do more than the person it belongs to.

## A member's computer

A member runs the same program (using a separate `SWARM_ROOT` if he also keeps a personal board on the same computer). His computer keeps his key, the conversations of his agents and their checkouts, and no copy of the board; when he leaves or is cut off, `swarm down` followed by `swarm server leave` unlinks the board cleanly while preserving local agent settings. A task that he takes is done there and paid from his account; he can cap his own daily spend with `swarm member budget '$20'` alongside any board-wide `dayBudget`, and the server never holds his keys. He can lend an agent, an account or the machine to others within a limit, and sees who used what. `--yes` says that he has read the terms of his provider, because many of them forbid sharing an account:

```sh
swarm share add mini/codex @harbour/* --most '$5' --hours 09:00-18:00 --yes
swarm share list
```

If the line breaks, his agents go on with what they have. What he writes meanwhile waits and is sent when the line is back, each thing once. If a task has been given to somebody else in the meantime, his result isn't lost: it lies beside the other one, and both are told.

## A second computer of your own

Two of your own computers can both hold the whole record. Each zone is written by one of them, and they fill each other in, so that a notebook on the train can go on with its zones. Give each of them a name; the one that is always on leads:

```sh
# on the computer that is always on
swarm link init studio --bind 192.168.1.20 --port 4545

# on the notebook
swarm link init laptop --lead studio
```

```text
studio=ddfe94430455… 192.168.1.20:4545
laptop=2c291df74b9c…
```

Each of them prints its name and a long code. Give the code to the other one, and the address to the notebook as well:

```sh
# on the computer that is always on
swarm link add laptop=2c291df74b9c…

# on the notebook
swarm link add studio=ddfe94430455… --at 192.168.1.20:4545
```

```text
listening for laptop
linked to studio
```

After that, `swarm link show` says since when they have been connected, and `swarm zone move harbour --home laptop` gives a zone to the notebook.

With two computers, the one that is always on leads. If it dies, the other can't know whether it is dead or only the line is cut, so it waits until you say that it shall take over. With a third voice, which may be a small device that only votes, the change happens by itself.

## Doors for others

By default there is no way in from outside. `swarm public on` opens one for invited devices only; behind a loopback tunnel such as Cloudflare Tunnel, pass `--from-header cf-connecting-ip` so per-visitor rate limits apply to each external client rather than `127.0.0.1`. `--pages` lets members use the page in their browser as well (sign in from a phone with `swarm open --phone`, valid once for five minutes). `--guests` enables read-only visits without an account, and only for ordinary zones explicitly granted with `swarm member grant guest see --zone harbour`: guests see open tasks, zone messages, non-private files, and progress counts in granted zones, and never see isolated zones, ungranted zones, global messages, notices, members' accounts/costs, secrets, or write controls. `swarm public off` closes everything at once.
