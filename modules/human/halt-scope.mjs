import { chain } from "../zone.mjs";
import { may } from "../../core/rights.mjs";
import { canPersonAct } from "./who.mjs";
import { isPerson } from "./point.mjs";
import { fail } from "./types.mjs";

const EMPTY = Object.freeze([]);
const FOREVER = Number.MAX_SAFE_INTEGER;

export const HALT_SQL = `
CREATE TABLE IF NOT EXISTS halt (
  id INTEGER PRIMARY KEY, hub TEXT NOT NULL, scope TEXT NOT NULL, lifts INTEGER, why TEXT,
  by TEXT NOT NULL, person INTEGER NOT NULL, at INTEGER NOT NULL,
  now INTEGER NOT NULL DEFAULT 0, until INTEGER, "then" TEXT, wake INTEGER
);
CREATE INDEX IF NOT EXISTS halt_lifts ON halt(lifts,scope);
CREATE INDEX IF NOT EXISTS halt_scope ON halt(scope,id DESC) WHERE lifts IS NULL;
CREATE INDEX IF NOT EXISTS halt_wake ON halt(wake) WHERE lifts IS NULL AND wake IS NOT NULL;
CREATE TABLE IF NOT EXISTS halt_meta (
  halt_id INTEGER PRIMARY KEY, call_key TEXT UNIQUE,
  reached TEXT, then_done INTEGER NOT NULL DEFAULT 0, frozen_pids TEXT
);

CREATE TABLE IF NOT EXISTS halt_live(id INTEGER PRIMARY KEY, until INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS halt_expiry ON halt_live(until);
`;

// Full lifts retire one row, even if replication delivers the lift before the halt.
// Partial lifts stay attached to that row, not to subsequent halts of the same scope.
const pending = `SELECT h.id,coalesce(h.until,${FOREVER}) FROM halt h WHERE h.lifts IS NULL
  AND NOT EXISTS (SELECT 1 FROM halt WHERE lifts=h.id AND scope=h.scope)`;
export const liveHalts = {
  made: 1, fill: "INSERT INTO halt_live " + pending,
  triggers: `CREATE TRIGGER halt_added AFTER INSERT ON halt BEGIN
    INSERT INTO halt_live ${pending} AND h.id=NEW.id;
    DELETE FROM halt_live WHERE id=NEW.lifts AND EXISTS (SELECT 1 FROM halt WHERE id=NEW.lifts AND scope=NEW.scope);
  END;`
};

export function index(hub) {
  const live = hub.live, now = hub.now();
  if (!hub.access && !live.forgetHalts) {
    live.forgetHalts = hub.listen(({ refs }) => {
      for (const ref of refs) if (ref.startsWith("halt/")) { delete live.halts; break; }
    });
  }
  if (live.halts?.expires > now) return live.halts;
  const byId = new Map(), active = new Map(), lifts = new Map();
  let expires = FOREVER;
  const rows = hub.store.all(`SELECT h.* FROM halt_live a CROSS JOIN halt h ON h.id=a.id
    WHERE a.until>? ORDER BY h.id`, now);
  for (const row of rows) {
    const h = hub.tables.halt.read(row);
    h.now = Boolean(h.now);
    byId.set(h.id, h);
    if (!active.has(h.scope)) active.set(h.scope, []);
    active.get(h.scope).push(h);
    const released = hub.store.all("SELECT scope FROM halt WHERE lifts=?", h.id);
    if (released.length) lifts.set(h.id, new Set(released.map(r => r.scope)));
    if (h.until != null) expires = Math.min(expires, h.until);
  }
  const cache = { active, byId, lifts, expires };
  if (!hub.store.writing) live.halts = cache;
  return cache;
}

export function taskAt(hub, id) {
  if (!id) return;
  const direct = hub.tables.task.get(id);
  if (direct) return direct;
  const n = /^T(\d+)$/i.exec(id);
  if (n) return hub.tables.task.first("WHERE number=? AND era IS NULL", Number(n[1]));
}

