import { existsSync } from "node:fs";
import { digest } from "../core/call.mjs";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { fail } from "../core/rights.mjs";
import { node, purgeMemberBoard, removeMemberDirs } from "../modules/node.mjs";
import { unpack } from "../modules/member/line.mjs";
import { detach, enroll, forgetIdentity, makeIdentity } from "../modules/member/client.mjs";

function offline(file) {
  try { return new Store(file); }
  catch (error) {
    if (error.code === "away") throw fail(409, "Stop the running board with swarm down before joining or leaving.");
    throw error;
  }
}

export async function leaveServer(file) {
  if (!existsSync(file)) throw fail(409, "this is not a member installation");
  const store = offline(file);
  let hub;
  try {
    if (!store.value("SELECT 1 FROM sqlite_schema WHERE name='node_line'")) throw fail(409, "this is not a member installation");
    hub = new Hub(store).use(node);
    const row = hub.tables.node_line.get(1);
    if (!row?.device && row?.state !== "waits") throw fail(409, "this installation has no enrolled device");
    const device = row.state === "cut" ? row.device : await detach(hub, row);
    let purgeDirs = [];
    hub.tx(() => {
      if (row.board) node.attach(hub, row).cut();
      purgeDirs = purgeMemberBoard(store, { dropLocalLedger: true });
      store.run("DELETE FROM node_identity WHERE id=1");
      if (store.value("SELECT 1 FROM sqlite_schema WHERE name='local_page'")) store.run("DELETE FROM local_page");
      if (store.value("SELECT 1 FROM sqlite_schema WHERE name='setting'")) store.run("INSERT OR REPLACE INTO setting(name,value) VALUES('node.left','true')");
      hub.tables.node_line.drop(1);
    });
    await hub.flushed();
    removeMemberDirs(purgeDirs);
    try { store.exec("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;"); } catch {}
    await forgetIdentity(file, row.own);
    return { device, state: "cut" };
  } finally {
    await hub?.close();
    store.close();
  }
}

function reusable(store, issued) {
  const tables = new Set(store.all("SELECT name FROM sqlite_schema WHERE type='table'").map(t => t.name));
  if (!tables.has("node_line")) return false;
  const previous = store.get("SELECT issued,state,device FROM node_line WHERE id=1");
  if (previous && previous.state !== "refused") return previous.issued === issued;
  const hasBoardData = ["zone", "identity", "node_identity", "outbox", "front", "task", "message", "artifact", "person", "invite", "granted", "repo"]
    .some(name => tables.has(name) && store.value("SELECT 1 FROM " + name + " LIMIT 1"));
  if (hasBoardData) return false;
  if (tables.has("session") && store.value("SELECT 1 FROM session WHERE NOT (name LIKE 'trial-%' AND zone IS NULL AND task IS NULL AND ended IS NOT NULL) LIMIT 1")) return false;
  if (tables.has("setting") && store.value("SELECT value FROM setting WHERE name='node.left'") === "true") return true;
  if (tables.has("event")) {
    const noticeAllowed = tables.has("notice")
      ? " AND NOT (kind LIKE 'notice.%' AND EXISTS (SELECT 1 FROM notice n WHERE event.ref = 'notice/' || n.id AND n.source LIKE 'harness/%'))"
      : "";
    const trialAllowed = " AND NOT (kind LIKE 'session.%' AND ref LIKE 'session/trial-%')";
    if (store.value(
      `SELECT 1 FROM event WHERE kind NOT IN ('resource.here','resource.away','hub.started','hub.stopped','audit.made','limit.observed','limit.low','limit.empty','limit.back','limit.hit')${noticeAllowed}${trialAllowed} LIMIT 1`
    )) return false;
  }
  return true;
}

export async function joinServer(file, { code, name = "laptop", store: backend = "keychain" }) {
  const { pin, url, secret } = unpack(code);
  if (!/^[a-z][a-z0-9_-]{0,47}$/.test(name)) throw fail(400, "device names must start with a lowercase letter and use only lowercase letters, digits, hyphens or underscores (up to 48 characters)");
  const exists = existsSync(file), store = offline(file);
  let hub;
  try {
    const issued = digest([pin, secret]);
    if (exists && !reusable(store, issued)) {
      const hasLine = store.value("SELECT 1 FROM sqlite_schema WHERE name='node_line'");
      const prev = hasLine && store.get("SELECT state,device FROM node_line WHERE id=1");
      if (prev?.state === "cut") throw fail(409, "this device was cut off from its previous board; run swarm server leave, then swarm join again (or pass SWARM_ROOT=<dir>)");
      if (prev?.device || prev?.state === "waits") throw fail(409, "this installation is already joined to a board; run swarm server leave first, or pass a separate SWARM_ROOT=<dir>");
      throw fail(409, "use a new root (SWARM_ROOT=<dir>) for a member device; this installation already has a board");
    }
    hub = new Hub(store).use(node);
    const previous = hub.tables.node_line.get(1), row = previous?.state === "refused" ? undefined : previous;
    if (row?.name && row.name !== name) throw fail(409, "use the original device name");
    if (!row) {
      let purgeDirs = [];
      if (exists) {
        hub.tx(() => {
          purgeDirs = purgeMemberBoard(store, { dropLocalLedger: true });
          if (store.value("SELECT 1 FROM sqlite_schema WHERE name='local_page'")) store.run("DELETE FROM local_page");
          if (store.value("SELECT 1 FROM sqlite_schema WHERE name='setting'")) store.run("DELETE FROM setting WHERE name='node.left'");
        });
      }
      hub.tables.node_line.put({ id: 1, name, issued, own: await makeIdentity(hub, backend), at: [{ pin, url }], state: "joining" });
      await hub.flushed();
      if (purgeDirs.length) removeMemberDirs(purgeDirs);
    }
    return await enroll(hub, secret, !row);
  } finally {
    await hub?.close();
    store.close();
  }
}
