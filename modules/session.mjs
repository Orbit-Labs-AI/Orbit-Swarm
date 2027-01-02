import { hash, randomUUID } from "node:crypto";
import { localAsk, permissionSource, raisePermission } from "./session/ask.mjs";
import { access, local, may, need } from "../core/rights.mjs";
import { sayReason } from "./dispatch/who.mjs";
import { fail, page as paginate, rowLimit } from "../core/answer.mjs";
import { sessionStore, STATES } from "./session/store.mjs";
import { visit, register, back } from "./session/visit.mjs";
import { adapter, offers, signinSource } from "../harness/index.mjs";
import { enforce } from "../harness/kit.mjs";
import fs from "node:fs";
import path from "node:path";
import { pageSize, scope, checkFilters } from "./view.mjs";
import { AGENTS } from "../core/paths.mjs";
import { clock, short } from "../core/text.mjs";
import { post } from "./message.mjs";
import { sessionPosts } from "./post/roles.mjs";
import { resume } from "../core/mail.mjs";
import { participant } from "../core/address.mjs";
import { check as guardCheck, safeMessage } from "../core/guard.mjs";
import { inherit } from "../core/origin.mjs";
import { keep, textOf } from "./context.mjs";
import { accountOf, effortOf, familyOf, keyOf, MODELS, serviceOf } from "./session/models.mjs";
import { handIn, move, taskOf } from "./task.mjs";

import { sessionStory } from "./story.mjs";
import { localZone, boundaryOf } from "./zone.mjs";
import { reserve, measure, raise, finish, pauses, stillThreshold, recentStepDurations } from "./session/care.mjs";
import { jobs, runtime, restore, stopped, deliver, isPlay, putKit, retryAfterHalt, doorFor } from "./session/runtime.mjs";
import { wake as wakeShift } from "./session/shift.mjs";
import { allow, controls, details, callerSession, spoken } from "./session/commands.mjs";

const MINUTE = 60000;

export { STATES };


const SAY = {
  unfinished: list => `Your turn ended, and ${list} is not handed in. Wait for nobody: go on with what is open and write down what you assume. When it is done: swarm task hand T… "what you did and how you know it" --file ../report.md`,
  untested: list => `Your turn ended without a verdict on ${list}: swarm task pass T… "what you ran" or swarm task fail T… "what is wrong", with --file ../verification-report.md for your own report.`,
  handover: (share, file) => `Your context is ${Math.round(share)}% full. Nothing here is summarized: commit what you have, write ${file} (state, proof, decisions with reasons, what is open, the next step, files) and end your turn. Your successor opens with it by itself.`
};

const folderOf = name => path.join(AGENTS, name);
export const sessionOf = (hub, name) => {
  const found = hub.tables.session.get(name);
  if (!found) fail("missing", "there is no session {who} (swarm agent list --all)", { who: name });
  return found;
};
const later = (hub, name, what, ms, task) => hub.later(`session ${name} ${what}`, ms, task);

/** Changes a session. A new state is an event; everything else only touches its row. */
export function change(hub, name, fields, { level, story, by = "hub", detail, progress, repeat, trial = false, code, text } = {}) {
  const before = hub.tables.session.get(name), entries = Object.entries(fields).filter(([key, value]) => value !== undefined && before[key] !== value);
  if (!entries.length && !repeat && !progress) return before;
  hub.tables.session.set(name, Object.fromEntries(entries));
  const { state } = fields;
  const ref = "session/" + name;
  if (state && (state !== before.state || repeat)) {
    const where = fields.task ?? before.task;
    const title = fields.title ?? before.title ?? (where && hub.tables.task.get(where)?.title);
    const isLostFault = state === "lost" && !trial;
    const eventLevel = level ?? (isLostFault ? 2 : 0);
    const faultFields = isLostFault ? {
      class: "crash",
      code: code ?? "ended",
      thing: ref,
      text: text ?? (fields.why ? `${name} exited unexpectedly (${fields.why}).` : `${name} exited unexpectedly.`)
    } : {};
    hub.emit("session." + state, { ref, zone: before.zone, by, level: eventLevel, story, detail, ...faultFields,
      data: { who: name, title, service: serviceOf(fields.account ?? before.account), from: before.state, context: before.context,
        task: where, progress, what: fields.why,
        ...(isLostFault ? { session: name, code: faultFields.code, thing: ref, sent: "no" } : {}) } });
    if (state === "lost" && before.state !== "lost") hub.count("agent.lost", 1, { zone: before.zone });
  } else if (progress && (before.noted?.still || before.state === "waiting")) {
    if (before.noted?.still) hub.tables.session.set(name, { noted: { ...before.noted, still: null } });
    hub.emit("session.progress", { ref, zone: before.zone, by: name, data: { who: name, progress: true } });
  } else hub.touch(ref);
  return hub.tables.session.get(name);
}

const firstWords = (hub, s) => {
  const base = `You are ${s.name}, ${s.role} in the swarm. Read ${folderOf(s.name)}/brief.md and carry it out. ` +
    (s.role === "plan" ? "Start with the order itself. Ask for any required human decision first; otherwise write and load the task book."
      : "For an unclear detail choose the sensible option and mention it in your report.");
  const decisions = s.zone && hub.modules.context?.activeDecisions?.(hub, s.zone);
  return decisions ? base + "\n\nActive decisions:\n" + decisions : base;
};

function freeName(hub, wanted) {
  const { session } = hub.tables;
  if (!session.get(wanted)) return wanted;
  for (let n = 2; ; n++) if (!session.get(`${wanted}-${n}`)) return `${wanted}-${n}`;
}

function choose(hub, options) {
  const requested = options.offer ?? options;
  const localWho = hub.tables.node_line?.get(1)?.person || "user";
  const isLocalOwner = who => !who || who === "user" || who === localWho;
  const member = !isLocalOwner(options.person);
  const pickOffer = query => {
    if (options.preferMachine && !query.machines) {
      const preferred = offers(hub, { ...query, machines: new Set([options.preferMachine]) });
      const found = preferred.find(o => !requested.account || o.account === accountOf(requested.account));
      if (found) return found;
    }
    const list = offers(hub, query);
    return list.find(o => !requested.account || o.account === accountOf(requested.account));
  };
  if (options.harness === "play" || options.offer?.harness === "play") {
    if (!isPlay(hub)) fail("state", "play is available only in the isolated example");
    const rawModel = requested.model ?? (options.apart === "play" ? "play-review" : "play");
    const playModels = hub.tables.harness?.get("play")?.models?.map(m => typeof m === "string" ? m : m?.id).filter(Boolean) ?? ["play", "play-review"];
    const model = playModels.find(id => id.toLowerCase() === String(rawModel).toLowerCase()) ?? rawModel;
    const family = options.offer?.family ?? MODELS[model]?.family ?? (model === "play-review" ? "play-review" : "play");
    if (options.offer?.machine) return { harness: "play", account: "play", model, family, machine: options.offer.machine };
    if (member) {
      const found = pickOffer({ harness: "play", person: options.person, zone: options.zone, model,
        machines: options.machine && new Set([options.machine]) });
      if (found) return { harness: "play", account: found.account ?? "play", model: found.model ?? model,
        family: found.family ?? family, machine: found.machine };
    }
    return { harness: "play", account: "play", model, family };
  }
  const model = requested.model ?? requested.account?.split("/")[1];
  const trial = options.trial && hub.live.trials?.has(options.name);
  const baseQuery = { harness: requested.harness, person: options.person, zone: options.zone, model, needs: options.needs, trial, native: options.native, machines: options.machine && new Set([options.machine]) };
  const choice = (!model && options.apart ? pickOffer({ ...baseQuery, apart: options.apart }) : null) ?? pickOffer(baseQuery);
  if (!choice) fail("missing", model ? "no available account offers this model; run swarm model list" :
    "no harness is connected; run swarm connect, or swarm key add to use the built-in agent");
  return choice;
}