export function normalizeScope(hub, ref) {
  const s = String(ref ?? "").trim();
  if (!s || s === "all" || s === "*") return "*";
  if (s.startsWith("task/")) return "task/" + (taskAt(hub, s.slice(5))?.id ?? s.slice(5));
  if (/^(?:person\/|@)/.test(s)) return "person/" + s.replace(/^(?:person\/)?@?/, "");
  if (/^(?:zone|agent)\//.test(s)) return s;
  if (hub.tables.zone.get(s)) return "zone/" + s;
  const t = taskAt(hub, s);
  if (t) return "task/" + t.id;
  if (hub.tables.session.get(s)) return "agent/" + s;
  if (s === "user" || hub.tables.person.get(s)) return "person/" + s;
  return "zone/" + s;
}

export function scopeChain(hub, ref) {
  let agent, task, zone, person;
  if (typeof ref === "string") {
    const scope = normalizeScope(hub, ref);
    if (scope === "*") return ["*"];
    const name = scope.slice(scope.indexOf("/") + 1);
    if (scope.startsWith("agent/")) agent = name;
    else if (scope.startsWith("task/")) task = taskAt(hub, name) ?? { id: name };
    else if (scope.startsWith("zone/")) zone = name;
    else person = name;
  } else if (ref) {
    const session = ref.agent ?? ref.session ?? ref.name;
    agent = typeof session === "string" ? session : session?.name;
    task = ref.kind && ref.id && !agent ? ref : ref.task;
    if (typeof task === "string") task = taskAt(hub, task);
    zone = ref.zone;
    person = ref.person;
  }
  const scopes = new Set();
  while (agent && !scopes.has("agent/" + agent)) {
    scopes.add("agent/" + agent);
    const s = hub.tables.session.get(agent);
    if (!s) break;
    task ??= taskAt(hub, s.task);
    zone ??= s.zone;
    person ??= s.person;
    agent = s.parent ?? s.starter;
  }
  const request = task?.request;
  while (task && !scopes.has("task/" + task.id)) {
    scopes.add("task/" + task.id);
    zone ??= task.zone;
    person ??= task.person;
    task = taskAt(hub, task.parent ?? task.request);
  }
  if (request) scopes.add("task/" + request);
  for (const id of chain(zone).reverse()) scopes.add("zone/" + id);
  if (person) scopes.add("person/" + person.replace(/^@/, ""));
  scopes.add("*");
  return [...scopes];
}

export function affecting(hub, ref) {
  const { active, byId, lifts } = index(hub);
  if (!byId.size) return EMPTY;
  const seen = new Set(), hits = [];
  for (const scope of scopeChain(hub, ref)) {
    seen.add(scope);
    for (const h of active.get(scope) ?? EMPTY) {
      if (!lifts.get(h.id)?.intersection(seen).size) hits.push(h);
    }
  }
  return hits;
}

export function halted(hub, ref) {
  const hits = affecting(hub, ref);
  if (!hits.length) return EMPTY;
  return hits.map(({ id, scope, why, by, person, at, now, until, then }) => ({ id, scope, why, by, person, at, now, until, then }));
}

export function zoneOfScope(hub, scope) {
  if (scope.startsWith("zone/")) return scope.slice(5);
  if (scope.startsWith("task/")) return taskAt(hub, scope.slice(5))?.zone ?? null;
  if (scope.startsWith("agent/")) return hub.tables.session.get(scope.slice(6))?.zone ?? null;
  return null;
}

export function authorize(hub, scope, caller) {
  if (caller.role === "hub") return;
  const actor = caller.person ?? caller.name, human = isPerson(caller);
  if (human && actor === "user") return;
  if (scope === "*" || scope.startsWith("person/")) {
    if (human && (scope === "person/" + actor || canPersonAct(hub, actor, { zone: "*", right: "admin" }))) return;
    throw fail("right", scope === "*" ? "halting everything needs admin on *" : "only the account holder or an admin may halt this person");
  }
  const zone = zoneOfScope(hub, scope);
  if (human) {
    const task = scope.startsWith("task/") && taskAt(hub, scope.slice(5));
    if (task && (task.owner === actor || (task.person ?? task.by) === actor)) return;
    const session = scope.startsWith("agent/") && hub.tables.session.get(scope.slice(6));
    if (session?.person === actor || canPersonAct(hub, actor, { zone: zone ?? "*", right: "lead" })) return;
  } else if (caller.trust ? may(hub, caller, "lead", zone ?? "*") :
    caller.role === "lead" || caller.role === "coord" && (zone === caller.zone || zone?.startsWith(caller.zone + "."))) return;
  throw fail("right", `halting ${scope} requires lead right or ownership`);
}

export const activeRuns = hub => hub.store.all(`SELECT id,task,zone,session,person FROM run
  WHERE state IN ('waiting','preparing','running') AND era IS NULL`);

function duration(ms) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes >= 60 ? Math.round(minutes / 60) + " h" : minutes + " min";
}

