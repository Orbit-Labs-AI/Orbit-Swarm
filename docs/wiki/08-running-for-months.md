# 8. Running for months

English | [简体中文](08-running-for-months.zh-CN.md) | [All chapters](../README.md#wiki)

This chapter documents automated housekeeping, keeper crash-recovery and rollback policy, storage sizing, disaster recovery, offline signed updates, live zone migration, and clock rehearsal. For day-to-day commands, see [Look after the server](../guide/server.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/backup-en-dark.svg">
    <img src="../assets/diagrams/backup-en-light.svg" alt="The steps of a backup from four in the morning, drawn on a scale of seven seconds. The board is read and written all the time. Expired rows are cleared in small parts, unused files dropped, the database copied in 0.8 seconds. The copy is restored in a separate folder, all files are counted and one task is read. Only then the copy is kept and the oldest goes, and it is sent encrypted to a second place, where it is read back. If a step fails, the new copy goes and the old ones stay." width="100%">
  </picture><br>
  <em>A backup is promoted only after a trial restore verifies its objects and reads back a task.</em>
</p>

## What it looks after by itself

`modules/watch.mjs` and `modules/watch/maintenance.mjs` schedule six recurring housekeeping tasks and enforce live thresholds:

| Check / job | Schedule / default | Action |
| --- | --- | --- |
| `backup` | Daily at `04:00` (`backupAt`) | Copies DB and referenced objects, trial-restores in isolation, retains last 7 daily + 4 Sunday snapshots; warns if older than `26` h (`backupMaxAge`) |
| `clean` | Daily at `04:00` | Prunes ordinary events older than 400 days while retaining votes, decisions, and rights forever |
| `check` | Daily at `04:00` | Runs SQLite integrity check in a child process |
| `public-probe` | Every `10` min (`probeEvery`) | Probes the open external address for reachability and certificate expiry |
| `wal` | Every minute | Tracks WAL growth (threshold marks at `256` and `512` MiB) |
| Disk free (`diskMarks`) | Continuous | Warns below `20` GiB, blocks runs/uploads below `10` GiB, blocks member writes below `2` GiB |
| `memory` (`memoryMost`) | Every minute | Quietly restarts when hub RSS exceeds `1024` MiB; 3 restarts in one day raise a fault |
| Log rotation | On write | `state/logs/hub.log` rotates at `10` MiB, keeping `5` files (mode `0600` inside `0700` dir) |

### Keeper recovery policy

`core/keep-policy.mjs` governs how the keeper responds to hangs and crashes:

| Condition | Threshold | Keeper action |
| --- | --- | --- |
| Unresponsive hub | Checked every 10 s; no answer for 25 s | Terminates and restarts the hub |
| Repeated crash | 5 crashes in 10 min (backoff `0`, `1`, `2`, `4` s) | Enters `rest` mode (serves reads, stops new work) until `swarm server rest --off` |
| Faulty non-safety step | 2 crashes in 10 min | Skips that reaction/step while keeping all safety modules active |
| Post-update failure | Fails before ready, or 3 crashes in 10 min | Rolls back automatically to the previous version (holds in `rest` if previous was stop-withdrawn) |

Safety-critical modules (`rights`, `auth`, `guard`, `isolation`, `store`, `backup`, `restore`, `key`, `member`, `secret`, `watch`, etc.) are never skipped.

Change the nightly hour with `swarm set backupAt 5`, and inspect all backup settings with `swarm setting list backup`.

## How much room it needs

| Scale | Daily events / messages | Database after 1 year | Blob files after 1 year |
| --- | --- | --- | --- |
| 1 person | 5,000 / 500 | 0.8 GB | 1–2 GB |
| 10 people | 20,000 / 3,000 | 3.4 GB | 5–15 GB |
| 30 people | 100,000 / 20,000 | 18 GB | 20–60 GB |

Estimates derive from row sizes. With seven local snapshots on the same volume, provision roughly eight times the database size plus referenced objects. Idle agent processes consume far more RAM than the hub: roughly 75–190 MB each.

## When the computer dies

Restore onto a replacement host using the off-machine backup and the recovery key:

```sh
export SWARM_ROOT="$HOME/swarm-restored"
swarm server backup-key --import
swarm server restore /Volumes/Backup/orbit-swarm/2026-12-31
swarm server access-review
swarm up
```

Writes after the snapshot timestamp are lost unless replicated to another linked host. Before reopening external doors, inspect devices and grants with `swarm server access-review --approve` in case a member was revoked after the backup ran. If the old host was stolen, invalidate its key immediately via `swarm server key --now`.

If a Time Machine restore or disk image alters file identity and `swarm up` reports a duplicate copy, never run both boards concurrently. Stop the original and restore a verified backup into a fresh empty folder. For standalone recovery from an image, see the [server guide](../guide/server.md). Check interrupted tasks under **For you** before freeing them with `swarm task free`.

## Updates

Updates never apply automatically. Each release is signature-verified, trial-run against copies of every board on the host, and swapped atomically while retaining the previous version for the 10-minute automatic rollback window. Build an air-gapped bundle with `swarm update --bundle ./offline` and install via `sh install.sh --from ./offline`.

## Move to a larger computer

```sh
swarm server move studio
```

Zones migrate sequentially to a linked host without halting active work, leaving forwarding metadata at the old address. For CPU- or RAM-bound hosts, offload agent execution to member machines first so the hub host serves only storage and scheduling.

## Try the bad case

Run `swarm server try` to drill backup verification without mutating live data. Once a year, restore the off-site backup onto clean hardware using only the stored recovery key.

On a demo board (`SWARM_DEMO=1`), fast-forward schedules with `swarm demo clock +26h`. Without `--jump`, nightly backups, retention, and monthly closings execute in order without tripping live silence timers; pass `--jump` to jump wall-clock time directly and rehearse clock-skew handling.
