import { fail } from "../../core/answer.mjs";
import { clock } from "../../core/text.mjs";
import { localOwner } from "../../core/rights.mjs";
import { alive, bootID, identity } from "../../host/identity.mjs";
import { stop } from "../../host/process.mjs";
import { claim, transfer, relinquish } from "../../host/writer.mjs";
import path from "node:path";
import { wallEnv } from "../env/walls.mjs";
import { adapter, configEnv } from "../../harness/index.mjs";
import { expire } from "./ask.mjs";
import { runtime, doorFor } from "./runtime.mjs";
import { advance } from "./agent.mjs";
import { acknowledge, receive } from "./report.mjs";

function access(hub, name, caller) {
  localOwner(caller);
  const s = hub.tables.session.get(name);
  if (!s || s.origin !== "hub" || s.ended || s.person && s.person !== "user" ||
      s.machine !== (hub.ledger?.id ?? "here")) fail("missing", "no local agent");
  return s;
}

export async function firstVisit(hub, adapter, options, caller) {
  if (!adapter.can.screen || !adapter.screen) fail("state", "this harness has no native interface");
  const shifts = runtime(hub);
  const s = hub.modules.session.open(hub, { ...options, native: true, person: caller.person }, caller.name, caller);
  const ref = { session: s.name, n: s.shift }, row = shifts.get(ref);
  let claimed = false;
  try {
    claimed = claim(shifts.home, row.writer, shifts.owner(row));
    if (!claimed) fail("clash", "conversation already in use");
    const plan = await shifts.prepare(s, row, caller.signal);
    row.cwd = plan.cwd;
    row.lease = plan.lease;
    shifts.save(row);
    const door = plan.door ?? await doorFor(hub, s.name);
    const init = adapter.screen({ ...s, ...plan.limits, folder: plan.folder, cwd: row.cwd,
      fresh: row.request.fresh, talk: row.request.fresh ? null : row.talk }, plan.kit);
    if (init.files) hub.modules.session.putKit(plan.folder, init.files);
    const argv = plan.program ? [plan.program, ...init.argv.slice(1)] : init.argv;
    const wrapped = plan.wrap ? plan.wrap(argv) : argv;
    const env = wallEnv(wrapped, { ...plan.env, ...init.env, SWARM_DOOR: door, SWARM_SHIFT: s.name + "/" + s.shift, SWARM_LEASE: plan.lease });
    await hub.flushed();
    return { name: s.name, shift: s.shift, argv: wrapped, cwd: row.cwd, env };
  } catch (error) {
    if (claimed) relinquish(shifts.home, row.writer, shifts.owner(row));
    await shifts.release(row);
    shifts.save({ ...row, state: "closed", ended: hub.now(), released: hub.now() });
    hub.tables.session.set(s.name, { state: "idle" });
    hub.count("visit.failed", 1, { zone: s.zone });
    hub.modules.session.close(hub, s.name, "native visit failed");
    throw error;
  }
}

function launchPlan(hub, a, s, row, shift) {
  const dir = hub.tables.harness.get(a.id)?.dir;
  const { argv, env } = a.screen({ ...s, ...(a.id === "pi" && dir ? { piHome: dir } : {}), talk: row.talk, cwd: row.cwd }, {});
  const base = configEnv(a.id, dir, { PATH: process.env.PATH, HOME: process.env.HOME,
    ...(process.env.USER && { USER: process.env.USER }),
    ...(process.env.CLAUDE_CONFIG_DIR && { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }),
    ...(process.env.CODEX_HOME && { CODEX_HOME: process.env.CODEX_HOME }),
    SWARM_ROOT: process.env.SWARM_ROOT, SWARM_SHIFT: s.name + "/" + shift, SWARM_LEASE: row.lease });
  return { name: s.name, argv, cwd: row.cwd, env: { ...env, ...base }, shift };
}

