import fs from "node:fs";
import path from "node:path";
import { fail } from "../../core/answer.mjs";
import { closeAgentDoor } from "../../core/door.mjs";
import { check as guardCheck } from "../../core/guard.mjs";
import { local } from "../../core/rights.mjs";
import { identity as procIdentity } from "../../host/identity.mjs";
import { claim, relinquish } from "../../host/writer.mjs";
import { adapter } from "../../harness/index.mjs";
import { boundaryOf } from "../zone.mjs";
import { runtime, doorFor, isPlay } from "./runtime.mjs";
import { firstVisit } from "./visit.mjs";

function sessionFolder(hub, where) {
  if (!where) return false;
  const here = fs.realpathSync.native(where);
  const contains = folder => {
    if (!folder || !fs.existsSync(folder)) return false;
    const root = fs.realpathSync.native(folder);
    return here === root || here.startsWith(root + path.sep);
  };
  for (const row of hub.store.each(`SELECT cwd, dir FROM ${hub.tables.session.source} WHERE ended IS NULL`)) {
    if (contains(row.cwd) || contains(row.dir)) return true;
  }
  return [where, here].some(folder => hub.store.get(`SELECT 1 FROM ${hub.tables.session.source} WHERE ended IS NOT NULL
    AND (instr(?, cwd || '/') = 1 OR instr(?, dir || '/') = 1) LIMIT 1`, folder + path.sep, folder + path.sep));
}

export const identifier = hub => ({ name, key, pane, agent, terminal }, cwd, verb) => {
  if (name || agent || key || pane?.log || sessionFolder(hub, cwd) || pane?.cwd && sessionFolder(hub, pane.cwd))
    throw Error("no verified session for this command; use the session door");
  if (verb === "settle" && !terminal) throw Error("only the user at a terminal or on the local board can answer");
  return local;
};

export function terminal(caller) {
  if (caller.name !== "user" || caller.person !== "user" || caller.trust !== "own" || caller.proof !== "terminal")
    fail("person", "use a local terminal");
}

function zoneFromCwd(hub, where) {
  if (!where || !hub.tables.repo_local || !hub.tables.repo) return null;
  let here;
  try { here = fs.realpathSync(where); } catch { return null; }
  const matches = [];
  for (const localRow of hub.tables.repo_local.all()) {
    if (!localRow.user_path) continue;
    let base;
    try { base = fs.realpathSync(localRow.user_path); } catch { continue; }
    if (here !== base && !here.startsWith(base + path.sep)) continue;
    const repo = hub.tables.repo.get(localRow.id);
    if (!repo?.zone) continue;
    const z = hub.tables.zone.get(repo.zone);
    if (z?.state === "open") matches.push({ zone: repo.zone, depth: base.length });
  }
  if (!matches.length) return null;
  const deepest = Math.max(...matches.map(m => m.depth));
  const zones = [...new Set(matches.filter(m => m.depth === deepest).map(m => m.zone))].sort();
  if (zones.length === 1) return zones[0];
  fail("usage", "choose an open zone with --zone (" + zones.join(", ") + ")");
}

