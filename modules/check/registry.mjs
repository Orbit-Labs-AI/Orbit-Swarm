import { randomUUID } from "node:crypto";
import { fail } from "../../core/answer.mjs";
import { need } from "../../core/rights.mjs";
import { hasSecretGrant } from "../../core/secret.mjs";
import { isDeepStrictEqual } from "node:util";
import { digest, execution, leaves, pathOf, registered, sheet } from "./sheet.mjs";
import { covered } from "./honest.mjs";
import { observe } from "./steady.mjs";

export const checkOf = (hub, id) => {
  const row = hub.tables.checks.get(Number(String(id).replace(/^C/, "")));
  if (!row) fail("missing", "No such check");
  return row;
};
const fields = "zone name version command read reader source rule env times needs first covers reads code keep turn every valid awaits digest made by person".split(" ");
export const definition = row => Object.fromEntries(fields.map(k => [k, row[k] ?? null]));
const emit = (hub, row, what, data = {}, by = "hub", extra = {}) => hub.emit("check." + what, {
  ref: "check/" + row.id, zone: row.zone, by, ...extra,
  data: { check: row.id, version: row.version, state: row.state, ...data }
});

export function missingSecrets(hub, row) {
  if (!row || hub.live?.node || !hub.tables.secret) return [];
  const target = row.pending?.allowed && !row.pending.waiting ? row.pending.definition : row;
  const localPerson = hub.person ?? "user";
  if ((target.person ?? row.person ?? "user") !== localPerson) return [];
  let env;
  try { env = hub.modules.env?.environment?.(hub, target.env, row.zone); } catch { return []; }
  if (!env?.secrets?.length) return [];
  return env.secrets.filter(name => !hasSecretGrant(hub, {
    name, person: localPerson, zone: row.zone, for: "check/C" + row.id, digest: target.digest
  }));
}

export function approved(hub, p, c) {
  if (!c.check) return true;
  const row = hub.tables.checks.get(c.check);
  if (!row || row.state === "off" || p.zone !== row.zone) return false;
  if (row.state === "ahead" && (p.kind !== "real" || p.about !== "task/" + row.awaits)) return false;
  const pending = c.version !== row.version && p.kind === "trial" && !row.pending?.waiting && row.pending?.base === digest(definition(row)) && row.pending;
  const grant = pending ? pending.allowed : row.allowed, current = pending ? pending.definition : definition(row);
  return current.version === c.version && current.digest === c.digest && current.command === c.command &&
    grant?.digest === digest(current);
}

export function awaiting(hub, task) {
  return hub.tables.checks.all("WHERE zone=? AND awaits=? AND state='ahead' AND allowed IS NOT NULL", task.zone, "T" + task.number)
    .filter(row => row.allowed.digest === digest(definition(row)))
    .map(row => ({ ...registered(row), name: "check/C" + row.id, weight: 0, must: true, system: true }));
}

function paths({ covers = [], code = [] }) {
  for (const list of [covers, code]) {
    if (!Array.isArray(list)) fail("usage", "Give a list of relative paths");
    list.forEach(pathOf);
  }
}

function awaited(hub, name, zone) {
  if (!name) return name;
  const task = hub.handles.get("task").find(hub, name);
  if (task && task.zone !== zone) fail("usage", "Choose a task in this zone");
  return task ? "T" + task.number : name;
}

