import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root, kernel, person } from "./kernel.mjs";
import { Shifts } from "../modules/session/shift.mjs";
import { claim, relinquish } from "../host/writer.mjs";
import { register, visit, back } from "../modules/session/visit.mjs";
import { window } from "../host/window.mjs";
import { attach } from "../surface/attach.mjs";
import { enter } from "../modules/session/own.mjs";
import { trackProcess } from "./cleanup.mjs";

const owner = { name: "user", role: "user", person: "user", proof: "terminal" };
const setup = (t, name) => {
  const hub = kernel(t), reports = [];
  hub.order = () => { throw Error("must not start while held"); };
  const shifts = hub.live.shifts = new Shifts(hub, { state: path.join(root, "state"), home: root, board: root,
    allowed: s => !s.held, take: (s, report) => reports.push(report), release: async () => {} });
  const s = person(hub, name, { origin: "hub", state: "held", held: 1, shift: 1, harness: "play", reported: [1, 5], reportedFinal: true });
  const writer = shifts.writer(s, name);
  fs.mkdirSync(path.join(root, "agents", name), { recursive: true });
  fs.writeFileSync(path.join(root, "agents", name, "play.jsonl"), JSON.stringify({ who: "person", text: "before" }) + "\n");
  hub.store.run(`INSERT INTO shift(session,n,kind,state,writer,harness,talk,cwd,began,ended,released)
    VALUES(?,1,'program','closed',?,'play',?,?,1,2,2)`, name, writer, name, root);
  return { hub, s, writer, reports };
};

test("J8 visit, gated child, handback and retained halt: the old conversation is never replayed", { timeout: 5000 }, async t => {
  const name = "visitor", { hub, writer, reports } = setup(t, name);
  await assert.rejects(visit(hub, { name, via: "web" }, { ...owner, outside: true }), /owner/);
  const plan = await visit(hub, { name, via: "terminal" }, owner);
  assert.equal(plan.shift, 2);
  assert.ok(!claim(root, writer, { board: "other", session: name, n: 1 }));
  await assert.rejects(visit(hub, { name, via: "web" }, owner), /visit/);
  const child = window({ ...plan, env: { SWARM_ROOT: root, PATH: process.env.PATH }, stdio: ["pipe","pipe","pipe"] });
  trackProcess(child.claim, t);
  t.after(() => child.cancel());
  child.process.stdout.resume();
  const failed = await register(hub, { name, shift: 1, ...child.claim }, owner);
  assert.equal(failed.go, false);
  const result = await register(hub, { name, shift: plan.shift, ...child.claim }, owner);
  assert.equal(result.go, true);
  await assert.rejects(back(hub, { name, shift: plan.shift }, owner), /still/);
  child.release();
  child.process.stdin.end("one new sentence\n/exit\n");
  assert.equal(await child.done, 0);
  await back(hub, { name, shift: plan.shift }, owner);
  assert.equal(hub.tables.session.get(name).state, "held");
  assert.equal(hub.tables.session.get(name).held, 1);
  assert.deepEqual(reports.map(r => r.said), ["one new sentence"]);
  await back(hub, { name, shift: plan.shift }, owner);
  assert.equal(reports.length, 1);
  const other = { board: "other", session: name, n: 1 };
  assert.equal(claim(root, writer, other), true);
  relinquish(root, writer, other);
});

test("J8 a visit child loses the gate before registration and never executes", { timeout: 3000 }, async () => {
  const marker = path.join(root, "executed");
  const w = window({ argv: ["/bin/sh", "-c", 'echo yes > "$1"', "test", marker], cwd: root, stdio: ["ignore","ignore","ignore"] });
  await w.cancel();
  assert.notEqual(await w.done, 0);
  assert.equal(fs.existsSync(marker), false);
});