export function open(hub, options, by = "hub", caller) {
  const { name, role = "build", zone, task, title, text, parent, person, before, cwd, branch, effort } = options;
  if (name && !/^[a-z0-9][a-z0-9._-]*$/i.test(name)) fail("usage", "invalid agent name");
  const base = hub.modules.post.baseRole(hub, role);
  if (!base) fail("usage", "unknown role; run swarm type list --board role");
  if (zone && !localZone(hub, zone)) throw Error("open the session at the home of its zone");
  const digest = options.key && hash("sha256", JSON.stringify(options, Object.keys(options).sort()));
  if (options.key) {
    const prior = hub.store.get("SELECT * FROM session_call WHERE caller=? AND key=?", by, options.key);
    if (prior) {
      if (prior.digest !== digest) fail("again", "different order for this key");
      return sessionOf(hub, prior.name);
    }
  }
  // A coordinator reports to the parent zone; that post is not a helper reservation.
  const coordinator = by === "hub" && base === "coord";
  const priorRow = before && hub.tables.session.get(before);
  const work = task && taskOf(hub, task), leader = parent && !coordinator && !options.transfer && !options.crossHome && sessionOf(hub, parent);
  if (work?.era) fail("state", "the task belongs to a closed chapter");
  const boundary = boundaryOf(hub, zone) ?? (by === "hub" && hub.live.memberClient ? options.boundary ?? null : null);
  const trust = options.trust ?? leader?.trust ?? hub.setting("trust");
  const levels = ["look", "work", "all"];
  if (!levels.includes(trust)) fail("usage", "unknown trust level");
  const depth = options.transfer || options.crossHome ? (priorRow?.depth ?? 0) : leader ? leader.depth + 1 : 0;
  if (leader) {
    const limit = hub.setting("helperDepth"), places = hub.setting("helpers");
    if (depth > limit) fail("much", "the helper depth limit of {limit} has been reached", { limit });
    if (leader.ended || leader.after || leader.held || leader.boundary !== boundary ||
        leader.zone && zone !== leader.zone && !zone?.startsWith(leader.zone + ".")) fail("right", "choose a helper in your own zone");
    if (helpers(hub, parent) >= places)
      fail("much", places === 1 ? "your 1 helper place is taken" : "your {places} helper places are taken", { places });
    if (levels.indexOf(trust) > levels.indexOf(leader.trust ?? "work"))
      fail("right", "a helper of {parent} can have trust {trust} at most", { parent, trust: leader.trust ?? "work" });
    if (hub.modules.post.chiefRoleOf(hub, role) && !hub.modules.post.chiefRoleOf(hub, leader.role)) fail("right", "a helper cannot take a higher post");
  }
  const chiefRole = hub.modules.post.chiefRoleOf(hub, role);
  if (caller) {
    const actor = callerSession(hub, caller);
    if (chiefRole && !(actor && before === actor.name && actor.role === role && actor.zone === zone))
      need(hub, caller, zone ? "lead" : "admin", zone ?? "*");
    if (trust === "all" && actor?.trust !== "all") need(hub, caller, "admin", "*");
  }
  if (!options.trial && !options.transfer && !priorRow && chiefRole) {
    if (chiefRole === "lead" && (zone || boundary))
      fail("usage", "role lead is swarm-wide; omit --zone or use --role coord for a zone");
    if (chiefRole === "coord" && !zone)
      fail("usage", "role coord needs a zone; pass --zone");
    const postZone = chiefRole === "lead" ? "" : zone;
    const held = hub.tables.post?.first("WHERE zone=? AND chiefRole IN ('lead','coord') AND state='held'", postZone);
    if (held) fail("state", chiefRole === "lead"
      ? "this swarm already has an active lead ({session}); use --after {session} to hand over"
      : "zone {zone} already has an active coordinator ({session}); use --after {session} to hand over",
      { zone, session: held.session });
  }
  if (zone) hub.modules.post.checkZoneCapacity(hub, zone, { exclude: options.transfer ? before : null, caller });
  const localHost = hub.ledger?.id ?? "here";
  const localWho = hub.tables.node_line?.get(1)?.person || "user";
  const ownerPerson = leader?.person ?? person ?? work?.person ?? localWho;
  if (options.machine && (by !== "hub" || !person || hub.tables.device.get(options.machine)?.person !== person))
    fail("right", "A member agent must run on its own enrolled machine.");
  const callerEnd = !options.machine && caller?.end && hub.tables.device.get(caller.end);
  const preferMachine = callerEnd?.person === ownerPerson && callerEnd.kind === "node" && callerEnd.state === "open" ? callerEnd.id : undefined;
  const rawKit = !options.trial && !options.transfer && hub.modules.context?.of
    ? hub.modules.context.of(hub, { name: name ?? "", role, zone, task: work?.id, person: ownerPerson, boundary }, { viewer: caller }) : {};
  const required = [];
  if (!options.trial && !options.transfer) {
    if (trust === "look") required.push("look");
    if (rawKit.tools?.deny?.length || rawKit.tools?.must) required.push("tools.deny");
    if (boundary) required.push("alone");
  }
  const author = base === "verify" && work && !options.model && !options.offer?.model
    ? (work.owner && hub.tables.session.get(work.owner))
      ?? work.spec?.participants?.map(p => hub.tables.session.get(p)).findLast(Boolean)
    : null;
  const apart = options.apart ?? (author ? (author.family ?? familyOf(author.model)) : undefined);
  const offer = choose(hub, { ...options, apart, person: ownerPerson, preferMachine, needs: !options.harness && caller ? required : undefined });
  const machine = options.machine ?? (offer.machine && offer.machine !== localHost ? offer.machine : undefined);
  if (!options.trial && !options.transfer && !machine && caller) {
    const chosenAdapter = adapter(hub, offer.harness);
    const installed = hub.tables.harness.get(chosenAdapter.id);
    try {
      enforce(chosenAdapter, rawKit, trust, { walled: true, isolated: !!boundary, home: !boundary && installed?.home !== 0 });
    } catch (error) {
      if (error.code === "LIMIT_UNENFORCEABLE") fail("state", error.message);
      throw error;
    }
  }
  if (machine) {
    if (hub.tables.device.get(machine)?.person !== ownerPerson)
      fail("right", "A member agent must run on its own enrolled machine.");
  } else if (ownerPerson !== "user" && ownerPerson !== localWho) {
    fail("right", "A member agent must run on its own enrolled machine.");
  }
  if (name) {
    const verdict = guardCheck(hub, { text: name, from: caller ?? { name: by ?? "user", trust: "own" }, where: "name", zone: zone ?? null, place: name });
    if (verdict.forced === "full") fail("content", verdict.say);
    if (verdict.action !== "pass" && (verdict.hits.length || verdict.action !== "hold" || verdict.forced === "timeout"))
      fail("content", "the guard refused this agent name; choose another name");
  }
  const called = freeName(hub, name ?? [(zone ?? "swarm").replaceAll(".", "-"), work ? "t" + work.number : role, offer.harness].join("-"));
  const at = hub.now();
  return hub.tx(() => {
    const ceiling = options.ceiling ?? (leader ? measure(hub, leader.name).left : hub.setting("ceiling"));
    if (leader && !options.ceiling && (ceiling.turns < 1 || ceiling.cost <= 0 || ceiling.hours <= 0))
      fail("much", "helper exceeds the remaining ceiling");
    const budget = leader && !options.ceiling ? { cost: ceiling.cost / 2, hours: ceiling.hours / 2, turns: Math.max(1, Math.floor(ceiling.turns / 2)) } : ceiling;
    if (!options.transfer) reserve(hub, called, budget, leader?.name);
    if (options.key) hub.store.run("INSERT INTO session_call(caller,key,digest,name) VALUES(?,?,?,?)", by, options.key, digest, called);
    const sameBoundary = priorRow && (priorRow.boundary ?? boundaryOf(hub, priorRow.zone) ?? null) === (boundary ?? null);
    const root = options.root ?? (sameBoundary ? (priorRow.root ?? priorRow.name) : called);
    hub.tables.session.add({ name: called, role, zone, task: work?.id, title: title ?? work?.title ?? role,
      account: offer.account, model: offer.model, family: offer.family, harness: offer.harness, trust, origin: "hub", person: ownerPerson,
      root, boundary, depth, parent, before, cwd, branch,
      effort: effort ?? offer.effort ?? (keyOf(offer.model) ? effortOf(offer.model, { class: work?.class, role }) : null),
      ceiling: budget, state: "starting", since: at, moved: at, dir: folderOf(called), turns: 0, told: text,
      machine: machine ?? localHost, end: machine, hub: hub.ledger?.id ?? hub.localLedger?.id ?? "here", noted: {} });
    const s = sessionOf(hub, called);
    if (caller && !options.lease && !options.trial) {
      const why = hub.modules.resource.agentBudget(hub, s, options);
      if (why) fail("much", "{why}", { why });
    }
    const byHand = Boolean(caller && access(hub, caller).human);
    let lease = options.lease, epoch = options.epoch;
    if (caller && !machine && !lease && !options.trial && !options.transfer && !(s.harness === "play" && hub.live.play)) {
      const measured = hub.tables.resource.get(localHost);
      if (measured) {
        if (s.account && hub.modules.resource.isOwner(hub, s.person ?? "user", false))
          hub.modules.resource.provide(hub, { harness: s.harness, account: s.account, model: s.model });
        const activeTask = Boolean(work && (options.slot || work.state === "ready" || work.state === "doing" && parent && work.owner === parent));
        const grant = hub.modules.resource.reserve(hub, {
          ...hub.modules.resource.agentTerms(s, { slot: options.slot }),
          session: called, task: activeTask ? work.id : undefined, zone, account: s.account, byHand, queue: false
        });
        if (grant.held) { lease = grant.id; epoch = grant.epoch; }
        else if (!["full", "the account is not available", "waiting for budget",
          ...(!byHand ? ["a person is using the machine"] : [])].includes(grant.no)) {
          fail(grant.no === "budget exhausted" ? "much" : "state", "{why}", {
            why: sayReason(grant.no, caller.lang) || grant.no
          });
        }
      }
    }
    if (leader) inherit(hub, leader, s);
    if (priorRow) inherit(hub, priorRow, s);
    if (base === "coord" && zone) hub.tables.zone.set(zone, { chief: called, acting: null });
    if (options.transfer) return s;
    if (!machine) runtime(hub).open(s, { key: options.key ?? randomUUID(),
      text: options.trial ? null : [firstWords(hub, s), options.shared].filter(Boolean).join("\n\n"),
      trial: options.trial, native: options.native, spend: options.spend, kit: options.kit, kitApprovals: options.kitApprovals, lease,
      slot: options.slot, epoch, talk: options.talk, proof: options.proof, ...(byHand && { byHand: true }) });
    hub.emit("session.opened", { ref: "session/" + called, zone, by, data: {
      who: called, role, model: offer.model, task: work?.id, harness: offer.harness, origin: "hub", title: s.title } });
    if (!options.trial) {
      hub.count("agent.started", 1, { zone });
      if (offer.harness && offer.harness !== "play") {
        const key = ["claude", "codex", "pi", "acp"].includes(offer.harness) ? offer.harness : "other";
        hub.count("harness." + key, 1, { zone });
      }
    }
    return sessionOf(hub, called);
  });
}

