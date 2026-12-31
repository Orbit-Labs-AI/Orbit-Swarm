# Look after the server

English | [简体中文](server.zh-CN.md) | [All tutorials](../README.md)

This tutorial covers production operation for long-lived Orbit Swarm servers: launch-at-login services, resource thresholds and health checks, encrypted off-disk backups, verified restores, rollback-safe updates, chapter archiving, export, dedicated telemetry collection, and ownership handoff.

| Item | Details |
| --- | --- |
| Time | ~20 minutes |
| Prerequisites | A running local board; optional external disk or second directory for off-disk backups |
| Previous / Next | [Invite a colleague](invite.md) / [Write a type of your own](types.md) |

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/update-en-dark.svg">
    <img src="../assets/diagrams/update-en-light.svg" alt="Seven steps: at rest with version 0.1.0, signatures checked, files unpacked and compared, tried out on a copy of the board, switched by changing one link, watched for ten minutes, in use as 0.1.2. If one of the first steps fails, the new files go and nothing has changed. If the new version isn't ready within twenty seconds or breaks down three times, the old one comes back by itself. Later, swarm update --back returns to the old program and keeps everything written since." width="100%">
  </picture><br>
  <em>Nothing is touched before the new version has run on a copy; if it falters within ten minutes, the old one comes back by itself.</em>
</p>

## 1. Run as a background service

Register the server to start at login and restart automatically after unexpected exits:

```sh
swarm service on
swarm service show
```

Use `swarm service off` to remove the service entry. On unattended Macs, disable sleep in Energy Settings and enable automatic startup after power failure.

To host multiple independent installations on one machine (such as a team board and a telemetry receiver), isolate each with its own `SWARM_HOME`, local `SWARM_PORT`, and service label:

```sh
SWARM_HOME="$HOME/.orbit-swarm" SWARM_PORT=4730 swarm service on --label org.example.swarm
SWARM_HOME="$HOME/.orbit-swarm-receiver" SWARM_PORT=4740 swarm service on --label org.example.swarm-receiver
```

## 2. Set resource limits and inspect health

Check system health, locks, database integrity, and backup recency:

```sh
swarm doctor
swarm server show
```

Expected output:

```text
machine      ok      648.5 GB of disk and 8.9 GB of memory are free
service      ok      runs since 2026-12-31 04:31; keeper.lock held; hub.lock held
crashes      ok      no crash files in the last day
board        ok      whole, 0 MB, WAL 4 MB
backup       ok      latest backup is 0 h old
```

> **Under the hood:** The hub holds an exclusive SQLite lock (`hub.lock`), enforces an 8 MiB WAL ceiling, and maintains a pre-allocated 64 MiB disk reserve (`state/spare`). The keeper holds `keeper.lock`, watches heartbeats, rotates `state/logs/hub.log` at 10 MiB (five files, mode `0600`), and records crash dumps.

Local owners can run `swarm doctor --drill` to exercise all twelve fault classes against a disposable board immediately and once per month thereafter. Three consecutive failures for the same fault class pause the schedule; disable it with `swarm doctor --no-drill`.

On shared machines, set explicit memory and disk thresholds (the runtime plus background reader uses roughly 350–600 MiB RSS, so keep `memoryMost` at `768`–`1024` MiB or higher):

```sh
swarm set memoryMost 1024
swarm set diskMarks '[20, 10, 2]'
```

After a power cut, start the original board with `swarm up`. If it reports an error, inspect `swarm server show` and `swarm doctor`, free disk space if needed (the next disk check clears the block), and verify saved history before retrying. If saved history trails the last heartbeat, work pauses: compare against linked devices and external action receipts before running `swarm server rest --off`. For a corrupt database, preserve the folder and restore a verified backup (Section 4).

If startup reports that the disk reserve path is already in use, run `swarm down`, move `state/spare` outside the board folder for inspection, and run `swarm up`. Never delete unrecognized files blindly.

`swarm doctor` is read-only; `swarm doctor --install --fix` repairs safe issues such as missing symlinks. In the web UI, open **Operations**, **Server**. The **Telemetry** row shows release installations sending anonymous daily counts (enabled after the first notice and a 24-hour wait), previews the exact next payload, and provides a one-click **Switch off** button (equivalent to `swarm telemetry show`, `swarm telemetry off`, `DO_NOT_TRACK=1`, or `SWARM_TELEMETRY=0`):

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/server-en-dark.webp">
    <img src="../assets/steps/server-en-light.webp" alt="How the server is: running for 6.7 hours, a backup from 15:09 that was opened and read back, the room on the disk, the public entrance tried from outside four minutes ago, the version, and telemetry noting that a self-built copy sends nothing." width="868">
  </picture>
</p>

## 3. Configure encrypted off-disk backups

Nightly at 04:00, the hub snapshots its database, trial-restores the snapshot, and retains the last 7 daily backups plus 4 Sunday snapshots (plus the 2 most recent pre-update backups). Copy encrypted backups to a second location so a single disk failure cannot wipe both:

```sh
swarm server backup-key show
swarm set backupTo /Volumes/Backup/orbit-swarm
swarm server backup
swarm server backups
```

Expected output:

```text
recovery key (shown once, 51a0f397708b4625):
SWB1-C0A5-C9CD-…
ok: Backup 2026-12-31T06-11-34-hand-4ceda62d… verified in 0.44 s.
```

> **Under the hood:** Remote backup files use the `SWB1` AES-256-GCM envelope format (4-byte magic `SWB1`, 8-byte key ID, fresh 96-bit nonce, ciphertext, and 16-byte tag) with the key ID and relative POSIX path bound as authenticated additional data. Store the recovery key off-machine; without it, remote backups are unreadable.