export function previewHalt(hub, scope, opts) {
  const inScope = ref => scope === "*" || scopeChain(hub, ref).includes(scope);
  const shifts = hub.tables.session.all("WHERE ended IS NULL AND origin='hub' AND state!='visited'").filter(inScope);
  const helpers = shifts.filter(s => s.parent || s.role === "helper").length;
  const agents = shifts.map(s => s.name), assigned = new Set(shifts.map(s => s.task));
  const ids = new Set();
  for (const t of hub.store.each(`SELECT id,kind,parent,request,zone,person FROM task INDEXED BY task_open
    WHERE state NOT IN ('done','dropped') AND era IS NULL`)) if (assigned.has(t.id) || inScope(t)) ids.add(t.id);
  const tasks = [...ids], waiting = [];
  if (tasks.length) {
    for (const row of hub.store.all(`SELECT DISTINCT task FROM edge
      WHERE needs IN (SELECT value FROM json_each(?)) AND state='valid'`, JSON.stringify(tasks))) {
      if (!ids.has(row.task)) waiting.push(row.task);
    }
  }
  const runs = activeRuns(hub).filter(inScope).length, primary = shifts.find(s => s.task) ?? shifts[0];
  const facts = [];
  if (primary) {
    const worked = duration(hub.now() - (primary.opened ?? primary.since));
    facts.push(`${primary.name} has worked${primary.task ? " on " + primary.task : ""} for ${worked}`);
  } else facts.push(tasks.length ? `${tasks.length} open task(s) in ${scope}` : `no active work in ${scope}`);
  const bits = [];
  if (helpers) bits.push(`${helpers} helper${helpers > 1 ? "s" : ""}`);
  if (runs) bits.push(`${runs} run${runs > 1 ? "s" : ""}`);
  if (bits.length) facts.push(bits.join(" and ") + " end");
  if (waiting.length) facts.push(`${waiting.slice(0,4).join(", ")} wait${waiting.length === 1 ? "s" : ""} for it`);
  const at = hub.store.value(`SELECT at FROM event WHERE kind IN ('picture.made','repo.saved','snapshot.made')
    ORDER BY seq DESC LIMIT 1`);
  if (at) facts.push(`last confirmed snapshot ${new Date(at).toISOString().slice(11,16)}, later changes unconfirmed`);
  return { dry: true, preview: true, scope, now: opts.now ?? scope === "*", agents, tasks, helpers, runs,
    waiting, facts, summary: facts.join("; ") };
}

export function meanwhile(hub, name, { since } = {}) {
  const session = hub.tables.session.get(name);
  if (!session) return [];
  const scopes = JSON.stringify(scopeChain(hub, session));
  const last = hub.store.get(`SELECT h.*, coalesce(l.at,h.until) AS ended FROM halt h LEFT JOIN halt l
    ON l.lifts=h.id AND l.scope IN (SELECT value FROM json_each(?))
    WHERE h.scope IN (SELECT value FROM json_each(?)) AND h.lifts IS NULL AND (l.id IS NOT NULL OR h.until<=?)
    ORDER BY h.id DESC,l.id DESC LIMIT 1`, scopes, scopes, hub.now());
  const from = since ?? last?.at ?? hub.now() - 3_600_000;
  const lines = [];
  if (last) {
    lines.push(`Paused for ${duration(last.ended - last.at)} (${last.scope}): ${last.why || "halted by " + last.by}.`);
    if (last.now) lines.push("Your last step was cut during an immediate halt; inspect files before repeating work.");
  }
  const window = hub.through({ name, person: session.person ?? "user", trust: "swarm", end: session.end });
  for (const e of window.events.all(`WHERE kind IN ('task.landed','repo.landed','task.done') AND at>=?
    ORDER BY seq DESC LIMIT 3`, from)) {
    lines.push(`Landed meanwhile: ${e.ref}${e.data?.title ? " — " + e.data.title : ""}.`);
  }
  if (session.task) {
    const task = window.tables.task.get(session.task);
    for (const { data } of window.events.all(`WHERE kind IN ('point.changed','point.added','point.dropped','point.reopened')
      AND at>=? AND data->>'request'=? ORDER BY seq DESC LIMIT 3`, from, task?.request ?? session.task)) {
      lines.push(`Requirement point ${data.n} updated (v${data.v}).`);
    }
    if (task?.spec?.done?.length) lines.push(`Task conditions on ${task.id}: ${task.spec.done.slice(-2).join("; ")}.`);
  }
  for (const n of window.tables.notice.all("WHERE state='settled' AND settled>=? ORDER BY settled DESC LIMIT 3", from)) {
    const a = n.answers.at(-1);
    lines.push(`Decision N${n.id} (${n.title}): ${a?.choice ?? n.how}${a?.text ? " — " + a.text : ""}.`);
  }
  for (const m of window.store.all("SELECT sender,text FROM message WHERE at>=? ORDER BY at DESC LIMIT 5", from)) {
    if (m.sender === "user" || window.tables.person.get(m.sender)) lines.push(`From ${m.sender}: ${m.text.slice(0,120)}`);
  }
  return lines.slice(0,10);
}
