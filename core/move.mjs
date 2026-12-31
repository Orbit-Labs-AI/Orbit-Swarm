/** K6: S47 fenced idempotent live server move & S148 confirmed dual-pin key rotation. */
import { identity } from "./link.mjs";
import { move } from "./home.mjs";
import { atTerminal, deviceWrite, may } from "./rights.mjs";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { STATE } from "./paths.mjs";
import { writeJsonAtomic } from "./release.mjs";
import { problemOf } from "./answer.mjs";

export const MOVE_SQL = `
CREATE TABLE IF NOT EXISTS server_move (
  id                TEXT PRIMARY KEY,
  target            TEXT NOT NULL,
  step              TEXT NOT NULL,
  epoch             INTEGER NOT NULL DEFAULT 1,
  transferred_zones TEXT NOT NULL DEFAULT '[]',
  offline_devices   TEXT NOT NULL DEFAULT '[]',
  forward_url       TEXT,
  forward_pin       TEXT,
  started_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  done_at           INTEGER,
  error             TEXT
);
CREATE INDEX IF NOT EXISTS moves_target ON server_move(target, updated_at DESC);
CREATE INDEX IF NOT EXISTS moves_date ON server_move(updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS move_active ON server_move((1)) WHERE done_at IS NULL;
CREATE TABLE IF NOT EXISTS zone_fence (
  zone      TEXT PRIMARY KEY,
  epoch     INTEGER NOT NULL,
  owner_hub TEXT NOT NULL,
  fenced_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS server_key_state (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  current_json TEXT NOT NULL,
  next_json    TEXT,
  pins_json    TEXT NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS key_ack (
  device   TEXT PRIMARY KEY,
  key_id   TEXT NOT NULL,
  acked_at INTEGER NOT NULL
) WITHOUT ROWID;
`;

export function machineName(hub) {
  return hub.ledger?.id ?? "here";
}
export function stateDirOf(hub) {
  const file = hub.store?.file;
  if (file && file !== ":memory:") return path.dirname(file);
  return STATE;
}
/** Checks whether local writes to a zone (or whole server after demotion) are fenced by an S47 move. */
export function assertNotFenced(hub, zone = null) {
  const store = hub.store;
  if (store.value("SELECT value FROM setting WHERE name = 'server.demoted'") === "true") {
    throw problemOf("clash", "this server was demoted after live migration; route writes to the active hub");
  }
  const zones = (Array.isArray(zone) ? zone : [zone]).filter(z => typeof z === "string" && z.length > 0);
  if (!zones.length) return;
  const me = machineName(hub);
  for (const z of zones) {
    const row = hub.tables.zone_fence.get(z);
    if (row && row.owner_hub !== me) {
      throw problemOf("clash", "zone {zone} is fenced; route writes to the active hub", { zone: z });
    }
  }
}

const byDate = " ORDER BY updated_at DESC";
const stages = ["init", "check", "advertise", "transfer_zones", "transfer_lead", "switch_ingress", "done"];

export function getMoveState(hub, target) {
  const table = hub.tables.server_move;
  const row = target ? table.first("WHERE target=?" + byDate, target) : table.first(byDate);
  return row && { ...row, transferredZones: row.transferred_zones, offlineDevices: row.offline_devices };
}

export function serveMove(hub) {
  if (!hub.peer) return;
  hub.peer.handle("move.check", async ({ heads }, from) => {
    if (hub.peer.own.witness || !hub.live.helm.copies().includes(from)) throw problemOf("right", "a full copy is required");
    await hub.ledger.reached(Object.fromEntries(Object.entries(heads).map(([id, [n]]) => [id, n])));
    await hub.flushed();
    for (const [id, [n, sum]] of Object.entries(heads)) {
      if (hub.ledger.sumAt(id, n) !== sum) throw problemOf("clash", "the target history diverges");
    }
    const front = hub.live.public?.at[0];
    return { ok: !hub.ledger.picture.dirty, freeBytes: hub.objects.available(), front };
  });
}

