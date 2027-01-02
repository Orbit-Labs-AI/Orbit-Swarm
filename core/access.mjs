import { types } from "node:util";
import { AsyncLocalStorage } from "node:async_hooks";
import { problemOf } from "./answer.mjs";
import { checkOpAside, criticalAside, oldFieldProblem, UPGRADE_SAFE_OPS } from "./aside-guard.mjs";
import { check, scan, second } from "./guard.mjs";
import { argumentsOf, values } from "./usage.mjs";
import { access, allows, fail, heldRight, holds, isLocalOwner, levels, local, through, ticket } from "./rights.mjs";
import { dispatch, issuesSecret, routeOf } from "./call.mjs";
import { canPreview, canTransact } from "./table.mjs";
import { of as originOf } from "./origin.mjs";
import { copiedMessage } from "./picture.mjs";

const copiedReads = new Set(["health", "machines", "me"]);
const rootPlanOps = new Set(["me", "task", "task.show", "tasks", "task.list", "points", "point.list", "zones", "zone.list", "artifacts", "file.list", "plan", "plan.check", "plan.load", "point.add", "point.mark"]);

const projecting = new AsyncLocalStorage();
const outside = new Set(["member.invite", "member.allow", "secret.allow", "public.on", "program.add", "program.set"]);
const personOnly = () => problemOf("person", "only a person does this");
const MISSING_NEXT = Object.freeze({
  task: "swarm task list", message: "swarm inbox", file: "swarm file list",
  resource: "swarm resource list", zone: "swarm zone list", agent: "swarm agent list",
  check: "swarm check list", proof: "swarm proof list", run: "swarm run list",
  trouble: "swarm trouble list", notice: "swarm notice list", case: "swarm guard list",
  type: "swarm type list"
});
const missing = (kind, word) => problemOf("missing", `there is no ${kind} ${word}`, {}, MISSING_NEXT[kind] ? { next: MISSING_NEXT[kind] } : {});

export function charge(hub, caller) {
  const keys = [];
  if (caller.end || caller.page) keys.push("end/" + (caller.end ?? caller.page));
  if (caller.name !== caller.person && caller.person) keys.push("door/" + caller.name);
  if (!keys.length) return;
  const rate = hub.setting("callRate"), now = hub.clock.steady();
  const buckets = hub.live.calls ??= new Map();
  for (let n = 0; n < 8 && buckets.size; n++) {
    const key = buckets.keys().next().value;
    if (now - buckets.get(key).at < 5000) break;
    buckets.delete(key);
  }
  for (const key of keys) {
    const before = buckets.get(key);
    const left = before ? Math.min(5 * rate, before.left + Math.max(0, now - before.at) * rate / 1000) : 5 * rate;
    if (left < 1) throw fail(429, `too much at once: ${rate} calls a second; wait 1 s`);
    buckets.delete(key);
    buckets.set(key, { at: now, left: left - 1 });
  }
}

function entrance(hub, who, presentation = false, bill = true) {
  const parent = presentation && projecting.getStore();
  if ("access" in hub) {
    if (bill && parent?.window !== hub) hub.charge();
    return { window: hub, scope: hub.access };
  }
  if (presentation && who?.caller && typeof who.caller === "object") {
    if (who.caller.trust || who.caller.person) who = who.caller;
    else return { window: hub, scope: access(hub, local), presentation: { caller: who.caller, owner: false } };
  }
  if (presentation && typeof who?.owner === "boolean" && !who.name && (!who.person || who.person === "user") && !who.trust) {
    const scope = access(hub, local);
    return { window: scope.blockedZones?.size ? through(hub, local) : hub, scope, presentation: who };
  }
  if (who != null && !who.name) throw fail(403, "this entrance is closed");
  const caller = who?.person === "user" && !who.trust && !who.end ? { ...who, trust: "own" } : who ?? local;
  if (bill && (parent?.caller !== caller || parent.hub !== hub)) charge(hub, caller);
  const window = through(hub, caller);
  return { window, scope: access(window, caller) };
}