export async function enter(hub, { role = "build", name, title, zone, harness, talk, pid, born }, caller) {
  terminal(caller);
  if (!harness || !talk && !(pid && born) && !caller.cwd) fail("usage", "identify an existing conversation with --harness and --talk");
  if (harness === "play" && !isPlay(hub)) fail("missing", "play is available only in the isolated example");
  zone ??= zoneFromCwd(hub, caller.cwd);
  const a = adapter(hub, harness);
  if (!talk && !(pid && born)) {
    const cwd = fs.realpathSync(caller.cwd);
    if (!fs.lstatSync(cwd).isDirectory()) fail("usage", "use a working directory");
    return firstVisit(hub, a, { role, name, title, zone, harness, cwd }, caller);
  }
  if (talk) {
    if (!a.talks || !(await a.talks({ since: 0, id: talk })).some(row => row.id === talk))
      fail("missing", "no identified external conversation");
  } else {
    const actual = Number.isSafeInteger(pid) && pid > 1 ? procIdentity(pid) : null;
    if (!actual || actual.born !== born)
      fail("missing", "no running harness process matches the supplied identity");
    talk = "pid:" + pid + ":" + born;
  }
  terminal(caller);
  if (!zone || !hub.tables.zone.get(zone)) fail("usage", "choose an open zone");
  const targetBoundary = boundaryOf(hub, zone);
  const sealed = hub.store.get("SELECT boundary FROM talk_boundary WHERE harness=? AND talk=?", harness, talk);
  if (sealed && sealed.boundary !== targetBoundary)
    fail("clash", "cannot enter a conversation across an isolation boundary");
  const active = hub.store.get(`SELECT e.session, s.ended, s.boundary, s.role, s.zone FROM external e
    LEFT JOIN session s ON s.name=e.session WHERE e.harness=? AND e.talk=?`, harness, talk);
  if (active) {
    if ((active.boundary || null) !== targetBoundary)
      fail("clash", "cannot enter a conversation across an isolation boundary");
    if (active.ended == null) {
      const diff = [];
      if (role && active.role && role !== active.role) diff.push(`--role ${role} (active: ${active.role})`);
      if (name && name !== active.session) diff.push(`--name ${name} (active: ${active.session})`);
      if (zone && active.zone && zone !== active.zone) diff.push(`--zone ${zone} (active: ${active.zone})`);
      const door = await doorFor(hub, active.session);
      const out = { name: active.session, door };
      if (diff.length) {
        const note = `Already entered this conversation as ${active.session} (${active.role}${active.zone ? " · " + active.zone : ""}); ignored ${diff.join(", ")}. Run swarm leave first to re-enter with a different role or name.`;
        Object.defineProperty(out, "alreadyNote", { value: note, enumerable: false });
      }
      return out;
    }
    hub.store.run("DELETE FROM external WHERE session=?", active.session);
  }
  const priorShift = hub.store.get(`SELECT s.boundary FROM shift sh
    LEFT JOIN session s ON s.name=sh.session WHERE sh.harness=? AND sh.talk=? LIMIT 1`, harness, talk);
  if (priorShift) {
    if ((priorShift.boundary || null) !== targetBoundary)
      fail("clash", "cannot enter a conversation across an isolation boundary");
    fail("state", "this conversation belongs to a managed session");
  }
  if (!hub.modules.post.baseRole(hub, role)) fail("usage", "unknown role; run swarm type list --board role");
  hub.modules.post.checkZoneCapacity(hub, zone, { caller });
  if (name) {
    const verdict = guardCheck(hub, { text: name, from: caller, where: "name", zone: zone ?? null, place: name });
    if (verdict.forced === "full") fail("content", verdict.say);
    if (verdict.action !== "pass" && (verdict.hits.length || verdict.action !== "hold" || verdict.forced === "timeout"))
      fail("content", "the guard refused this agent name; choose another name");
  }
  name ??= harness + "-" + (hub.tables.session.count() + 1);
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name) || hub.tables.session.get(name)) fail("clash", "choose an unused agent name");
  const host = runtime(hub), owner = host.owner({ session: name, n: 1 });
  const key = host.writer({ harness }, talk);
  if (!claim(host.home, key, owner)) fail("clash", "conversation already in use");
  try {
    hub.tx(() => {
      hub.store.run("INSERT INTO external(session,harness,talk,writer) VALUES(?,?,?,?)", name, harness, talk, key);
      if (targetBoundary) hub.store.run("INSERT OR REPLACE INTO talk_boundary(harness,talk,boundary,session) VALUES(?,?,?,?)", harness, talk, targetBoundary, name);
      hub.tables.session.add({ name, role, title, zone, harness, state: "idle", since: hub.now(), origin: "own",
        person: caller.person, root: name, boundary: targetBoundary,
        hub: (hub.ledger ?? hub.localLedger)?.name ?? "here", machine: hub.ledger?.id ?? "here" });
      hub.emit("session.opened", { ref: "session/" + name, zone, by: name, data: { who: name, role, harness, origin: "own" } });
    });
  } catch (error) {
    relinquish(host.home, key, owner);
    throw error;
  }
  await hub.flushed();
  return { name, door: await doorFor(hub, name) };
}

export function leave(hub, { text }, caller) {
  const s = hub.tables.session.get(caller.name);
  if (!s || s.ended || s.origin !== "own") fail("state", "there is no own session here");
  const released = hub.tables.task.all(
    "WHERE era IS NULL AND ((owner=? AND state='doing') OR (verifier=? AND state='verify')) ORDER BY number",
    s.name, s.name
  ).map(t => "T" + t.number);
  const host = runtime(hub);
  const key = hub.store.value("SELECT writer FROM external WHERE session=?", s.name);
  hub.modules.session.close(hub, s.name, text ?? "left", s.name);
  hub.store.run("DELETE FROM external WHERE session=?", s.name);
  hub.after(async () => {
    caller.acknowledgeLeave?.(released);
    relinquish(host.home, key, host.owner({ session: s.name, n: 1 }));
    await closeAgentDoor(hub, s.name);
  });
  return released.length
    ? { name: s.name, released, say: `left (released unfinished tasks back to the queue: ${released.join(", ")})` }
    : { name: s.name };
}
