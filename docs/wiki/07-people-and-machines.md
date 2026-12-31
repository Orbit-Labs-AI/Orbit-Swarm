# 7. People and machines

English | [简体中文](07-people-and-machines.zh-CN.md) | [All chapters](../README.md#wiki)

This chapter explains Orbit Swarm's three deployment topologies, five-level zone permission hierarchy, member-node boundaries, multi-host ledger replication with witness failover, and public entrance controls. For step-by-step onboarding, see [Invite a colleague](../guide/invite.md).

On 31 December 2026, two-host replication was verified between two Macs on a private network with scripted agents: both hosts maintained identical records, continued writing across a one-minute disconnect and caught up on reconnect, failed over when the lead stopped and fenced out the stale lead upon return, and revoked a member agent's zone access within one second.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/reach-en-dark.svg">
    <img src="../assets/diagrams/reach-en-light.svg" alt="Left: one laptop with the record and its agents. Middle: a Mac mini and a laptop, each with the whole record; the mini looks after the zones ferry and map, the laptop after app, and they fill each other in through their logs. Right: a team server keeps the only record; the laptops of Mara and Theo hold only their own agents, and a phone is for looking and answering." width="100%">
  </picture><br>
  <em>One binary across three topologies, differing only by which hosts store the full database.</em>
</p>

| Topology | Full `board.db` hosts | Typical use |
| --- | --- | --- |
| Single machine | 1 laptop or workstation | Solo developer with local agents |
| Linked personal hosts | 2+ hosts (optional witness) | Split zones across an always-on host and a laptop |
| Team hub + member nodes | 1 central hub (or replicated cluster) | Multiple collaborators keeping keys and transcripts local |

## Zones and rights

Projects are organized into hierarchical zones. Tasks, agents, messages, and files each belong to one zone. Grants inherit downward to child zones unless a zone is marked `--isolated`, which requires its own explicit grant.

```sh
swarm zone open harbour.signs "Signs on the map"
swarm zone open survey "Survey data" --isolated
swarm member grant mara lead --zone harbour
swarm member who harbour
```

`core/rights.mjs` defines five ordered permission levels (plus `none`), each strictly including all lower levels:

| Level | Permits |
| --- | --- |
| `none` | No visibility; item is absent from lists, counts, search, and error text |
| `see` | Read tasks, messages, files, and counts |
| `say` | Send messages and answers |
| `work` | Claim tasks, run worktrees, submit proofs |
| `lead` | Plan, dispatch, manage zone decisions and reverts |
| `admin` | Change zone configuration, repositories, and member grants |

No agent can ever hold higher authority than the person who owns it.

## A member's computer

Members run the same binary (set a separate `SWARM_ROOT` if also running a personal board on the same machine). State is strictly partitioned:

| Kept on member machine | Kept on hub |
| --- | --- |
| Device key, provider API keys, agent transcripts, task worktrees | Board database, task graph, zone artifacts, shared receipts |

Leaving or being revoked triggers `swarm down` followed by `swarm server leave`, unlinking the board cleanly while preserving local agent settings. Members can cap personal daily spend with `swarm member budget '$20'` independently of the board's `dayBudget`.

Members may lend capacity (an agent, account, or machine) under explicit monetary and time caps. Pass `--yes` to attest compliance with your provider's account-sharing terms:

```sh
swarm share add mini/codex @harbour/* --most '$5' --hours 09:00-18:00 --yes
swarm share list
```

During a network drop, local agents continue working against existing state and buffer outbound calls for idempotent replay on reconnect. If a task was reassigned while offline, the returning result is kept beside the replacement and both parties are notified.

## A second computer of your own

Two or more owned hosts can each store the full record. Each zone has exactly one writer host at a time, and hosts catch up through log replication (Git bundle v2 transfers are capped at `50 MiB` and secret-scanned before transfer).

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

Exchange the printed pairing codes and give the dialer the listener address:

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

Check replication health with `swarm link show`, and transfer zone write ownership with `swarm zone move harbour --home laptop`.

| Cluster size | Failover mode | Quorum / witness detail |
| --- | --- | --- |
| 2 hosts | Manual (`swarm lead take`) | Avoids split-brain when a disconnected host cannot distinguish outage from partition |
| 3+ voices (including witness) | Automatic election | A lightweight witness seals ballots with AES-256-GCM (12-byte IV, 16-byte tag) without storing the board |

## Doors for others

External network access is disabled by default. `swarm public on` opens a listener strictly for invited devices; `swarm public off` shuts it immediately.

| Flag | Effect | Security note |
| --- | --- | --- |
| `--from-header cf-connecting-ip` | Reads visitor IP behind a loopback tunnel (e.g., Cloudflare Tunnel) | Keeps per-client `429` rate limits independent instead of sharing `127.0.0.1` |
| `--pages` | Enables browser web UI for invited members | Requires `wss:`; phone sign-in via `swarm open --phone` is single-use and expires in 5 minutes |
| `--guests` | Enables read-only anonymous visits | Requires `wss:` and explicit `swarm member grant guest see --zone harbour`; excludes isolated zones, ungranted zones, global messages, notices, costs, secrets, and write actions |
