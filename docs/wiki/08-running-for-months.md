# 8. Running for months

English | [简体中文](08-running-for-months.zh-CN.md) | [All chapters](../README.md#wiki)

For whoever runs a board that others rely on. Afterwards you know what the server looks after by itself, when it calls you, how much room it needs, and what to do when a computer dies. The steps are in [Look after the server](../guide/server.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/backup-en-dark.svg">
    <img src="../assets/diagrams/backup-en-light.svg" alt="The steps of a backup from four in the morning, drawn on a scale of seven seconds. The board is read and written all the time. Expired rows are cleared in small parts, unused files dropped, the database copied in 0.8 seconds. The copy is restored in a separate folder, all files are counted and one task is read. Only then the copy is kept and the oldest goes, and it is sent encrypted to a second place, where it is read back. If a step fails, the new copy goes and the old ones stay." width="100%">
  </picture><br>
  <em>A backup counts only after it has been restored once, and the board goes on meanwhile.</em>
</p>

## What it looks after by itself

| What | When | What happens |
| --- | --- | --- |
| Backup | every night at four | copied, restored on trial, counted, then kept: the last seven, and four Sundays |
| Old events | every night | ordinary ones go after 400 days; votes, decisions and rights stay |
| Disk | all the time | a warning below 20 GB, no new runs and uploads below 10, no writing below 2 |
| Memory | all the time | above 1 GB (lowerable via `memoryMost`) it starts again quietly; three times in a day become a fault |
| Logs | on write | `state/logs/hub.log` rotates at 10 MiB, keeping five files (mode `0600`) |
| A server that hangs | every 10 seconds | after 25 seconds without an answer it is ended and started again |
| A server that keeps failing | five times in ten minutes | it rests, still shows everything and starts no work, until `swarm server rest --off` |

If the backup is more than 26 hours old, you hear of it. `swarm set backupAt 5` moves it to another hour, and `swarm setting list backup` shows what else can be set.

## How much room it needs

| Who works on it | Events and messages a day | Database after a year | Files in a year |
| --- | --- | --- | --- |
| One person | 5,000 and 500 | 0.8 GB | 1 to 2 GB |
| Ten people | 20,000 and 3,000 | 3.4 GB | 5 to 15 GB |
| Thirty people | 100,000 and 20,000 | 18 GB | 20 to 60 GB |

These are estimates from the size of the entries. Seven copies of the database lie on the same disk, so plan eight times the size of the database and the files on top. The agents need far more memory than the server: between 75 and 190 MB each while they are idle.

## When the computer dies

You need the second backup and the recovery key. On the new computer:

```sh
export SWARM_ROOT="$HOME/swarm-restored"
swarm server backup-key --import
swarm server restore /Volumes/Backup/orbit-swarm/2026-12-31
swarm server access-review
swarm up
```

What was written after the backup is gone, unless another computer of yours has a copy of the record. Before the way in is opened again, you go through the devices and rights once and confirm them with `swarm server access-review --approve`, because somebody may have been cut off after the backup was made. If the old computer was stolen, `swarm server key --now` makes its key worthless.

A Time Machine restore or disk image may change a file's identity. If `swarm up` reports a copy, do not run both boards. Stop the old one and restore a verified backup into a new, empty folder. If the image is all that remains of a standalone board, the [server guide](../guide/server.md) shows how to make and verify a backup offline. Check interrupted tasks in **For you** before using `swarm task free` with each task number.

## Updates

An update is never taken by itself. It is checked by its signature, tried on a copy of every board, and then switched to; for ten minutes the old version stands ready to come back by itself. `swarm update --bundle ./offline` makes a folder with everything for a computer without a network, and `sh install.sh --from ./offline` installs from it.

## Move to a larger computer

```sh
swarm server move studio
```

This moves zone by zone to a linked computer while everybody goes on working, and leaves the new address at the old place. Before that it often helps to let the agents run elsewhere, so that the server has its computer to itself.

## Try the bad case

A backup that nobody has restored is a hope. `swarm server try` does it without touching anything. Once a year, restore the copy from the second place on another computer, with the key as you wrote it down.

On a demo board (`SWARM_DEMO=1`), you can rehearse days or months ahead with `swarm demo clock +26h`. Without `--jump`, calendar schedules such as nightly backups, retention, and monthly closings run in order while process uptime stays real and live agent silence timers are not tripped at once; add `--jump` to move only wall time and simulate a clock jump.