export function add(hub, args, caller) {
  paths(args);
  const { zone, condition, covers, code, when = "land", every, awaits } = args;
  const [c] = sheet(hub, [condition], { zone, caller }).conditions;
  if (!c.command || c.check) fail("usage", "Give a new check command");
  const now = hub.now();
  if (every != null && (!Number.isSafeInteger(every) || every <= 0)) fail("usage", "Give a positive interval");
  if (hub.tables.checks.first("WHERE zone=? AND name=?", zone, c.name)) fail("clash", "A check with this name already exists in " + zone);
  const id = hub.tables.checks.add({ ...c, zone, covers, code, turn: when, every, next: every && now + every,
    awaits: awaited(hub, awaits, zone), state: awaits ? "ahead" : "new", by: caller.name, person: caller.person, created: now, changed: now });
  emit(hub, checkOf(hub, id), "added", {}, caller.name);
  const why = hub.live.diagnose?.check?.(hub, c, zone, caller);
  return why?.lasting ? { id, impossible: true, waits: why.say, lacks: why.for, say: `C${id}: ${why.say}` } : { id };
}

function lead(hub, zone, caller) {
  need(hub, caller, "lead", zone);
}

export function change(hub, args, caller) {
  const row = checkOf(hub, args.id);
  if (row.state === "off") fail("state", "Retired check");
  if (["on", "aside"].includes(row.state)) {
    lead(hub, row.zone, caller);
    if (row.by === caller.name && caller.name !== caller.person) fail("right", "Ask another lead to edit this check");
  } else if (row.by !== caller.name) lead(hub, row.zone, caller);
  paths(args);
  const next = { ...definition(row), by: caller.name, version: row.version + 1 };
  for (const key of ["command", "code", "covers", "every", "awaits"]) if (args[key] != null) next[key] = args[key];
  if (args.when) next.turn = args.when;
  if (args.awaits) next.awaits = awaited(hub, args.awaits, row.zone);
  if (!next.command.trim() || next.every != null && next.every <= 0) fail("usage", "Invalid check definition");
  next.digest = execution(next);
  const waiting = next.awaits && next.awaits !== row.awaits ? next.awaits : null;
  const pending = { base: digest(definition(row)), definition: next, proposal: digest(next), at: hub.now(), waiting };
  hub.tables.checks.set(row.id, { pending });
  emit(hub, row, "changed", { version: next.version }, caller.name);
  return { id: row.id, version: next.version };
}

export function approval(hub, { id }) {
  return (Array.isArray(id) ? id : [id]).map(handle => {
    const row = checkOf(hub, handle), proposal = row.pending?.definition ?? definition(row);
    return { id: row.id, base: digest(definition(row)), digest: digest(proposal), version: proposal.version, by: proposal.by };
  });
}

export function allow(hub, args, caller) {
  const fresh = approval(hub, args);
  if (!isDeepStrictEqual(fresh, caller.intent)) fail("clash", "The check changed; review it again");
  return hub.tx(() => {
    for (const item of fresh) {
      const row = checkOf(hub, item.id);
      lead(hub, row.zone, caller);
      if (item.by === caller.name && caller.name !== caller.person) fail("right", "Ask an independent lead to approve");
      if (row.state === "off" || row.pending && row.pending.base !== item.base) fail("clash", "The check changed; review it again");
      const allowed = { ...item, proposer: item.by, by: caller.name, at: hub.now(), grant: randomUUID() };
      const patch = row.pending ? { pending: { ...row.pending, allowed } } : { allowed };
      hub.tables.checks.set(row.id, patch);
      emit(hub, row, "allowed", { version: item.version }, caller.name);
    }
    const next = [];
    for (const item of fresh) {
      const updated = checkOf(hub, item.id);
      for (const secretName of missingSecrets(hub, updated)) {
        next.push(`swarm secret allow ${secretName} --zone ${updated.zone} --for check/C${updated.id}`);
      }
    }
    return next.length ? { ids: fresh.map(t => t.id), next } : { ids: fresh.map(t => t.id) };
  });
}

export function drop(hub, { id, why }, caller) {
  const row = checkOf(hub, id);
  if (!why?.trim()) fail("usage", "Give a reason to retire a check");
  if (["on", "aside"].includes(row.state) && caller.name !== "hub" && caller.name !== caller.person &&
    (row.by === caller.name || row.pending?.definition?.by === caller.name)) {
    fail("right", "Ask another lead to retire this check");
  }
  hub.tables.checks.set(row.id, { state: "off", pending: null, next: null, until: null, reason: why, changed: hub.now() });
  emit(hub, { ...row, state: "off" }, "dropped", {}, caller.name);
  return { id: row.id };
}

