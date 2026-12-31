import { problemOf } from "./answer.mjs";
import { may } from "./rights.mjs";
export const homeSQL = `
  CREATE TABLE IF NOT EXISTS home(zone TEXT, epoch INTEGER, hub TEXT NOT NULL, was TEXT, since TEXT,
    line TEXT NOT NULL, by TEXT NOT NULL, why TEXT, at INTEGER NOT NULL, PRIMARY KEY(zone,epoch)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS ended(zone TEXT, epoch INTEGER, by TEXT NOT NULL, n INTEGER NOT NULL,
    PRIMARY KEY(zone,epoch)) WITHOUT ROWID;`;

function* parents(zone) {
  while (zone) {
    yield zone;
    zone = zone.slice(0, Math.max(0, zone.lastIndexOf(".")));
  }
  yield "";
}

function latest(ledger, zone, seen) {
  const row = ledger.store.get(`SELECT * FROM home WHERE zone=? AND json_extract(line,'$[0]')=?
    AND json_extract(line,'$[1]')<=? ORDER BY epoch DESC LIMIT 1`, zone, ledger.group, seen[ledger.group] ?? 0);
  if (row) return { ...row, line: JSON.parse(row.line), since: JSON.parse(row.since) };
}

export function homeOf(ledger, zone, seen = ledger.vector()) {
  let legacy;
  for (const id of parents(zone)) {
    const assigned = latest(ledger, id, seen);
    if (assigned) return assigned;
    const old = ledger.hub.tables.zone?.get(id);
    if (!legacy && old?.home && !ledger.store.value("SELECT 1 FROM home WHERE zone=?", id))
      legacy = { zone: id, hub: old.home, epoch: old.epoch ?? 1 };
  }
  return legacy ?? { zone: "", hub: ledger.seed, epoch: 0 };
}

const end = (db, row) => db.get("SELECT by,n FROM ended WHERE zone=? AND epoch=?", row.zone, row.epoch);

export function authority({ hub, was, since }, seen, ended, heir = () => undefined) {
  if (was && !heir(was) && (!ended || ended.by !== was || (seen[was] ?? 0) < ended.n)) {
    if (since && (seen[since[0]] ?? 0) < since[1]) return;
    return was;
  }
  const visited = new Set();
  for (let next; (next = heir(hub)); hub = next) {
    if (visited.has(hub)) throw Error("circular heir");
    visited.add(hub);
  }
  return hub;
}

export function writer(ledger, zone, seen = ledger.vector()) {
  const home = ledger.homeOf(zone, seen), db = ledger.store;
  return authority(home, seen, home.was && end(db, home), id => ledger.closedAt(id, seen)?.heir);
}

export function assign(hub, zone, target, { was, since, epoch, by = "hub", why } = {}) {
  const { ledger, store } = hub;
  const previous = latest(ledger, zone, ledger.vector());
  if (previous && !was) {
    if (previous.hub !== target) throw Error("This zone already has a home");
    return previous;
  }
  const line = [ledger.group, ledger.seq(ledger.group) + 1];
  const row = { zone, epoch: epoch ?? 1, hub: target, was, since, line, by, why, at: hub.now() };
  store.run("INSERT INTO home VALUES(?,?,?,?,?,?,?,?,?)", zone, row.epoch, target, was ?? null,
    since ? JSON.stringify(since) : null, JSON.stringify(line), by, why ?? null, row.at);
  return row;
}

