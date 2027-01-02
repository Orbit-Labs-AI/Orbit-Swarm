# Shared session history

[简体中文](shared-history.zh-CN.md) · [Commands](commands.md) · [HTTP](http.md)

The owner can enable one shared session per logical board. Participants contribute structured events through their own Swarm identity. Each model receives a bounded selection for its current task. The board keeps existing zone, message, version and reviewer access rules. An execution stream and its full native transcript stay local.

## Enable and pause

Upgrade every full Hub first and connect the replicas. The owner runs `swarm history enable` at the lead. `swarm history status` returns `session_id`, `active`, the retention `epoch`, `since` and `gaps`. The ID belongs to the board generation and survives a change of entrance. Full replicas must support `history-v1`. Members need the corresponding adapter to return execution evidence.

The first retained commit describes current eligible tasks, message references and artifact versions. Prior conversations cannot be reconstructed from it. `swarm history disable` pauses new capture and automatic delivery. Existing authorized history remains readable. Re-enabling starts another baseline and preserves the gap. The archive follows board replication and backup and survives ordinary ledger trimming. Erasure and authorization still apply. Treat any exported pages as independent copies of sensitive data.

## Contribute and consume

Use `swarm history context --task T1` to preview a selection and `swarm history publish T1 Tests passed --once test-report-1` to share an intentional result (maximum 2048 UTF-8 bytes). Publish only text intended for other authorized participants. The JS client uses a normal authenticated Swarm connection.

```js
import { historyRequest } from "orbit-swarm/history";

async function report(client, task, once) {
  const { session_id, active } = await historyRequest(client, "status");
  if (!active) throw Error("shared history is paused");
  const start = await historyRequest(client, "snapshot", { session_id, scope: { task } });
  if (!start.cursor) return start;
  const receipt = await historyRequest(client, "submit", {
    session_id, once, after: start.after, preconditions: { task },
    command: { verb: "history.publish", args: { task, text: "Tests passed" } }
  });
  if (receipt.status !== "confirmed") return receipt;
  return historyRequest(client, "changes", {
    session_id, cursor: start.cursor, after: receipt.after
  });
}
```

Use the same caller, endpoint identity, `once` key, arguments, preconditions and citation IDs for a retry. After a lost reply use `historyRequest(client, "receipt", { session_id, key: "once:" + once })`. `pending` can mean an unconfirmed submission or a lagging replica. `conflict` and `rejected` require inspecting the reason. The supported write commands are `ask`, `answer`, `say`, `send`, `write`, `task.add`, `task.take`, `task.hand`, `task.pass`, `task.fail` and `history.publish`. Supply `refs` for explicit citations and `preconditions` for the current task, round, slot, epoch or state. All normal command checks apply.

## Read and recover

Use `snapshot` with optional `zone`, `task`, `actor`, `kind`, `ref` or `thread`, then `list` with that fixed `at` and the returned `page` until no page remains. Use `changes` with the snapshot cursor, save its new cursor with the applied page and continue while `more` is true. Pages contain whole commits. Commit parents constrain presentation order. Only explicit entry links support evidence tracing with `slice`. Use `get` with an entry ID or a pinned object reference and version. A hidden dependency makes the visible slice `partial`.

Carry the returned `after` to the next entrance. Direct CLI/HTTP reads call this field `frontier` because the transport reserves `after`. A missing required commit yields `pending`. Cursors are opaque, bounded, local to the Hub and scoped to the authorized reader. On `reset` discard that projection, take a new snapshot and rebuild. Do the same after losing access. No server can revoke data already copied elsewhere.

Read an artifact on demand with `historyRequest(client, "artifact", { session_id, ref: "artifact/7", version: 1 })` or an entry ID. The adapter resolves the authorized record, reads `A7@1` through the normal artifact API and checks its version and digest. The response includes the body under `artifact`. The archive keeps the reference. A read receipt, a native input echo and an explicit citation are separate facts.

## Model input and evidence

Managed starts, wakes and subsequent controlled inputs include the current task, unread addressed messages, prerequisites, decisions and selected summaries within an 8192-byte shared-context budget. Required task data must fit. `pending` in a context result lists omitted entry IDs. Native message delivery has its own budget. Other participants' text is quoted data. Ordinary programs can specify a stable `stream` per native conversation. Independent reviewers do not receive another participant's contribution, execution, input or verdict entries.

Previewing context never marks input as seen. A trusted adapter records `prepared`, `sent` and, when the native interface echoes the exact request, `observed`. `unknown` preserves ambiguity. Only observed, non-reference items suppress repeated selection for the same execution binding until compaction. An echo cannot establish model attention. `history.input` is reserved for a trusted local owner adapter. Never hand an owner credential to a model.

Member devices receive the selected input through the existing leased dispatch. The task home accepts bounded reports for the matching request, lease and assignment. The member retries unacknowledged summaries. Tool arguments, private paths, native answers, reasoning and raw tool output are outside the archive. Shared input manifests retain IDs, forms, versions and a digest.

## Verification

On Linux with the normal process wall available, `node --import ./test/home.mjs --test --test-force-exit test/slow/shared-history-member.mjs` enrolls a member over TLS and runs two Play turns inside the sandbox. It checks incremental delivery, local cleanup after the lease ends and receipts retained at the task home. The test uses synthetic resource offers and the Play model simulator.

Run `node --import ./test/home.mjs --test test/shared-history.test.mjs test/slow/shared-history.test.mjs`. The optional cross-language check `node test/slow/shared-history-interop.mjs PYTHON_SDK_DIR PYTHON` requires a Python SDK checkout with `tests/history/shared-v1.json` and `tests/history/swarm_interop.py`. `node test/slow/shared-history-load.mjs` uses scripted clients on one host. The separate, opt-in `node test/slow/shared-history-live.mjs` calls two authenticated Codex threads with synthetic data and consumes model quota.
