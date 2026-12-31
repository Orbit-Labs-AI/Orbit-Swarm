import { hash, randomInt } from "node:crypto";
import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { fail, page } from "../core/answer.mjs";
import { pageSize, scope } from "./view.mjs";
import { assertion, summary } from "./log.mjs";
import { span } from "../core/text.mjs";
import { resultOf } from "./check/read.mjs";
import { cache } from "./env.mjs";
import { pendingReview } from "../core/call.mjs";
import { environment } from "./env/types.mjs";
import { loan } from "./dispatch/loan.mjs";
import clean from "../types/env/clean.json" with { type: "json" };
import { digestOf, envelope, attachSource, listen, remote } from "./run/remote.mjs";
import { evidence, sweep } from "./env/cache.mjs";
import { startAttempt, recover, places } from "./run/attempt.mjs";
import { log } from "./run/log.mjs";
import { expire, expiry, retain, retained, schedule } from "./run/keep.mjs";
import { redact } from "./env/secret.mjs";
import { local as owner, localOwner, through, may } from "../core/rights.mjs";
import { check as screen, cut } from "../core/guard.mjs";
import { read as recordRead } from "../core/origin.mjs";
import { expose } from "./type.mjs";

const RUN_STATES = ["waiting", "preparing", "running", "lost", "stopped", "unknown", "over", "failed", "passed"];
const publicRun = {
  kind: { parts: { code: "number", state: { one: RUN_STATES } } },
  read(window, id) {
    const r = window.tables.run.get(id);
    if (!r || r.era || r.held && !window.owner) return { ref: "run/" + id };
    const values = { state: r.state };
    if (r.code != null) values.code = r.code;
    return { ref: "run/" + r.id, values };
  }
};

const own = hub => hub.live.run ??= { active: new Set(), stops: new Map(), attempts: new Map() };
const local = hub => hub.modules.resource.here(hub);
const home = (hub, args, caller) => hub.ledger.writer("run", { zone: args.zone ?? hub.tables.task.get(args.task ?? caller.task)?.zone ?? caller.zone });
const live = ["waiting", "preparing", "running"];
const over = ["memory", "disk", "time", "processes", "log"];
const same = (a, b) => a?.length === 2 && a[0] === b?.[0] && a[1] === b?.[1];
const says = r => [r.passed !== undefined && r.passed !== null && `${r.passed} passed`, r.failed && `${r.failed} failed`, r.skipped && `${r.skipped} skipped`].filter(Boolean).join(", ");