export async function visit(hub, { name, now = false, via = "terminal" }, caller) {
  const s = access(hub, name, caller), shifts = hub.live.shifts, a = adapter(hub, s.harness);
  if (!a.can.screen || !a.screen) fail("state", "this harness has no native interface; use swarm watch {name}", { name });
  if (!["web", "terminal"].includes(via)) fail("usage", "unknown visit surface");
  const ref = { session: name, n: s.shift }, previous = shifts.get(ref);
  const replace = s.state === "visited" && now && previous?.kind === "visit" && previous.by === caller.name;
  if (s.state === "visited" && !replace) fail("state", "{name} has an active visit in the {surface} since {at}; leave there first, or use --now",
    { name, surface: previous?.via ?? "terminal", at: clock(previous?.began ?? s.moved) });
  if (previous?.state === "visiting" || previous?.state === "closing") fail("state", "visit already reserved");
  if (!previous?.talk) fail("state", "wait for the conversation to open");
  if (!now && previous.seen?.step && !s.ask && s.state !== "blocked") fail("state", "wait for the step or use --now");
  const n = s.shift + 1, next = { session: name, n };
  let plan;
  const install = old => {
    const current = access(hub, name, caller);
    if (current.shift !== ref.n || current.state === "visited") fail("state", "visit already reserved");
    const hDir = hub.tables.harness.get(a.id)?.dir;
    const recOpts = hDir && a.id === "claude" ? { dir: path.join(hDir, "projects") } : undefined;
    const seen = a.record ? a.record(old.talk, old.seen?.cursor ?? 0, recOpts).next : null;
    plan = launchPlan(hub, a, current, old, n);
    hub.store.run(`INSERT INTO shift(session,n,kind,state,harness,account,model,talk,cwd,writer,boot,lease,task,slot,epoch,
      seen,via,by,began,outbox,request) VALUES(?,?,'visit','opening',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'[]',?)`,
    name, n, s.harness, old.account, old.model, old.talk, old.cwd, old.writer, bootID(), old.lease, old.task, old.slot,
    JSON.stringify(old.epoch), JSON.stringify({ cursor: seen }), via, caller.name, hub.now(),
    JSON.stringify(replace ? { ...old.request, program: old.request?.program ?? (old.request?.native ? old.n : null) } : { program: previous.ended == null ? previous.n : null, interrupted: s.state === "working", held: !!s.held || s.state === "held" }));
    expire(hub, name, old.n);
    hub.tables.session.set(name, { state: "visited", shift: n, ask: null });
    hub.emit("session.visited", { by: caller.name, zone: s.zone, ref: "session/" + name,
      data: { who: name, from: s.state, via } });
  };
  if (previous.ended != null) {
    if (!claim(shifts.home, previous.writer, shifts.owner(next))) fail("clash", "conversation already in use");
    try { hub.tx(() => install(previous)); }
    catch (error) {
      relinquish(shifts.home, previous.writer, shifts.owner(next));
      throw error;
    }
  } else {
    shifts.save({ ...previous, state: "visiting" });
    if (replace) {
      try {
        if (previous.pid) await stop(null, previous);
        await back(hub, { name, shift: previous.n }, caller, install);
      } catch (error) {
        if (shifts.get(ref).ended == null) shifts.save(previous);
        throw error;
      }
    } else await shifts.close(ref, "visit", install);
    transfer(shifts.home, previous.writer, shifts.owner(previous), shifts.owner(next));
  }
  await hub.flushed();
  return plan;
}

export async function register(hub, { name, shift, pid, pgid, group, born }, caller) {
  const shifts = hub.live.shifts, ref = { session: name, n: shift };
  const verified = hub.tx(() => {
    const s = access(hub, name, caller), row = shifts.get(ref);
    if (s.shift !== shift || s.state !== "visited" || row?.state !== "opening" || row.kind !== "visit" || row.pid ||
        row.by !== caller.name || !Number.isSafeInteger(pid) || pid <= 1) return false;
    const current = identity(pid);
    if (!current || (pgid ?? group) !== pid || current.group !== pid || current.born !== born) return false;
    if (!claim(shifts.home, row.writer, shifts.owner(row))) return false;
    shifts.save({ ...row, ...current, state: "running", opened: hub.now() });
    return current;
  });
  if (!verified) return { go: false };
  await hub.flushed();
  const row = shifts.get(ref);
  return { go: row?.state === "running" && row.pid === pid && access(hub, name, caller).shift === shift && alive(verified) };
}

export async function back(hub, { name, shift }, caller, install) {
  const s = access(hub, name, caller), shifts = hub.live.shifts, ref = { session: name, n: shift };
  const row = shifts.get(ref);
  if (row?.kind !== "visit" || row.by !== caller.name) fail("missing", "no such visit");
  if (row.ended != null || !install && row.state === "visiting") return { ok: true };
  if (s.shift !== shift || row.pid && alive(row)) fail("state", "the visit is still active");
  const a = adapter(hub, row.harness), hDir = hub.tables.harness.get(row.harness)?.dir;
  const recOpts = hDir && a.id === "claude" ? { dir: path.join(hDir, "projects") } : undefined;
  const record = row.talk && a.record?.(row.talk, row.seen?.cursor ?? 0, recOpts);
  const held = !!(row.request?.held || s.held || hub.modules.human?.halted?.(hub, s)?.length);
  const state = held ? "held" : "idle";
  hub.tx(() => {
    const end = advance({ ...row, machine: s.machine, person: s.person }, {
      end: () => ({ facts: record?.facts ?? [] })
    }, { lines: [], offset: row.read, gone: 0 }, hub.now());
    if (!end) fail("large", "visit report is too large");
    const message = JSON.parse(end.report.flight);
    if (!record) { message.said = null; message.unknown = true; }
    const cursor = { ...s, lease: row.lease, task: row.task, slot: row.slot, epoch: row.epoch };
    const { ack } = receive(cursor, message, s.machine, report => shifts.take(s, report, end));
    if (!ack || !acknowledge(end, ack)) throw Error("visit report gap");
    shifts.save({ ...end, ended: hub.now(), released: install ? hub.now() : null, state: "closed", seen: { cursor: record?.next } });
    hub.tables.session.set(name, { state, reported: cursor.reported, reportedFinal: cursor.reportedFinal });
    hub.emit("session.back", { by: caller.name, zone: s.zone, ref: "session/" + name,
      data: { who: name, ms: hub.now() - row.began, said: record?.facts.length ?? null } });
    if (install) install(shifts.get(ref));
  });
  await hub.flushed();
  if (install) return;
  relinquish(shifts.home, row.writer, shifts.owner(row));
  await shifts.release(row);
  hub.store.run("UPDATE shift SET released=? WHERE session=? AND n=?", hub.now(), name, shift);
  const task = s.task && hub.tables.task.get(s.task);
  if (row.request.native && (!task || ["done", "dropped"].includes(task.state))) {
    hub.modules.session.close(hub, name, "native visit ended");
  } else if (!held && (row.request.interrupted || s.task || row.request.mail)) {
    hub.modules.session.go(hub, name);
  }
  return { ok: true, state };
}