export function advertiseMove(hub, row) {
  if (!row?.forward_url) return;
  const item = { url: row.forward_url, pin: row.forward_pin };
  const at = hub.live.public?.at;
  if (at && !at.some(link => link.pin === item.pin)) at.push(item);
  if (row.step === "switch_ingress" || row.step === "done") hub.live.forward = item;
}

async function notifyMembers(hub, row, switchNow) {
  const failed = [];
  await Promise.all(Array.from(hub.live.memberLines ?? [], async ([id, line]) => {
    try {
      const answer = await line.request("move.entrance", { url: row.forward_url, pin: row.forward_pin, switchNow }, 10000);
      if (!answer?.accepted) failed.push(id);
    } catch (error) {
      failed.push(id);
      hub.log("Member entrance handover for " + id + ": " + error.message);
    }
  }));
  return failed;
}

function* localZones(hub) {
  let last = "";
  for (;;) {
    const batch = hub.store.all("SELECT id FROM zone WHERE id>? AND state='open' ORDER BY id LIMIT 100", last);
    for (const { id } of batch) yield id;
    if (batch.length < 100) return;
    last = batch.at(-1).id;
  }
}

function moveAnswer(row, reused) {
  const { id, target, step, epoch, transferred_zones: transferredZones, offline_devices: offlineDevices } = row;
  return { ok: true, reused, id, target, step, epoch, transferredZones, offlineDevices,
    forwardUrl: row.forward_url, demoted: true, next: "swarm server show",
    say: `Moved server to ${target} (${transferredZones.length} zones transferred, forwarding active).` };
}

export async function moveServer(hub, target, caller, options = {}) {
  if (!atTerminal(caller) && !(caller?.person && may(hub, caller, "admin", "*"))) throw problemOf("right", "only an administrator on * can move the server");
  if (!target || target === machineName(hub)) throw problemOf("usage", "choose another paired hub");
  if (hub.live.moving) throw problemOf("clash", "a server move is already in progress");
  const gate = Promise.withResolvers();
  hub.live.moving = gate.promise;
  let timer;
  try {
    if (hub.live.memberCalls?.size) await Promise.race([
      Promise.all(hub.live.memberCalls),
      new Promise((_, reject) => { timer = setTimeout(() => reject(problemOf("away", "Member calls are still in progress; retry the move.")), 10000); })
    ]);
    return await transfer(hub, target, caller, options);
  } finally {
    clearTimeout(timer);
    delete hub.live.moving;
    gate.resolve();
  }
}

