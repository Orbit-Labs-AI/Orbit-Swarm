import { alike } from "../../core/guard-text.mjs";
import { may } from "../../core/rights.mjs";
import { localReaders, readerSession } from "../../core/origin.mjs";
import { mask } from "../../core/scrub.mjs";
import { body, count, digest, fail, group, isolated, machine, itemRef, resolve, segmenter, visible } from "./common.mjs";
import { apply, checkpoint, lookupEffect, report } from "./effects.mjs";

const LIMIT = 2000;
const groups = ["copied", "far", "wrote", "read"];

function phrases(text) {
  const words = Array.from(segmenter.segment(text ?? ""), r => r.isWordLike ? r.segment : "").filter(Boolean);
  const result = new Set();
  for (let i = 12; i <= words.length; i++) result.add(words.slice(i - 12, i).join(" "));
  return result;
}

function index(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const value = key(row);
    if (!map.has(value)) map.set(value, []);
    map.get(value).push(row);
  }
  return map;
}

// A later-discovered path may start earlier. Revisit that interval, without extending the depth budget.
export function walk(source, { reads, writes, until, since = source.at, missing = [], truncated = false }) {
  const readers = index(reads, row => row.version && row.ref.startsWith("file:") ? row.ref + "@" + row.version : row.ref);
  const actions = index(writes, row => row.by);
  const queue = [{ ref: source.thing, at: since, depth: 0 }];
  const seen = new Map(), people = new Map();
  let i = 0;
  for (; i < queue.length && i < LIMIT; i++) {
    const { ref, at, depth } = queue[i];
    if (depth >= 6) { if (readers.has(ref)) truncated = true; continue; }
    for (const r of readers.get(ref) ?? []) {
      if (r.at > until || (r.last ?? r.at) < at) continue;
      const time = Math.max(at, r.at);
      const name = r.session;
      const key = JSON.stringify([name, depth]);
      if (!name || seen.get(key) <= time) continue;
      if (seen.size >= LIMIT) { truncated = true; break; }
      seen.set(key, time);
      const person = people.get(name) ?? { name, since: time, zone: r.zone ?? source.zone,
        machine: r.hub ?? source.machine, writes: [], estimated: false };
      person.since = Math.min(person.since, time);
      person.estimated ||= r.at < at;
      people.set(name, person);
      for (const w of actions.get(name) ?? []) {
        if (w.at < time || w.at > until || w.thing === source.thing) continue;
        if (!person.writes.includes(w)) person.writes.push(w);
        if (queue.length >= LIMIT) { truncated = true; break; }
        queue.push({ ref: w.thing, at: w.at, depth: depth + 1 });
      }
    }
  }
  const out = { source, copied: [], far: [], wrote: [], read: [], missing, truncated };
  for (const person of people.values()) {
    const rank = person.writes.some(w => w.copy) ? "copied" :
      person.writes.some(w => w.far) ? "far" : person.writes.length ? "wrote" : "read";
    out[rank].push(person);
  }
  return out;
}

function object(hub, row, original) {
  const value = body(hub, row);
  const copy = !!original && !!value && (alike(original.print, row.print, Math.max(original.size, row.size)) ||
    original.words.size > 0 && !original.words.isDisjointFrom(phrases(value)));
  let head;
  if (typeof row.thing === "string" && row.thing.includes(":")) {
    try {
      const { owner, key } = resolve(row.thing);
      if (typeof owner.head === "function") head = owner.head(hub, key);
    } catch {}
  }
  return { thing: row.thing, zone: row.zone, machine: row.hub ?? machine(hub), by: row.by, at: row.at,
    revision: value == null ? null : digest(value), ...(head !== undefined && { head }), copy };
}

export function findThing(hub, id, caller) {
  const thing = itemRef(hub, id, caller);
  const first = hub.store.get("SELECT * FROM guard_print WHERE thing=? ORDER BY at DESC,seq DESC", thing) ??
    hub.tables.hold.first("WHERE thing=? ORDER BY id DESC", thing);
  return first && visible(hub, caller, first) ? first : undefined;
}

function sourceOf(hub, args, caller) {
  const row = findThing(hub, args.id, caller);
  if (!row) throw fail("right", "There is no such item.");
  return row;
}