export async function moveHome(hub, zone, target, { lag, by, why, caller } = {}) {
  const { ledger, store, live: { helm } } = hub;
  if (!helm.copies().includes(target)) throw problemOf("state", "The new home needs a full copy");
  if (!Number.isSafeInteger(lag) || lag < 0 || lag > 1000) throw problemOf("state", "The new home is too far behind");
  return helm.propose(() => {
    const row = hub.tables.zone.get(zone);
    if (!row) throw problemOf("missing", "Unknown zone");
    const was = writer(ledger, zone);
    if (!was || was === target) throw problemOf("state", "Choose another home after the handover");
    const group = row.project?.repo
      ? hub.tables.zone.all("WHERE json_extract(project,'$.repo')=?", row.project.repo) : [row];
    const moving = store.all(`SELECT zone FROM home h WHERE was IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM home WHERE zone=h.zone AND epoch>h.epoch)
      AND NOT EXISTS (SELECT 1 FROM ended WHERE zone=h.zone AND epoch=h.epoch)
      AND NOT EXISTS (SELECT 1 FROM closed WHERE ledger=h.was)`);
    const updates = [];
    for (const { id, parent } of group) {
      if (caller && !may(hub, caller, "admin", id)) throw problemOf("right", "An administrator of all zones sharing this repository must move them together.");
      if (moving.some(m => id === m.zone || id.startsWith(m.zone + ".") || m.zone.startsWith(id + ".")))
        throw problemOf("state", "Finish the previous handover first");
      if (writer(ledger, id) === target) continue;
      if (writer(ledger, id) !== was) throw problemOf("state", "Choose the existing home of the other zones sharing this repository.");
      for (const ancestor of parents(parent)) {
        const z = hub.tables.zone.get(ancestor);
        if (z && (z.most != null || z.isolated || z.kind === "module") && writer(ledger, ancestor) !== target &&
            !group.some(item => item.id === ancestor))
          throw problemOf("state", "Keep the capped, isolated or module subtree at one home");
      }
      const previous = homeOf(ledger, id), boundary = end(store, previous);
      const since = boundary ? [boundary.by, boundary.n] : previous.since;
      updates.push({ id, epoch: previous.epoch + 1, since });
    }
    return updates.map(({ id, epoch, since }) => assign(hub, id, target, { epoch, was, since, by, why }))
      .find(change => change.zone === zone);
  });
}

export async function finishMove(hub, { zone, epoch }) {
  const { ledger, store } = hub;
  const row = latest(ledger, zone, ledger.vector());
  if (!row || epoch !== row.epoch || row.was !== ledger.name) throw Error("Only the old writer can finish the move");
  const done = end(store, row);
  if (done) return done.n;
  const group = store.all("SELECT zone,epoch FROM home WHERE line=? AND was=?", JSON.stringify(row.line), row.was);
  if (group.some(item => writer(ledger, item.zone) !== ledger.name))
    throw Error("Waiting for the previous writer's last line");
  const n = ledger.seq(ledger.name) + 1;
  hub.tx(() => {
    for (const { zone, epoch } of group) {
      store.run("INSERT INTO ended VALUES(?,?,?,?)", zone, epoch, ledger.name, n);
      hub.emit("zone.moved", { ref: "zone/" + zone, zone, by: row.by, level: 1,
        data: { from: row.was, to: row.hub, epoch } });
    }
  });
  await hub.flushed();
  return n;
}

export async function resumeMoves(hub) {
  const { store, ledger } = hub;
  const rows = store.all(`SELECT zone,epoch FROM home h WHERE was=?
    AND NOT EXISTS (SELECT 1 FROM home WHERE zone=h.zone AND epoch>h.epoch)
    AND NOT EXISTS (SELECT 1 FROM ended WHERE zone=h.zone AND epoch=h.epoch)`, ledger.name);
  for (const row of rows) if (writer(ledger, row.zone) === ledger.name) await finishMove(hub, row);
}

export async function move(hub, zone, target, caller) {
  const { ledger, live: { helm } } = hub;
  if (!helm || !helm.copies().includes(target)) throw problemOf("state", "Choose a machine with a full copy");
  const heads = target === helm.id ? ledger.heads() : await helm.request(target, { op: "check" });
  let lag = 0;
  for (const [name, n] of Object.entries(ledger.vector())) {
    const [other, sum] = heads[name] ?? [0, ""];
    if (other <= n && ledger.sumAt(name, other) !== sum) throw problemOf("state", "Check the target's history before moving");
    lag += Math.max(0, n - other);
  }
  const row = await moveHome(hub, zone, target, { lag, by: caller.name, caller });
  if (row.was === helm.id) await finishMove(hub, row);
  else if (hub.peer.ids().includes(row.was)) await helm.request(row.was, { op: "end", zone, epoch: row.epoch });
  return { zone, hub: target, epoch: row.epoch, pending: writer(ledger, zone) !== target };
}
