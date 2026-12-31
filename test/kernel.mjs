import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { stopBoardsUnder, testOwnerToken, trackFolder } from "./cleanup.mjs";

process.env.SWARM_TEST_OWNER ??= testOwnerToken();

export const root = fs.mkdtempSync(path.join(process.env.SWARM_ROOT || os.tmpdir(), "kernel-"));
const releaseRoot = trackFolder(root);
after(() => { releaseRoot(); stopBoardsUnder(root); fs.rmSync(root, { recursive: true, force: true }); });
for (const key of ["PI_SESSION_FILE", "PI_SESSION_ID", "SWARM_SESSION", "SWARM_KEY", "ORBIT_SESSION", "REX_BLOCK",
  "PI_CODING_AGENT", "REX_AGENT_DEPTH", "SWARM_ZONE", "ORBIT_ZONE"]) delete process.env[key];
Object.assign(process.env, {
  SWARM_ROOT: root, SWARM_PORT: "0", SWARM_INBOXES: path.join(root, "inbox"), SWARM_PI_SESSIONS: path.join(root, "pi"),
  SWARM_WEB: path.join(root, "web"), MCP_POOL_HOME: path.join(root, "pool"), PATH: root + ":" + process.env.PATH
});
fs.mkdirSync(process.env.SWARM_WEB);
fs.mkdirSync(path.join(root, "state", "door"), { recursive: true, mode: 0o700 });
fs.writeFileSync(path.join(process.env.SWARM_WEB, "index.html"), "{{version}} {{boot}}");

const { Hub } = await import("../core/hub.mjs");
const { Store } = await import("../core/store.mjs");
const { MODULES } = await import("../core/modules.mjs");

// Standalone window and transport tests install the real projections without subscriptions to missing event sources.
function projection({ name, sql, tables, handles, events, postReach, predecessors, standIn, lineage, members, boundaryOf }) {
  return { name, sql, tables, handles, events, postReach, predecessors, standIn, lineage, members, boundaryOf };
}
export const zoneProjection = projection(MODULES.find(m => m.name === "zone"));
export const postProjection = projection(MODULES.find(m => m.name === "post"));

export function kernel(t, file = ":memory:", modules = MODULES) {
  const errors = [], hub = new Hub(new Store(file), { log: (...args) => errors.push(args.join(" ")), verifyIdempotent: true }).use(...modules);
  hub.hand = async () => true;
  hub.setTo("dispatch", false);
  hub.setTo("sampling", false);
  t.after(async () => {
    if (!hub.closing) await stop(hub);
    assert.deepEqual(errors, []);
  });
  return hub;
}

export async function stop(hub) {
  const folders = [];
  for (const set of hub.live?.shiftFolders?.values() ?? []) {
    for (const folder of set) folders.push(folder);
  }
  await hub.close();
  hub.store.close();
  for (const folder of folders) {
    try { fs.rmSync(folder, { recursive: true, force: true }); } catch {}
  }
}

const { MODELS } = await import("../modules/session/models.mjs");

export async function testOffers(hub, look = { cores: 8, cpu: 0, memory: 32, free: 30, disk: 120, totalDisk: 150, has: ["git"] }) {
  const accounts = {
    opus: ["anthropic-1","anthropic-2"],
    astra: ["openai-1"],
    neon: ["google-1","google-2"],
    opus55: ["google-1","google-2"],
    helium: ["google-1","google-2"],
    minimax: ["minimax-1"],
    deepseek: ["deepseek-1"],
    kimi: ["kimi-1","kimi-2"]
  };
  hub.tables.harness.put({ id: "pi", version: "1", state: "good", good: { version: "1" },
    accounts: [...new Set(Object.values(accounts).flat())],
    models: Object.entries(accounts).flatMap(([id, list]) => list.map(account => ({ id, account, family: MODELS[id].family }))) });
  await hub.modules.resource.report(hub, look);
}

export function person(hub, name, fields = {}) {
  hub.tables.session.add({ name, hub: (hub.ledger ?? hub.localLedger)?.name ?? "here", role: "build", state: "idle", zone: "core", model: "astra", since: hub.now(), ...fields });
  return hub.tables.session.get(name);
}

export function acting(session) {
  const person = session.person || "user";
  return { ...session, person, trust: person === "user" ? "own" : "member" };
}

export function speaker(hub, session) {
  const {name, role} = session, zone = role === "lead" ? "" : session.zone;
  if (zone && !hub.tables.zone.get(zone)) hub.tables.zone.add({id:zone,title:zone,opened:hub.now()});
  if (!hub.tables.post.first("WHERE session=? AND state='held'",name))
    hub.tables.post.add({session:name,zone,role,state:"held",since:hub.now()});
  return {...session,person:"user",trust:"swarm"};
}

export function next(hub, kind, ref) {
  return new Promise(resolve => {
    const off = hub.listen(({ events }) => {
      const found = events.find(e => e.kind === kind && (!ref || ref === e.ref));
      if (found) { off(); resolve(found); }
    });
  });
}