export function refusal(fn, scope, name) {
  if (!fn) return "unknown";
  const { human, caller, all, global, reach } = scope;
  if (caller.trial) return name === "me" ? null : "unknown";
  if (caller.trust === "outside" && outside.has(name)) return "unknown";
  if ((!human && (fn.final || fn.right === "own" || fn.right === "admin")) ||
      (fn.final && !["terminal", "device"].includes(caller.proof))) return "person";
  if (fn.right === "own") {
    if (caller.trust === "outside" || caller.as != null) return "ownership";
    const target = fn.parts?.some(p => p.kinds.some(k => !values.has(k) && !k.startsWith("(")));
    return !all && (fn.place === "*" || !target && typeof fn.place !== "function") ? "ownership" : null;
  }
  const min = levels.indexOf(fn.right);
  if (min >= 1 && min <= 3 && scope.rootPlan && (rootPlanOps.has(name) || rootPlanOps.has(fn.command))) return null;
  if (min < 1 || !all && global < min && (fn.place === "*" || ![...reach.values()].some(level => level >= min))) return "unknown";
  return null;
}

export const canOffer = (fn, a, name = fn.name) => !refusal(fn, a, name);

function permitted(fn, a, name, list, given) {
  const upgradeSafe = UPGRADE_SAFE_OPS.has(name) || Boolean(fn && UPGRADE_SAFE_OPS.has(fn.command));
  if (!upgradeSafe && a.callerBlock) throw oldFieldProblem(a.callerBlock);
  const error = refusal(fn, a, name);
  if (error === "unknown" && fn && !upgradeSafe) {
    if (a.criticalBlocks?.global) throw oldFieldProblem(a.criticalBlocks.global);
    if (a.blockedZones?.size) {
      if (given?.zone && a.blockedZones.has(given.zone)) throw oldFieldProblem(a.blockedZones.get(given.zone));
      if (!a.all && !a.reach.size) throw oldFieldProblem(a.blockedZones.values().next().value);
    }
  }
  if (error === "person") throw personOnly();
  if (error === "ownership") throw fail(403, "only its owner can do this");
  if (error) throw fail(404, list ? `there is no list ${name}` : `there is no ${name.replace(".", " ")} (swarm help)`);
}

const tags = { T: "task", M: "message", "#": "message", A: "file", C: "check", R: "run", P: "proof" };

