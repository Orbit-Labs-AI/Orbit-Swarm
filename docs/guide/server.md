# Look after the server

English | [简体中文](server.zh-CN.md) | [All tutorials](../README.md#tutorials)

For whoever wants the board to be there tomorrow and next year. Afterwards the server starts with the computer, you know how to see whether it is well, there is a backup in a second place, and you can update without fear.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/update-en-dark.svg">
    <img src="../assets/diagrams/update-en-light.svg" alt="Seven steps: at rest with version 0.1.0, signatures checked, files unpacked and compared, tried out on a copy of the board, switched by changing one link, watched for ten minutes, in use as 0.1.2. If one of the first steps fails, the new files go and nothing has changed. If the new version isn't ready within twenty seconds or breaks down three times, the old one comes back by itself. Later, swarm update --back returns to the old program and keeps everything written since." width="100%">
  </picture><br>
  <em>Nothing is touched before the new version has run on a copy; if it falters within ten minutes, the old one comes back by itself.</em>
</p>

## 1. Let it start with the computer

```sh
swarm service on
swarm service show
```

The server then starts when you sign in, and again if it ends unexpectedly. `swarm service off` takes this back. On a Mac that nobody sits at, also switch off sleep in the energy settings and let it start again after a power cut.

To run two independent installations on one computer (for example a team board and a telemetry receiver), install each into its own `SWARM_HOME` with its own local `SWARM_PORT` and a service label of its own:

```sh
SWARM_HOME="$HOME/.orbit-swarm" SWARM_PORT=4730 swarm service on --label org.example.swarm
SWARM_HOME="$HOME/.orbit-swarm-receiver" SWARM_PORT=4740 swarm service on --label org.example.swarm-receiver
```

## 2. Set limits and inspect health

```sh
swarm doctor
swarm server show
```

```text
machine      ok      648.5 GB of disk and 8.9 GB of memory are free
service      ok      runs since 2026-12-31 04:31; keeper.lock held; hub.lock held
crashes      ok      no crash files in the last day
board        ok      whole, 0 MB, WAL 4 MB
backup       ok      latest backup is 0 h old
```

The local owner can run `swarm doctor --drill` to exercise all twelve fault classes on a disposable example now and once a month. Three consecutive failures of the same kind pause the schedule. Use `swarm doctor --no-drill` to turn it off.

Set explicit memory and disk limits when the computer shares resources with other services (the bundled runtime plus its background reader uses roughly 350–600 MiB RSS, so keep `memoryMost` at `768`–`1024` MiB or higher); `state/logs/hub.log` turns over automatically at 10 MiB (five files, mode `0600`):

```sh
swarm set memoryMost 1024
swarm set diskMarks '[20, 10, 2]'
```

After a power cut, start the original board with `swarm up`. If it cannot work, the command returns an error. Read `swarm server show` and run `swarm doctor`. Free disk space if needed; the next disk check clears the block. Confirm what was saved before retrying. If saved history is behind the last heartbeat, work pauses. Compare the board with other devices and receipts for external actions. Only after resolving any discrepancy or repeated startup failure should you run `swarm server rest --off`. For a damaged database, preserve the folder and restore a verified backup as described in section 4.

Swarm can finish rebuilding an interrupted disk reserve. If the log reports that the reserve path is already in use, stop the board with `swarm down`, preserve `state/spare` outside the board folder and run `swarm up`. Do not delete an unrecognized file.

`swarm doctor` only looks. `swarm doctor --install --fix` repairs what is safe to repair, such as a missing link to the program. On the page the same stands under **Operations**, **Server** — including the **Telemetry** line, where release installations show anonymous daily counts enabled by default (after the first notice and a 24-hour wait), display the exact next report before it leaves, and offer a one-click **Switch off** button (or run `swarm telemetry show` / `swarm telemetry off`, or set `DO_NOT_TRACK=1` or `SWARM_TELEMETRY=0`):

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/server-en-dark.webp">
    <img src="../assets/steps/server-en-light.webp" alt="How the server is: running for 6.7 hours, a backup from 15:09 that was opened and read back, the room on the disk, the public entrance tried from outside four minutes ago, the version, and telemetry noting that a self-built copy sends nothing." width="868">
  </picture>
</p>

## 3. Have a backup in a second place

Every night at four the server copies its record, restores the copy on trial and keeps the last seven, and one for each of the last four Sundays. All of them lie on the same disk, so give it a second place:

```sh
swarm server backup-key show
swarm set backupTo /Volumes/Backup/orbit-swarm
swarm server backup
swarm server backups
```

```text
recovery key (shown once, 51a0f397708b4625):
SWB1-C0A5-C9CD-…
ok: Backup 2026-12-31T06-11-34-hand-4ceda62d… verified in 0.44 s.
```

The copy in the second place is encrypted. Without the recovery key nobody can read it, you included: write it down now and keep it away from this computer.

## 4. Get something back

```sh
swarm server try
swarm server fetch ~/.orbit-swarm/data/state/backups/2026-12-31 T14
```

The first line proves that the newest backup can be restored, without touching anything. The second brings back a single task or note as a new one. To restore everything, on a new computer or after damage, begin with an empty folder:

```sh
export SWARM_ROOT="$HOME/swarm-restored"
swarm server backup-key --import
swarm server restore /Volumes/Backup/orbit-swarm/2026-12-31
swarm up
```

The second line asks for the recovery key. Other devices cannot connect until you review devices, invitations and rights. `swarm state` and `swarm server show` remind you while access is closed. After checking what changed since the backup, run `swarm server access-review --approve` at the local terminal.

A backup keeps the work recorded on the board, not running agents or their working folders. **For you** lists work paused during the restore. Run `swarm task list --state held`, compare each task with work done since the backup and check receipts before repeating any external action. Use `swarm task free T1` with the actual task number to return it for assignment. Other pauses still apply.

**Time Machine or a disk image.** A copied board is paused to prevent two writers. `swarm up` and refused commands exit with an error. Use `swarm server show` to see why. Stop the original and use the newest verified backup in `state/backups` or your second location. If another linked computer has newer work, recover from that computer instead.

If only an image of a standalone board remains, keep the image intact and work on a separate copy of the complete folder. Point `SWARM_ROOT` at that copy, run `swarm down`, then `swarm server backup`. Only if verification succeeds, follow the restore steps above with a new empty folder and the backup path it printed. Skip the key import for a local, unencrypted backup. If verification fails, preserve the files and use a different verified backup.

## 5. Update

```sh
swarm update --check
swarm update
```

Nothing updates by itself. The new version is checked, tried on a copy of your board and only then switched to; the picture above shows the steps. If it falters within ten minutes, the old one comes back without your doing. Later you can go back yourself with `swarm update --back`, and keep what has been written since.

## 6. Close what is finished

```sh
swarm chapter close spring --zone harbour --dry
swarm chapter close spring --zone harbour
swarm chapter list
```

```text
would: preview chapter spring: 0 tasks, 0 sessions, 0 messages, 0 files
spring  closed  0 tasks  0 sessions  0 messages  0 files
```

A chapter takes finished tasks, their talks and files out of sight and leaves open work where it is. `swarm chapter reopen spring` brings it back.

## 7. Take everything with you

```sh
swarm server export ./board-export
swarm uninstall --keep-data
```

The export holds tasks, messages and files in formats that other programs can read. `swarm uninstall` lists what it will remove, asks once, and leaves the settings of your agents alone.

## 8. Run a telemetry receiver

Keep a telemetry receiver in an installation of its own so it shares no data or updates with your work board. Enable collection and open a loopback entrance with pages and guests off:

```sh
swarm set collect true
swarm public on wss://collector.example.org/line --port 4741 --from-header cf-connecting-ip
```

At the tunnel or reverse proxy, forward only `^/(telemetry|report)$` to `http://127.0.0.1:4741` and answer `404` for every other path. Client addresses are kept only in memory for rate limiting and are never written to disk. The receiver enforces per-address, per-source, and global rate limits (`429`), pauses intake with `507` when disk free space crosses `diskMarks` or the database reaches `collectDisk` MiB, and seals completed weeks while pruning daily rows older than 100 days during nightly maintenance.

Open the receiver's local page by forwarding the same port (`ssh -N -L 4740:127.0.0.1:4740 your-server`), printing a one-time local link on the server (`swarm open --no-browser`), and opening `http://127.0.0.1:4740/#/stats?tab=fleet` to view the four fleet figures — reporting installations, versions, systems, and what fails most — without exposing any web UI to the public hostname.

[Chapter 8 of the wiki](../wiki/08-running-for-months.md) says how much room a board needs and what happens when a disk fills up or a computer dies.

## 9. Hand the board to someone else

At the old owner's terminal, run `swarm server handoff ./handover`. Review the shared zone names, task titles and zone announcements. Private zones, private tasks, direct mail, files, accounts, keys and grants stay behind. Later erasures cannot reach this copy. Repeat with `--confirm DIGEST`, using the value just shown. A changed list needs another review.

Give the directory to the successor and confirm the digest separately. On a fresh installation, before inviting anyone, the new owner runs `swarm server inherit ./handover DIGEST`. This creates zones with automation off and keeps the old records under `state/previous-DIGEST.json` as history, not active work. `previous/user` is the former owner. Invite members again. Only retire the old installation after checking the result.