function domainWrites(hub, first, until, caller, writes) {
  const home = machine(hub);
  for (const [kind, stamp] of [["task", "created"], ["verdict", "at"]]) {
    const table = hub.tables[kind];
    if (!table) continue;
    const condition = kind === "task" ? "state NOT IN ('done','dropped')" : "how='agent' AND void IS NULL";
    for (const row of table.all(`WHERE ${condition} AND ${stamp} BETWEEN ? AND ? LIMIT 2001`, first.at, until)) {
      if (row.by && visible(hub, caller, row)) writes.push({ thing: kind + ":" + row.id, [kind]: row.id,
        zone: row.zone, by: row.by, at: row[stamp], machine: home, revision: digest(row) });
    }
  }
  for (const row of hub.events.all("WHERE kind IN ('run.secret','repo.landed') AND at BETWEEN ? AND ? ORDER BY seq LIMIT 2001", first.at, until)) {
    if (row.origin && row.origin !== home || !visible(hub, caller, row)) continue;
    const meta = { zone: row.zone, by: row.by, at: row.at, machine: home, far: true };
    if (row.kind === "run.secret") writes.push({ ...meta, thing: "run:" + row.data.run, secret: true });
    else {
      const repo = hub.tables.repo?.get(row.data.repo);
      if (repo?.zone === row.zone && row.data.commit) writes.push({ ...meta, thing: "commit:" + row.data.commit,
        repo: repo.name, expected: repo.trunk_tip, commits: [row.data.commit] });
    }
  }
}

function evidence(hub, { first, until, caller }, local = false) {
  if (!visible(hub, caller, first)) throw fail("right", "There is no such item.");
  const original = { print: first.print, size: first.size, words: local ? phrases(body(hub, first)) : new Set() };
  const rows = hub.store.all("SELECT * FROM guard_print WHERE hub=? AND at>=? AND at<=? AND thing IS NOT NULL ORDER BY at LIMIT 2001", machine(hub), first.at, until);
  const writes = rows.filter(row => visible(hub, caller, row)).map(row => object(hub, row, original));
  for (const act of hub.tables.hold.all("WHERE kind='act' AND used>=? AND used<=? AND hub=? LIMIT 2001", first.at, until, machine(hub))) {
    if (visible(hub, caller, act)) writes.push({ thing: "act:" + act.id, at: act.used, zone: act.zone, by: act.by, machine: act.hub,
      far: true, revision: act.digest });
  }
  domainWrites(hub, first, until, caller, writes);
  const reads = [];
  for (const row of hub.store.all("SELECT * FROM trail WHERE last>=? AND at<=? LIMIT 2001", first.at, until)) {
    if (row.ref.startsWith("message:") || !visible(hub, caller, row)) continue;
    reads.push({ ref: row.ref, version: row.version, session: row.session, hub: machine(hub), at: row.at, last: row.last, zone: row.zone });
  }
  if (hub.tables.seen) {
    for (const row of hub.store.all("SELECT s.*,m.zone FROM seen s JOIN message m ON m.id=s.message WHERE s.read>=? AND s.read<=? AND s.hub=? LIMIT 2001", first.at, until, machine(hub))) {
      if (visible(hub, caller, row)) reads.push({ ref: "message:" + row.message, session: readerSession(hub, row), hub: row.hub, at: row.read, zone: row.zone });
    }
  }
  return { reads, writes, truncated: rows.length > LIMIT || reads.length > LIMIT || writes.length > LIMIT };
}

function combine(hub, first, args, caller, replies, until) {
  const source = object(hub, first);
  const rows = evidence(hub, { first, until, caller }, true);
  const missing = [];
  for (const reply of replies) {
    if (reply.missing) { missing.push(reply.missing); continue; }
    for (const list of ["reads", "writes"]) {
      rows[list].push(...reply[list].filter(r => visible(hub, caller, r)).slice(0, LIMIT + 1));
      if (rows[list].length > LIMIT) rows.truncated = true;
    }
    rows.truncated ||= reply.truncated;
  }
  const scope = walk(source, { ...rows, since: Math.max(first.at, args.since ?? 0), until, missing });
  for (const reader of [...scope.copied, ...scope.far]) {
    if (reader.machine === machine(hub)) reader.saved = checkpoint(hub, reader);
  }
  return scope;
}