function warn(hub, row, reason, coverage = false) {
  const zone = row.zone, lead = hub.tables.zone.get(zone)?.chief ?? row.person;
  if (!lead) return;
  const files = coverage ? " Unguarded: " + (row.covers?.join(", ") || "the whole repository") + "." : "";
  hub.modules.message.tell(hub, lead, "C" + row.id + " (" + row.name + ") " + reason + "." + files, { zone });
}

function repair(hub, row, title) {
  const prior = hub.tables.task.first("WHERE zone=? AND state NOT IN ('done','dropped') AND json_extract(spec,'$.repairCheck')=?", row.zone, row.id);
  if (prior) return;
  hub.modules.task.add(hub, { zone: row.zone, kind: "fix", title: title + " C" + row.id + " (" + row.name + ")",
    person: row.person, due: hub.now() + 7 * 86400000, spec: { repairCheck: row.id, areas: row.code ?? [] } }, "hub");
}

export function retire(hub, c) {
  const row = checkOf(hub, c.id);
  if (row.state !== "aside" || row.until == null || row.until > hub.now()) return;
  drop(hub, { id: row.id, why: "aside for 30 days" }, { name: "hub" });
  warn(hub, row, "was retired after 30 days aside", true);
}

export function report(hub, id, sample) {
  const row = checkOf(hub, id), { pending } = row;
  if (["ahead", "off"].includes(row.state)) return;
  if (pending && sample.version === pending.definition.version) {
    if (pending.waiting || !pending.allowed || pending.allowed.digest !== digest(pending.definition) || pending.base !== digest(definition(row))) return;
    const next = observe({ ...pending.definition, state: "new", allowed: pending.allowed, history: pending.history, runs: pending.runs ?? 0 }, sample);
    if (next.state !== "on") return hub.tables.checks.set(row.id, { pending: { ...pending, ...next } });
    const update = { ...pending.definition, ...next, allowed: pending.allowed, pending: null, changed: hub.now(),
      next: pending.definition.every ? hub.now() + pending.definition.every : null };
    hub.tables.checks.set(row.id, update);
    emit(hub, { ...row, ...update }, "changed");
    return;
  }
  if (sample.version != null && sample.version !== row.version) return;
  const next = observe(row, sample);
  if (!Object.keys(next).length) return;
  const prior = row.history?.findLast(s => s.result !== "unknown" && !s.flip) ?? (row.state === "on" && { result: "pass" });
  hub.tables.checks.set(row.id, next);
  if (sample.flip) emit(hub, row, "shaky", { name: row.name, runs: next.runs, rate: (next.flips ?? 0) / Math.min(20, next.runs), since: next.incidents?.[0], code: "shaky" }, "hub", { level: 1, class: "test", code: "shaky", thing: "check/" + row.id });
  else if (prior && prior.result !== sample.result && sample.result !== "unknown") {
    emit(hub, row, "turned", { name: row.name, from: prior.result, to: sample.result, commit: sample.commit });
    if (sample.result === "fail") {
      if (!hub.tables.task.first("WHERE zone=? AND era IS NULL", row.zone)) warn(hub, row, "failed on the trunk");
      else if (row.every) repair(hub, row, "Repair the scheduled check");
    }
  }
  if (sample.result === "fail" && sample.author) checkSameCheckAuthors(hub, row, sample.author, sample.at ?? hub.now());
  if (Number.isFinite(sample.took) && sample.took > 0) checkDurationRegression(hub, { ...row, ...next }, sample);
  if (next.state === "aside") {
    repair(hub, row, "Stabilize the check");
    warn(hub, row, "is advisory until it passes consistently", true);
  }
  if (next.state && next.state !== row.state) emit(hub, { ...row, ...next }, next.state === "aside" ? "aside" : "steady");
}