function endShift(hub, s, why) {
  const shifts = runtime(hub), row = shifts.get({ session: s.name, n: s.shift });
  if (!row || row.ended != null) return false;
  if (!(row.state === "closing" && row.why === "handover")) row.why = why;
  row.state = "closing";
  shifts.order("close", row);
  shifts.save(row);
  return true;
}

function sleep(hub, name) {
  return hub.tx(() => {
    const s = hub.tables.session.get(name);
    if (!s || s.origin !== "hub" || s.ended || s.held || s.state !== "idle" || s.ask) return false;
    const row = runtime(hub).get({ session: name, n: s.shift });
    if (row?.state !== "running" || row.seen?.step != null || row.outbox?.length) return false;
    return endShift(hub, s, "sleep");
  });
}

export function hold(hub, name, why = "held") {
  const s = sessionOf(hub, name);
  if (s.origin !== "hub" || s.ended) fail("state", "not a managed session");
  if (s.state === "visited") fail("state", "finish the visit first");
  if (s.state === "held" && s.held) return;
  const clearNoted = s.noted?.pendingWake || s.noted?.haltedByHalt
    ? { noted: { ...s.noted, pendingWake: null, haltedByHalt: false } } : {};
  change(hub, name, { held: 1, state: "held", why, ...clearNoted });
  for (const child of hub.tables.session.all("WHERE parent=? AND ended IS NULL", name)) hold(hub, child.name, why);
  if (s.end) hub.modules.resource.controlAgent(hub, hub.tables.session.get(name), "hold", { why });
  else endShift(hub, s, why);
}

export function quiesce(hub, name) {
  const s = hub.tables.session.get(name);
  if (s?.origin === "hub" && !s.ended) endShift(hub, s, "cross-home handover");
}

function syncZoneKits(hub, zone, paths, ref) {
  const isKit = p => typeof p === "string" && /(^|:)\/kit\//i.test(p);
  if (!paths.some(isKit)) {
    const id = ref?.startsWith("artifact/") ? Number(ref.slice(9)) : NaN;
    const fold = Number.isInteger(id) ? hub.tables.artifact.get(id)?.fold : null;
    if (!fold?.startsWith("/kit/")) return;
  }
  const here = hub.ledger?.id ?? "here";
  for (const s of hub.tables.session.all("WHERE origin='hub' AND machine=? AND ended IS NULL AND after IS NULL AND kit IS NOT NULL", here)) {
    if (zone == null || s.zone === zone || s.zone?.startsWith(zone + ".")) syncKit(hub, s.name);
  }
}

function syncKit(hub, name) {
  const s = hub.tables.session.get(name);
  if (!s || s.ended || s.origin !== "hub" || s.machine !== (hub.ledger?.id ?? "here") || !s.kit) return;
  const before = s.kit;
  const kit = hub.modules.context.refresh(hub, s);
  if (kit.digest === before) return;
  hub.tables.session.set(name, { waits: kit.waits.map(part => part.name) });
  if (s.dir && fs.existsSync(s.dir)) {
    try {
      const brief = hub.modules.context.brief(hub, s, s.told);
      fs.writeFileSync(path.join(s.dir, "brief.md"), brief,
        { flag: fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, mode: 0o600 });
    } catch {}
  }
  const cur = hub.tables.session.get(name);
  if (cur && !cur.ended && cur.state !== "held") {
    const row = runtime(hub).get({ session: name, n: cur.shift });
    if (row && !row.ended) hub.tables.session.set(name, { noted: { ...cur.noted, reconfigure: true } });
  }
}

function ensureDoor(hub, name) {
  const s = hub.tables.session.get(name);
  if (!s || s.ended || s.machine !== (hub.ledger?.id ?? "here") || hub.live.agentDoors?.has(name)) return;
  const live = s.origin === "own"
    ? hub.store.value("SELECT 1 FROM external WHERE session=?", name)
    : hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", name);
  if (live) hub.after(() => doorFor(hub, name).catch(e => { if (e.status !== 403 && !hub.closing) hub.log("reopen door", e); }));
}

function restoreCeilingTasks(hub, name) {
  hub.modules.human?.settle?.(hub, "ceiling/" + name, "ceiling raised");
  for (const t of hub.tables.task.all("WHERE (owner = ? OR verifier = ?) AND state = 'held' AND lacks = 'ceiling' AND era IS NULL", name, name)) {
    if (!localZone(hub, t.zone)) continue;
    if (hub.modules.human?.halted?.(hub, "task/" + t.id)?.length) continue;
    const back = t.back === "verify" ? "verify" : "doing";
    const slot = back === "verify" ? "verify" : t.kind === "request" ? "plan" : "work";
    const given = t.epoch ? { ...(t.given ?? {}), [slot]: t.epoch } : undefined;
    move(hub, t.id, back, "hub", { back: null, waits: null, lacks: null, ...(given && { given }) });
  }
}

function pausePreamble(hub, s) {
  if (s.held == null) return "";
  const since = s.held;
  const parts = [];
  const unread = hub.store.value(
    "SELECT count(*) FROM unread u JOIN message m ON m.id=u.message WHERE u.reader=? AND m.at>=?",
    s.name, since
  ) ?? 0;
  if (unread > 0) parts.push(unread === 1 ? "1 unread message" : unread + " unread messages");
  const taskEvents = hub.store.all(
    `SELECT kind, ref, data FROM event
     WHERE at >= ? AND era IS NULL AND kind IN ('task.changed','task.done','task.dropped','task.ready','task.verify','task.held')
       AND (ref = ? OR (? IS NOT NULL AND zone = ?))
     ORDER BY at DESC LIMIT 5`,
    since, s.task ? "task/" + s.task : "", s.zone ?? null, s.zone ?? null
  );
  if (taskEvents.length) {
    const labels = [...new Set(taskEvents.map(e => {
      const id = e.ref?.startsWith("task/") ? e.ref.slice(5) : null;
      const t = id ? hub.tables.task.get(id) : null;
      const tag = t?.number ? "T" + t.number : (id ?? e.ref);
      return tag + " " + e.kind.slice(5);
    }))];
    parts.push("task updates (" + labels.slice(0, 3).join(", ") + ")");
  }
  const haltsLifted = hub.store.value(
    "SELECT count(*) FROM event WHERE at >= ? AND era IS NULL AND kind = 'halt.off' AND (zone IS NULL OR zone = ?)",
    since, s.zone ?? null
  ) ?? 0;
  if (haltsLifted > 0) parts.push(haltsLifted === 1 ? "1 halt lifted" : haltsLifted + " halts lifted");
  return parts.length ? "While you were paused: " + parts.join("; ") + ".\n\n" : "";
}

export function go(hub, name, text, more, caller) {
  let revoked = false;
  const result = hub.tx(() => {
    const s = sessionOf(hub, name);
    if (s.origin !== "hub" || s.ended || s.state === "visited" || s.after) fail("state", "not a managed session");
    const wasCeiling = s.why === "ceiling";
    if (wasCeiling && !(more > 1)) fail("state", "raise the ceiling with --more");
    const resumeText = pausePreamble(hub, s) + (text ?? "Continue from where you stopped.");
    if (s.end) {
      hub.modules.resource.controlAgent(hub, s, "go", { text: resumeText, more });
      change(hub, name, { state: "starting", held: null, why: null, moved: hub.now() });
      if (wasCeiling || more != null) restoreCeilingTasks(hub, name);
      return { session: name, n: s.shift };
    }
    const shifts = runtime(hub), old = shifts.get({ session: name, n: s.shift });
    if (old && !old.ended && old.request?.kitApprovals && !hub.modules.context.approved(hub, s.person, old.request.kitApprovals)) {
      endShift(hub, s, "kit changed");
      revoked = true;
      return;
    }
    if (s.state === "idle" && old?.state === "running" && !old.ended) {
      if (s.noted?.reconfigure) {
        hub.tables.session.set(name, { noted: { ...s.noted, reconfigure: false, pendingGo: { text: resumeText, more } } });
        endShift(hub, s, "kit changed");
        return { session: name, n: s.shift + 1 };
      }
      ensureDoor(hub, name);
      if (!shifts.say(name, resumeText)) fail("state", "the account cannot take another turn yet");
      return { session: name, n: s.shift };
    }
    if (old && old.ended == null && old.state === "closing" && (old.why === "kit changed" || old.why === "configuration changed")) {
      hub.tables.session.set(name, { noted: { ...s.noted, reconfigure: false, pendingGo: { text: resumeText, more } } });
      return { session: name, n: s.shift + 1 };
    }
    if (old && old.ended == null) fail("state", "the previous shift has not finished");
    if (more != null) {
      const raised = raise(hub, name, more);
      if (raised.share >= 1) fail("state", "the raised ceiling is still spent; use --more");
      s.ceiling = raised.ceiling;
    }
    const clearWake = s.noted?.pendingWake ? { noted: { ...s.noted, pendingWake: null } } : {};
    const current = change(hub, name, { state: "starting", held: null, why: null, moved: hub.now(), ceiling: s.ceiling, ...clearWake });
    if (wasCeiling || more != null) restoreCeilingTasks(hub, name);
    const byHand = Boolean((caller && access(hub, caller).human) || old?.request?.byHand);
    return shifts.open(current, { ...continuation(hub, current, old), key: randomUUID(), text: resumeText, ...(byHand && { byHand: true }) });
  });
  if (revoked) fail("right", "Review the kit on this device before starting the agent.");
  return result;
}