const peers = hub => (hub.peer?.voters?.() ?? Object.keys(hub.ledger?.vector?.() ?? {})).filter(peer => peer !== machine(hub) && !peer.startsWith("*"));
export function trace(hub, args, caller) {
  return combine(hub, sourceOf(hub, args, caller), args, caller, peers(hub).map(missing => ({ missing })), args.until ?? hub.now());
}

async function requests(hub, args, caller, until) {
  const { thing, zone, print, size, at } = sourceOf(hub, args, caller);
  const { name, person, end, trust, proof } = caller;
  const request = { first: { thing, zone, print, size, at }, until, caller: { name, person, end, trust, proof } };
  const ids = peers(hub);
  const replies = await Promise.allSettled(ids.map(id => hub.peer.request(id, "guard.evidence", request, 5000)));
  return replies.map((reply, i) => reply.status === "fulfilled" ? reply.value : { missing: ids[i] });
}

export async function collect(hub, args, caller) {
  const until = args.until ?? hub.now();
  if (!hub.peer?.request) return trace(hub, args, caller);
  const replies = await requests(hub, args, caller, until);
  return combine(hub, sourceOf(hub, args, caller), args, caller, replies, until);
}

export function join(hub) {
  if (!hub.peer?.handle) return;
  hub.peer.handle("guard.readers", ({ ref, ...opts }, from) => {
    if (!peers(hub).includes(from) || !opts.caller) throw fail("right", "There is no such item.");
    return localReaders(hub, ref, opts);
  });
  hub.peer.handle("guard.evidence", (request, from) => {
    if (!peers(hub).includes(from)) throw fail("right", "There is no such item.");
    return evidence(hub, request);
  });
  hub.peer.handle("guard.effect", async ({ id, key, look, seen }, from) => {
    if (seen) await hub.ledger.reached(seen, { ms: 3000 });
    if (from !== (hub.live.helm?.lead?.() ?? hub.peer.seed)) throw fail("right", "Only the leader confirms a recall.");
    const row = hub.tables.recall.get(id);
    const step = row?.steps.find(s => s.key === key);
    if (!step || destination(hub, step) !== machine(hub)) throw fail("away", "The confirmed step has not arrived.");
    if (look) return lookupEffect(hub, row, step);
    if (step.state !== "ordered") throw fail("clash", "The step is not pending.");
    return perform(hub, row, step);
  });
}

export function figure(scope) {
  const steps = [];
  function add(action, target, needs = []) {
    const key = digest([action, target]);
    if (!steps.some(s => s.key === key)) steps.push({ action, target, needs, key, state: "open", attempts: 0 });
    return key;
  }
  const stopped = new Map();
  for (const r of [...scope.copied, ...scope.far]) {
    const { name, zone, machine, since } = r;
    stopped.set(name, add("stop", { name, zone, machine, since }));
  }
  const voided = add("void", scope.source, [...stopped.values()]);
  const commits = new Map();
  for (const group of groups) for (const { name, since, zone, machine, writes, saved } of scope[group]) {
    const session = { name, zone, machine, since };
    add("tell", session);
    if (!stopped.has(name)) continue;
    const needs = [stopped.get(name), voided];
    for (const write of writes) {
      if (write.commits?.length) {
        const key = JSON.stringify([write.machine, write.repo, write.zone]);
        if (!commits.has(key)) commits.set(key, { repo: write.repo, zone: write.zone, machine: write.machine, expected: write.expected, commits: [] });
        const group = commits.get(key);
        for (const id of write.commits) if (!group.commits.includes(id)) group.commits.push(id);
      } else if (write.secret) add("renew", write);
      else if (!write.far) needs.push(add("undo", write, [stopped.get(name), voided]));
    }
    add("replace", { ...session, saved }, needs);
  }
  for (const target of commits.values()) add("revert", target, [voided]);
  add("learn", scope.source);
  add("report", scope.source, steps.map(s => s.key));
  return steps;
}

function blockedKeys(steps) {
  const bad = new Set(steps.filter(s => s.state === "failed" || s.state === "blocked").map(s => s.key));
  let grew = true;
  while (grew) {
    grew = false;
    for (const s of steps) {
      if (s.action === "report" || bad.has(s.key) || !["open", "blocked"].includes(s.state)) continue;
      if (s.needs.some(k => bad.has(k))) { bad.add(s.key); grew = true; }
    }
  }
  return bad;
}

