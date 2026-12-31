import { problemOf } from "./answer.mjs";
import { randomUUID } from "node:crypto";
import { advanceGeneration, BOARD_SQL, generation } from "./restore.mjs";
import { identity } from "./link.mjs";
import { checkFile, copiedMessage, fileMark } from "./picture.mjs";
export { checkFile };
import { recordGroup } from "./group.mjs";
import { assign } from "./home.mjs";

export const successionSQL = BOARD_SQL + `
  CREATE TABLE IF NOT EXISTS succession(receipt TEXT PRIMARY KEY, prior TEXT, boundary TEXT, ballot TEXT, at INTEGER NOT NULL);`;

export function receipt(hub, remote) {
  const { store } = hub;
  // A joining member persists the negotiated generation in identity. Only the group writes the board receipt.
  if (remote && !store.value("SELECT 1 FROM board LIMIT 1")) {
    if (!remote.board || !remote.incarnation || !Number.isSafeInteger(remote.life) || remote.life < 1)
      throw Error("Missing board generation for this copy");
    return remote;
  }
  const { board, life, incarnation } = generation(hub);
  if (remote && (board !== remote.board || life !== remote.life || incarnation !== remote.incarnation))
    throw Error("Different board generation: check the recovery receipt");
  return { board, life, incarnation };
}

function owner(caller) {
  if (caller.role !== "user" || caller.agent || caller.trust === "outside" || caller.end && caller.proof !== "terminal")
    throw problemOf("right", "Only the owner at this machine can confirm recovery");
}

function replace(hub, own, prior, boundary) {
  const { store } = hub;
  const ballot = store.value("SELECT state FROM ballot WHERE id=1");
  store.run("INSERT INTO succession VALUES(?,?,?,?,?)", own.recovery.id, JSON.stringify(prior),
    JSON.stringify(boundary), ballot ?? null, hub.now());
  store.run("UPDATE identity SET own=? WHERE id=1", JSON.stringify(own));
  if (own.recovery.kind === "takeover") {
    store.run(`UPDATE neighbor SET retired=?,recovered=NULL WHERE retired IS NULL
      AND id NOT IN (SELECT id FROM neighbor_witness) AND id NOT IN (SELECT ledger FROM closed)`, own.recovery.id);
  } else store.exec("DELETE FROM neighbor; DELETE FROM neighbor_witness");
  store.exec(`DELETE FROM ballot;
    UPDATE outbox SET state='maybe' WHERE state='waiting';
    UPDATE job SET state='unsure',why='Review this job after recovery' WHERE state IN ('open','begun');`);
}

export async function renameCopy(hub, name, caller) {
  owner(caller);
  const prior = hub.live.copied;
  if (prior && !prior.id) throw problemOf("state", copiedMessage(prior));
  if (!prior || !name || name === prior.id || hub.store.value("SELECT 1 FROM head WHERE name=?", name))
    throw problemOf("state", "Choose a new name on the copied machine");
  const own = { id: name, seed: prior.seed, generation: prior.generation, ...identity(),
    recovery: { id: randomUUID(), kind: "rename" } };
  hub.store.tx(() => {
    replace(hub, own, prior, null);
    hub.store.run("UPDATE file_mark SET mark=? WHERE id=1", JSON.stringify(fileMark(hub.store.file, own.mark)));
  });
  await hub.flushed();
  hub.live.restarting = true;
  return { name, code: name + "=" + own.pin, restart: true };
}

export function inventory(hub) {
  const { ledger, store } = hub;
  const reservations = Object.fromEntries(store.all(`SELECT kind,max(first+size-1) AS high
    FROM block GROUP BY kind`).map(r => [r.kind, r.high]));
  const { slot, term } = hub.live.helm.state;
  return { heads: ledger.heads(), reservations, term, slot: slot && [slot.n, slot.sum] };
}