function handle(window, kinds, word, caller, read = false, hub = null, scope = null) {
  if (kinds.length > 1 && typeof word === "string") {
    const [path, board, key] = /^(task|message|file|check|run|type|trouble|agent|zone|proof)\/(.+)$/.exec(word) ?? [];
    const tag = tags[/^([TM#ACRP])\d+(?:@\d+)?$/.exec(word)?.[1]];
    if (path && kinds.includes(board) && (["task", "type", "agent", "zone"].includes(board) || /^[M#ACR]?\d+(?:@\d+)?$/.test(key))) {
      kinds = [board];
      word = board === "file" && /^\d/.test(key) ? "A" + key : key;
    } else if (tag && kinds.includes(tag)) kinds = [tag];
    else if (word.includes("/") && kinds.includes("type")) kinds = ["type"];
    else if (kinds.includes("zone") && window.tables.zone?.get(word)) kinds = ["zone"];
    else if (kinds.includes("agent") && window.tables.session?.get(word.replace(/^@/, ""))) kinds = ["agent"];
  }
  for (const kind of kinds) {
    const h = window.handles.get(kind);
    if (!h) continue;
    const row = typeof h === "function" ? h(window, word, caller, read) : h.find(window, word, caller, read);
    if (row == null) continue;
    const id = h.id ? h.id(row) : row.id ?? row.name ?? row;
    const place = h.place ? h.place(row, caller) : kind === "zone" ? id : row.zone;
    return { kind, id, place, row };
  }
  if (scope?.blockedZones?.size) {
    if (kinds.includes("zone") && scope.blockedZones.has(word)) throw oldFieldProblem(scope.blockedZones.get(word));
    if (hub && hub !== window) {
      for (const kind of kinds) {
        const h = hub.handles.get(kind);
        if (!h) continue;
        const row = typeof h === "function" ? h(hub, word, caller, read) : h.find(hub, word, caller, read);
        if (row == null) continue;
        const id = h.id ? h.id(row) : row.id ?? row.name ?? row;
        const place = h.place ? h.place(row, caller) : kind === "zone" ? id : row.zone;
        if (place && scope.blockedZones.has(place)) throw oldFieldProblem(scope.blockedZones.get(place));
      }
    }
  }
  if (window.owner && kinds[0] === "zone") {
    const options = window.store.all("SELECT id FROM zone WHERE state='open' ORDER BY id LIMIT 8");
    if (options.length) throw fail(404, "there is no zone " + word + "; choose " + options.map(z => z.id).join(", "));
  }
  throw missing(kinds[0], word);
}

function resolve({ scope, window, hub }, fn, given, list) {
  const args = { ...given }, found = [];
  const upgradeSafe = UPGRADE_SAFE_OPS.has(fn.name) || UPGRADE_SAFE_OPS.has(fn.command);
  if (!upgradeSafe && args.zone && scope.blockedZones?.has(args.zone)) throw oldFieldProblem(scope.blockedZones.get(args.zone));
  for (const part of fn.parts ?? []) {
    const name = part.option ?? part.word, value = args[name];
    if (value == null) continue;
    const kinds = part.kinds.filter(kind => !values.has(kind) && !kind.startsWith("("));
    if (!kinds.length) continue;
    const first = !found.length;
    const take = word => {
      const board = fn.boards?.[name];
      const ref = typeof board === "function" ? board(window, word, args.zone, list)
        : board && !word.includes("/") ? board + "/" + word : word;
      const zone = args.zone ?? (found[0]?.place && found[0].place !== "*" ? found[0].place : undefined);
      const actor = kinds.length === 1 && kinds[0] === "type" && zone
        ? { ...scope.caller, zone } : scope.caller;
      const item = fn.filterHandle?.(window, name, ref, actor, args) || handle(window, kinds, ref, actor, list, hub, scope);
      found.push({ ...item, first, name });
      return fn.reference ? fn.reference(item) : item.id;
    };
    args[name] = Array.isArray(value) ? value.map(take) : take(value);
  }
  const explicit = typeof fn.place === "function" ? fn.place(args, scope.caller, window) : fn.place;
  const firstPlace = found[0] && found[0].place !== undefined ? found[0].place ?? "*" : undefined;
  const place = explicit ?? firstPlace ?? args.zone ?? (!list && fn.right === "admin" && !found.length ? "*" : scope.caller.zone);
  const task = !list && fn.module === "task" && ["task.hand", "task.pass", "task.fail"].includes(fn.name)
    && found[0]?.name === "id" && found[0].row;
  const ownRootPlan = item => Boolean(scope.rootPlan && item?.kind === "task" && item.row?.id === scope.rootPlan.task && item.place == null);
  const planForRoot = Boolean(!list && fn.name === "plan.load" && scope.rootPlan &&
    (args.request === scope.rootPlan.task || !args.request && scope.caller.task === scope.rootPlan.task));
  const isRootPlanOp = rootPlanOps.has(fn.name) || rootPlanOps.has(fn.command);
  const rootPlanSelf = Boolean(scope.rootPlan && isRootPlanOp && explicit == null && ownRootPlan(found[0]));
  function require(right, zone) {
    if (!upgradeSafe) {
      if (scope.callerBlock) throw oldFieldProblem(scope.callerBlock);
      if (scope.criticalBlocks?.global) throw oldFieldProblem(scope.criticalBlocks.global);
      if (zone && zone !== "*" && scope.blockedZones?.has(zone)) throw oldFieldProblem(scope.blockedZones.get(zone));
    }
    const effective = upgradeSafe ? { ...scope, criticalBlocks: undefined, callerBlock: undefined } : scope;
    if (allows(effective, right, zone)) return;
    if (right === "work" && task && zone === task.zone && scope.canFinish?.(task)) return;
    if (right === "work" && planForRoot && scope.rootPlan.canPlanZone(zone)) return;
    if (zone === "*") throw fail(403, `this requires ${right} on the whole board; ask a board administrator`);
    if (!allows(scope, "see", zone)) throw missing("zone", zone);
    const held = heldRight(scope, zone);
    throw fail(403, held === "see"
      ? `you may see ${zone} but not ${right} in it; ask an administrator`
      : `you may ${held} ${zone} but not ${right} in it; ask an administrator`);
  }
  for (const item of found) {
    const right = fn.also?.[item.name] ?? (item.first && explicit == null ? fn.right : "see");
    if (right === "own") {
      if (!allows(scope, right, item.row)) throw fail(403, "only its owner can do this");
    } else if (ownRootPlan(item) && isRootPlanOp && ["see", "work"].includes(right)) {
      continue;
    } else if (item.place !== undefined) require(right, item.place ?? "*");
  }
  if (fn.right === "own") {
    if ((!found.length || explicit != null) && !allows(scope, "own", explicit)) throw fail(403, "only its owner can do this");
  } else if (place) {
    const needed = fn.rightFor?.(args) ?? fn.right;
    if (!rootPlanSelf) for (const zone of [place].flat()) require(needed, zone);
  } else if (!list && !scope.all && !allows(scope, fn.right, "*") && !found.length) {
    throw fail(400, "say where: --zone");
  }
  return { args, place };
}

function principal({ scope, presentation }) {
  return presentation ?? { ...scope.caller, owner: scope.all, checked: {} };
}

function assertLocalOwnerRead(hub, who) {
  if (!(hub.readOnly || hub.mode === "read")) return;
  if ("access" in hub) {
    if (isLocalOwner(hub.access?.caller)) return;
  } else if (who == null) {
    return;
  } else if (typeof who.owner === "boolean" && !who.name && (!who.person || who.person === "user") && !who.trust && !who.caller) {
    if (who.owner === true) return;
  } else if (who.caller && typeof who.caller === "object") {
    if (isLocalOwner(who.caller)) return;
  } else if (isLocalOwner(who)) {
    return;
  }
  throw problemOf("state", "database is in read-only mode; only the local owner may read while restoring", {}, { mode: "read", next: "swarm doctor" });
}

export function read(hub, name, args = {}, who) {
  if (hub.live?.copied && !copiedReads.has(name)) throw fail(409, copiedMessage(hub.live.copied, who?.lang));
  assertLocalOwnerRead(hub, who);
  const fn = hub.reads.get(name);
  if (fn?.long && !hub.store.readOnly && !hub.readOnly && hub.mode !== "read" && !("access" in hub)) {
    const caller = who?.owner === true && !who.name ? local : who ?? local;
    return hub.far(name, args, caller);
  }
  const context = entrance(hub, who, true);
  if ((hub.readOnly || hub.mode === "read") && !context.presentation && !isLocalOwner(context.scope.caller)) {
    throw problemOf("state", "database is in read-only mode; only the local owner may read while restoring", {}, { mode: "read", next: "swarm doctor" });
  }
  permitted(fn, context.scope, name, true, args);
  if (fn.query) args = fn.query(args);
  const internal = context.scope.all && (!who || context.presentation || projecting.getStore()?.caller === who);
  const input = fn.command && fn.parts && !internal ? argumentsOf(fn, {
    args: Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined))
  }, hub.now()) : args;
  const { args: resolved, place } = internal ? { args: input } : resolve({ ...context, hub }, fn, input, true);
  checkOpAside(hub, fn, context.scope, { args: resolved, place: place ?? resolved?.zone, isWrite: false, name });
  const caller = principal(context);
  const result = projecting.run({ hub, window: context.window, caller }, () => hub.measure(name, () => fn.run(context.window, resolved, caller)));
  if (!internal && !("access" in hub)) hub.modules.member?.used(hub, context.scope, place);
  return result;
}

export function row(hub, ref, who) {
  if (hub.live?.copied) throw fail(409, copiedMessage(hub.live.copied, who?.lang));
  assertLocalOwnerRead(hub, who);
  const context = entrance(hub, who, true, false), caller = principal(context);
  if ((hub.readOnly || hub.mode === "read") && !context.presentation && !isLocalOwner(context.scope.caller)) {
    throw problemOf("state", "database is in read-only mode; only the local owner may read while restoring", {}, { mode: "read", next: "swarm doctor" });
  }
  if (context.scope.callerBlock) throw oldFieldProblem(context.scope.callerBlock);
  const blocks = context.scope.criticalBlocks ?? criticalAside(hub);
  if (blocks?.global) throw oldFieldProblem(blocks.global);
  const at = ref.indexOf("/"), kind = ref.slice(0, at), key = ref.slice(at + 1);
  if (kind === "zone" && context.scope.blockedZones?.has(key)) throw oldFieldProblem(context.scope.blockedZones.get(key));
  const find = hub.rows.get(kind);
  const result = projecting.run({ hub, window: context.window, caller }, () => find?.(context.window, key, caller));
  if (result?.zone && context.scope.blockedZones?.has(result.zone)) throw oldFieldProblem(context.scope.blockedZones.get(result.zone));
  if (result == null && context.scope.blockedZones?.size && context.window !== hub && find) {
    const raw = find(hub, key, { ...caller, owner: true });
    if (raw?.zone && context.scope.blockedZones.has(raw.zone)) throw oldFieldProblem(context.scope.blockedZones.get(raw.zone));
  }
  return result;
}

function mode(hub, name, scope) {
  if (hub.skipped?.has(name)) throw fail(409, name + " is skipped after repeated crashes; run swarm server rest --off");
  if (hub.mode === "rest" && !(scope.human && allows(scope, "admin", "*")))
    throw problemOf("state", name + " is prohibited in rest mode; run swarm server rest --off", { next: "swarm server rest --off" });
}

function prepare(hub, name, given, who, batch) {
  if (hub.readOnly || hub.mode === "read") throw problemOf("broken", "database is in read-only mode (broken); restore a verified backup");
  if (who?.as != null) throw fail(403, "a preview is read-only");
  if (hub.live?.restarting && name !== "lead.take") throw fail(409, "Restart to open the new machine");
  if (hub.live?.copied && !(hub.live.copied.id && name === "link.rename")) throw fail(409, copiedMessage(hub.live.copied, who?.lang));
  const fn = hub.verbs.get(name);
  const context = entrance(hub, who);
  mode(hub, name, context.scope);
  permitted(fn, context.scope, name, false, given);
  if (batch && (!canTransact(fn) || fn.issues || fn.final && !given.dry || fn.secret))
    throw fail(400, "this command cannot be part of an atomic batch");
  const { args, place } = resolve({ ...context, hub }, fn, argumentsOf(fn, given, hub.now()), false);
  if (args.history && batch) throw fail(400, "submit a history contribution as one command");
  checkOpAside(hub, fn, context.scope, { args, place: place ?? args.zone, isWrite: true, name });
  const caller = principal(context);
  Object.assign(caller, { dry: !!(given.dry ?? caller.dry), cwd: given.cwd, signal: who?.signal ?? given.signal, tell: who?.tell ?? given.tell, stdin: given.stdin, key: given.key ?? given.once });
  const writable = () => hub.checkWrite(fn, { ...args, zone: place ?? args.zone }, caller);
  writable();
  if (caller.name !== caller.person)
    Object.defineProperty(caller, "origin", { enumerable: true, get: () => originOf(hub, caller.name) });
  return { fn, args, caller, place, writable, scope: context.scope, batch, who };
}

function* inputs({ fn, args, caller, place, batch, scope, who }) {
  const zone = [place, args.zone, caller.zone].flat().find(id => typeof id === "string" && id !== "*");
  const hideGuard = Boolean(caller.dry && !allows(scope, "lead", zone ?? "*"));
  const fields = fn.parts.filter(p => p.type === "text").map(p => [args, p.word ?? p.option]);
  if (fn.screen && args[fn.screen]?.text != null) {
    const file = args[fn.screen] = { ...args[fn.screen] };
    fields.push([file, "text", fn.screen]);
  }
  if (caller.stdin != null) fields.push([caller, "stdin"]);
  for (const [target, key, label = key] of fields) {
    const value = target[key];
    if (value == null || fn.name === "guard.check" && key === "words" || fn.ownScreen?.includes(key)) continue;
    const checks = [], texts = [];
    const command = fn.name === "run" && key === "command" && Array.isArray(value);
    for (const text of command ? [JSON.stringify(value)] : [value].flat()) {
      const review = key === "why" && (fn.name === "guard.pass" || fn.name === "guard.drop");
      const where = review ? "guard.review"
        : key === "title" ? "title"
        : key === "why" ? "reason"
        : key === "tag" ? "tag"
        : key === "status" ? "status"
        : key === "id" && (fn.name === "zone.open" || fn.name === "vault.open") ? "name"
        : fn.module === "message" && (key === "text" || key === "stdin") ? "message"
        : fn.name.split(".")[0];
      const short = ["title", "tag", "reason", "status", "name"].includes(where);
      const self = fn.self !== false && fn.module !== "guard";
      let answer = yield { text, from: caller, where, zone, place: zone ?? fn.name, self };
      if (answer.action === "refuse") throw fail(422, answer.say ?? "the text is empty or exceeds its limit");
      if (hideGuard) {
        caller.unscreened = true;
        if (who && typeof who === "object") who.unscreened = true;
        answer = { ...answer, action: "pass", hits: [], score: 0, class: null, say: null, zh: null, remark: null, unclear: false, forced: undefined };
      } else if (answer.action === "hold" && (batch || !fn.holds || short)) {
        if (!batch && answer.forced === "rate" && !answer.hits.length) {
          Object.assign(answer, { action: "pass", forced: undefined, say: null, zh: null, rate: undefined });
        } else {
          const error = fail(422, answer.say ?? "the text needs review");
          if (batch) error.held = { answer, details: { zone, words: answer.text } };
          throw error;
        }
      }
      if (command && answer.text !== text) throw fail(422, "the command contains text that cannot be run as given");
      if (!hideGuard) checks.push(answer);
      texts.push(answer.text);
    }
    if (!hideGuard) caller.checked[label] = Array.isArray(value) ? checks : checks[0];
    if (!command) target[key] = Array.isArray(value) ? texts : texts[0];
  }
}

export function atomic(hub, name, given, who) {
  const work = prepare(hub, name, given, who, true), parts = inputs(work);
  let step = parts.next();
  while (!step.done) step = parts.next(check(hub, step.value));
  work.caller.intent = work.fn.bind?.(hub, work.args, work.caller);
  const answer = hub.measure(name, () => work.fn.run(hub, work.args, work.caller));
  if (typeof answer?.then === "function") throw fail(400, "a transaction can't wait");
  if (!given.dry) hub.after(() => hub.modules.member?.used(hub, work.scope, work.place));
  return answer;
}

export async function doVerb(hub, name, input = {}, who, call) {
  const { secret, ...given } = input;
  const verb = hub.verbs.get(name);
  if (secret !== undefined || verb?.secret) {
    if (who !== local || call || !verb?.secret || verb.near || verb.far || verb.later || (verb.at ?? "here") !== "here")
      throw fail(403, "only a local terminal can supply a secret");
    if (typeof secret !== "string" || !secret.length || /[\0\r\n]/.test(secret)) throw fail(400, "supply a single secret value");
  }
  if (!verb && !call) {
    const fn = [...hub.reads.values()].find(item => item.command === name);
    if (fn) {
      if (given.dry) throw fail(400, "only writes can be previewed");
      permitted(fn, access(hub, who ?? local), name, true, given);
      return read(hub, fn.name, argumentsOf(fn, given, hub.now()), who);
    }
  }
  const work = prepare(hub, name, given, who, false);
  const { fn, caller } = work, parts = inputs(work);
  const history = work.args.history;
  if (history) delete work.args.history;
  if (given.dry && !canPreview({ ...fn, kind: "verb" })) throw fail(400, "this command has no preview");
  const current = ticket(hub, caller);
  function reauthorize(before = false) {
    if (current()) return;
    const scope = access(hub, caller);
    if (scope.all) return;
    if (!holds(work.scope, scope)) throw fail(403, "access changed; ask again");
    permitted(fn, scope, name, false, given);
    if (before) resolve({ scope, window: through(hub, caller), hub }, fn, argumentsOf(fn, given, hub.now()), false);
  }
  const recheck = () => {
    caller.signal?.throwIfAborted();
    reauthorize(true);
    mode(hub, name, work.scope);
  };
  let step = parts.next();
  while (!step.done) {
    const input = step.value;
    const answer = typeof input.text === "string" && Buffer.byteLength(input.text) > 16384
      ? await scan(hub, input) : check(hub, input);
    step = parts.next(answer);
  }
  recheck();
  const args = fn.near && !call ? await fn.near(hub, work.args, caller) : work.args;
  recheck();
  const guard = (act = args) => fn.far && second(hub, caller, fn, act);
  const run = async entry => {
    // Worker evidence belongs to the executing hub. Never accept it from the request or forward it to a peer.
    const verified = fn.validate ? await fn.validate(hub, args, caller) : undefined;
    recheck();
    const checkHistory = () => {
      if (history) {
        if (!hub.modules.history) throw fail(426, "shared history is unavailable");
        const citations = hub.modules.history.validate(hub, caller, args, history);
        if (entry) Object.assign(entry, { citations, history: true });
        caller.citations = citations;
      }
    };
    const invoke = () => {
      if (secret !== undefined) Object.defineProperty(caller, "secret", { value: secret });
      checkHistory();
      return hub.measure(name, () => fn.run(hub, args, caller, verified));
    };
    caller.intent = entry ? entry.base : fn.bind?.(hub, args, caller);
    caller.inputDigest = entry?.of;
    caller.key = entry?.key ?? caller.key;
    const declaredRun = hub.modules[fn.module]?.verbs?.[name]?.run;
    if (fn.waits && (fn.async || types.isAsyncFunction(declaredRun ?? fn.run))) {
      caller.commit = (task, act) => {
        recheck();
        const commit = () => {
          checkHistory();
          return act !== undefined && guard(act) || task();
        };
        if (given.dry) return hub.commit(commit, { dry: true });
        work.writable();
        return hub.commit(commit, { key: entry?.key, device: entry?.end, caller: caller.name, call: entry?.of, entry, issues: issuesSecret(fn, args) });
      };
      return (fn.far && hub.tx(guard)) || invoke();
    }
    const commit = () => {
      recheck();
      work.writable();
      return hub.commit(() => guard() || invoke(), {
        key: entry?.key, caller: caller.name, device: entry?.end, call: entry?.of, entry,
        dry: given.dry, issues: issuesSecret(fn, args), waits: fn.waits
      });
    };
    const propose = routeOf(hub, fn, args) === "lead" && !fn.waits && !verified?.local && hub.ledger && !given.dry;
    const outcome = await hub.dispatch(() => propose ? hub.live.helm.propose(commit, entry) : commit());
    if (!given.dry && !entry?.replayed && verified?.after) verified.after();
    return outcome;
  };
  const result = given.dry && !fn.waits ? await run() : await dispatch(hub, fn, args, given, caller, call, run);
  reauthorize();
  if (!given.dry) hub.modules.member?.used(hub, work.scope, work.place);
  given.beforeDelivery?.(reauthorize);
  return result;
}