export const next = steps => {
  const done = new Set(steps.filter(s => s.state === "done" || s.state === "disposed").map(s => s.key));
  const blocked = blockedKeys(steps);
  return steps.filter(s => {
    if (s.state !== "open") return false;
    if (s.action === "report") {
      return s.needs.every(k => done.has(k) || blocked.has(k));
    }
    return s.needs.every(k => done.has(k));
  });
};

export function preview(hub, args, caller, scope = trace(hub, args, caller)) {
  const steps = figure(scope);
  const old = hub.tables.recall.first("WHERE thing=? ORDER BY id DESC", scope.source.thing);
  const growth = old && steps.some(s => !old.steps.some(o => o.key === s.key));
  const human = !!growth || steps.some(s => s.action === "revert") || steps.filter(s => s.action === "stop").length > 10;
  return { ...scope, review: digest({ scope, steps }), human };
}

function enqueue(hub, row, step) {
  hub.order("guard.step", { key: row.id + ":" + step.key, data: { id: row.id, key: step.key }, by: row.by });
}

function schedule(hub, row) {
  for (const step of next(row.steps)) {
    step.state = "ordered";
    if (!hub.live.helm) enqueue(hub, row, step);
  }
  hub.tables.recall.set(row.id, { steps: row.steps });
}

// Proposals replay shared rows, not the leader's local jobs.
export function resume(hub, id) {
  if (!hub.live.helm || hub.live.helm.lead() !== machine(hub)) return;
  const rows = id ? [hub.tables.recall.get(id)] : hub.tables.recall.all("WHERE state='open'");
  hub.tx(() => {
    for (const row of rows) for (const step of row.steps)
      if (step.state === "ordered" && !hub.store.value("SELECT 1 FROM job WHERE kind='guard.step' AND key=?", row.id + ":" + step.key))
        enqueue(hub, row, step);
  });
}

export function confirm(hub, args, caller, evidence) {
  const scope = preview(hub, args, caller, evidence);
  if (!args.yes) return scope;
  if (!args.review || scope.review !== args.review) throw fail("clash", "The recall scope changed. Review it again.");
  if (scope.human && !(caller.name === caller.person && ["terminal", "device"].includes(caller.proof)))
    throw fail("right", "This scope needs a person to confirm it.");
  const { name, person, trust, end, proof, role } = caller;
  const list = hub.tables.recall;
  const older = list.first("WHERE thing=? ORDER BY id DESC", scope.source.thing);
  if (older?.scope.review === scope.review) return { id: older.id, state: older.state };
  const id = list.add({ thing: scope.source.thing, since: args.since ?? scope.source.at, by: name, at: hub.now(),
    why: mask(args.why), scope: { ...scope, caller: { name, person, trust, end, proof, role } }, steps: figure(scope) });
  schedule(hub, list.get(id));
  count(hub, "recalled", scope.source.zone);
  hub.emit("guard.recalled", { by: name, zone: scope.source.zone, data: { recall: id, state: "open" } });
  return { id, state: "open" };
}

function finish(hub, { data }, state, reason, reportPath) {
  const row = hub.tables.recall.get(data.id);
  const step = row.steps.find(s => s.key === data.key);
  if (!step || step.state !== "ordered") return;
  Object.assign(step, { state, why: reason });
  if (state === "failed") {
    const blocked = blockedKeys(row.steps);
    for (const s of row.steps) {
      if (s.action !== "report" && s.state === "open" && blocked.has(s.key)) {
        s.state = "blocked";
        s.why = "blocked by failed " + step.action;
      }
    }
  }
  const closed = row.steps.every(s => ["done", "disposed"].includes(s.state));
  hub.tables.recall.set(row.id, {
    steps: row.steps,
    ...(reportPath ? { report: reportPath } : {}),
    state: closed ? "closed" : "open",
    closed: closed ? hub.now() : null
  });
  if (closed) hub.emit("guard.recalled", { zone: row.scope.source.zone, data: { recall: row.id, state: "closed" } });
  else {
    if (step.action === "report" && row.steps.some(s => s.state === "failed" || s.state === "blocked") && hub.modules.human?.raise) {
      const zone = row.scope.source.zone, recallId = row.id, reportRef = reportPath ?? row.report ?? ("recall/" + row.id);
      hub.after(() => {
        try {
          hub.tx(() => hub.modules.human.raise(hub, {
            type: "step", source: "recall/" + recallId, zone,
            title: "Recall #" + recallId + " needs human review",
            data: { title: "Recall #" + recallId + " needs human review", about: reportRef }
          }));
        } catch {}
      });
    }
    schedule(hub, row);
  }
}