export function checkSameCheckAuthors(hub, row, author, now = hub.now()) {
  if (!hub || !row || !author || hub.closing || hub.store?.readOnly || hub.rest) return null;
  const tracker = hub.live.sameCheckAuthors ??= new Map();
  const list = tracker.get(row.id) ?? [];
  const cutoff = now - 86_400_000;
  const fresh = list.filter(x => x.at >= cutoff);
  fresh.push({ author, at: now });
  tracker.set(row.id, fresh);
  const authors = [...new Set(fresh.map(x => x.author))];
  if (authors.length >= 3) {
    const reported = hub.live.sameCheckReported ??= new Map();
    if (now - (reported.get(row.id) ?? -Infinity) >= 86_400_000) {
      reported.set(row.id, now);
      return emit(hub, row, "turned", { name: row.name, authors, code: "same.check" }, "hub", {
        level: 2, class: "test", code: "same.check", thing: "check/" + row.id,
        text: `Check C${row.id} (${row.name}) failed for ${authors.length} distinct authors within 24 hours.`
      });
    }
  }
  return null;
}

export function checkDurationRegression(hub, row, sample) {
  if (!hub || !row || !Number.isFinite(sample?.took) || sample.took <= 0 || hub.closing || hub.store?.readOnly || hub.rest) return null;
  const durations = hub.live.checkDurations ??= new Map();
  const list = durations.get(row.id) ?? [];
  const prior = list.slice(-20);
  list.push(sample.took);
  if (list.length > 25) list.shift();
  durations.set(row.id, list);
  if (prior.length < 3) return null;
  const sorted = [...prior].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  if (!(median > 0)) return null;
  const prev = prior.at(-1);
  if (sample.took >= 3 * median && prev >= 3 * median) {
    return emit(hub, row, "changed", { name: row.name, took: sample.took, median, code: "slower" }, "hub", {
      level: 2, class: "test", code: "slower", thing: "check/" + row.id,
      text: `Check C${row.id} (${row.name}) took 3x its recent median (${sample.took.toFixed(1)}s vs ${median.toFixed(1)}s) twice in a row.`
    });
  }
  return null;
}

export function registerTask(hub, task) {
  if (!task?.spec?.sheet || task.spec.private || task.private) return;
  const { zone, number, spec } = task, made = "task/T" + number;
  const person = task.person ?? task.by;
  const covers = spec.areas ?? [];
  for (const c of leaves(spec.sheet)) {
    if (!c.command || c.check || c.awaiting || /(?:^|:)here(?:@|$)/.test(c.env)) continue;
    const name = "T" + number + "." + c.name;
    if (hub.tables.checks.first("WHERE zone=? AND name=?", zone, name)) continue;
    const equivalent = hub.tables.checks.all("WHERE zone=? AND digest=? AND person=? AND state='on' AND turn='land' AND every IS NULL",
      zone, c.digest, person).some(row => row.allowed?.digest === digest(definition(row)) &&
        isDeepStrictEqual(row.covers ?? [], covers) && isDeepStrictEqual(row.code ?? [], c.code ?? []));
    if (equivalent) continue;
    const now = hub.now(), by = task.owner ?? task.by;
    const id = hub.tables.checks.add({ ...c, name, zone, covers, made, turn: "land", state: "new", by, person, created: now, changed: now });
    emit(hub, checkOf(hub, id), "added", {}, by);
  }
}