## 4. Verify and restore backups

Trial-restore the latest backup without modifying live data, or recover a single task or note as a new record:

```sh
swarm server try
swarm server fetch ~/.orbit-swarm/data/state/backups/2026-12-31 T14
```

For a full restore on a new machine or after database loss, start with an empty `SWARM_ROOT`:

```sh
export SWARM_ROOT="$HOME/swarm-restored"
swarm server backup-key --import
swarm server restore /Volumes/Backup/orbit-swarm/2026-12-31
swarm up
```

External devices stay blocked until you audit devices, invitations, and grants (`swarm state` and `swarm server show` remind you). After verifying changes since the backup, reopen access locally with `swarm server access-review --approve`.

Backups preserve board records, not running agent processes or working directories. **For you** lists tasks held during restore. Run `swarm task list --state held`, check external receipts before repeating side effects, then release tasks individually with `swarm task free T1` (using actual IDs).

**Time Machine or a disk image.** Copied boards pause automatically to prevent split-brain writes (`swarm up` and refused commands exit non-zero). Check `swarm server show`, stop the original board, and restore from the newest verified backup (or from a linked peer with newer data). If only a standalone disk image exists, keep the original intact, copy the whole folder, point `SWARM_ROOT` at the copy, run `swarm down`, and run `swarm server backup`. Proceed with restore into a new empty folder only if verification passes (skip key import for local unencrypted backups).

## 5. Update safely with automatic rollback

Check for and apply signed updates:

```sh
swarm update --check
swarm update
```

Updates never install automatically. Each update verifies signatures, negotiates protocol compatibility, backs up the board, tests the new binary on a copy, and flips the `current` symlink atomically. If the new version fails readiness or crashes during the 10-minute watch window, the previous version resumes automatically. Roll back manually anytime with `swarm update --back` while retaining records written since.

## 6. Archive completed work as a chapter

Preview, archive, and list closed chapters:

```sh
swarm chapter close spring --zone harbour --dry
swarm chapter close spring --zone harbour
swarm chapter list
```

Expected output:

```text
# swarm chapter close spring --zone harbour --dry
would: preview chapter spring: 0 tasks, 0 sessions, 0 messages, 0 files

# swarm chapter close spring --zone harbour
name: spring
state: closing
…

# swarm chapter list (once closing finishes)
spring  closed  0 tasks  0 sessions  0 messages  0 files
```

Archiving runs asynchronously (`state: closing` transitions to `closed` in `swarm chapter list`). Closed chapters move finished tasks, sessions, and files out of the active view while leaving open work untouched. Restore visibility with `swarm chapter reopen spring`.

## 7. Export data and uninstall

Export board records in portable formats, or uninstall the runtime while keeping your data directory:

```sh
swarm server export ./board-export
swarm uninstall --keep-data
```

`swarm uninstall` previews every path to remove, asks once, and leaves external coding agent configs untouched.

## 8. Run a dedicated telemetry receiver

Isolate telemetry collection in its own installation so it shares no database or update cycle with active work boards. Enable collection and bind a loopback entrance with web pages and guests disabled:

```sh
swarm set collect true
swarm public on wss://collector.example.org/line --port 4741 --from-header cf-connecting-ip
```

Configure your tunnel or reverse proxy to forward only `^/(telemetry|report)$` to `http://127.0.0.1:4741` and return `404` for all other paths. Client IPs live only in memory for rate limiting and never hit disk. Intake enforces per-address, per-source, and global limits (`429`), pauses with `507` if free disk crosses `diskMarks` or database size hits `collectDisk` MiB (default `512`), and nightly maintenance seals weekly rollups while pruning daily rows older than 100 days.

To view the four fleet metrics (reporting installations, versions, operating systems, and top failure classes) without exposing the UI publicly, forward the port (`ssh -N -L 4740:127.0.0.1:4740 your-server`), print a local one-time link (`swarm open --no-browser`), and open `http://127.0.0.1:4740/#/stats?tab=fleet`.

## 9. Transfer board ownership

On the outgoing owner's terminal, run `swarm server handoff ./handover` and inspect the listed shared zone names, task titles, and announcements (private zones, private tasks, direct mail, files, accounts, keys, and grants stay behind, and future erasures do not propagate to the snapshot). Re-run with `--confirm DIGEST` using the printed digest; any change invalidates the preview and requires a fresh review.

Deliver the folder and confirm the digest over a separate channel. On a clean installation before inviting members, the successor runs `swarm server inherit ./handover DIGEST`. Zones initialize with automation disabled, historical records stay in `state/previous-DIGEST.json` (`previous/user` denotes the former owner), and members must be invited anew before retiring the old server.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `swarm up` pauses after power cut | Disk reserve conflict or history trails last heartbeat | Inspect `swarm server show`; move conflicting `state/spare` aside; verify receipts before `swarm server rest --off` |
| `swarm update` asks for `--all` | Multiple boards share `SWARM_HOME` | Pass `--all` to update all registered boards together |
| External devices blocked after restore | Access review gate is active post-restore | Audit devices and grants, then run `swarm server access-review --approve` |
| Telemetry receiver returns `507` | Free disk crossed `diskMarks` or DB hit `collectDisk` MiB | Free disk space or raise `collectDisk` |

## Next steps

- **Previous / Next:** [Invite a colleague](invite.md) / [Write a type of your own](types.md).
- **Architecture:** [Chapter 8: Running for months](../wiki/08-running-for-months.md) covers retention, disk pressure, and hardware failure.
- **Recovery reference:** [Chapter 11: When something fails](../wiki/11-when-something-fails.md) and [Errors](../errors.md).