// A new shift needs a fresh reservation. Only carry its cost estimate across the same assignment.
function continuation(hub, s, old) {
  const held = old?.lease && hub.tables.lease.get(old.lease);
  if (held?.request.remote && held.state === "held" && !held.ended && held.session === s.name && held.person === s.person)
    return { lease: held.id, epoch: held.epoch, slot: held.what, kitApprovals: old.request.kitApprovals };
  if (!old?.lease || !old.slot || !s.task || old.task !== s.task || old.model !== s.model ||
      old.harness !== s.harness || old.account !== s.account || old.effort !== s.effort) return;
  const prior = held, task = hub.tables.task.get(s.task);
  const slot = old.slot === "repair" ? "work" : old.slot;
  const epoch = task?.given?.[slot];
  if (!epoch || prior?.session !== s.name || prior.task !== s.task || prior.person !== s.person || !prior.ended ||
      epoch[0] !== prior.epoch?.[0] || epoch[1] !== prior.epoch?.[1]) return;
  return { slot, epoch, expected: prior.request.expected, account: prior.request.account };
}

function resumePendingWake(hub, name) {
  hub.tx(() => {
    const s = hub.tables.session.get(name);
    if (!s || s.origin !== "hub" || s.ended || s.held || s.after || s.end || s.state !== "waiting" || !s.noted?.pendingWake) return;
    const shifts = runtime(hub), old = shifts.get({ session: name, n: s.shift });
    if (old && old.ended == null) return;
    const cont = continuation(hub, s, old);
    const priorLease = old?.lease && hub.tables.lease.get(old.lease);
    if (priorLease?.request.remote && !cont?.lease) return;
    if (cont?.lease && !wakeShift(hub, name, cont.lease)) return;
    const { text, ids } = s.noted.pendingWake;
    const { pendingWake: _pw, ...noted } = s.noted;
    const current = change(hub, name, { state: "starting", held: null, why: null, moved: hub.now(), noted });
    shifts.open(current, { ...cont, key: randomUUID(), text: text ?? "Continue from where you stopped.", ...(ids?.length && { ids }) });
  });
}

function configure(hub, { name, harness, model, effort, trust }, caller) {
  return hub.tx(() => {
    const s = sessionOf(hub, name);
    if (s.origin !== "hub" || s.ended || s.state === "visited") fail("state", "not a managed session");
    const levels = ["look", "work", "all"];
    if (trust && (!levels.includes(trust) || (levels.indexOf(trust) > levels.indexOf(s.trust) && (!caller || !may(hub, caller, "admin", "*")))))
      fail("right", "cannot raise trust");
    if (harness && harness !== s.harness) {
      const next = succeed(hub, name, { harness, model, trust, effort, caller, by: caller?.name });
      return { name: next.name, model: next.model, family: next.family };
    }
    if (s.harness === "play" && model && !["play", "play-review"].includes(model)) fail("usage", "unknown play model");
    const offer = choose(hub, { harness: s.harness, model: model ?? s.model, zone: s.zone, person: s.person });
    if (effort && offer.levels?.length && !offer.levels.includes(effort)) fail("usage", "unsupported effort for this model");
    change(hub, name, { model: offer.model, family: offer.family, account: offer.account,
      effort: effort ?? offer.effort ?? s.effort, trust: trust ?? s.trust });
    if (s.state !== "held") {
      const row = runtime(hub).get({ session: name, n: s.shift });
      if (row && !row.ended && row.state === "opening" && !row.started) {
        runtime(hub).save({ ...row, model: offer.model });
      } else if (s.state === "working" || s.state === "blocked") {
        hub.tables.session.set(name, { noted: { ...s.noted, reconfigure: true } });
      } else endShift(hub, s, "configuration changed");
    }
    return { name, model: offer.model, family: offer.family };
  });
}