export function advance(hub, task, zone) {
  const released = [];
  for (const row of hub.tables.checks.all("WHERE awaits=? AND state='ahead'", task)) {
    if (zone && row.zone !== zone) continue;
    hub.tables.checks.set(row.id, { state: "new", changed: hub.now() });
    const check = checkOf(hub, row.id);
    emit(hub, check, "changed");
    released.push(check);
  }
  for (const row of hub.tables.checks.all("WHERE pending IS NOT NULL AND json_extract(pending,'$.waiting')=?", task)) {
    if (zone && row.zone !== zone) continue;
    const pending = { ...row.pending, waiting: null };
    hub.tables.checks.set(row.id, { pending });
    if (row.state !== "ahead" && pending.allowed && !released.some(c => c.id === row.id)) released.push(checkOf(hub, row.id));
  }
  return released;
}

export function watchCode(hub, zone, subject, files) {
  if (!files.length) return;
  for (const c of hub.tables.checks.all("WHERE zone=? AND code IS NOT NULL AND state IN ('on','aside')", zone)) {
    if (!c.code?.length || !files.some(path => covered(c.code, path))) continue;
    const data = { id: c.id, version: c.version, paths: c.code, zone, repo: subject.repo, commit: subject.commit };
    hub.order("check.code", { key: digest(data), data, ref: "check/" + c.id });
  }
}

export const code = {
  died: "repeat", tries: [5, 30],
  async run(hub, { data }) {
    const { repo, zone, commit, paths } = data;
    const input = paths => hub.modules.repo.input(hub, { zone, repo, commit, paths });
    const [current, empty] = await Promise.all([input(paths), input([])]);
    return current === empty;
  },
  done(hub, { data }, missing) {
    if (!missing) return;
    const row = checkOf(hub, data.id), tip = hub.modules.repo.subject(hub, data.zone, data.repo);
    if (row.version !== data.version || row.state === "off" || tip?.repo !== data.repo || tip.commit !== data.commit) return;
    drop(hub, { id: row.id, why: "No test files remain on the trunk" }, { name: "hub" });
    warn(hub, row, "was retired because its tests disappeared", true);
  }
};

export function touched(hub, zone, files, schedules = false) {
  return hub.tables.checks.all("WHERE zone=? AND state IN ('on','aside') AND turn!='ask'", zone)
    .filter(c => (!c.every || schedules) && (!c.covers?.length || files.some(file => covered(c.covers, file))))
    .map(c => c.state === "aside" ? { ...c, turn: "behind" } : c);
}

export function zoneHome(hub, zone) {
  return hub.live.helm?.writer?.(zone, hub.ledger.vector()) ?? hub.ledger.homeOf(zone)?.hub;
}

function atChecks(hub, { id }) {
  const homes = new Set((Array.isArray(id) ? id : [id]).map(handle => zoneHome(hub, checkOf(hub, handle).zone)));
  if (homes.size !== 1) fail("place", "Change checks on one machine at a time");
  return homes.values().next().value;
}

const options = " --covers:text, --code:text, --when:(land,behind,ask)";
const checkAbout = { covers: "Relative paths whose changes trigger this check", code: "Relative source paths that implement this check", when: "When to run: land, behind, or ask" };
export const verbs = {
  "check.add": { right: "work", at: "zone", about: checkAbout, args: "<condition:text...> --zone!:zone" + options + "=land --every:span --awaits:task",
    offers: { condition: "check" }, say: "Record a new check for review", eg: ["swarm check add 'unit: `node --test` (read tests)' --zone core"], run: add },
  "check.set": { right: "work", at: atChecks, about: checkAbout, args: "<id:check> --command:text" + options + " --every:span --awaits:task",
    say: "Propose a new version without disabling the current check", eg: ["swarm check set C4 --covers src/"], run: change },
  "check.allow": { right: "lead", at: atChecks, args: "<id:check...>", say: "Approve the reviewed check definitions", eg: ["swarm check allow C4"], bind: approval, run: allow },
  "check.drop": { right: "lead", at: atChecks, args: "<id:check> <why:text...>", say: "Retire a check and record why", eg: ["swarm check drop C4 superseded"], run: drop }
};