async function transfer(hub, target, caller, options) {
  const { store, tables, live: { helm } } = hub;
  const moves = tables.server_move;
  const peer = store.get(`SELECT host,pin FROM neighbor WHERE id=? AND retired IS NULL
    AND NOT EXISTS (SELECT 1 FROM neighbor_witness WHERE id=neighbor.id)`, target);
  if (!peer) throw problemOf("clash", "pair a full copy of the board first");
  const now = () => options.now ?? hub.now();
  const id = options.moveId ?? "move-" + randomUUID();
  const active = moves.first("WHERE done_at IS NULL" + byDate);
  if (active && active.target !== target) throw problemOf("clash", "another move is in progress");
  const existing = options.moveId ? moves.get(options.moveId) : null;
  const row = active ?? existing ?? { id, target, step: "init", epoch: 1, transferred_zones: [],
    offline_devices: [], forward_url: peer.host, forward_pin: peer.pin, started_at: now(), updated_at: now() };
  if (row.target !== target) throw problemOf("clash", "move receipt belongs to another peer");
  if (row.step === "done") return moveAnswer(row, true);
  const before = step => stages.indexOf(row.step) < stages.indexOf(step);
  async function save(step, fields) {
    Object.assign(row, fields, { step, updated_at: now() });
    moves.put(row);
    await hub.flushed();
    if (options.failAtStep === step) throw Object.assign(problemOf("away", "move interrupted at " + step), { step });
  }
  const confirm = () => hub.peer.request(target, "move.check", { heads: hub.ledger.heads() }, 10000);
  if (before("check")) {
    if (!options.checkTarget && (!helm?.copies().includes(target) || !helm.voters().includes(target))) {
      throw problemOf("clash", "choose a full voting copy before moving the server");
    }
    const neededBytes = options.requiredBytes ?? Math.max((fs.statSync(store.file, { throwIfNoEntry: false })?.size ?? 0) * 2, 1048576);
    const check = options.checkTarget
      ? await options.checkTarget({ target, localHeads: hub.ledger?.vector() ?? {}, neededBytes }) : await confirm();
    if (!check?.ok || hub.live.public && !check.front) throw problemOf("clash", check?.error ?? "check the target and its entrance");
    if (check.freeBytes < neededBytes) throw problemOf("full", "the target lacks space for this move");
    await save("check", check.front ? { forward_url: check.front.url, forward_pin: check.front.pin } : {});
  }
  if (before("advertise")) {
    const info = await options.advertise?.({ target, address: row.forward_url, pin: row.forward_pin });
    const devices = info?.offlineDevices ?? store.all("SELECT id FROM device WHERE state='open' AND kind='node'")
      .map(d => d.id).filter(id => !hub.live.memberLines?.has(id));
    const failed = await notifyMembers(hub, row, false);
    await save("advertise", { offline_devices: [...new Set([...devices, ...failed])] });
    advertiseMove(hub, row);
  }
  if (before("transfer_zones")) {
    const done = new Set(row.transferred_zones);
    for (const zone of options.zones ?? localZones(hub)) {
      if (done.has(zone)) continue;
      const fence = tables.zone_fence.get(zone);
      const epoch = fence?.owner_hub === target ? fence.epoch : (fence?.epoch ?? 0) + 1;
      tables.zone_fence.put({ zone, epoch, owner_hub: target, fenced_at: now() });
      await hub.flushed();
      try {
        if (options.transferZone) {
          const result = await options.transferZone({ zone, target, epoch });
          if (!result.ok) throw problemOf("clash", result.error ?? "zone transfer failed");
        } else if (helm.writer(zone) !== target) {
          const reply = await move(hub, zone, target, caller);
          if (reply.pending) throw problemOf("away", "waiting for the previous writer to finish the handover");
        }
      } catch (error) {
        if (options.transferZone || helm?.writer(zone) !== target) {
          if (fence) tables.zone_fence.put(fence);
          else store.run("DELETE FROM zone_fence WHERE zone=?", zone);
          await hub.flushed();
        }
        throw error;
      }
      done.add(zone);
      await save("advertise", { epoch: Math.max(epoch, row.epoch), transferred_zones: [...done] });
      if (options.failAfterZone === zone) throw problemOf("away", "move interrupted after zone " + zone);
    }
    await save("transfer_zones");
  }
  if (before("transfer_lead")) {
    if (options.transferLead) {
      const result = await options.transferLead({ target, epoch: row.epoch });
      if (!result.ok) throw problemOf("clash", result.error ?? "could not transfer lead");
    } else {
      if (!(await confirm()).ok) throw problemOf("clash", "the target has not confirmed the handover");
      if (helm.lead() !== target) await helm.elect(target);
      if (helm.lead() !== target) throw problemOf("away", "waiting for the new lead");
    }
    await save("transfer_lead");
  }
  if (before("switch_ingress")) {
    const forward = { to: target, address: row.forward_url, pin: row.forward_pin,
      offlineDevices: row.offline_devices, movedAt: now() };
    writeJsonAtomic(path.join(stateDirOf(hub), "forward.json"), forward);
    await options.switchIngress?.(forward);
    hub.tx(() => {
      store.run("INSERT OR REPLACE INTO setting VALUES ('server.forward',?)", JSON.stringify(forward));
      store.run("INSERT OR REPLACE INTO setting VALUES ('server.demoted','true')");
    });
    await save("switch_ingress");
  }
  advertiseMove(hub, row);
  const failed = await notifyMembers(hub, row, true);
  await save("done", { done_at: now(), offline_devices: [...new Set([...row.offline_devices, ...failed])] });
  return moveAnswer(row, false);
}