test("J8 terminal client waits for registration before exec, always hands back, and cannot invent an external session", async t => {
  const hub = kernel(t);
  const bad = { harness: "pi", talk: "made-up", name: "someone", zone: "core" };
  for (const caller of [{ ...owner, trust: "outside" }, { ...owner, trust: "own", proof: "device" }])
    await assert.rejects(enter(hub, bad, caller), /terminal/);
  const events = [], abort = new AbortController();
  const client = { signal: abort.signal, async do(method, args) {
    events.push(method);
    if (method === "agent.visit") return { name: args.name, shift: 3, cwd: root, argv: [process.execPath, "-e", "process.exitCode=6"] };
    assert.equal(args.shift, 3);
    if (method === "agent.register") {
      assert.equal(args.pid, args.pgid);
      assert.ok(args.born > 0);
      return { go: true };
    }
    return { ok: true };
  } };
  assert.equal(await attach(client, { name: "terminal" }), 6);
  assert.deepEqual(events, ["agent.visit", "agent.register", "agent.back"]);
});

test("J8 interrupting the native client still returns the writer through a live door", async () => {
  const abort = new AbortController(), events = [];
  const client = { signal: new AbortController().signal, async do(method) {
    events.push(method);
    if (method === "agent.visit") return { name: "worker", shift: 4, cwd: root, argv: [process.execPath, "-e", "process.exitCode=6"] };
    if (method === "agent.register") {
      abort.abort();
      return { go: true };
    }
    return { ok: true };
  } };
  await assert.rejects(attach(client, { name: "worker" }, abort.signal), { name: "AbortError" });
  assert.deepEqual(events, ["agent.visit","agent.register","agent.back"]);
});

test("J8 handing back an interrupted visit queues a real continuation, not an idle writer", async t => {
  const name = "interrupt", { hub } = setup(t, name), orders = [];
  hub.order = (kind, options) => orders.push({ kind, ...options });
  hub.tables.session.set(name, { state: "working", held: null });
  const plan = await visit(hub, { name, now: true }, owner);
  await back(hub, { name, shift: plan.shift }, owner);
  const [request] = orders.filter(o => o.kind === "session.launch");
  assert.match(hub.live.shifts.get(request.data).request.text, /continue/i);
  assert.equal(hub.tables.session.get(name).state, "starting");
});

test("J8 a visit borrowing a live program lease releases the original environment and servers", async t => {
  const { runtime } = await import("../modules/session/runtime.mjs");
  const name = "handoff", { hub, writer } = setup(t, name);
  delete hub.live.shifts;
  hub.live.writerHome = root;
  hub.tables.session.set(name, { state: "idle", held: null });
  hub.store.run("UPDATE shift SET state='running', ended=NULL, released=NULL, lease='L-1' WHERE session=?", name);
  const shifts = runtime(hub);
  claim(root, writer, shifts.owner({ session: name, n: 1 }));
  const events = [];
  hub.live.serverHost = { stopShift: async (_, n) => events.push(["stop", n]) };
  t.mock.method(hub.modules.env, "drop", async (h, { shift }) => events.push(["drop", shift.n]));
  t.mock.method(hub.modules.resource, "release", async (h, lease) => events.push(["release", lease]));
  await visit(hub, { name, now: true }, owner);
  const replacement = await visit(hub, { name, now: true, via: "web" }, owner);
  assert.equal(replacement.shift, 3);
  assert.equal((await register(hub, { name, shift: 2, pid: 2 }, owner)).go, false);
  await back(hub, { name, shift: 2 }, owner);
  assert.deepEqual(events, []);
  await back(hub, { name, shift: 3 }, owner);
  assert.deepEqual(events, [["stop",1], ["drop",1], ["release","L-1"]]);
});

test("S1-04 visit allows attaching without --now when blocked on a permission ask, while still guarding mid-step work", async t => {
  const name = "blocked-ask", { hub } = setup(t, name);
  hub.tables.session.set(name, { state: "working", held: null, ask: null });
  hub.store.run("UPDATE shift SET seen=? WHERE session=? AND n=1", JSON.stringify({ step: "play" }), name);
  await assert.rejects(visit(hub, { name, via: "terminal" }, owner), /use --now/);
  hub.tables.session.set(name, { state: "blocked", ask: { id: "1:1", what: "permission" } });
  const plan = await visit(hub, { name, via: "terminal" }, owner);
  assert.equal(plan.shift, 2);
  await back(hub, { name, shift: plan.shift }, owner);
});