export async function takeLead(hub, { confirm }, caller) {
  owner(caller);
  if (hub.live.takeover) return hub.live.takeover;
  const { peer, ledger, live: { helm } } = hub;
  if (!helm || peer.own.witness || !ledger.seq(ledger.seed) || ledger.picture.dirty)
    throw problemOf("state", "A verified full copy is required for recovery");
  if (confirm && peer.own.recovery?.kind === "takeover" && peer.own.recovery.confirm === confirm) {
    const { board, life, incarnation } = peer.own.generation;
    return { board, life, incarnation, receipt: peer.own.recovery.id, name: peer.id, restart: false };
  }
  const voters = helm.voters(), names = [...new Set([...helm.copies(), ...voters])];
  const reports = await Promise.allSettled(names.map(async id => {
    const evidence = id === helm.id ? inventory(hub) : await helm.request(id, { op: "audit" });
    if (!evidence?.heads) throw Error("No verified report");
    return { id, ...evidence };
  }));
  const known = reports.flatMap(r => r.status === "fulfilled" ? [r.value] : []);
  if (known.filter(r => voters.includes(r.id)).length > voters.length / 2)
    throw problemOf("state", "A majority is reachable; use an ordinary election or pass the lead");
  const absent = names.filter(id => !known.some(r => r.id === id));
  const lost = absent.find(id => voters.includes(id));
  const warning = "Until the old hub is switched off, it can still serve a member you cut off and perform external actions.";
  const pending = hub.store.all("SELECT who,key,state FROM outbox WHERE state IN ('waiting','maybe')");
  if (!confirm && !caller.stdin) return { confirm: lost, absent, warning, known, pending };
  if (!lost || (confirm ?? caller.stdin.trim()) !== lost) throw problemOf("usage", "Type the name of the missing machine to confirm");
  const reservations = {};
  for (const report of known) {
    for (const [kind, n] of Object.entries(report.reservations ?? {})) reservations[kind] = Math.max(reservations[kind] ?? 0, n);
    for (const [origin, [n, sum]] of Object.entries(report.heads)) {
      if (ledger.seq(origin) < n || ledger.sumAt(origin, n) !== sum)
        throw problemOf("state", "Reconcile a newer or divergent reachable prefix before takeover");
    }
  }
  const prior = receipt(hub, peer.own.generation);
  const recovery = { id: randomUUID(), kind: "takeover", confirm: lost, pending: true };
  const result = hub.store.tx(() => {
    const next = advanceGeneration(hub, { receiptId: recovery.id, kind: recovery.kind, reservations, caller });
    const id = helm.id + "~" + next.life;
    const own = { ...peer.own, id, seed: id, recovery, generation: { board: next.board, life: next.life, incarnation: next.incarnation } };
    replace(hub, own, prior, { heads: ledger.heads(), absent, known });
    ledger.numbers.burn(ledger.name);
    return { ...own.generation, name: id, receipt: recovery.id, restart: true, pending };
  });
  hub.live.restarting = true;
  hub.rest = true;
  peer.stop();
  hub.clock.close();
  hub.work.stop(Error("Review open work before restarting"));
  await hub.flushed();
  return hub.live.takeover = result;
}

export async function resumeTakeover(hub) {
  const { peer, ledger, store, live: { helm } } = hub;
  const { recovery } = peer.own;
  if (!recovery?.pending) return;
  const record = store.get("SELECT * FROM succession WHERE receipt=?", recovery.id);
  if (!record || generation(hub).receipt !== recovery.id) throw Error("Missing verified takeover receipt");
  await helm.tick();
  if (!ledger.seq(ledger.group)) await helm.propose(() => {
    const at = hub.now();
    const { heads } = JSON.parse(record.boundary);
    for (const [id, [n, sum]] of Object.entries(heads)) {
      if (id.startsWith("*") || ledger.closedAt(id)) continue;
      store.run("INSERT INTO closed VALUES(?,?,?,?,?,?,?)", id, n, sum, ledger.name, "takeover", "owner", at);
    }
    store.exec("UPDATE hub SET state='gone',votes=0,copy=0 WHERE state='open'");
    recordGroup(hub, [peer.id], [], 0);
    for (const { zone, epoch } of store.all("SELECT zone,max(epoch) AS epoch FROM home GROUP BY zone")) {
      assign(hub, zone, ledger.name, { epoch: epoch + 1, why: "takeover" });
    }
    if (hub.tables.device) store.run("UPDATE device SET state='cut',cut=? WHERE state!='cut'", at);
    if (hub.tables.invite) store.run("UPDATE invite SET revoked=? WHERE revoked IS NULL", at);
  });
  await ledger.numbers.refill();
  const ready = { ...peer.own, recovery: { ...recovery, pending: false } };
  store.run("UPDATE identity SET own=? WHERE id=1", JSON.stringify(ready));
  await hub.flushed();
  peer.own.recovery = ready.recovery;
}