const overlap = 30 * 86400000;
const pinInfo = pin => ({ keyId: pin.slice(0, 16), fingerprint: pin });

function readKeys(hub) {
  const front = hub.tables.front.get(1);
  const saved = hub.tables.server_key_state.get(1);
  const current = front?.own && pinInfo(front.own.pin);
  const matches = current && saved?.current_json.fingerprint === current.fingerprint;
  return { front, current: matches ? saved.current_json : current, staged: matches ? saved.next_json : null };
}

export function acknowledgeKeyPin(hub, { device, keyId, fingerprint, now = hub.now() }) {
  const { staged } = readKeys(hub);
  if (!staged) throw problemOf("state", "no staged next server key to acknowledge");
  const next = pinInfo(staged.own.pin);
  if (!(keyId || fingerprint) || keyId && keyId !== next.keyId || fingerprint && fingerprint !== next.fingerprint) {
    throw problemOf("clash", "acknowledgement does not match the staged next key");
  }
  const node = hub.tables.device.get(device);
  if (node?.kind !== "node" || node.state !== "open" || node.until != null && node.until <= now) {
    throw problemOf("right", "this device is not active");
  }
  hub.tables.key_ack.put({ device, key_id: next.keyId, acked_at: now });
  return { ok: true, device, ...next, ackedAt: now };
}

export function getKeyRotationState(hub, now = hub.now()) {
  const { current, staged } = readKeys(hub);
  const next = staged && { ...pinInfo(staged.own.pin), stagedAt: staged.at };
  const pins = [current?.fingerprint, next?.fingerprint].filter(Boolean);
  const approvedDevices = [], acknowledgedDevices = [], unacknowledgedDevices = [];
  if (next) {
    for (const { id, key_id } of hub.store.each(`SELECT d.id,a.key_id FROM device d
      LEFT JOIN key_ack a ON a.device=d.id WHERE d.kind='node' AND d.state='open'
        AND (d.until IS NULL OR d.until>?) ORDER BY d.id`, now)) {
      approvedDevices.push(id);
      (key_id === next.keyId ? acknowledgedDevices : unacknowledgedDevices).push(id);
    }
  }
  return { current, next, pins, approvedDevices, acknowledgedDevices, unacknowledgedDevices };
}

function planKeyChange(hub, action, now, { disconnect = false } = {}) {
  const { front, current, staged } = readKeys(hub);
  let disconnectedDevices = [];
  let acknowledgedDevices = [];
  if (action === "cutover") {
    if (!staged) throw problemOf("state", "no staged next key to cut over to; run swarm server key --next first");
    const state = getKeyRotationState(hub, now);
    acknowledgedDevices = state.acknowledgedDevices;
    const unacked = state.unacknowledgedDevices;
    if (unacked.length && !disconnect) {
      throw Object.assign(
        problemOf("state", "these devices have not accepted the next pin: " + unacked.join(", "), {}, { next: "swarm server key --cutover --disconnect" }),
        { unacknowledged: unacked }
      );
    }
    if (now - staged.at < overlap) throw problemOf("state", "allow 30 days of overlap before cutover");
    if (disconnect && unacked.length) disconnectedDevices = [...unacked];
  }
  const own = action === "now" ? identity() : action === "cutover" ? staged.own : front?.own ?? identity();
  const pending = action === "next" ? staged ?? { own: identity(), at: now } : null;
  const active = { ...pinInfo(own.pin), createdAt: current?.fingerprint === own.pin ? current.createdAt ?? now : now };
  const pins = pending ? [own.pin, pending.own.pin] : [own.pin];
  return { front, staged, own, pending, active, pins, disconnectedDevices, acknowledgedDevices };
}

