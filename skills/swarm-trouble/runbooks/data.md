# data: something kept is damaged, missing or differs
Looks like: "damaged, takes nothing"; a content without its hash; copies that differ; an old backup.
First: change nothing. `swarm doctor` says whether the board opens and what is missing. Copy the damaged file aside.
Then: board damaged → the newest whole copy: another machine, else the last tried backup. Content missing → fetched from another machine or backup by itself; name the entries that use it. Numbers smaller than the last flushed heartbeat → verify board, generation and origin before reconciling proven gaps. Backup old → run it by hand and read why.
Never: `VACUUM`, `REINDEX` or a repair tool on the only copy; delete the damaged file.
Over when: the check holds and a backup made afterwards was opened and read back.
Hand on to: the owner, at once: which copy counts.
