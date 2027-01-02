import { hash, randomUUID } from "node:crypto";
import { digest } from "../../core/call.mjs";
import { fail, personCaller } from "../../core/rights.mjs";
import { ended } from "../dispatch/loan.mjs";
import { current } from "../task/round.mjs";
import { control } from "./archive.mjs";
import { reader } from "./projection.mjs";
import { activeBinding, binding, selectContext } from "./selection.mjs";

const stages = new Set(["prepared", "sent", "observed", "unknown"]);
const forms = new Set(["full", "summary", "reference"]);
const token = value => typeof value === "string" && /^[\w.:-]{1,128}$/.test(value);
const key = (actor, request, stage) => digest(["history.input", actor, request, stage]);
const lookup = (hub, evidence) => hub.store.get("SELECT * FROM history_entry WHERE evidence=? AND payload IS NOT NULL", evidence);
const sha = text => hash("sha256", text, "hex");

export function prepared(hub, actor, request) {
  const row = lookup(hub, key(actor, request, "prepared"));
  if (!row || hub.tables.history_batch.get(row.batch)?.epoch !== control(hub)?.epoch) return;
  const { data, binding } = JSON.parse(row.payload);
  return { ...data, actor, binding };
}

function inputFact(hub, manifest, zone) {
  const { request, actor, stage, items, binding, digest: value } = manifest;
  const links = items.map(({ id }) => ({ kind: "includes", target: id }));
  if (stage !== "prepared") {
    const base = lookup(hub, key(actor, request, "prepared"));
    if (!base) throw fail(409, "missing prepared input");
    links.push({ kind: "previous", target: base.id });
  }
  return { id: randomUUID(), actor, zone, kind: "input." + stage, ref: "session/" + actor,
    evidence: key(actor, request, stage), task: binding.task, binding,
    links,
    data: { request, items, digest: value, config: manifest.config, omitted: manifest.omitted } };
}