// Group-replicated revocations (device, invite, member.cut) must commit through helm.propose on paired clusters.
function revokeDevicesForKeyChange(hub, action, now, disconnectedDevices) {
  if (action === "now") {
    const cutPeople = new Set();
    for (const row of hub.tables.device.all("WHERE state!='cut'")) {
      hub.tables.device.set(row.id, {
        state: "cut",
        code: null,
        cut: now,
        ...(row.kind !== "node" && { pin: null })
      });
      if (row.kind === "node") {
        cutPeople.add(row.person);
        hub.emit("member.cut", {
          class: "access",
          ref: "person/" + row.person,
          zone: null,
          by: "user",
          data: { who: row.person, end: row.id, why: "Disconnected during emergency server key rotation; re-invite required." }
        });
      }
    }
    for (const inv of hub.tables.invite.all("WHERE revoked IS NULL")) {
      hub.tables.invite.set(inv.id, { revoked: now });
    }
    for (const person of cutPeople) hub.touch("person/" + person);
    return;
  }
  if (action === "cutover" && disconnectedDevices.length) {
    for (const devId of disconnectedDevices) {
      const dev = hub.tables.device.get(devId);
      if (!dev || dev.state === "cut") continue;
      const affected = hub.tables.device.all("WHERE (id=? OR via=?) AND state!='cut'", devId, devId);
      for (const row of affected) {
        hub.tables.device.set(row.id, {
          state: "cut",
          code: null,
          cut: now,
          ...(row.kind !== "node" && { pin: null })
        });
      }
      hub.emit("member.cut", {
        class: "access",
        ref: "person/" + dev.person,
        zone: null,
        by: "user",
        data: { who: dev.person, end: devId, why: "Disconnected during server key cutover; re-invite required." }
      });
      hub.touch("person/" + dev.person);
    }
  }
}

// Local TLS identity and key-state tables (front, server_key_state, key_ack, local_page, setting)
// are per-machine and must commit locally rather than inside helm.propose (which rolls back non-group tables).
function applyLocalKeyState(hub, action, now, plan) {
  const { front, staged, own, pending, active, pins, disconnectedDevices } = plan;
  if (!front) {
    const { board, life, incarnation } = hub.modules.watch.generation(hub);
    hub.tables.front.put({ id: 1, own, board, life, incarnation });
  } else hub.tables.front.set(1, { own });
  hub.tables.server_key_state.put({ id: 1, current_json: active, next_json: pending, pins_json: pins, updated_at: now });
  if (!staged || !pending) hub.store.run("DELETE FROM key_ack");
  hub.store.run("INSERT OR REPLACE INTO setting VALUES ('server.fingerprint',?)", JSON.stringify(own.pin));
  if (action === "now") {
    hub.store.run("DELETE FROM local_page");
    hub.store.run("INSERT OR REPLACE INTO setting VALUES ('auth.invalidBefore',?)", JSON.stringify(now));
    hub.after(() => {
      hub.live.webKeys?.links.clear();
      for (const line of [...(hub.live.memberLines?.values() ?? [])]) try { line.close(); } catch {}
    });
  } else if (action === "cutover" && disconnectedDevices.length) {
    const cutSet = new Set(disconnectedDevices);
    if (hub.tables.local_page) {
      for (const lp of hub.tables.local_page.all()) {
        if (lp.issuer?.end && cutSet.has(lp.issuer.end)) hub.tables.local_page.drop(lp.id);
      }
    }
    hub.after(() => {
      if (hub.live.webKeys?.links) {
        for (const [k, v] of [...hub.live.webKeys.links]) {
          if (v?.issuer?.end && cutSet.has(v.issuer.end)) hub.live.webKeys.links.delete(k);
        }
      }
      for (const devId of disconnectedDevices) {
        const line = hub.live.memberLines?.get(devId);
        if (line) try { line.close(); } catch {}
      }
    });
  }
  const nextKeyId = pending && pinInfo(pending.own.pin).keyId;
  const say = pending ? `Staged next key ${nextKeyId}.` : action === "now"
    ? "Emergency key rotation complete; re-invite approved devices."
    : disconnectedDevices.length
      ? "Promoted server key " + active.keyId + "; disconnected unacknowledged devices (" + disconnectedDevices.join(", ") + ") — re-invite required."
      : `Promoted server key ${active.keyId}.`;
  hub.emit("hub.key", { ref: "machine/" + machineName(hub), zone: null, by: "hub", level: 1,
    class: "access", text: say, data: { action, ...(disconnectedDevices.length && { disconnectedDevices }) } });
  return { ok: true, action, currentKeyId: active.keyId, pins, say, ...(pending ? { nextKeyId } : { fingerprint: own.pin }),
    ...(action === "now" && { sessionsInvalidatedBefore: now, reinviteRequired: true }),
    ...(action === "cutover" && {
      disconnectedDevices,
      ...(disconnectedDevices.length && { reinviteDevices: disconnectedDevices, reinviteRequired: true })
    }),
    next: pending ? "swarm server key --cutover" : "swarm server show" };
}