/** A test that failed, as the usual programs write it: TAP, Node, Vitest and Jest, pytest, Go, Cargo. */
const FAILED = [/^\s*not ok \d+\s*-?\s*(.+)$/, /^\s*(?:✖|✕|×)\s+(.+)$/, /^\s*FAIL(?:ED)?:?\s+(.+)$/, /^\s*--- FAIL: (\S+)/, /^test (.+) \.\.\. FAILED$/];
/** The names of the tests that failed, each once and in their order. What is only marked as still to do or left out didn't fail. */
export function failing(output) {
  const found = output.replace(/\x1b\[[\d;]*m/g, "").split("\n").flatMap(line => /#\s*(?:TODO|SKIP)\b/i.test(line) ? [] : FAILED.map(one => one.exec(line)?.[1]).find(Boolean) ?? []);
  return [...new Set(found.map(name => name.replace(/\s*\(?\b[\d.]+\s*m?s\)?$/, "").replace(/ - \w*(?:Error|Exception)\b.*$/, "").trim()))].filter(name => name && !/^(?:failing tests:|tests? failed)$/i.test(name));
}
function failedCheck(output, label) {
  return summary(label, 80) || summary(failing(output)[0], 80) || assertion(output);
}

export async function claim(hub, input, { signal, tell } = {}) {
  const on = input.on === "here" ? local(hub) : input.on === "any" ? undefined : input.on;
  const promise = hub.modules.dispatch.claim(hub, { ...input, on }, { signal });
  if (input.run && hub.tables.lease.first("WHERE run=? AND state='waits'", input.run)) tell?.({ wait: "waits for a place" });
  return promise;
}

function audience(hub, row) {
  const p = row.proof && hub.tables.proof.get(row.proof);
  const task = row.task && hub.tables.task.get(row.task);
  if (task?.private || task?.spec?.private || row.proof && (!p || p.sheet.private)) return { zone: null, by: p?.person ?? row.person };
  return { zone: row.zone, by: row.session };
}

function change(hub, id, epoch, patch) {
  return hub.tx(() => {
    const row = hub.tables.run.get(id);
    if (!live.includes(row.state) || !same(row.epoch, epoch)) throw Error("stale run attempt");
    hub.tables.run.set(id, patch);
    const state = patch.state === "running" ? "started" : patch.state;
    if (state) hub.emit("run." + state, { ref: "run/" + id, ...audience(hub, row),
      data: { task: row.task, about: row.about, check: row.check, epoch: patch.epoch ?? epoch } });
  });
}

function finish(hub, id, epoch, reply) {
  const { state, output = "", why, seconds, facts = {}, ...fields } = reply;
  const { passed, failed, skipped } = facts, counts = { passed, failed, skipped };
  return hub.tx(() => {
    const run = hub.tables.run.get(id);
    if (!live.includes(run.state) || !same(run.epoch, epoch)) throw Error("stale run result");
    const ended = hub.now(), expires = fields.log || Object.keys(fields.kept ?? {}).length ? expiry(state, ended) : null;
    hub.tables.run.set(id, { ...fields, state, facts, ...counts, ended, expires, why, seconds });
    if (expires) hub.after(() => schedule(hub));
    const task = run.task && hub.tables.task.get(run.task);
    const checkTitle = run.check && hub.tables.checks?.get(run.check)?.name;
    const title = task?.title ?? run.label ?? checkTitle ?? "the job", who = !run.session || run.session === "hub" ? "The hub" : run.session;
    const managed = run.session === "hub";
    const retry = managed && state === "failed" && ["landing", "verify"].includes(task?.state) ? task.state : undefined;
    const checkName = state === "failed" ? failedCheck(output, run.label) : undefined;
    const what = [says(counts), checkName !== title && checkName].filter(Boolean).join("; ");
    const say = state === "stopped" ? "{who} stopped the check for “{title}”."
      : state === "unknown" ? "The result of “{title}” is unknown."
      : state === "passed" ? "{who} checked “{title}” in {time}; it passed."
      : !managed && state === "lost" ? "{who} stopped the local check for “{title}”."
      : !managed ? what ? "{who} checked “{title}”: {what}." : "{who} found a failing check for “{title}” after {time}."
      : state === "lost" ? "{who} lost the result for “{title}”; the hub will check the interruption."
      : !what ? "{who} found a failing check for “{title}” after {time}; the hub will investigate."
      : retry ? "{who} checked “{title}”: {what}; the hub will retry." : "{who} checked “{title}”: {what}; the hub will investigate.";
    const isLost = state === "lost";
    const isToolMissing = !isLost && state !== "passed" && (reply.toolMissing || /wall or tool unavailable|ENOENT|command not found/i.test(String(why ?? "")));
    const isSetupFailed = !isLost && !isToolMissing && state !== "passed" && Boolean(reply.setupFailed);
    const faultFields = isLost
      ? { class: "crash", code: "run.lost", thing: "run/" + id }
      : isToolMissing
        ? { class: "machine", code: "tool.missing", thing: "machine/" + (run.machine ?? "here") }
        : isSetupFailed
          ? { class: "test", code: "setup.failed", thing: "env/" + (run.env ?? id) }
          : state === "unknown"
            ? { class: "test", code: "undecided", thing: "run/" + id }
            : {};
    hub.emit("run." + state, { ref: "run/" + id, ...audience(hub, run), ...faultFields, level: state === "passed" ? 0 : managed ? 2 : 1,
      detail: output.slice(-60000) || why, data: { say, title, who, what, task: run.task, time: span(seconds * 1000), about: run.about,
        ...(faultFields.code && { code: faultFields.code }),
        ...counts, why, seconds, retry, checkName, check: run.check ?? hash("sha256", run.command ?? "", "hex") } });
    const scope = { zone: run.zone, private: Boolean(task && (task.private || task.spec?.private)) };
    const envClass = ["clean", "container", "folder", "here", "work"].includes(run.env) ? run.env : "own";
    if (state === "passed") hub.count("run.passed." + envClass, 1, scope);
    else if (state === "failed") hub.count("run.failed." + envClass, 1, scope);
    else if (state === "lost") {
      const cause = /memory/i.test(String(why)) ? "memory" : /time/i.test(String(why)) ? "timeout" : /signal|stop/i.test(String(why)) ? "signal"
        : /crash/i.test(String(why)) ? "crash" : /fault/i.test(String(why)) ? "fault" : /error/i.test(String(why)) ? "error"
        : /silent/i.test(String(why)) ? "silent" : "other";
      hub.count("run.lost." + cause, 1, scope);
    } else if (state === "over") {
      const wall = /memory/i.test(String(why)) ? "memory" : /disk|log/i.test(String(why)) ? "disk" : /time/i.test(String(why)) ? "time"
        : /process|procs/i.test(String(why)) ? "procs" : /net/i.test(String(why)) ? "net" : /cpu/i.test(String(why)) ? "cpu" : "other";
      hub.count("run.wall." + wall, 1, scope);
    }
    return hub.tables.run.get(id);
  });
}

async function judge(spec, result) {
  const decision = await resultOf(spec, { ...result, driver: spec.driver });
  result.state = { pass: "passed", fail: "failed", unknown: "unknown" }[decision.result];
  result.facts = decision.facts;
  if (decision.text) result.why = decision.text;
}

async function execute(hub, spec, hooks, grant) {
  const { run, epoch, needs, command } = spec;
  const at = performance.now(), logbook = log();
  const chunk = (stream, bytes) => {
    logbook.push(bytes);
    return hooks.tell?.({ [stream]: bytes.toString("base64") });
  };
  const valid = () => {
    const live = hub.tables.lease.get(grant.lease);
    if (!live || live.run !== run || !same(live.epoch, epoch) || live.node !== grant.machine || live.person !== spec.person ||
      live.state !== "held" || live.ended != null) throw Error("stale run lease");
    if (live.until != null && live.until <= hub.now()) throw Object.assign(Error("time"), { why: "time" });
  };
  const launch = startAttempt(hub, { ...grant, needs, run }, { signal: hooks.signal, chunk, valid });
  let reply = {}, kept = {}, place;
  try {
    valid();
    place = await hub.modules.env.make(hub, { ...spec, ...grant, launch });
    const setup = (performance.now() - at) / 1000;
    const { envd, holds, input } = place;
    if (spec.trial) hooks.observed(place.manifest);
    const reuse = await hooks.prepared?.({ envd, input, reusable: place.reusable === true, run, net: place.net, secret: place.secret });
    if (reuse?.took) return { state: "stopped", took: reuse.took, why: "reused", seconds: setup };
    valid();
    hooks.phase({ state: "running", envd, holds, input, setup });
    const masks = { stdout: redact(place.secrets ?? {}), stderr: redact(place.secrets ?? {}) };
    const fileMask = redact(place.secrets ?? {});
    const commandPlace = { ...place, vars: { ...place.vars, ...place.secrets } };
    if (place.secrets && Object.keys(place.secrets).length) {
      const proof = spec.proof && hub.tables.proof.get(spec.proof);
      const by = spec.session ?? proof?.by ?? "hub";
      hub.emit("run.secret", { ref: "run/" + run, zone: proof?.sheet.private ? null : spec.zone, by, text: "Used an approved secret.", data: { run } });
      await hub.flushed();
      valid();
    }
    try {
      const argv = Array.isArray(command) ? command : ["/bin/sh", "-c", command];
      reply = await launch.exec(commandPlace, argv, { output(stream, bytes) {
        const clean = (masks[stream] ?? masks.stdout).push(bytes);
        if (clean.length) return chunk(stream, clean);
      } });
    } finally {
      for (const stream of ["stdout", "stderr"]) {
        const tail = masks[stream].end();
        if (tail.length) await chunk(stream, tail);
      }
    }
    valid();
    await launch.quiet();
    await launch.removeResources();
    kept = await evidence(place.cwd, spec.source ? [spec.source, ...spec.keep ?? []] : spec.keep);
    for (const name of Object.keys(kept)) kept[name] = fileMask.file(kept[name]);
    launch.signal.throwIfAborted();
    if (spec.retain && !spec.shared && !place.secret && place.cwd === launch.folder + "/work" && grant.machine === local(hub)) {
      await judge(spec, Object.assign(reply, { output: logbook.buffer().toString(), seconds: (performance.now() - at) / 1000, cut: logbook.cut, kept }));
      if (reply.state === "failed") await retain(hub, run, place.cwd);
    }
  } catch (error) {
    const why = error.why === "wall" ? error.message : error.why ?? error.message;
    const state = hooks.signal.aborted ? "stopped" : over.includes(why) ? "over" : why === "lost" || error.code === "ENOSPC" ? "lost" : "unknown";
    reply = { state, why, toolMissing: error.code === "tool.missing", setupFailed: !place && state !== "stopped" && error.code !== "tool.missing" };
    if (error.lines) logbook.push(Buffer.from(error.lines));
  } finally {
    await (place ?? launch).drop();
  }
  const seconds = (performance.now() - at) / 1000, output = logbook.buffer();
  const result = { ...reply, ...launch.usage, seconds, output: output.toString(), cut: logbook.cut, kept };
  return result;
}

async function perform(hub, request, hooks, controller) {
  const signal = AbortSignal.any([hub.signal, controller.signal, ...hooks.signal ? [hooks.signal] : []]);
  const { command, zone, session, check, proof, origin, key, about, on, by } = request;
  const aboutTask = !request.task && typeof about === "string" && about.startsWith("task/") ? about.slice(5) : null;
  const taskRow = request.task ? hub.tables.task.get(request.task)
    : aboutTask ? (hub.tables.task.get(aboutTask) ?? (/^T(\d+)$/i.test(aboutTask) ? hub.tables.task.first("WHERE number=?", Number(aboutTask.slice(1))) : null)) : null;
  const task = request.task ?? taskRow?.id;
  const label = request.label ?? request.name ?? (check && hub.tables.checks?.get(check)?.name) ?? null;
  const privateWork = !!(taskRow?.private || taskRow?.spec?.private || request.private || proof && hub.tables.proof.get(proof)?.sheet.private);
  const paid = !!request.paid || request.dollars > 0 || request.needs?.dollars > 0;
  const person = request.person ?? hub.person ?? "user";
  const { commit, repo } = request.subject ?? request;
  const needs = { cores: 1, memory: 2, disk: 1, minutes: 10, ...request.needs };
  const env = request.env ?? (check || proof ? "clean" : "here");
  if (Array.isArray(command) ? !command[0] || command.some(word => typeof word !== "string" || word.includes("\0")) :
    !command || typeof command !== "string") fail("usage", "missing command");
  const description = Array.isArray(command) ? JSON.stringify(command) : command;
  if (![needs.cores, needs.memory, needs.minutes, needs.disk].every(n => Number.isFinite(n) && n > 0) || needs.minutes > 1440) fail("usage", "invalid run limits");
  const at = hub.now(), seed = request.seed ?? randomInt(2 ** 31);
  let epoch = request.epoch ?? [1, 1];
  const book = () => {
    const id = hub.tables.run.add({ at, key, command: description, label, person, task, zone, session, about, check, proof, origin, commit, repo,
      seed, needs, env: typeof env === "string" ? env : env.id, state: "waiting", machine: local(hub), home: hub.ledger?.id, epoch });
    hub.emit("run.waiting", { ref: "run/" + id, ...audience(hub, { zone, session, proof, person, task }), data: { task, check, about, epoch } });
    return { id };
  };
  const ticket = hooks.book ? hooks.book(book) : hub.tx(book);
  if (ticket?.[pendingReview]) return ticket;
  const run = ticket.id;
  own(hub).stops.set(run, controller);
  try {
    hooks.onBooked?.(run);
    for (let count = 0; ; count++) {
      let grant, result, attempt, clean = false, backfilled = false;
      try {
        const spec = { ...request, run, env, epoch, person, commit, repo, needs, seed, shared: person !== (hub.person ?? "user") };
        const packet = envelope(hub, spec);
        const target = on ?? needs.on;
        const source = target && !["any", "here", local(hub)].includes(target) ? await attachSource(hub, packet) : null;
        const profile = check ? "check:" + check : "run:" + hash("sha256", JSON.stringify([packet.command, packet.env.id, packet.read.id, zone ?? null]), "hex");
        const serviceCount = Object.keys(packet.env.services ?? {}).length;
        const needPorts = packet.env.net === "none" && !serviceCount && !needs.ports ? 0 : Math.max(10 + serviceCount, needs.ports ?? 0);
        grant = await claim(hub, { run, what: check ? "check" : "run", person, by, zone, task, session, check, epoch, paid, on, needs, private: privateWork,
          walls: packet.env.base, digest: digestOf(packet), profile, noPredict: count > 0, trace: local(hub), env: packet.env.id,
          ports: needPorts }, { signal, tell: hooks.tell });
        backfilled = Boolean(grant.machine === local(hub) && hub.tables.lease.get(grant.lease)?.request?.backfilled);
        if (!same(epoch, grant.epoch)) throw Error("stale reservation");
        change(hub, run, epoch, { state: "preparing", machine: grant.machine, lease: grant.lease, began: hub.now() });
        const phase = ({ state, envd, holds, input, setup }) => {
          if (state === "running") change(hub, run, epoch, { state, envd, holds, input, setup });
        };
        if (grant.machine !== local(hub)) {
          attempt = new AbortController();
          own(hub).attempts.set(grant.lease, attempt);
        }
        const actions = { ...hooks, signal: attempt ? AbortSignal.any([signal, attempt.signal]) : signal, phase };
        result = grant.machine === local(hub) ? await execute(hub, spec, actions, grant) : await remote(hub, grant, packet, actions, source);
        clean = true;
        if (!result.state) await judge(spec, result);
      } catch (error) {
        if (attempt?.signal.aborted && attempt.signal.reason?.lapsed && !signal.aborted) {
          result = { state: "lost", why: "lease lapsed", seconds: 0 };
          clean = true;
        } else {
          result = { state: signal.aborted ? "stopped" : "unknown", why: error.message, seconds: 0 };
        }
      } finally {
        if (grant) own(hub).attempts.delete(grant.lease);
        if (grant && same(epoch, grant.epoch) && !attempt?.signal.reason?.lapsed) {
          const localLease = grant.machine === local(hub) ? hub.tables.lease.get(grant.lease) : null;
          if (grant.machine !== local(hub) || localLease?.run === run && same(localLease.epoch, epoch)) {
            const releasing = grant.release({ clean, peak: { memory: result?.peak }, why: result?.state });
            await (grant.machine !== local(hub) ? releasing.catch(() => {}) : releasing);
          }
        }
      }
      if (signal.aborted) result = { ...result, state: "stopped", why: signal.reason.message };
      const starved = result.why === "time" && !needs.alone && result.cpu < result.seconds * needs.cores / 2 &&
      hub.store.value(`SELECT 1 FROM lease a JOIN lease b ON a.node=b.node AND a.id!=b.id
        WHERE a.id=? AND b.began<a.ended AND (b.ended IS NULL OR b.ended>a.began) LIMIT 1`, grant.lease);
      const underPredicted = backfilled && result.state === "over" && result.why === "memory";
      if (!paid && !count && clean && (result.state === "lost" || starved || underPredicted)) {
        const next = [epoch[0], epoch[1] + 1];
        if (starved) needs.alone = true;
        change(hub, run, epoch, { state: "waiting", epoch: next, lease: null, needs });
        epoch = next;
        continue;
      }
      const { kept = {}, output = "" } = result;
      const holder = "run/" + run;
      const references = Object.create(null);
      try {
        if (output) result.log = await hub.objects.put(Buffer.from(output), { holder });
        for (const [name, bytes] of Object.entries(kept)) references[name] = await hub.objects.put(bytes, { holder });
        const row = finish(hub, run, epoch, { ...result, kept: references });
        return { ...row, kept, output, took: result.took, summary: [row.state, row.why, says(row), span(row.seconds * 1000)].filter(Boolean).join(", ") };
      } finally { hub.objects?.free?.(holder); }
    }
  } finally { own(hub).stops.delete(run); }
}

export function job(hub, request, hooks = {}) {
  const { active } = own(hub);
  const result = perform(hub, request, hooks, new AbortController());
  active.add(result);
  return result.finally(() => active.delete(result));
}

async function command(hub, args, caller, hooks = {}) {
  const { command, cwd, label, on, timeout, needs, read, retain } = args;
  const who = actor(caller);
  const agent = Boolean(who.name && who.name !== who.person);
  const task = args.task ?? who.task;
  const zone = args.zone ?? who.zone ?? (task ? hub.tables.task.get(task)?.zone : undefined);
  if (args.zone && !may(hub, who, "work", args.zone)) fail("right", "work permission is required in " + args.zone);
  const session = hub.tables.session.get(who.name)?.name;
  const person = who.person ?? who.name;
  const placeCwd = !cwd && agent && task && session
    ? hub.tables.place?.first("WHERE task=? AND session=? AND role='work' AND state='active' ORDER BY created DESC", task, session)?.cwd
    : undefined;
  const effectiveCwd = cwd ?? placeCwd;
  const callerMachine = !on && who.trust === "member" && who.end ? hub.tables.resource.get(who.end) : null;
  const defaultTarget = callerMachine?.kind === "machine" && callerMachine.person === person && !["away", "off"].includes(callerMachine.state)
    ? callerMachine.id : undefined;
  const target = on === "here" ? local(hub) : on === "any" ? undefined : (on ?? defaultTarget);
  const targetId = target ?? local(hub);
  const machine = hub.tables.resource.get(targetId);
  if (target && machine && machine.kind !== "machine")
    fail("usage", target + " is a " + machine.kind + ", not a machine; use --on " + machine.node + " and choose the environment with --env");
  const remoteTarget = Boolean(target && target !== local(hub));
  const repo = zone && hub.tables.repo?.first("WHERE zone=?", zone);
  const taskRow = task && hub.tables.task.get(task);
  const commit = taskRow?.spec?.subject?.commit ?? taskRow?.spec?.commit ?? repo?.trunk_tip;
  const ownedTarget = !machine || (targetId === local(hub)
    ? hub.modules.resource.isOwner(hub, person, false)
    : machine.person === person);
  const hasWorkDir = Boolean(effectiveCwd && fs.existsSync(effectiveCwd));
  const defaultEnv = agent
    ? (remoteTarget || !ownedTarget ? "clean" : hasWorkDir ? "work" : commit ? "clean" : "folder")
    : (who.trust === "member" ? "clean" : "here");
  const env = typeof args.env === "string" ? args.env : defaultEnv;
  if (/(?:^|:)here(?:@|$)/.test(env) && (remoteTarget || who.role !== "user" || who.trust && who.trust !== "own"))
    fail(remoteTarget ? "usage" : "right", remoteTarget ? "remote runs require a clean or container environment" : "here requires the local owner");
  const runNeeds = { cores: 1, memory: 2, disk: 1, minutes: (timeout ?? 600) / 60, ...needs };
  let resolved;
  try { resolved = environment(hub, env, zone); }
  catch (error) { fail("usage", error.message); }
  if (resolved.base === "work") {
    if (!agent) fail("usage", "work environment is for agents; use --env here, clean or folder");
    if (!hasWorkDir) fail("state", "work environment requires an assigned checkout; pass --env clean or --env folder");
  }
  if (remoteTarget) {
    if (!machine) fail("missing", "no such machine: " + target);
    if (machine.state === "away") fail("away", target + " is offline");
    if (machine.state === "off") fail("state", target + " is off");
    if (!["clean", "container"].includes(resolved.base))
      fail("usage", "remote runs require a clean or container environment");
  }
  if (!ownedTarget) {
    if (!["clean", "container"].includes(resolved.base))
      fail("usage", "shared machines require a clean or container environment");
    const share = loan(hub, machine, { person, zone, private: taskRow?.private || taskRow?.spec?.private, request: { walls: resolved.base, limit: runNeeds.minutes * 60000 } });
    if (!share) fail("right", targetId + " is not lent to you");
    if (["cores", "memory", "disk", "gpu"].some(k => runNeeds[k] != null && (Object.hasOwn(share.most, k) || k === "gpu") && runNeeds[k] > (share.most[k] ?? 0)))
      fail("right", targetId + " is not lent for those amounts");
  }
  if (remoteTarget && !commit) fail("state", "remote runs require a repository with a committed trunk");
  const tell = agent && hooks.tell ? row => { if (row.wait) hooks.tell(row); } : hooks.tell;
  const book = resolved.secrets?.length && agent
    ? insert => caller.commit(insert,
      { command, env: resolved.id, digest: resolved.digest, task, zone, commit, on: on ?? defaultTarget, secrets: resolved.secrets })
    : null;
  const result = await job(hub, { command, cwd: effectiveCwd, label, on: on ?? defaultTarget, task, zone, session, person, agent, env: resolved.id, retain, repo: repo?.id, commit,
    read: read ?? "tests", needs: needs ?? { minutes: (timeout ?? 600) / 60 } }, { ...hooks, tell, book });
  if (result?.[pendingReview]) return result;
  if (!agent) {
    const size = Buffer.byteLength(result.output);
    return size <= EXCERPT ? result : { ...result, output: Buffer.from(result.output).subarray(-EXCERPT).toString(), outputFrom: size - EXCERPT };
  }
  const source = "run:" + result.id;
  let tainted = false;
  const filter = text => {
    if (!text) return "";
    const bytes = Buffer.from(text);
    const bounded = bytes.length > 64000 ? bytes.subarray(-64000).toString() : text;
    if (!bounded.trim()) return bounded;
    const answer = screen(hub, { text: bounded, where: "run", from: who, source, zone: result.zone });
    if (answer.action === "hold" || answer.action === "refuse") tainted = true;
    return cut(bounded, answer);
  };
  const output = filter(result.output);
  const why = result.why ? filter(result.why) : result.why;
  const kept = Object.fromEntries(Object.entries(result.kept ?? {}).map(([name, bytes]) =>
    [name, Buffer.isBuffer(bytes) && !bytes.includes(0) ? Buffer.from(filter(bytes.toString())) : bytes]));
  hub.tx(() => recordRead(hub, who, { via: source, how: "run", origin: result.origin ?? (tainted ? 0 : null), zone: result.zone }));
  if (output && hooks.tell) await hooks.tell({ stdout: Buffer.from(output).toString("base64") });
  const summary = [result.state, why, says(result), span(result.seconds * 1000)].filter(Boolean).join(", ");
  return { ...result, output, kept, why, summary };
}

async function trial(hub, { id, zone, on }, caller) {
  const person = caller.person ?? caller.name;
  const callerMachine = !on && caller.trust === "member" && caller.end ? hub.tables.resource.get(caller.end) : null;
  const target = on ?? (callerMachine?.kind === "machine" && callerMachine.person === person && !["away", "off"].includes(callerMachine.state)
    ? callerMachine.id : undefined);
  const repo = zone && hub.tables.repo?.first("WHERE zone=?", zone);
  const spec = { env: id, zone, on: target, command: ":", trial: {}, repo: repo?.id, commit: repo?.trunk_tip,
    person, read: "exit" };
  const seen = [];
  for (let i = 0; i < 2; i++) {
    let manifest;
    const run = await job(hub, spec, { signal: caller.signal, observed: value => { manifest = value; } });
    if (run.state !== "passed" || !manifest) fail("state", run.why ?? "environment trial unavailable");
    seen.push({ manifest, envd: run.envd, holds: run.holds, seconds: run.setup });
  }
  return { ...seen[0], same: seen[0].manifest === seen[1].manifest && seen[0].envd === seen[1].envd };
}

const rowOf = (r, { owner }) => owner ? r : { id: r.id, at: r.at, state: r.state, label: r.held ? undefined : r.label,
  machine: r.machine, task: r.task, zone: r.zone, seconds: r.seconds, passed: r.passed, failed: r.failed, skipped: r.skipped };

function stopRun(hub, value, why) {
  const id = runID(value), controller = own(hub).stops.get(id);
  if (!controller || controller.signal.aborted || !live.includes(hub.tables.run.get(id)?.state)) return false;
  hub.after(() => { if (own(hub).stops.get(id) === controller) controller.abort(Error(why)); });
  return true;
}

/** Requeues a repeatable unpaid remote run after its lease lapses; paid or once runs wait for their original ID. */
function requeueLapsed(hub, lease) {
  const row = lease?.run != null && hub.tables.run.get(lease.run);
  if (!row || !live.includes(row.state) || row.lease !== lease.id || !same(row.epoch, lease.epoch)) return false;
  if (lease.request?.paid || lease.allot?.dollars > 0 || row.needs?.dollars > 0 || lease.request?.once) return false;
  const attempt = own(hub).attempts.get(lease.id);
  if (attempt) {
    hub.after(() => { if (own(hub).attempts.get(lease.id) === attempt) attempt.abort(Object.assign(Error("lease lapsed"), { lapsed: true })); });
    return true;
  }
  if (hub.ledger && (row.home ?? hub.ledger.seed) !== hub.ledger.id) return false;
  const next = [row.epoch[0], row.epoch[1] + 1];
  change(hub, row.id, row.epoch, { state: "waiting", epoch: next, lease: null });
  return true;
}

function runID(value) {
  const id = Number(String(value).replace(/^R/, ""));
  if (!Number.isSafeInteger(id) || id < 1) fail("usage", "invalid run");
  return id;
}

/** How many bytes of an output one read gives at most, and how many of the tests that failed have their names in the answer. */
const EXCERPT = 64_000, NAMES = 20;
async function show(hub, { id, log, tail, from }, view) {
  if (hub.access && log) return hub.runExcerpt({ id, from, tail });
  const window = view.name ? through(hub, view) : hub;
  const row = window.tables.run.get(runID(id));
  if (!row || !view.name && !view.owner && view.zone && view.zone !== row.zone) fail("missing", "no such run");
  const data = rowOf(row, view), agent = view.name && view.name !== view.person;
  const ownLog = row.zone == null && view.name && row.person === view.person && view.name === view.person;
  const readsLog = hub.access ? Boolean(row.log) : view.owner || ownLog || Boolean(view.name) && may(window, view, "work", row.zone);
  if (!log) {
    // an agent reads names out of the output as part of the log only, where they are screened
    if (row.state !== "failed" || !row.log || !readsLog || agent || !hub.objects.info(row.log)) return data;
    const { output } = await show(hub, { id: row.id, log: true, tail: EXCERPT }, view);
    return { ...data, failing: failing(output).slice(0, NAMES) };
  }
  if (!readsLog) fail("right", "run log needs work permission");
  if (!row.log) fail("missing", "run log unavailable");
  if (from != null && (!Number.isSafeInteger(from) || from < 0) || tail != null && (!Number.isSafeInteger(tail) || tail < 1))
    fail("usage", "invalid log offset");
  const size = hub.objects.info(row.log)?.bytes;
  if (size == null) fail("missing", "run log unavailable");
  const endFirst = tail || (agent || row.cut) && from == null;
  const start = endFirst ? Math.max(0, size - Math.min(tail ?? (agent ? 8192 : EXCERPT), EXCERPT)) : Math.min(size, from ?? 0);
  const end = Math.min(size, start + EXCERPT);
  const bytes = Buffer.concat(await Array.fromAsync(hub.objects.stream(row.log, { from: start, to: end })));
  if (window.tables.run.get(row.id)?.log !== row.log) fail("missing", "no such run");
  let output = bytes.toString();
  if (agent) {
    const source = "run:" + row.id;
    if (output.trim()) output = cut(output, screen(hub, { text: output, where: "run", from: view, source, zone: row.zone }));
    hub.tx(() => recordRead(hub, view, { via: source, how: "excerpt", origin: row.origin, zone: row.zone }));
  }
  return { ...data, output };
}

const actor = caller => caller.name === "user" && caller.role === "user" && !caller.person ? owner : caller;
const runRow = r => ["R" + r.id, r.state, r.label || r.task || r.zone, says(r), r.seconds != null && span(r.seconds * 1000)].filter(Boolean);

export function runsOf(hub, args, view, continuation = false) {
  const { task, state, session, before, limit = 60 } = args;
  const { where, values, and } = scope("runs", args);
  for (const [key, value] of Object.entries({ task, state, session })) if (value) and(`${key} = ?`, value);
  if (before != null) {
    if (!/^[1-9]\d*$/.test(String(before)) || !Number.isSafeInteger(Number(before))) fail("usage", "invalid run page");
    and("id < ?", Number(before));
  }
  return hub.tables.run.all(`WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`,
    ...values, pageSize(limit) + Number(continuation)).map(r => rowOf(r, view));
}

export function testsOf(hub, args) {
  const { where, values } = scope("runs", args);
  return hub.store.all(`SELECT zone, state, count(*) AS n, sum(passed) AS passed, sum(failed) AS failed
    FROM run WHERE ${where.join(" AND ")} GROUP BY zone, state`, ...values);
}

export const run = {
  name: "run", skill: "swarm-verify", needs: ["resource", "env", "type", "dispatch", "human"], job, claim, command, stopRun, requeueLapsed,
  audits: {
    expired: {
      find: (hub, limit) => hub.tables.run.all(`WHERE state IN ('preparing','running') AND era IS NULL AND machine=?
        AND began + json_extract(needs,'$.minutes') * 60000 < ? AND epoch IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM lease WHERE id=run.lease AND ended IS NULL) LIMIT ?`, local(hub), hub.now(), limit),
      mend(hub, [row]) {
        if (own(hub).stops.has(row.id) || !hub.mine("run/" + row.id)) return false;
        finish(hub, row.id, row.epoch, { state: "lost", seconds: (hub.now() - row.began) / 1000, why: "expired" });
      }
    }
  },
  types(hub) { expose(hub, "R", publicRun); },
  excerpt: (hub, { id, from, tail }, who) => show(hub, { id, from, tail, log: true }, who),
  events: {
    "run.secret": { keep: "year", data: "run:int" },
    ...Object.fromEntries("waiting preparing started passed failed unknown over lost stopped".split(" ").map(name =>
      ["run." + name, { keep: "year", data: "about check why seconds:num passed:int failed:int" }]))
  },
  on: {
    "share.dropped"(hub, { ref, data }) {
      if (!data.now) return;
      const id = Number(ref.slice("share/".length));
      for (const lease of hub.tables.lease.all("WHERE ended IS NULL AND share IS NOT NULL AND run IS NOT NULL")) {
        if (lease.share[data.resource] !== id) continue;
        for (const work of hub.live.executions?.values() ?? []) {
          if (work.lease === lease.id) hub.after(() => work.controller.abort(Error("share revoked")));
        }
        if (!lease.request.remote) stopRun(hub, lease.run, "share revoked");
      }
    },
    "halt.on": { run(hub, event) {
      const why = event.data?.why || "halted";
      for (const row of hub.tables.run.all("WHERE state IN ('waiting','preparing','running') AND era IS NULL")) {
        if (hub.modules.human.halted(hub, { agent: row.session, task: row.task, zone: row.zone, person: row.person }).length) {
          stopRun(hub, row.id, why);
        }
      }
    } }
  },
  digests: ["run.log", "run_file.digest"],
  handles: { run: { id: r => "R" + r.id, place: (row, caller) => row.zone ?? (row.person === caller?.person ? undefined : "*"), find: (window, word) => /^R?[1-9]\d*$/.test(String(word)) ? window.tables.run.get(Number(String(word).replace(/^R/, ""))) : undefined } },
  settings: { packageSources: { global: true, value: clean.rules.sources, say: "registry hosts available only during setup" } },
  check(hub, verb, args, caller) {
    if (verb.name === "set" && args.name === "packageSources" && args.value !== undefined) {
      if (!may(hub, caller, "admin", "*")) fail("right", "only an administrator may change package sources");
      let list;
      try { list = JSON.parse(args.value); } catch { fail("usage", "expected a list of package hosts"); }
      if (!Array.isArray(list) || list.some(host => typeof host !== "string" || !/^[a-z0-9.-]+$/.test(host))) fail("usage", "expected a list of package hosts");
    }
  },
  sql: `CREATE TABLE IF NOT EXISTS run (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, command TEXT, label TEXT, machine TEXT NOT NULL DEFAULT 'here', weight INTEGER, task TEXT, zone TEXT, session TEXT,
    state TEXT NOT NULL, code INTEGER, seconds REAL, passed INTEGER, failed INTEGER, skipped INTEGER, log TEXT, held INTEGER, era TEXT, home TEXT,
    key TEXT, began INTEGER, ended INTEGER, expires INTEGER, person TEXT, proof INTEGER, "check" INTEGER, about TEXT, repo TEXT, "commit" TEXT, input TEXT, env TEXT, envd TEXT,
    needs TEXT, lease TEXT, epoch TEXT, setup REAL, signal TEXT, why TEXT, holds TEXT, peak REAL, cpu REAL, disk REAL, facts TEXT, kept TEXT, cut INTEGER, seed INTEGER, origin INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS run_key ON run(key) WHERE key IS NOT NULL;
  CREATE INDEX IF NOT EXISTS run_waiting ON run(at,id) WHERE state='waiting';
  CREATE INDEX IF NOT EXISTS run_active ON run(state,id) WHERE state IN ('waiting','preparing','running') AND era IS NULL;
  CREATE INDEX IF NOT EXISTS run_expiry ON run(expires) WHERE expires IS NOT NULL;
  CREATE INDEX IF NOT EXISTS run_at ON run(at);
  CREATE INDEX IF NOT EXISTS run_era ON run(era, id);
  CREATE INDEX IF NOT EXISTS run_task ON run(task);
  CREATE TABLE IF NOT EXISTS run_file (
    run_id INTEGER NOT NULL, digest TEXT NOT NULL, zone TEXT, person TEXT, PRIMARY KEY(run_id, digest)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS run_file_digest ON run_file(digest);
  CREATE TRIGGER IF NOT EXISTS run_file_add AFTER INSERT ON run WHEN new.kept IS NOT NULL BEGIN
    INSERT INTO run_file SELECT DISTINCT new.id, value, new.zone, new.person FROM json_each(new.kept);
  END;
  CREATE TRIGGER IF NOT EXISTS run_file_set AFTER UPDATE OF kept,zone,person ON run BEGIN
    DELETE FROM run_file WHERE run_id=old.id;
    INSERT INTO run_file SELECT DISTINCT new.id, value, new.zone, new.person FROM json_each(new.kept);
  END;
  CREATE TRIGGER IF NOT EXISTS run_file_drop AFTER DELETE ON run BEGIN
    DELETE FROM run_file WHERE run_id=old.id;
  END;`,
  tables: {
    run: { json: ["needs", "epoch", "holds", "facts", "kept"], writer: "zone", home: (hub, row) => row.zone ?? "",
      sees: `(zone IN (SELECT zone FROM reach) OR (zone IS NULL AND person IN (SELECT name FROM me)))
        AND (proof IS NULL OR proof IN (SELECT id FROM proof))
        AND (task IS NULL OR task IN (SELECT id FROM task))`,
      hides: { log: "zone IN (SELECT zone FROM reach WHERE level>=3) OR (zone IS NULL AND person IN (SELECT name FROM me))", kept: "work", command: "work", label: "work", lease: "never", key: "never" } },
    run_file: { local: true, key: "run_id",
      sees: `run_id IN (SELECT id FROM run) AND (zone IN (SELECT zone FROM reach WHERE level>=3)
        OR (zone IS NULL AND person IN (SELECT name FROM me)))` }
  },
  verbs: {
    run: { at: home, right: "work", waits: true, far: act => !!act.secrets?.length, say: "Run a command with the declared limits", eg: ["swarm run 'node --test'"],
      boards: {
        env: Object.assign((w, word) => { w.modules.env.types(w); return word.includes("/") ? word : "env/" + word; }, { board: "env" }),
        read: Object.assign((w, word) => { w.modules.check?.types(w); return word.includes("/") ? word : "check/" + word; }, { board: "check" })
      },
      args: "<command:text...> --zone:zone --task:task --label:text --env:type --on:resource --cores:num=1 --memory:num=2 --minutes:num=10 --read:type=tests --keep?",
      about: { env: "Environment to use (default: here for local owner; work, clean or folder for agents)", on: "Machine resource to run on (see swarm resource list)", read: "Output reader type (for example tests or exit)", keep: "Retain the run workspace on failure" },
      async run(hub, { cores, memory, minutes, keep, ...args }, caller) {
        return command(hub, { ...args, cwd: caller.cwd, retain: keep, needs: { cores, memory, minutes } }, caller,
          { signal: caller.signal, tell: caller.tell });
      } },
    "env.try": { at: home, right: "work", waits: true, eg: ["swarm env try folder"], say: "compare two fresh setup manifests",
      boards: { id: Object.assign((w, word) => { w.modules.env.types(w); return word.includes("/") ? word : "env/" + word; }, { board: "env" }) },
      args: "<id:type> --zone:zone --on:resource", run: trial },
    "env.clear": { at: "here", right: "own", waits: true, eg: ["swarm env clear --older 30d"], say: "clear unused package caches on this machine", args: "--older:span",
      async run(hub, { older = 0 }, caller) {
        localOwner(caller);
        return sweep(cache, { older: hub.now() - older });
      } },
    "run.stop": { at: (hub, { id }) => hub.tables.run.get(runID(id))?.home ?? hub.ledger.name, right: "work", eg: ["swarm run stop R4 'Wrong input'"], args: "<id:run> <why:text...>", say: "stop a waiting or running command",
      run(hub, { id, why }, caller) {
        id = runID(id);
        const who = actor(caller), row = through(hub, who).tables.run.get(id);
        if (!row || who.person !== row.person && !may(hub, who, "lead", row.zone ?? "*")) fail("missing", "no such run");
        if (!stopRun(hub, id, why)) fail("state", "run is not active");
        return "stopped";
      } },
  },
  rows: { run: (hub, id, view) => { const r = hub.tables.run.get(Number(id)); return r && rowOf(r, view); } },
  reads: {
    run: { command: "run.show", words: r => [runRow(r).join("  "), r.why, r.output].filter(Boolean).join("\n"), right: "see", say: "Read one run and a bounded log excerpt", about: { from: "Offset in the run log to start reading from" }, args: "<id:run> --log? --tail:int --from:int",
      eg: ["swarm run show R4 --log"], run: show },
    places: { command: "env.show", right: "own", say: "Show local environment caches", args: "--on:resource", eg: ["swarm env show"],
      async run(hub, { on }, view) {
      if (!view.owner || on && on !== local(hub)) fail("right", "local owner required");
      return { caches: await sweep(cache, { list: true }), retained: await retained(hub), runs: hub.tables.run.all("WHERE machine=? AND state IN ('preparing','running')", local(hub)).map(row => row.id) };
    } },
    runs: { command: "run.list", row: runRow, right: "see", say: "List command runs and their results", args: "FILTERS --task:task --state",
      kinds: ["waiting", "preparing", "running", "lost", "stopped", "unknown", "over", "failed", "passed"],
      eg: ["swarm run list --state failed"], run(hub, args, view) {
      const rows = runsOf(hub, { ...args, from: args.since, to: args.until, before: args.page }, view, true);
      return page(rows, { limit: pageSize(args.limit), cursorAfter: row => String(row.id) });
    } },
  },
  async stop(hub) { await Promise.allSettled(own(hub).active); },
  async start(hub) {
    if (hub.answer) listen(hub, execute);
    expire(hub, hub.now());
    await retained(hub);
    if (hub.closing) return;
    for (const row of hub.tables.run.all("WHERE state IN ('waiting','preparing','running') AND era IS NULL")) {
      if (hub.ledger && (row.home ?? hub.ledger.seed) !== hub.ledger.id) continue;
      const epoch = row.epoch ?? [1, 1];
      if (!row.epoch) hub.tables.run.set(row.id, { epoch });
      if (row.lease && row.machine === local(hub)) {
        await recover(places, { run: row.id, lease: row.lease, epoch });
        await hub.modules.resource.release(hub, row.lease, { clean: true, why: "restart" });
      }
      finish(hub, row.id, epoch, { state: "lost", seconds: 0, why: "restart" });
    }
  }
};