export function recordInput(hub, manifest) {
  if (!manifest || typeof manifest !== "object") throw fail(400, "invalid input manifest");
  const { actor, stage, request, items, digest: value, binding: supplied } = manifest;
  if (!control(hub)?.active || !token(actor) || !token(request) || !stages.has(stage) ||
      !Array.isArray(items) || items.length > 512 || typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
    throw fail(400, "invalid input manifest");
  const prior = lookup(hub, key(actor, request, stage));
  if (prior) {
    const { data: saved, binding } = JSON.parse(prior.payload);
    if (saved.digest !== value || digest(saved.items) !== digest(items) || supplied && digest(supplied) !== digest(binding) ||
        hub.tables.history_batch.get(prior.batch)?.epoch !== control(hub).epoch)
      throw fail(409, "conflicting input evidence");
    return { id: prior.id };
  }
  const s = hub.tables.session.get(actor);
  if (!s || s.ended || !s.task && !supplied?.task) throw fail(409, "no active execution");
  const caller = personCaller(hub, s.person ?? "user", s.end, s.name);
  const view = reader(hub, caller);
  const task = s.task ?? supplied.task;
  const t = view.object("task", task);
  if (!t || t.held || supplied?.task && supplied.task !== task) throw fail(409, "invalid task binding");
  const actual = activeBinding(hub, s, task, s.origin === "program" ? supplied?.stream : undefined);
  if (supplied && digest(supplied) !== digest(actual)) throw fail(409, "stale input binding");
  if (!items.every(item => item && typeof item === "object") || new Set(items.map(i => i.id)).size !== items.length)
    throw fail(400, "invalid or duplicate input items");
  const checked = items.map(({ id, form, version }) => {
    const entry = token(id) && view.visible(hub.tables.history_entry.get(id));
    if (!entry || entry.version !== version || !forms.has(form)) throw fail(404, "no visible input at that version");
    return { id, form, version };
  });
  if (stage !== "prepared") {
    const base = prepared(hub, actor, request);
    if (!base || base.digest !== value || digest(base.items) !== digest(checked) || digest(base.binding) !== digest(actual))
      throw fail(409, "input does not match the prepared manifest");
  }
  const fact = inputFact(hub, { actor, request, stage, items: checked, binding: actual, digest: value }, t.zone);
  hub.contribute(fact);
  return { id: fact.id };
}

// Only a request registered by the authenticated task home can enable reports on a member.
function onMember(hub, row, act) {
  const request = /\[orbit-input ([\w-]{43})\]$/.exec(act.text)?.[1];
  if (!request) return act;
  const remote = hub.tables.history_remote?.get(request);
  if (!remote) return act;
  if (remote.lease !== row.lease || remote.actor !== row.session || act.text.length < remote.size ||
      sha(act.text.slice(-remote.size)) !== remote.digest) throw fail(409, "shared input order changed");
  const manifest = { actor: row.session, remote: true, request, digest: sha(act.text), lease: row.lease, shift: row.n };
  return { ...act, manifest };
}

export function augment(hub, s, row, act, nonce) {
  if (act.do !== "say" || !s) return act;
  if (hub.tables.node_line?.get(1)) return onMember(hub, row, act);
  if (!control(hub)?.active || !(row.task ?? s.task)) return act;
  const caller = personCaller(hub, s.person ?? "user", s.end, s.name);
  const view = reader(hub, caller), task = row.task ?? s.task;
  const bound = binding(hub, s, row);
  const context = selectContext(hub, view, caller, { task, skip: act.ids, bound });
  const items = [];
  for (const id of act.ids ?? []) {
    const mail = hub.store.get(`SELECT * FROM history_entry WHERE ref=? AND kind IN ('message.sent','baseline.message')
      AND payload IS NOT NULL ORDER BY n DESC LIMIT 1`, "message/" + id);
    const entry = view.visible(mail);
    if (entry && act.text.includes("[#" + id + "]"))
      items.push({ id: entry.id, version: entry.version, form: act.text.includes(entry.summary) ? "full" : "summary" });
  }
  items.push(...context.items);
  if (!items.length) return act;
  const request = nonce ? digest([s.name, control(hub).epoch, nonce, act.text, context.text, items]) : randomUUID();
  const text = [act.text, context.text, "[orbit-input " + request + "]"].filter(Boolean).join("\n\n");
  const manifest = { actor: s.name, request, items, stage: "prepared", omitted: context.pending.length,
    period: control(hub).epoch, assigned: !!view.object("task", task)?.given?.[bound.slot],
    config: digest([s.role, s.harness, s.model, s.trust, s.effort, s.kit]), digest: sha(text), binding: bound };
  return { ...act, text, manifest };
}

// A queued prompt may outlive a permission, an assignment or a retention period.
export function checkDelivery(hub, manifest, preparing = false) {
  if (!manifest) return;
  const { actor, request, binding: bound } = manifest;
  const s = hub.tables.session.get(actor);
  if (!s || s.ended != null) throw fail(409, "shared input session ended");
  if (manifest.remote) {
    const remote = hub.tables.history_remote.get(request), lease = hub.tables.lease.get(manifest.lease);
    const profile = hub.tables.node_line.get(1);
    if (profile?.state !== "open" || remote?.actor !== actor || remote.lease !== manifest.lease ||
        s.shift !== manifest.shift || lease?.session !== actor || lease.state !== "held" || lease.ended != null ||
        lease.person !== profile.person || lease.trace !== profile.server || ended(hub, lease))
      throw fail(409, "shared input lease changed");
    return;
  }
  const state = control(hub);
  if (!state?.active || state.epoch !== manifest.period ||
      !preparing && prepared(hub, actor, request)?.digest !== manifest.digest)
    throw fail(409, "shared input is no longer active");
  const view = reader(hub, personCaller(hub, s.person ?? "user", s.end, actor));
  const task = view.object("task", bound.task);
  const assigned = !!task?.given?.[bound.slot];
  if (!task || task.held || task.era || task.round !== bound.round || s.task && s.task !== bound.task ||
      manifest.assigned !== assigned || assigned && !current(hub, task, bound, bound.slot) ||
      !assigned && digest(task.epoch ?? null) !== digest(bound.epoch))
    throw fail(409, "shared input assignment changed");
  for (const item of manifest.items) {
    const entry = view.visible(hub.tables.history_entry.get(item.id));
    if (!entry || entry.version !== item.version) throw fail(403, "shared input access changed");
  }
}

function enqueue(hub, { request, actor, lease, shift }, position, facts) {
  const id = digest([actor, lease, shift, request, position]);
  hub.store.run(`INSERT INTO history_outbox(id,actor,lease,shift,request,facts)
    VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`, id, actor, lease, shift, request, JSON.stringify(facts));
}

export function saveStage(hub, manifest, stage) {
  if (!manifest) return;
  if (manifest.remote) {
    if (stage !== "prepared") enqueue(hub, manifest, stage, { stage });
    return;
  }
  if (!control(hub)?.active) return;
  const s = hub.tables.session.get(manifest.actor);
  if (!s || lookup(hub, key(s.name, manifest.request, stage))) return;
  if (stage !== "prepared" && !prepared(hub, s.name, manifest.request)) return;
  const fact = inputFact(hub, { ...manifest, stage }, s.zone);
  hub.contribute(fact);
  return fact.id;
}

export function observe(hub, row, request) {
  const found = prepared(hub, row.session, request);
  if (found?.binding.shift !== row.session + "/" + row.n) return;
  return saveStage(hub, found, "observed");
}

// 不复制命令、模型正文、参数、私有路径或工具原始输出。
export function summary(f) {
  const data = {};
  let kind;
  switch (f.kind) {
    case "began": case "ended": case "compacted": kind = f.kind; break;
    case "fault": kind = "failed"; break;
    case "step": kind = "tool"; if (token(f.tool)) data.tool = f.tool; break;
    case "stepped":
      kind = f.cut === true ? "interrupted" : f.ok === true ? "result" : f.ok === false ? "failed" : "unknown";
      if (typeof f.ok === "boolean") data.ok = f.ok;
      if (typeof f.sum === "string" && /^[\da-f]{8,64}$/i.test(f.sum)) data.sum = f.sum;
      if (typeof f.cut === "boolean") data.interrupted = f.cut;
      break;
    case "used":
      kind = "usage";
      for (const field of ["input","output","read","write","cost","ms","n"])
        if (Number.isFinite(f[field]) && f[field] >= 0) data[field] = f[field];
      break;
    default: return;
  }
  if (token(f.id)) data.local = digest(f.id);
  if (Number.isFinite(f.ms) && f.ms >= 0) data.ms = f.ms;
  return { kind, data };
}

export function execution(hub, s, bound, event, evidence) {
  hub.contribute({ actor: s.name, kind: "execution." + event.kind, task: bound.task, zone: s.zone,
    ref: "session/" + s.name, binding: bound, evidence, data: { ...event.data, source: evidence },
    summary: event.kind === "failed" ? "Execution failed" : "" });
}

export function collectFacts(hub, s, row, facts) {
  const remote = row.seen?.history;
  if (!remote && !control(hub)?.active) return;
  const bound = !remote && binding(hub, s, row);
  for (const [i, fact] of facts.entries()) {
    if (fact.kind === "observed") {
      if (remote) saveStage(hub, { ...remote, request: fact.request }, "observed");
      else observe(hub, row, fact.request);
      continue;
    }
    const event = summary(fact);
    if (!event) continue;
    if (remote) {
      const { interrupted, ...data } = event.data;
      enqueue(hub, remote, [row.read, i], { kind: fact.kind, ...data, cut: interrupted });
    }
    else execution(hub, s, bound, event, digest([bound.stream, bound.shift, row.read, i]));
  }
}