export function listRecalls(hub, { zone, since, until, outside, limit = 60 } = {}, caller) {
  const rows = [];
  for (const row of hub.tables.recall.all("ORDER BY at DESC, id DESC")) {
    if (since != null && row.at < since || until != null && row.at > until) continue;
    const steps = row.steps ?? [];
    if (!steps.length) continue;
    if (!steps.every(s => s.target?.zone == null ? may(hub, caller, "admin", "*") : may(hub, caller, "lead", s.target.zone))) continue;
    const rowZone = row.scope?.source?.zone ?? null;
    if (outside && (isolated(hub, rowZone) || steps.some(s => isolated(hub, s.target?.zone)))) continue;
    if (zone && rowZone !== zone && !steps.some(s => s.target?.zone === zone)) continue;
    rows.push({
      id: row.id, thing: row.thing, state: row.state, at: row.at,
      steps: steps.map(({ action, target, state, why, key }) => ({
        action, target, state,
        why: why ?? (state === "ordered" && key ? hub.store.value("SELECT why FROM job WHERE kind='guard.step' AND key=? ORDER BY id DESC LIMIT 1", row.id + ":" + key) ?? null : null)
      })),
      report: row.report ?? null
    });
    if (rows.length >= limit) break;
  }
  return rows;
}

export function recallWords(rows) {
  return rows.map(r => ["#" + r.id, r.thing, r.state, r.steps.length + " steps"].join("  ")).join("\n") || "No recalls.";
}

export async function review(hub, { data: { args, caller } }) {
  const until = hub.now();
  const replies = await requests(hub, args, caller, until);
  const decide = () => confirm(hub, args, caller, combine(hub, sourceOf(hub, args, caller), args, caller, replies, hub.now()));
  if (!args.yes) return decide();
  const result = await group(hub, decide);
  resume(hub, result.id);
  return result;
}

function destination(hub, step) {
  if (step.action === "report" && hub.ledger)
    return hub.ledger.writer("artifact", { zone: step.target.zone });
  return step.target.machine ?? machine(hub);
}

function perform(hub, row, step) {
  return step.action === "report" ? report(hub, row, step) : apply(hub, row, step, row.scope.caller);
}

function execute(hub, { data }, look) {
  const row = hub.tables.recall.get(data.id);
  const step = row.steps.find(s => s.key === data.key);
  if (!step || !look && !["ordered", "done"].includes(step.state)) throw fail("clash", "This step was not ordered.");
  const target = destination(hub, step);
  if (target !== machine(hub))
    return hub.peer.request(target, "guard.effect", { ...data, look, seen: hub.ledger.vector() }, 5000);
  return look || step.state === "done" ? lookupEffect(hub, row, step) : perform(hub, row, step);
}

async function complete(hub, job, result, error) {
  await group(hub, () => finish(hub, job, error ? "failed" : "done", error?.code ?? error?.message, result?.report));
  resume(hub, job.data.id);
  return result;
}

export const recallJob = {
  died: "look", tries: [60, 300, 1800],
  async run(hub, job) {
    let result;
    try { result = await execute(hub, job, false); }
    catch (error) {
      if (error.code === "away") throw Object.assign(error, { noEffect: true });
      await complete(hub, job, null, error);
      return { failed: true, why: error.code ?? error.message };
    }
    return complete(hub, job, result);
  },
  async failed(hub, job, error) {
    await complete(hub, job, null, error ?? new Error("recall step failed"));
  },
  look(hub, job) {
    const result = execute(hub, job, true);
    const step = hub.tables.recall.get(job.data.id).steps.find(s => s.key === job.data.key);
    if (step?.state !== "ordered") return result;
    return Promise.resolve(result).then(found => found.done ? complete(hub, job, found) : found);
  }
};