async function distributeKeyPin(hub, { pins, nextKeyId, nextFingerprint }, now) {
  let acked = false;
  await Promise.all(Array.from(hub.live.memberLines ?? [], async ([device, line]) => {
    try {
      const answer = await line.request("key.pin", { pins, nextKeyId, fingerprint: nextFingerprint }, 5000);
      if (answer?.accepted && answer.fingerprint === nextFingerprint) {
        acknowledgeKeyPin(hub, { device, fingerprint: nextFingerprint, now });
        acked = true;
      }
    } catch (error) {
      if (!/handle is not a function/i.test(error.message)) hub.log("Key pin distribution for " + device + ": " + error.message);
    }
  }));
  if (acked) await hub.flushed();
}

export async function rotateServerKey(hub, args, caller, { now = hub.now(), distribute } = {}) {
  if (!atTerminal(caller)) throw problemOf("right", "only the local installation owner may rotate server keys");
  const flags = ["next", "cutover", "now"].filter(flag => args[flag]);
  if (flags.length > 1) throw problemOf("usage", "pass only one of --next, --cutover or --now");
  const disconnect = Boolean(args.disconnect);
  if (disconnect && flags[0] !== "cutover") throw problemOf("usage", "use --disconnect with --cutover");
  if (!flags.length) {
    const view = getKeyRotationState(hub, now);
    return { ok: true, ...view, say: view.current ? `Current server key ${view.current.keyId}.` : "No public identity yet." };
  }
  const action = flags[0];
  const plan = planKeyChange(hub, action, now, { disconnect });
  if (caller?.dry && action === "cutover") {
    const { active, pins, acknowledgedDevices, disconnectedDevices } = plan;
    const say = disconnectedDevices.length
      ? "Would promote server key " + active.keyId + " and disconnect unacknowledged devices (" + disconnectedDevices.join(", ") + "); re-invite required."
      : "Would promote server key " + active.keyId + ".";
    return {
      ok: true, dry: true, action, currentKeyId: active.keyId, pins,
      acknowledgedDevices, disconnectedDevices,
      ...(disconnectedDevices.length && { reinviteDevices: disconnectedDevices, reinviteRequired: true }),
      say, next: "swarm server key --cutover" + (disconnectedDevices.length ? " --disconnect" : "")
    };
  }
  if (action === "now" || (action === "cutover" && plan.disconnectedDevices.length)) {
    await deviceWrite(hub, () => revokeDevicesForKeyChange(hub, action, now, plan.disconnectedDevices));
  }
  const commitLocal = caller.commit ?? (fn => hub.tx(fn));
  const result = commitLocal(() => applyLocalKeyState(hub, action, now, plan));
  await hub.flushed();
  if (hub.live.public) {
    if (action === "next") hub.modules.member.syncPublicPins?.(hub);
    else await hub.modules.member.reloadPublic(hub);
  }
  if (result.nextKeyId) {
    const payload = { pins: result.pins, nextKeyId: result.nextKeyId, nextFingerprint: result.pins[1] };
    if (distribute) await distribute(payload);
    else await distributeKeyPin(hub, payload, now);
  }
  return result;
}