function recover(hub, name, kind) {
  const s = sessionOf(hub, name);
  if (s.ended || s.held || s.after || s.origin && s.origin !== "hub") return;
  if (retryAfterHalt(hub, s)) return;
  if (s.noted?.retryAfterHalt) hub.tables.session.set(name, { noted: { ...s.noted, retryAfterHalt: false } });
  if (s.state === "waiting") return hub.hand(s, "Continue from the last completed step.", { retry: true });
  if (s.state === "lost" || (kind === "session.failed" && s.state === "starting")) {
    if (hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", name)) {
      if (!s.noted?.pendingRecover) {
        hub.tables.session.set(name, { noted: { ...s.noted, pendingRecover: true } });
      }
      return true;
    }
    if (s.before && !s.opened) {
      const prior = hub.tables.session.get(s.before);
      if (prior && !prior.after && !prior.held && prior.noted?.target === s.name) {
        if (!hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", prior.name))
          return handoff(hub, prior.name, { retry: true });
        return;
      }
      return close(hub, s.name, "handover cancelled");
    }
    return hub.tx(() => go(hub, name, s.told));
  }
}

export function interrupt(hub, name) {
  const s = hub.tables.session.get(name);
  if (!s || s.ended || s.held || s.after || s.origin && s.origin !== "hub") return false;
  if (s.end) {
    try { hub.modules.resource.controlAgent(hub, s, "interrupt", {}); return true; } catch { return false; }
  }
  const shifts = runtime(hub), row = shifts.get({ session: name, n: s.shift });
  if (row && row.ended == null && row.state === "running") {
    if (shifts.append(row, { do: "stop" })) {
      shifts.order("flush", row);
      shifts.save(row);
      return true;
    }
  }
  return endShift(hub, s, "interrupted after silence");
}

export function reopenConversation(hub, name) {
  const s = hub.tables.session.get(name);
  if (!s || s.ended || s.held || s.after || s.origin && s.origin !== "hub") return false;
  const prompt = "Your previous turn was interrupted because it made no step. Continue from the last completed step.";
  if (s.origin === "hub") {
    const hasOpen = Boolean(hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", name));
    if (hasOpen) {
      hub.tables.session.set(name, { noted: { ...s.noted, pendingGo: { text: prompt } } });
      return endShift(hub, s, "reopen after silence");
    }
    return hub.tx(() => go(hub, name, prompt));
  }
  return hub.hand(s, prompt, { retry: true });
}

function renew(hub, id) {
  const work = hub.tables.task.get(id), owner = work?.owner, epoch = work?.given?.work;
  if (!owner || work.state !== "doing" || !Array.isArray(epoch) || epoch.length !== 2 || !epoch.every(Number.isSafeInteger)) return;
  const s = hub.tables.session.get(owner);
  if (!s || s.ended || s.machine !== (hub.ledger?.id ?? "here")) return;
  const shifts = runtime(hub), row = shifts.get({ session: owner, n: s.shift });
  if (!row || row.task !== id || row.slot !== "work" || row.ended || !row.lease || row.report?.flight) return;
  const lease = hub.tables.lease.get(row.lease);
  if (lease?.state !== "held" || lease.session !== owner || lease.task !== id ||
      lease.epoch?.[0] !== epoch[0] || lease.epoch?.[1] !== epoch[1]) return;
  if (row.epoch && (row.epoch[0] > epoch[0] || row.epoch[0] === epoch[0] && row.epoch[1] >= epoch[1])) return;
  shifts.save({ ...row, epoch });
}

export function look(hub, name) {
  const s = sessionOf(hub, name);
  return runtime(hub).drain({ session: name, n: s.shift });
}

function resting(hub, name) {
  return Boolean(hub.live.shifts?.resting?.has(name));
}

function care(hub, name) {
  const s = hub.tables.session.get(name), noted = s.noted ?? {}, handover = path.join(folderOf(name), "handover.md");
  const note = more => hub.tables.session.set(name, { noted: { ...hub.tables.session.get(name).noted, ...more } });
  const isLeader = hub.modules.post.chiefRoleOf(hub, s.role), limit = s.most ?? hub.setting("handoverAt");
  for (const what of ["silent", "still"]) if (what !== "still" || s.state !== "working") later(hub, name, what);

  if (s.context >= limit && !noted.asked && !s.after) {
    note({ asked: hub.now() });
    hub.after(() => hub.hand(s, SAY.handover(s.context, handover)));
  }
  if (s.state === "working") {
    if (noted.silent) note({ silent: 0 });
    const baseStill = hub.setting("stillAfter") * MINUTE;
    const still = stillThreshold(recentStepDurations(hub, name, baseStill), baseStill);
    return later(hub, name, "still", still, () => {
      const current = hub.tables.session.get(name);
      if (current?.state !== "working") return;
      const runningOwnTest = (hub.tables.run?.count("session = ? AND state IN ('waiting','preparing','running') AND era IS NULL", name) ?? 0) > 0;
      const waitingAnswer = Boolean(current.ask) || Boolean(hub.store.value(
        "SELECT 1 FROM message WHERE sender = ? AND kind = 'question' AND state = 'open' LIMIT 1", name
      ));
      const waitingBoard = (hub.live.waitingSessions?.get(name) ?? 0) > 0 || /\bswarm\s+wait\b/.test(current.step ?? "");
      const lastActivity = Math.max(current.stepAt ?? 0, current.moved ?? 0) || hub.now();
      if (runningOwnTest || waitingAnswer || waitingBoard || !pauses({ last: lastActivity, now: hub.now(), still, woke: hub.live.lastWake })) {
        return care(hub, name);
      }
      note({ still: hub.now() });
      const mins = Math.max(1, Math.round(still / MINUTE));
      hub.emit("session.still", {
        ref: "session/" + name, zone: current.zone, by: "hub", level: 2,
        class: "hang", code: "still", thing: "session/" + name,
        text: `${name} has made no step for ${mins} min.`,
        data: { who: name, session: name, task: current.task, code: "still", thing: "session/" + name, stillMs: still }
      });
    });
  }
  if (s.state !== "idle") return;
  if (noted.reconfigure) {
    note({ reconfigure: false });
    endShift(hub, s, "configuration changed");
    return;
  }
  if (noted.asked && !s.after && (fs.statSync(handover, { throwIfNoEntry: false })?.mtimeMs ?? 0) > noted.asked) return succeed(hub, name);
  if (s.parent && s.facts?.said && !noted.reported) reportBack(hub, s);
  const bytes = hub.store.value("SELECT read FROM shift WHERE session=? AND n=?", name, s.shift);
  if (bytes > 64 * 1024 * 1024) sleep(hub, name);
  else later(hub, name, "sleep", hub.setting("sleepAfter") * MINUTE, () => {
    const current = sessionOf(hub, name);
    if (current.moved === s.moved) sleep(hub, name);
  });
  if (isLeader || s.after) return;
  const unfinished = hub.tables.task.count("(owner = ? AND state = 'doing') OR (verifier = ? AND state = 'verify')", name, name);
  if (!unfinished) return rested(hub, name);
  later(hub, name, "silent", (noted.silent ? 3 : 1) * MINUTE, () => silent(hub, name, note));
}

function reportBack(hub, s) {
  const report = path.join(folderOf(s.name), "report.md");
  const answer = textOf(report, 2000) || s.facts?.said;
  if (!answer || hub.tables.session.get(s.parent)?.era) return;
  hub.tx(() => {
    const artifact = fs.existsSync(report) && keep(hub, { path: report, kind: "report", task: s.task }, s.name);
    post(hub, { from: { ...s, ...participant(hub, s.name) }, to: [s.parent], kind: "result", urgent: true, text: short(safeMessage(answer), 1900) + (artifact ? ` (A${artifact.id})` : "") });
    hub.tables.session.set(s.name, { noted: { ...s.noted, reported: true } });
  });
}

const helpers = (hub, name) => hub.tables.session.count("parent = ? AND ended IS NULL AND after IS NULL", name);

function silent(hub, name, note) {
  const s = hub.tables.session.get(name);
  if (s.ended || s.state !== "idle") return;
  const { task } = hub.tables, writes = task.all("WHERE owner = ? AND state = 'doing'", name), tests = task.all("WHERE verifier = ? AND state = 'verify'", name);
  const list = [...writes, ...tests].map(t => "T" + t.number).join(", ");
  if (!list) return rested(hub, name);
  const report = path.join(folderOf(name), "report.md"), written = fs.statSync(report, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (writes.length && written > (writes[0].started ?? 0)) {
    return hub.tx(() => {
      keep(hub, { path: report, kind: "report", task: writes[0].id }, name);
      for (const t of writes) handIn(hub, t.id, name, { note: "see its report" });
    });
  }
  const times = (s.noted?.silent ?? 0) + 1;
  note({ silent: times });
  if (times > 3) {
    const work = writes[0] ?? tests[0];
    return void hub.emit("session.stuck", {
      ref: "session/" + name, zone: s.zone, by: "hub", level: 2,
      class: "hang", code: "empty.turns", thing: "session/" + name,
      text: `${name} stopped 3 times without a report on “${work.title}”.`,
      data: { who: name, session: name, task: work.id, title: work.title, code: "empty.turns", thing: "session/" + name }
    });
  }
  return hub.hand(s, writes.length ? SAY.unfinished(list) : SAY.untested(list));
}

function rested(hub, name) {
  const s = hub.tables.session.get(name), waits = hub.tables.task.count("(owner = ? OR verifier = ?) AND state IN ('verify', 'landing')", name, name);
  hub.emit("session.free", { ref: "session/" + name, zone: s.zone, by: "hub", data: { who: name } });
  if (!waits) later(hub, name, "rest", hub.setting("restFor") * MINUTE, () => {
    const now = hub.tables.session.get(name);
    if (!now || now.ended || helpers(hub, name) || now.state !== "idle") return;
    if (!now.task && !hub.tables.task.count("owner = ? OR verifier = ?", name, name)) return;
    if (now.role === "plan" && now.task && !["done", "dropped"].includes(hub.tables.task.get(now.task)?.state)) return;
    if (hub.store.value("SELECT 1 FROM unread WHERE reader = ? LIMIT 1", name)) return;
    if (hub.store.value("SELECT 1 FROM receipt r JOIN message m ON m.id = r.message WHERE r.reader = ? AND m.state = 'open' LIMIT 1", name)) return;
    if (hub.store.value("SELECT 1 FROM message WHERE sender = ? AND state = 'open' LIMIT 1", name)) return;
    if (!hub.tables.task.count("(owner = ? OR verifier = ?) AND state NOT IN ('done', 'dropped', 'held')", name, name)) close(hub, name, "its work is done");
  });
}

function restFinished(hub, completed, event) {
  for (const who of new Set([completed.owner, completed.verifier].filter(Boolean))) {
    const s = hub.tables.session.get(who);
    if (!s || s.ended || s.after || s.state !== "idle" || !hub.mine("session/" + who)) continue;
    if (hub.modules.post.chiefRoleOf(hub, s.role)) continue;
    if (event?.seq != null && hub.store.value("SELECT 1 FROM event WHERE kind='session.free' AND ref=? AND seq>?", "session/" + who, event.seq)) continue;
    if (!hub.tables.task.count("(owner = ? OR verifier = ?) AND state IN ('doing', 'verify', 'landing')", who, who)) rested(hub, who);
  }
}

export function succeed(hub, name, options = {}) {
  return hub.tx(() => {
    const s = sessionOf(hub, name);
    if (s.after) return sessionOf(hub, s.after);
    if (s.noted?.target) {
      if (options.key && options.key !== s.noted.handoff) fail("clash", "a successor is already reserved");
      return sessionOf(hub, s.noted.target);
    }
    if (s.origin !== "hub" || s.ended || s.held || s.state === "visited") fail("state", "no live predecessor");
    const zone = options.zone ?? s.zone, role = options.role ?? s.role, key = options.key ?? randomUUID();
    if (s.boundary !== boundaryOf(hub, zone)) fail("state", "an isolated conversation needs a fresh session");
    const target = open(hub, { name: options.name ?? name + "-2", zone, role, title: s.title, before: name,
      transfer: true, parent: s.parent, harness: options.harness ?? s.harness, model: options.model ?? s.model,
      ...(options.account && { account: options.account }), trust: options.trust ?? s.trust,
      effort: options.effort ?? s.effort, cwd: s.cwd, branch: s.branch, task: s.task, person: s.person,
      text: options.text ?? s.told, ceiling: s.ceiling, key }, options.by ?? name, options.caller);
    change(hub, name, { state: "waiting", noted: { ...s.noted, target: target.name, handoff: key } });
    if (!endShift(hub, s, "handover")) handoff(hub, name);
    return target;
  });
}

export function handoff(hub, name, { retry = false } = {}) {
  return hub.tx(() => {
    const s = sessionOf(hub, name);
    const next = hub.modules.post.pendingSuccessor(hub, s);
    if (!next) return;
    if (!retry && next.shift) return;
    if (retry && hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", next.name)) return;
    runtime(hub).open(next, { key: retry ? randomUUID() : s.noted.handoff, handoff: s.noted.handoff,
      text: firstWords(hub, next), predecessor: name });
  });
}

function confirm(hub, next, key) {
  const prior = sessionOf(hub, next.before);
  if (prior.ended && prior.after === next.name) return;
  if (prior.after || prior.held || prior.noted?.handoff !== key || prior.noted.target !== next.name ||
      hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", prior.name)) throw Error("unconfirmed predecessor");
  inherit(hub, prior, next);
  hub.store.run("UPDATE session_budget SET name=?, settled=NULL WHERE name=?", next.name, prior.name);
  hub.store.run("UPDATE session_budget SET parent=? WHERE parent=?", next.name, prior.name);
  hub.store.run("UPDATE session SET parent=? WHERE parent=? AND ended IS NULL", next.name, prior.name);
  for (const task of hub.tables.task.all("WHERE owner=? AND state NOT IN ('done','dropped')", prior.name))
    move(hub, task.id, task.state, next.name, { owner: next.name });
  for (const task of hub.tables.task.all("WHERE verifier=? AND state='verify'", prior.name)) move(hub, task.id, task.state, next.name, { verifier: next.name });
  hub.tables.session.set(prior.name, { after: next.name });
  hub.tables.session.set(next.name, { root: prior.root ?? prior.name });
  hub.modules.post.opened(hub, { ref: "session/" + next.name });
  hub.emit("session.opened", { ref: "session/" + next.name, zone: next.zone, by: prior.name,
    data: { who: next.name, role: next.role, origin: next.origin, harness: next.harness } });
  if (!prior.ended) change(hub, prior.name, { ended: hub.now(), state: "closed", why: "handed over" });
  hub.emit("session.succeeded", { ref: "session/" + prior.name, zone: prior.zone, by: prior.name,
    data: { who: prior.name, other: next.name } });
}

function resumePrior(hub, name) {
  const s = hub.tables.session.get(name);
  if (!s || s.ended || s.held || s.after) return;
  if (hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", name)) {
    hub.tables.session.set(name, { noted: { ...s.noted, pendingGo: { text: "Continue from where you stopped." } } });
    return;
  }
  try {
    go(hub, name, "Continue from where you stopped.");
  } catch (error) {
    if (error.code !== "away" && error.status !== 503) throw error;
  }
}

export function close(hub, name, why, by = "hub", { failure } = {}) {
  const s = sessionOf(hub, name);
  if (s.ended) return;
  for (const what of ["silent", "still", "gone", "rest", "launch", "look"]) later(hub, name, what);
  if (s.state === "visited") fail("state", "finish the visit first");
  const successor = hub.modules.post.pendingSuccessor(hub, s);
  let abandonedPrior = null, resumedPrior = null;
  const releaseTasks = who => {
    const release = hub.modules.task?.releaseAfterFailure;
    for (const t of hub.tables.task.all("WHERE owner = ? AND state = 'doing'", who)) {
      if (failure && release) release(hub, t.id, { role: "work", ...failure, by });
      else if (t.kind === "request" && hub.tables.task.count("parent = ? AND era IS NULL", t.id) > 0) {
        const pts = hub.modules.human?.points?.(hub, t.id, { details: false }) ?? [];
        const uncovered = pts.some(p => p.state === "new" || p.state === "changed");
        const { needsPlan: _np, planNotes: _pn, ...cleanSpec } = t.spec ?? {};
        move(hub, t.id, "doing", by, { owner: null, spec: uncovered ? { ...cleanSpec, needsPlan: true, ...(t.spec?.planNotes && { planNotes: t.spec.planNotes }) } : cleanSpec });
        hub.emit("task.changed", { ref: "task/" + t.id, zone: t.zone, by, data: { title: t.title, what: uncovered ? "needs planner" : "plan updated" } });
      }
      else move(hub, t.id, "ready", by, { owner: null });
    }
    for (const t of hub.tables.task.all("WHERE verifier = ? AND state = 'verify'", who)) {
      if (failure && release) release(hub, t.id, { role: "verify", ...failure, by });
      else move(hub, t.id, t.state, by, { verifier: null });
    }
    for (const t of hub.tables.task.all("WHERE (owner = ? OR verifier = ?) AND state = 'held' AND lacks = 'ceiling' AND era IS NULL", who, who)) {
      if (!localZone(hub, t.zone) || hub.modules.human?.halted?.(hub, "task/" + t.id)?.length) continue;
      if (t.owner === who) move(hub, t.id, "ready", by, { owner: null, back: null, waits: null, lacks: null });
      else move(hub, t.id, "verify", by, { verifier: null, back: null, waits: null, lacks: null });
    }
  };
  hub.tx(() => {
    change(hub, name, { state: "closed", ended: hub.now(), why }, { by, story: why && by !== "hub" ? "session.ended" : undefined });
    hub.modules.human?.settle?.(hub, "ceiling/" + name, why || "session closed");
    hub.count("agent.stopped", 1, { zone: s.zone });
    if (!successor) releaseTasks(name);
    if (hub.modules.post.chiefRoleOf(hub, s.role) === "coord" && s.zone && hub.tables.zone.get(s.zone)?.chief === name) hub.tables.zone.set(s.zone, { chief: s.after ?? null });
    if (s.before) {
      const prior = hub.tables.session.get(s.before);
      if (prior && !prior.after && prior.noted?.target === name) {
        const { target: _t, handoff: _h, ...restNoted } = prior.noted ?? {};
        if (!prior.ended) {
          change(hub, prior.name, { ...(prior.state === "waiting" && { state: "idle" }), noted: restNoted });
          if (hub.modules.post.chiefRoleOf(hub, prior.role) === "coord" && prior.zone && !hub.tables.zone.get(prior.zone)?.chief)
            hub.tables.zone.set(prior.zone, { chief: prior.name });
          resumedPrior = prior.name;
        } else {
          hub.tables.session.set(prior.name, { noted: restNoted });
          releaseTasks(prior.name);
          hub.modules.post.end(hub, prior.name, { why: "handover cancelled" });
          abandonedPrior = prior.name;
        }
      }
    }
  });
  if (abandonedPrior) finish(hub, abandonedPrior);
  if (resumedPrior) resumePrior(hub, resumedPrior);
  hub.modules.resource?.cancelWaiting?.(hub, name, why ?? "session closed");
  if (!endShift(hub, s, why)) {
    if (!s.end) {
      for (const l of hub.tables.lease.all("WHERE session=? AND ended IS NULL AND run IS NULL", name)) {
        if (l.request?.remote && !hub.store.value("SELECT 1 FROM shift WHERE lease=? AND ended IS NULL", l.id))
          hub.after(() => hub.modules.resource.release(hub, l.id, { clean: true, why: why ?? "closed" }).catch(() => {}));
      }
    }
    hub.after(() => hub.modules.env?.dropSession?.(hub, name).catch(() => {}));
    if (successor) handoff(hub, name);
    else finish(hub, name);
    hub.emit("session.gone", { ref: "session/" + name, zone: s.zone, data: { who: name } });
  }
  const parent = s.parent && hub.tables.session.get(s.parent);
  if (parent?.state === "idle" && !hub.modules.post.chiefRoleOf(hub, parent.role) && !helpers(hub, parent.name)) rested(hub, parent.name);
}

const hitOf = s => {
  if (s.input == null || s.read == null || s.write == null) return null;
  const total = s.input + s.read + s.write;
  return total > 0 ? s.read / total : null;
};

const rowOf = (s, { owner }, posts) => {
  const held = !owner && Boolean(s.held);
  return {
    name: s.name, role: s.role, posts: posts.get(s.name) ?? [], harness: s.harness, shift: s.shift, origin: s.origin, trust: s.trust, ask: s.ask, machine: s.machine, parent: s.parent ?? undefined, depth: s.depth,
    zone: s.zone ?? undefined, title: held ? null : s.title ?? undefined, task: s.task ?? undefined, model: s.model, effort: s.effort ?? undefined, state: s.state,
    context: s.context ?? undefined, limit: s.most ?? undefined, turns: s.turns || undefined, since: s.since, ended: s.ended ?? undefined, moved: s.moved ?? undefined, before: s.before ?? undefined, after: s.after ?? undefined,
    note: held ? undefined : s.note ?? undefined, input: s.input, output: s.output, cached: s.cached, read: s.read, write: s.write, unpriced: s.unpriced,
    hit: hitOf(s), lacks: s.lacks ?? [], waits: s.waits ?? [],
    held: held || undefined, ...(owner && { root: s.root, step: s.step ?? undefined, cost: s.unpriced ? null : s.cost, account: accountOf(s.account) })
  };
};

const sessionRetries = {
  "session.lost": {
    after: [0, 10, 60, 300],
    then: "repair",
    canRetry(hub, row, ev) {
      if (ev?.data?.exhausted) return false;
      const s = row.session && hub.tables.session.get(row.session);
      return Boolean(s && !s.ended && !s.after);
    },
    again(hub, row) {
      const s = row.session && hub.tables.session.get(row.session);
      if (!s || s.ended || s.after) return;
      hub.after(() => hub.modules.session.recover(hub, s.name, "session.lost"));
    },
    onExhausted(hub, row) {
      const s = row.session && hub.tables.session.get(row.session);
      if (!s || s.ended || s.after || s.role === "lead") return false;
      if (s.origin === "hub" && !s.noted?.target && !s.noted?.rescuing) {
        if (s.before && !s.opened) {
          hub.count("agent.failed", 1, { zone: s.zone });
          hub.emit("session.failed", {
            ref: "session/" + s.name, zone: s.zone, by: "hub", level: 2,
            class: "crash", code: "start.failed", thing: "session/" + s.name,
            text: `${s.name} failed to start after ${row.tries} attempts.`,
            data: { who: s.name, session: s.name, task: s.task, tries: row.tries, why: s.why, code: "start.failed", thing: "session/" + s.name, exhausted: true }
          });
          close(hub, s.name, "launch failed");
          return false;
        }
        hub.tables.session.set(s.name, { noted: { ...s.noted, rescuing: true } });
        hub.count("agent.failed", 1, { zone: s.zone });
        hub.order("session.rescue", {
          key: s.name + "/" + s.shift,
          data: { session: s.name, n: s.shift, tries: row.tries, why: s.why }
        });
      }
      return false;
    }
  },
  "session.failed": {
    after: [10, 30],
    then: "repair",
    canRetry(hub, row, ev) {
      if (ev?.data?.exhausted) return false;
      const s = row.session && hub.tables.session.get(row.session);
      return Boolean(s && !s.ended && !s.after);
    },
    again(hub, row) {
      const s = row.session && hub.tables.session.get(row.session);
      if (!s || s.ended || s.after) return;
      hub.after(() => hub.modules.session.recover(hub, s.name, "session.failed"));
    },
    onExhausted(hub, row, _work, ev) {
      const s = row.session && hub.tables.session.get(row.session);
      if (!s || s.ended || s.after || s.role === "lead" || ev?.data?.exhausted) return false;
      const tried = Array.isArray(s.noted?.triedOffers)
        ? [...s.noted.triedOffers]
        : [s.harness && s.model ? `${s.harness}/${s.model}` : (s.harness || "")].filter(Boolean);
      if (tried.length >= 3) return false;
      const list = offers(hub, { zone: s.zone, person: s.person });
      const alt = list.find(o => o.harness !== s.harness && !tried.includes(`${o.harness}/${o.model}`))
        ?? list.find(o => !tried.includes(`${o.harness}/${o.model}`));
      if (!alt) return false;
      tried.push(`${alt.harness}/${alt.model}`);
      hub.tables.session.set(s.name, { noted: { ...s.noted, triedOffers: tried } });
      if (s.origin === "hub" && s.state !== "visited") {
        try {
          const next = succeed(hub, s.name, { harness: alt.harness, model: alt.model, account: alt.account, by: "hub" });
          hub.tables.session.set(next.name, { noted: { ...next.noted, triedOffers: tried } });
        } catch {
          return false;
        }
      } else {
        change(hub, s.name, { harness: alt.harness, model: alt.model, account: alt.account });
        hub.after(() => hub.modules.session.recover(hub, s.name, "session.failed"));
      }
      const zh = hub.setting("userLanguage") === "zh";
      const msg = zh
        ? `启动多次失败，已切换至 ${alt.harness}/${alt.model} 重试（第 ${tried.length}/3 种）。`
        : `Startup failed; switching to ${alt.harness}/${alt.model} (${tried.length}/3).`;
      Object.assign(row, { state: "retrying", tries: 0, due: null, next: msg });
      hub.tables.trouble.set(row.id, { state: "retrying", tries: 0, due: null, next: msg });
      hub.emit("trouble.retrying", {
        ref: "trouble/" + row.id, machine: row.machine, zone: row.zone, class: row.class, by: "hub",
        data: { say: msg, title: row.title, trouble: row.id, harness: alt.harness, model: alt.model, triedOffers: tried.length }
      });
      return true;
    }
  },
  "session.still": {
    after: [0, 90, 90],
    then: "coordinator",
    canRetry(hub, row) {
      const s = row.session && hub.tables.session.get(row.session);
      return Boolean(s && !s.ended && !s.after);
    },
    again(hub, row) {
      const s = row.session && hub.tables.session.get(row.session);
      if (!s || s.ended || s.after) return;
      const zh = hub.setting("userLanguage") === "zh";
      const stage = row.tries;
      if (stage === 1) {
        const prompt = zh
          ? "你已经有一段时间没有新步骤了：当前是否卡住或在等待什么？请简要说明或继续下一步。"
          : "You have made no step for a while: are you blocked or waiting on something? Reply briefly or continue the next step.";
        hub.after(() => hub.hand(s, prompt));
        return {
          nextDueMs: 90_000,
          next: zh ? "已询问 Agent，若 90 秒内无进展将中断当前轮次。" : "Asked the agent; will interrupt the current turn in 90 s if there is no progress."
        };
      }
      if (stage === 2) {
        hub.after(() => hub.modules.session.interrupt(hub, s.name));
        return {
          nextDueMs: 90_000,
          next: zh ? "已中断停滞的轮次，若 90 秒内无进展将重开对话。" : "Interrupted the stalled turn; will reopen the conversation in 90 s if there is no progress."
        };
      }
      if (stage === 3) {
        hub.after(() => hub.modules.session.reopenConversation(hub, s.name));
        return {
          nextDueMs: 90_000,
          next: zh ? "已重开对话，若 90 秒内无进展将交由协调员处理。" : "Reopened the conversation; will notify the coordinator in 90 s if there is no progress."
        };
      }
    }
  }
};

export const session = {
  ...sessionStore,
  audits: { stopped },
  retries: sessionRetries,
  needs: ["type", "zone", "guard", "post", "env", "check", "task", "message", "context", "usage", "resource", "human", "allowance"],
  open, close, change, configure, sleep, hold, go, continuation, spoken, recover, interrupt, reopenConversation, renew, succeed, handoff, confirm, quiesce, visit, register, back, care, putKit, resting, restore, jobs, localAsk,
  verbs: {
    ...controls,
    note: {
      at(hub, args, who) {
        const s = callerSession(hub, who);
        if (s?.hub) return s.hub;
        const zone = args.zone ?? who.zone;
        if (zone) return hub.live.helm?.writer?.(zone, hub.ledger.vector()) ?? hub.ledger.homeOf(zone)?.hub ?? hub.ledger.name;
        return hub.ledger.name;
      },
      skill: "swarm-start",
      eg: ["swarm note checking", "swarm note \"checking parser\" --zone core"], right: "say", later: true,
      say: "one line on what you are doing now; it stands beside your name on the board",
      about: { zone: "Zone where you are working (optional when your session already has one)" },
      args: "<text:text...> --zone:zone",
      place(args, caller, window) {
        if (args.zone) return args.zone;
        if (caller.zone) return caller.zone;
        const reach = window.access?.reach;
        if (!reach?.size) return undefined;
        let seen;
        for (const [zone, level] of reach) {
          if (zone === "*") continue;
          if (level >= 2) return zone;
          seen ??= zone;
        }
        return seen;
      },
      run(hub, { text }, who) {
        if (!callerSession(hub, who)) {
          return { say: who.lang === "zh"
            ? "已记录。仅活跃的 Agent 会话会在看板名称旁显示状态。"
            : "Noted. Only active agent sessions show a status line beside their name on the board." };
        }
        change(hub, who.name, { note: short(text, 200) });
        const monitor = hub.live.effortTracker;
        if (monitor?.has(who.name) && monitor.state(who.name).nudge)
          hub.after(() => monitor.recordExplanation(who.name, text, hub.now()));
      }
    }
  },
  rows: { session: (hub, id, view) => { const s = hub.tables.session.get(id); return s && rowOf(s, view, sessionPosts(hub, [s])); } },
  reads: {
    ...details,
    sessions: { command: "agent.list", about: { cluster: "Show work in this request or task pack", outside: "Leave out isolated zones", from: "Include sessions starting from this timestamp (ms)", to: "Include sessions up to this timestamp (ms)", before: "Pagination cursor before this session", all: "Include ended sessions too", kind: "Filter sessions by role" }, right: "see", say: "one line for each visible session", eg: ["swarm agent list"],
      cursorAfter: s => s.since + "~" + s.name,
      row: s => [s.name, s.state, s.role, s.zone, s.harness, s.title === s.role ? null : s.title],
      args: "--zone:zone --machine:machine --role --state --harness --mine? --all? --limit:int --page --period --from:int --to:int --kind --open? --cluster --before --model --task:task --outside?",
      run(hub, args, view) {
      if (args.machine && view.owner) checkFilters(hub, hub.reads.get("sessions"), { machine: args.machine });
      const { role, state, task, model, machine, harness, open: only, before, page: pageCursor, limit } = args;
      const size = rowLimit(limit, 50);
      const { where, values, and } = scope("sessions", args, view);
      for (const [key, value] of Object.entries({ role, state, task, model, machine, harness })) if (value) and(`${key} = ?`, value);
      if (only || !args.all && !args.period && !state && args.from == null && args.to == null) and("ended IS NULL");
      if (args.mine) and("coalesce(person,'user') = ?", view.person ?? "user");
      const allMatch = where.join(" AND "), allValues = [...values];
      const cursor = before ?? pageCursor;
      if (cursor) {
        const s = String(cursor), sep = s.search(/[|~]/);
        const at = Number(sep < 0 ? s : s.slice(0, sep)), name = sep < 0 ? "" : s.slice(sep + 1);
        and("(since < ? OR (since = ? AND name < ?))", at, at, name);
      }
      const found = hub.tables.session.all(`WHERE ${where.join(" AND ")} ORDER BY since DESC, name DESC LIMIT ?`, ...values, size + 1);
      const posts = sessionPosts(hub, found);
      const mapped = found.map(s => rowOf(s, view, posts));
      const result = paginate(mapped, { limit: size, cursorAfter: s => s.since + "~" + s.name });
      if (result.page || cursor) {
        const total = hub.store.value(`SELECT count(*) FROM (SELECT 1 FROM session WHERE ${allMatch} LIMIT 1001)`, ...allValues);
        result.count = Math.min(total, 1000);
        if (total > 1000) result.more = true;
      }
      return result;
    } },
    session: { command: "agent.show", right: "see", args: "<id:agent> --period", say: "one session and its current work",
      eg: ["swarm agent show ben"],
      words(s, lang) {
        const zh = lang === "zh";
        const when = s.ended ? (zh ? "结束于 " : "ended ") + clock(s.ended) : (zh ? "开始于 " : "since ") + clock(s.since);
        const pct = s.context == null ? null : Math.round(Number(s.context) * 10) / 10;
        return [[s.name, s.state, s.role, s.zone, s.task, s.harness, s.model, when].filter(Boolean).join("  "),
          s.title, s.why ?? s.step ?? s.note, pct == null ? null : (zh ? "上下文 " : "Context ") + pct + "%",
          s.after && (zh ? "已交接给 " : "Handed over to ") + s.after].filter(Boolean).join("\n");
      },
      run(hub, { id, period }, view) {
      const s = hub.tables.session.get(id);
      if (!s) return undefined;
      if (s.era && s.era !== period && !view.owner) fail("state", "specify the chapter to read this session");
      const history = hub.history("WHERE ref = ? AND era IS ? ORDER BY at, seq", "session/" + id, s.era).map(e => ({
        at: e.at, kind: e.kind, text: e.held && !view.owner ? undefined : e.text, context: e.data?.context, routine: e.data?.routine
      }));
      const asleep = Boolean(s.origin === "hub" && !s.ended && s.state === "idle" && s.shift > 0 &&
        s.machine === (hub.ledger?.id ?? "here") && !hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", s.name));
      return {
        ...rowOf(s, view, sessionPosts(hub, [s])), ...sessionStory(hub, s, history, STATES, view), history, era: s.era, asleep,
        limit: s.most ?? hub.setting("handoverAt"), window: s.window ?? MODELS[s.model]?.window, why: s.held && !view.owner ? undefined : s.why ?? undefined,
        ...(view.owner && s.machine === (hub.ledger?.id ?? "here") && { cwd: s.cwd ?? undefined, branch: s.branch ?? undefined, folder: s.dir, talk: hub.store.value("SELECT talk FROM shift WHERE session=? AND n=?", s.name, s.shift) })
      };
    } }
  },
  on: {
    "post.held": { at: () => "each", run(hub, { data }) {
      if (!data?.who) return;
      ensureDoor(hub, data.who);
      syncKit(hub, data.who);
    } },
    "post.ended": { at: () => "each", run(hub, { data }) {
      if (data?.who) syncKit(hub, data.who);
    } },
    "context.changed": { at: () => "each", run(hub, { zone, ref, data }) {
      syncZoneKits(hub, zone, [data?.path], ref);
    } },
    "context.dropped": { at: () => "each", run(hub, { zone, ref, data }) {
      syncZoneKits(hub, zone, [data?.path], ref);
    } },
    "context.moved": { at: () => "each", run(hub, { zone, ref, data }) {
      syncZoneKits(hub, zone, [data?.from, data?.to], ref);
    } },
    "kit.allowed": { at: () => "each", run(hub, { by, data }) {
      const here = hub.ledger?.id ?? "here";
      for (const s of hub.tables.session.all("WHERE origin='hub' AND machine=? AND ended IS NULL AND after IS NULL", here)) {
        if ((s.person ?? "user") !== by) continue;
        if (s.kit) syncKit(hub, s.name);
        else if (data?.no) {
          const row = runtime(hub).get({ session: s.name, n: s.shift });
          if (row && !row.ended && row.request?.kitApprovals && !hub.modules.context.approved(hub, s.person, row.request.kitApprovals))
            hub.tables.session.set(s.name, { noted: { ...s.noted, reconfigure: true } });
        }
      }
    } },
    "task.doing"(hub, { ref }) {
      const id = ref.slice(5);
      hub.after(() => hub.tx(() => {
        renew(hub, id);
        const work = hub.tables.task.get(id);
        const s = work?.owner && hub.tables.session.get(work.owner);
        if (s) syncKit(hub, s.name);
        if (work?.state === "doing" && s?.origin === "hub" && !s.ended && !s.after && s.state === "held" &&
            s.task === id && s.why === "Paused work on T" + work.number && hub.mine("session/" + s.name) &&
            !hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", s.name)) {
          go(hub, s.name, "T" + work.number + " was released. Continue from where you stopped.");
        }
      }));
    },
    "task.verify"(hub, { ref }) {
      const verifier = hub.tables.task.get(ref.slice(5))?.verifier;
      if (verifier) hub.after(() => hub.tx(() => syncKit(hub, verifier)));
    },
    "task.done": { at: () => "each", run(hub, event) {
      const { ref } = event, task = ref.slice(5), completed = hub.tables.task.get(task);
      if (!completed) return;
      const reviewers = hub.tables.session.all(`WHERE task=? AND origin='hub' AND role='verify' AND era IS NULL
        AND ended IS NULL AND after IS NULL AND state!='visited'`, task);
      for (const s of reviewers) {
        if (!hub.mine("session/" + s.name) || s.name === completed.verifier || s.name === completed.spec?.verdict?.by ||
            hub.store.value("SELECT 1 FROM proof p JOIN verdict v ON v.proof=p.id WHERE p.about=? AND v.by=? AND v.void IS NULL LIMIT 1", "task/T" + completed.number, s.name) ||
            hub.tables.task.count(`era IS NULL AND
          (state='verify' AND verifier=? OR state='doing' AND owner=?)`, s.name, s.name)) continue;
        close(hub, s.name, "verification finished");
      }
      restFinished(hub, completed, event);
    } },
    "task.dropped": { at: () => "each", run(hub, event) {
      const dropped = hub.tables.task.get(event.ref.slice(5));
      if (dropped) restFinished(hub, dropped, event);
    } },
    "task.held": { at: () => "each", run(hub, { ref, data: { pause } }) {
      if (!pause || !hub.mine("session/" + pause)) return;
      const id = ref.slice(5), s = hub.tables.session.get(pause), t = hub.tables.task.get(id);
      if (t?.state !== "held" || ![t.owner, t.verifier].includes(pause) || s?.task !== id ||
          s.origin !== "hub" || s.ended || s.held || s.state === "visited") return;
      if (!hub.tables.task.count("id!=? AND (owner=? OR verifier=?) AND state IN ('doing','verify','landing')", id, pause, pause))
        hold(hub, pause, "Paused work on T" + t.number);
    } },
    "hub.away"(hub) { hub.live.lastWake = hub.now(); },
    "halt.on": { at: () => "each", run(hub, { data }) {
      if (data?.now || !data?.scope?.startsWith("task/")) return;
      const id = data.scope.slice(5), t = hub.tables.task.get(id);
      if (!t) return;
      const pause = t.state === "doing" ? t.owner : t.state === "verify" ? t.verifier : null;
      if (!pause || !hub.mine("session/" + pause)) return;
      const s = hub.tables.session.get(pause);
      if (!s || s.task !== id || s.origin !== "hub" || s.ended || s.held || s.state === "visited") return;
      if (!hub.tables.task.count("id!=? AND (owner=? OR verifier=?) AND state IN ('doing','verify','landing')", id, pause, pause))
        hold(hub, pause, "Paused work on T" + t.number);
    } },
    "halt.off": { at: () => "each", run(hub) {
      const waiting = hub.tables.session.all("WHERE ended IS NULL AND json_extract(noted,'$.retryAfterHalt')=1");
      for (const s of waiting) hub.after(() => recover(hub, s.name));
      const memberHalted = hub.tables.session.all("WHERE ended IS NULL AND origin='hub' AND [end] IS NOT NULL AND coalesce(held,0)=0 AND json_extract(noted,'$.haltedByHalt')=1");
      for (const s of memberHalted) hub.after(() => {
        const cur = hub.tables.session.get(s.name);
        if (!cur || cur.ended || cur.held || !cur.noted?.haltedByHalt || hub.modules.human?.halted?.(hub, cur)?.length) return;
        const ctrl = cur.noted?.control;
        const wasPaused = cur.state === "held" || Boolean(ctrl && typeof ctrl === "object" && ctrl.action === "hold" && ctrl.delivered);
        const clearCtrl = ctrl && typeof ctrl === "object" && ctrl.halt != null ? { control: null } : {};
        hub.tables.session.set(cur.name, { noted: { ...cur.noted, haltedByHalt: false, ...clearCtrl } });
        if (!wasPaused) return;
        try {
          hub.modules.resource.controlAgent(hub, hub.tables.session.get(cur.name), "go", { text: "Continue from where you stopped." });
          change(hub, cur.name, { state: "starting", held: null, why: null, moved: hub.now() });
        } catch (error) {
          if (error.code !== "away" && error.status !== 503) throw error;
        }
      });
      const taskHeld = hub.tables.session.all("WHERE ended IS NULL AND origin='hub' AND state='held' AND why LIKE 'Paused work on T%'");
      for (const s of taskHeld) hub.after(() => {
        const cur = hub.tables.session.get(s.name);
        if (!cur || cur.ended || cur.state !== "held" || cur.why !== s.why) return;
        if (!cur.harness || cur.harness === "play" && !isPlay(hub)) return;
        const t = cur.task && hub.tables.task.get(cur.task);
        if (!t || hub.modules.human.halted(hub, "task/" + t.id).length) return;
        if (hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", cur.name)) return;
        try {
          go(hub, cur.name, "T" + t.number + " was released. Continue from where you stopped.");
        } catch (error) {
          if (error.code !== "away" && error.status !== 503) throw error;
        }
      });
    } },
    "resource.free"(hub) {
      for (const s of hub.tables.session.all("WHERE state='waiting' AND ended IS NULL AND held IS NULL AND after IS NULL AND [end] IS NULL AND json_extract(noted,'$.pendingWake') IS NOT NULL")) {
        hub.after(() => resumePendingWake(hub, s.name));
      }
      hub.after(() => resume(hub));
    },
    "limit.back"(hub, { ref, data }) {
      if (data?.renewed) {
        const account = ref.slice("account/".length);
        for (const s of hub.tables.session.all("WHERE state='waiting' AND ended IS NULL AND after IS NULL")) {
          if (accountOf(s.account) === account) hub.after(() => recover(hub, s.name));
        }
      }
      hub.after(() => resume(hub));
    }
  },
  notify(hub, s, id) { raisePermission(hub, s, id, allow); },
  async start(hub) {
    permissionSource(hub, allow);
    signinSource(hub);
    hub.hand ??= async (s, text, batch) => s.end ? hub.modules.resource.handAgent(hub, s, text, batch) : deliver(hub, s, text, batch);
    await restore(hub);
    resume(hub);
  },
  stop(hub) { hub.live.shifts?.detach(); }
};
