import { problemOf } from "./answer.mjs";
import { randomUUID } from "node:crypto";
import { records } from "./link.mjs";
import { assign } from "./home.mjs";
import { recordGroup, requireHelm, sameVoters } from "./group.mjs";

const wait = message => Object.assign(Error(message), { code: "maybe" });

export function heldBySlot(slot, line) {
  if (!slot || slot.kid) return false;
  for (const [table, op, key, fields] of JSON.parse(slot.line).rows) {
    if (key.ledger !== line.from || op === "drop") continue;
    if (table === "closed" && line.n > fields.last || table === "closing") return true;
  }
  return false;
}

export async function fencedHeads(hub, { name, request }) {
  const { store, ledger } = hub;
  const closing = store.get("SELECT request FROM closing WHERE ledger=?", name);
  if (!request || closing?.request !== request) throw wait("Waiting for the closing fence");
  const last = ledger.last(name);
  await hub.flushed();
  return { request, last };
}

export async function* prefix(hub, { name, request, after, through }) {
  const { last } = await fencedHeads(hub, { name, request });
  if (last[0] < through || !Number.isSafeInteger(after) || after < 0 || through < after)
    throw wait("Missing closing prefix");
  for (const line of hub.ledger.follow(name, after)) {
    if (line.n > through) return;
    yield hub.ledger.bytes(line) + "\n";
  }
}

async function resolvePrefix(hub, name, request, members) {
  const { ledger, live: { helm } } = hub;
  const replies = await Promise.allSettled(members.map(async id => {
    const msg = { op: "fenced", name, request };
    const answer = id === helm.id ? await fencedHeads(hub, msg) : await helm.request(id, msg);
    if (answer?.request !== request || !Number.isSafeInteger(answer.last?.[0])) throw wait("Unverified closing reply");
    return { id, last: answer.last };
  }));
  const proofs = replies.flatMap(r => r.status === "fulfilled" ? [r.value] : []);
  const fenced = new Set(proofs.map(p => p.id));
  const reachable = hub.peer.ids();
  if (!fenced.has(helm.id) || members.some(id => reachable.includes(id) && !fenced.has(id)))
    throw wait("Closing is pending: missing a fenced survivor's prefix");
  await helm.barrier(fenced);
  const { id, last: [n, sum] } = proofs.sort((a, b) => b.last[0] - a.last[0])[0];
  const after = ledger.seq(name);
  if (after < n) {
    const stream = await hub.peer.link(id).stream("prefix", { name, request, after, through: n }, AbortSignal.timeout(10000));
    for await (const { raw, entry } of records(stream)) {
      if (entry.from !== name || entry.n > n) throw Error("Unexpected closing line");
      const status = ledger.offer(raw, { source: { fenced: { request, source: id, n, sum } } });
      if (status !== "done" && status !== "known") throw wait("The closing prefix needs its dependencies");
    }
  }
  for (const { last } of proofs) if (ledger.sumAt(name, last[0]) !== last[1]) throw wait("Closing histories disagree or need a checkpoint");
  if (ledger.seq(name) !== n) throw wait("Missing closing prefix");
  await hub.flushed();
  return { n, sum };
}

export async function cut(hub, { id, gone, lost, confirm }, caller) {
  if (caller.role !== "user" || caller.agent) throw problemOf("right", "Only the owner may close a machine");
  const helm = requireHelm(hub), { ledger, store } = hub;
  const known = ledger.closedAt(id);
  if (known) return known;
  if (id === helm.id || !helm.copies().includes(id)) throw problemOf("usage", "Choose a different full copy");
  const members = helm.copies().filter(v => v !== id);
  const absent = members.filter(v => v !== helm.id && !hub.peer.ids().includes(v));
  const why = lost ? "lost" : gone ? "gone" : "retired";
  if (!confirm && !caller.stdin) return { confirm: id, absent, why,
    warning: absent.map(v => v + " is asleep and may have later entries of " + id + ". Wake it first, or go on: what it has comes back as a list.") };
  if ((confirm ?? caller.stdin.trim()) !== id) throw problemOf("usage", "Type the name of the missing machine to confirm");
  if (!gone && !lost && !hub.peer.ids().includes(id)) throw problemOf("away", "The machine is away; use --gone only if it will not return");
  await helm.barrier();
  let fence = store.get("SELECT * FROM closing WHERE ledger=?", id);
  if (!fence || lost && fence.why !== "lost") {
    const request = randomUUID();
    const kid = lost && helm.state.witnesses.length ? await hub.peer.distributeKey(id) : undefined;
    await helm.propose(() => {
      if (store.value("SELECT request FROM closing WHERE ledger=?", id) !== fence?.request || ledger.closedAt(id))
        throw wait("The closing request changed; check the machine and try again");
      if (kid) store.run("INSERT INTO sealing VALUES(1,?) ON CONFLICT(id) DO UPDATE SET kid=excluded.kid", kid);
      const line = JSON.stringify([ledger.group, ledger.seq(ledger.group) + 1]);
      store.run(`INSERT INTO closing VALUES(?,?,?,?,?,?,?) ON CONFLICT(ledger) DO UPDATE SET
        request=excluded.request,line=excluded.line,members=excluded.members,why=excluded.why,[by]=excluded.[by],at=excluded.at`,
        id, request, line, JSON.stringify(members), why, caller.name, hub.now());
    });
    fence = store.get("SELECT * FROM closing WHERE ledger=?", id);
  }
  if (fence.why !== why) throw wait("Resume the original closing request");
  const { n, sum } = await resolvePrefix(hub, id, fence.request, JSON.parse(fence.members));
  const voters = helm.voters(), next = voters.includes(id) ? voters.filter(v => v !== id) : undefined;
  const zones = await helm.propose(() => {
    if (store.value("SELECT request FROM closing WHERE ledger=?", id) !== fence.request ||
        !sameVoters(voters, helm.voters()) || ledger.seq(id) !== n) throw wait("Retry the pinned closing request");
    const at = hub.now(), zones = [];
    recordGroup(hub, next ?? voters, helm.state.witnesses, next ? undefined : helm.state.config);
    store.run("INSERT INTO closed VALUES(?,?,?,?,?,?,?)", id, n, sum, helm.id, why, caller.name, at);
    store.run("UPDATE hub SET votes=0,copy=0,state=? WHERE id=?", lost ? "lost" : "gone", id);
    const rows = store.all(`SELECT * FROM home h WHERE hub=? AND NOT EXISTS
      (SELECT 1 FROM home WHERE zone=h.zone AND epoch>h.epoch)`, id);
    if (ledger.seed === id && !rows.some(row => !row.zone)) rows.push({ zone: "", epoch: 0 });
    for (const row of rows) {
      const prior = row.was && !ledger.closedAt(row.was) && !store.value("SELECT n FROM ended WHERE zone=? AND epoch=?", row.zone, row.epoch);
      if (prior) throw wait("An earlier handover must finish before closing");
      assign(hub, row.zone, helm.id, { epoch: row.epoch + 1, was: id, by: caller.name, why });
      zones.push(row.zone);
    }
    store.run("DELETE FROM closing WHERE ledger=?", id);
    return zones;
  }, null, { next });
  hub.ledger?.scheduleTrim?.();
  hub.emit("machine.closed", { ref: "machine/" + id, level: 2, by: caller.name, data: { last: n, heir: helm.id, zones } });
  hub.peer.links?.get(id)?.close();
  return ledger.closedAt(id);
}
