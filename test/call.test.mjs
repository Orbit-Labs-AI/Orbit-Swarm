import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { digest, dispatch, targetOf } from "../core/call.mjs";
import { paired } from "./paired.mjs";
import { kernel } from "./kernel.mjs";
import { attach } from "../core/guard.mjs";
import { builtIn } from "../core/guard-rules.mjs";
import { duplexPair } from "node:stream";
import { access, closeWindows, local, peerPerson, personCaller, through } from "../core/rights.mjs";
import { Peers } from "../modules/peer.mjs";

const owner = { name: "user", role: "user" };
const generation = { life: 2, incarnation: "in-testing" };
function fixture(t, id = "a", member = false) {
  let now = 100, allowed = true;
  const hub = member ? kernel(t) : new Hub(new Store(":memory:"));
  hub.now = () => now;
  if (member) {
    hub.tables.person.add({ id: "reader", salt: "salt", at: 1 });
    hub.tables.device.add({ id: "pad", person: "reader", kind: "page", state: "open", at: 1, pin: "page" });
    hub.tables.zone.add({ id: "letters", title: "Letters", state: "open", opened: 1 });
    hub.tables.granted.add({ person: "reader", zone: "letters", level: 3, at: 1, by: "user" });
  }
  const detach = attach(hub, { active: () => builtIn, signals() {}, plan() {} });
  t.after(() => { detach(); closeWindows(hub); });
  hub.peer = { id, seed: "a", own: { generation }, handle() {}, stop() {} };
  hub.live.helm = { term: () => 1, lead: () => "a", requireLead: () => "a" };
  hub.use({
    name: "record", shared: ["record"], sql: "CREATE TABLE record(id TEXT PRIMARY KEY, text TEXT)",
    tables: { record: {} },
    check() { if (!allowed) throw Error("not allowed"); },
    verbs: {
      append: {
        right: "work", args: "<text:text>", at: h => h.live.helm.lead(), later: true, place: "letters",
        say: "Append a record", eg: ["swarm append note"],
        run(h, { text }, caller) {
          h.lastTrust = caller.trust;
          h.lastRole = caller.role;
          const id = "r" + h.tables.record.count();
          h.tables.record.add({ id, text });
          return id;
        }
      }
    }
  });
  hub.join(id);
  hub.later = () => {};
  hub.advance = ms => { now += ms; };
  hub.deny = () => { allowed = false; };
  if (!member) t.after(async () => { await hub.close(); hub.store.close(); });
  return hub;
}

test("I7 select the writer of an existing session, trouble or alert, not the terminal's hub", t => {
  const hub = kernel(t);
  for (const name of ["a", "b"]) hub.tables.session.add({ name, hub: name, role: "build", state: "working", since: 1 });
  const id = hub.tables.trouble.add({ hub: "a", class: "crash", title: "Crashed", state: "open", first: 1, last: 1 });
  const run = hub.tables.run.add({ at: 1, state: "running", person: "user", zone: "core", home: "a", epoch: [1, 1] });
  hub.join("b");
  hub.live.helm = { lead: () => "lead", requireLead: () => "lead", writer: () => "a" };
  hub.ledger.homeOf = () => ({ hub: "a", epoch: 1 });
  const target = (name, args) => targetOf(hub, hub.verbs.get(name), args, local);
  for (const name of ["price.set", "stats.close", "telemetry.off"]) assert.equal(target(name, {}), "lead");
  for (const name of ["agent.hold", "agent.close", "agent.go"]) {
    assert.equal(target(name, { names: ["a"] }), "a");
    assert.throws(() => target(name, { names: ["a", "b"] }), /one machine/);
  }
  assert.equal(target("agent.resume", { name: "a" }), "a");
  assert.equal(target("agent.start", { zone: "core" }), "a");
  assert.equal(target("alert.add", { zone: "core" }), "a");
  assert.equal(target("trouble.note", { id }), "a");
  assert.equal(target("key.add", {}), "b");
  for (const name of ["repo.get", "repo.hold", "repo.issue", "repo.pull", "repo.land", "repo.revert", "repo.free", "run", "env.try"])
    assert.equal(target(name, { zone: "core" }), "a", name);
  for (const name of ["repo.set", "env.clear", "resource.set", "share.add"])
    assert.equal(target(name, { zone: "core" }), "b", name);
  assert.equal(target("run.stop", { id: "R" + run }), "a");
  assert.equal(target("prefer.add", {}), "lead");
  assert.equal(target("prefer.drop", { id: 1 }), "lead");
});

for (const active of [false, true]) test("I7 two concurrent local waits share work but reject a different intent, started: " + active, async t => {
  const hub = kernel(t), stop = Promise.withResolvers();
  let started = 0;
  hub.use({ name: "worker", verbs: {
    slow: { right: "own", at: "here", waits: true, args: "<text:text>", eg: ["swarm slow one"], say: "write once",
      async run(_hub, { text }) { started++; await stop.promise; return text; } }
  } });
  if (active) await hub.start();
  const call = text => hub.do("slow", { key: "same", words: [text] });
  const first = call("one"), second = call("one"), other = call("two");
  stop.resolve();
  assert.deepEqual(await Promise.all([first, second]), ["one", "one"]);
  await assert.rejects(other, { code: "again" });
  assert.equal(started, 1);
});

test("I7 a routed waiting job returns its completed result, also after a lost reply", async t => {
  const h = fixture(t);
  let tries = 0;
  h.use({ name: "probe", jobs: { "probe.test": { died: "repeat", run() { tries++; return { status: "finished" }; } } },
    verbs: { probe: { right: "own", at: "lead", waits: true, say: "test a job", eg: ["swarm probe"],
      run: hub => hub.order("probe.test", { key: "once" }) } } });
  await h.start();
  const send = () => h.ledger.receive("probe", {}, owner, "once", "b");
  assert.deepEqual((await send()).data, { status: "finished" });
  assert.deepEqual((await send()).data, { status: "finished" });
  assert.equal(tries, 1);
});

test("I7 an unavailable peer keeps a keyed call and its retry timer, even over a status-only link", async t => {
  const b = fixture(t, "b");
  for (const status of [503, 500]) {
    let retry;
    b.later = (name, ms) => { retry = [name, ms]; };
    b.peer.request = async () => { throw Object.assign(Error("try again"), { status }); };
    const result = await b.ledger.calls.send("a", { ...generation, device: "b", who: "user", key: "key", verb: "append",
      args: { words: ["keep"] }, seen: b.ledger.vector() });
    assert.ok(result.queued);
    assert.equal(retry[0], "outbox");
    assert.ok(retry[1] > 0);
    assert.equal(b.store.value("SELECT state FROM outbox WHERE key='key'"), "waiting");
  }
});

test("I7 malformed arguments are refused and a retryable failure holds only its own caller's queue", async t => {
  const b = fixture(t, "b"), a = fixture(t);
  b.ledger.apply(a.ledger.snapshot());
  const send = (key, who, words) => b.ledger.calls.send("a", { ...generation, device: "b", who, key,
    verb: "append", args: { words }, seen: b.ledger.vector() });
  b.peer.request = async (_id, _kind, request) => {
    if (request.who === "one") throw Error("temporarily unavailable");
    return { data: request.key, kept: 1, at: ["a", 1, a.ledger.last("a")[1]] };
  };
  await assert.rejects(send("bad", "one", []), { code: "usage" });
  assert.ok((await send("retry", "one", ["first"])).queued);
  assert.equal((await send("ok", "two", ["second"])).data, "ok");
  assert.deepEqual(b.store.all("SELECT state FROM outbox ORDER BY n").map(row => row.state), ["refused", "waiting", "done"]);
});

test("I7 a terminal refusal keeps the text without holding up later calls", async t => {
  const b = fixture(t, "b"), a = fixture(t);
  b.ledger.apply(a.ledger.snapshot());
  const send = key => b.ledger.calls.send("a", { ...generation, device: "b", who: "user", key,
    verb: "append", args: { words: [key] }, seen: b.ledger.vector() });
  b.peer.request = async () => { throw Object.assign(Error("offline"), { code: "away" }); };
  await send("closed");
  await send("next");
  b.peer.request = async (_id, _kind, request) => {
    if (request.key === "closed") throw Object.assign(Error("closed"), { code: "state", status: 409 });
    return { data: request.key, kept: 1, at: ["a", 1, a.ledger.last("a")[1]] };
  };
  await b.ledger.calls.retry();
  assert.deepEqual(b.store.all("SELECT state FROM outbox ORDER BY n").map(row => row.state), ["refused", "done"]);
  await assert.rejects(send("closed"), { code: "state" });
  assert.equal((await send("next")).data, "next");
});

test("J4 the same local write key returns a receipt after authorization without executing again", async t => {
  const h = kernel(t);
  await h.start();
  await h.do("zone.open", { words: ["core", "Core"] }, local);
  const give = title => h.do("task.add", { args: { title, zone: "core" }, key: "idem-x1" }, { ...local, json: true });
  const one = await give("write once"), head = h.seq;
  const two = await give("write once");
  assert.equal(two.again, true);
  assert.equal(two.id, one.id);
  assert.equal(two.say, one.say);
  assert.equal(h.seq, head);
  assert.equal(h.tables.task.count("title='write once'"), 1);
  await assert.rejects(give("different"), { code: "again" });
});

test("J4 I7 local keyed replay returns cached result after verb.bind state changes and still rejects different args", async t => {
  const h = kernel(t);
  let state = "v1";
  h.use({
    name: "boundprobe",
    verbs: {
      "bound.step": {
        right: "see", say: "bound mutation", eg: ["swarm bound step"],
        args: "[note:text]",
        bind: () => {
          if (state !== "v1") throw Object.assign(Error("already done"), { status: 404, code: "missing" });
          return { state };
        },
        run(_hub, args, caller) {
          assert.deepEqual(caller.intent, { state: "v1" });
          state = "v2";
          return { ok: true, state, note: args.note ?? null };
        }
      }
    }
  });
  await h.start();
  const one = await h.do("bound.step", { args: { note: "a" }, key: "bound-k1" }, { ...local, json: true });
  assert.equal(one.ok, true);
  assert.equal(one.state, "v2");
  const two = await h.do("bound.step", { args: { note: "a" }, key: "bound-k1" }, { ...local, json: true });
  assert.equal(two.again, true);
  assert.equal(two.ok, true);
  await assert.rejects(h.do("bound.step", { args: { note: "b" }, key: "bound-k1" }, { ...local, json: true }), { code: "again" });
});

test("I7: before startup an explicit key still reaches commit with a stable bound intent", async t => {
  const hub = new Hub(new Store(":memory:"));
  t.after(async () => { await hub.close(); hub.store.close(); });
  const verb = { name: "record", bind: (_hub, args) => ({ version: args.version }) };
  const key = "typed", user = { ...owner, end: "desk" };
  const run = args => dispatch(hub, verb, args, { key, args }, user, undefined, entry => entry);
  const one = await run({ text: "keep", version: 2 });
  assert.equal(one.end, "desk");
  assert.equal(one.key, key);
  assert.deepEqual(one.base, { version: 2 });
  assert.equal((await run({ version: 2, text: "keep" })).of, one.of);
  assert.notEqual((await run({ version: 3, text: "keep" })).of, one.of);
});

test("I7: an end, caller and key identify one canonical command, even after a relay", async t => {
  const a = fixture(t), b = fixture(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  const send = text => a.ledger.receive("append", { words: [text] }, owner, "original", "b");
  assert.equal(digest({ a: 1, b: { x: 2, y: 3 } }), digest({ b: { y: 3, x: 2 }, a: 1 }));
  const [one, again] = await Promise.all([send("once"), send("once")]);
  assert.deepEqual(one, again);
  await assert.rejects(send("different"), { code: "again" });
  assert.equal(a.tables.record.count(), 1);
  const [line] = a.ledger.follow("a", b.ledger.seq("a"));
  assert.equal(line.call.who, "user");
  assert.equal(b.ledger.offer(line), "done");
  const receipt = b.store.get("SELECT * FROM answer WHERE device='b' AND caller='user' AND key='original'");
  assert.equal(receipt.call, line.call.of);
  assert.equal(JSON.parse(receipt.body), "r0");
  assert.equal(b.ledger.offer({ ...line, n: line.n + 1, seen: b.ledger.vector(), prev: b.ledger.last("a")[1],
    rows: [["record", "add", { id: "bad" }, { text: "repeated" }]] }), "fork");
  assert.equal(b.tables.record.get("bad"), undefined);
  a.deny();
  await assert.rejects(send("once"), /not allowed/);
});

test("I7: the kernel returning a cached result must not append the same call to a second line", async t => {
  const a = fixture(t), verb = a.verbs.get("append");
  const run = entry => a.tx(() => {
    const found = a.store.get("SELECT body FROM answer WHERE device=? AND caller=? AND key=?", entry.end, entry.who, entry.key);
    if (found) return JSON.parse(found.body);
    a.tables.record.add({ id: "once", text: "value" });
    return "once";
  }, undefined, entry);
  const send = () => dispatch(a, verb, { text: "value" }, { key: "one", args: { text: "value" } }, owner, undefined, run);
  assert.equal(await send(), "once");
  const n = a.ledger.seq("a");
  assert.equal(await send(), "once");
  assert.equal(a.ledger.seq("a"), n);
});

test("I6 S86: chain, generation and the same full copy's object ACK are all required", async t => {
  const a = fixture(t), l = a.ledger, copies = ["a", "b", "c"];
  a.tables.record.add({ id: "n", text: "one" });
  const line = [...l.follow("a")].at(-1);
  const count = () => l.confirmed(line, 1, { ms: 0, objects: ["file"] });
  l.ack("b", { a: [line.n, "bad"] }, copies, { ...generation, objects: ["file"] });
  l.ack("c", l.heads(), copies, { ...generation, life: 1, objects: ["file"] });
  assert.equal(await count(), false);
  l.ack("b", l.heads(), copies, { ...generation, witness: true, objects: ["file"] });
  assert.equal(await count(), false);
  l.ack("b", l.heads(), copies, generation);
  assert.equal(await count(), false);
  l.ack("b", l.heads(), copies, { ...generation, objects: ["file"] });
  assert.equal(await count(), true);
  l.ack("b", l.heads(), ["a", "c"], generation);
  assert.equal(await count(), false);
});

test("I7 I11: two hubs use the registered person and limits of laptops, programs and pages", async t => {
  const { a, b, sync } = await paired(t);
  await a.live.helm.propose(() => a.tx(() => {
    a.tables.person.add({ id: "reader", title: "Reader", salt: "salt", at: 1 });
    a.tables.granted.add({ person: "reader", zone: "pzone", level: 3, by: "user", at: 1 });
    for (const [id, person, kind] of [["lap", "user", "node"], ["work", "reader", "node"], ["page", "user", "page"]])
      a.tables.device.add({ id, person, kind, pin: id, state: "open", at: 1 });
  }));
  await a.do("program.add", { args: { name: "triage", zone: ["pzone"], right: "work" } }, local);
  await sync(a, b);
  const page = peerPerson(b, "a", "page");
  assert.equal(page.trust, "outside");
  assert.equal(access(b, page).global, 4);
  const bot = a.tables.session.get("triage");
  for (const who of [personCaller(a, "reader", "work"), personCaller(a, "user", "lap"), personCaller(a, "user", bot.end, bot.name)]) {
    await a.do("task.add", { args: { title: who.name, zone: "pzone" } }, who);
    assert.equal(b.store.value("SELECT count(*) FROM task WHERE title=? AND zone='pzone'", who.name), 1);
  }
});

test("I11: cutting a device also blocks release of its already committed result", async t => {
  const a = fixture(t, "a", true);
  const seen = a.ledger.vector();
  const send = () => a.ledger.receive("append", { words: ["once"] }, { name: "reader", person: "reader" },
    "original", "b", { device: "pad", who: "reader", seen, ...generation });
  assert.equal((await send()).data, "r0");
  assert.equal(a.lastTrust, "outside");
  assert.equal(a.lastRole, "member");
  a.store.tx(() => a.tables.device.set("pad", { state: "cut" }));
  await assert.rejects(send(), /identity/);
  assert.equal(a.tables.record.count(), 1);
});

test("I7: retry a dropped response only on a replacement connection, with the identical key and base", async t => {
  const a = fixture(t), b = fixture(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  b.verbs.get("append").later = false;
  b.peer.links = new Map([["a", { done: false }]]);
  const attempts = [];
  b.peer.request = async (id, op, msg) => {
    attempts.push([msg.key, msg.base]);
    if (attempts.length === 1) {
      b.peer.links.get(id).done = true;
      b.peer.links.set(id, { done: false });
      throw new DOMException("link closed", "AbortError");
    }
    return { data: "saved", kept: 1, at: ["a", ...a.ledger.last("a")] };
  };
  const reply = await b.ledger.calls.send("a", { ...generation, who: "user", device: "b", key: "same", base: "pinned",
    verb: "append", args: { words: ["value"] } });
  assert.equal(reply.data, "saved");
  assert.deepEqual(attempts, [["same", "pinned"], ["same", "pinned"]]);
});

test("S86 I9 I11 owner JSON preserves a forwarded durability receipt but a member never gets peer positions", async t => {
  const a = fixture(t), b = fixture(t, "b", true);
  b.ledger.apply(a.ledger.snapshot());
  const verb = b.verbs.get("append"), args = { text: "receipt" };
  verb.later = false;
  const at = ["a", ...a.ledger.last("a")];
  let position = at;
  b.peer.request = async () => ({ data: "saved", kept: 2, at: position, origin: "a", seq: position[1] });
  const invoke = caller => dispatch(b, verb, args, { args }, caller, null, () => assert.fail("should route to the owner"));
  const local = { ...owner, person: "user", proof: "terminal", trust: "own", owner: true, json: true };
  assert.deepEqual(await invoke(local), { data: "saved", kept: 2, at });
  assert.equal(await invoke({ ...local, json: false }), "saved");
  const member = { name: "reader", person: "reader", role: "member", end: "pad", owner: true, json: true };
  assert.equal(await invoke(member), "saved");
  position = ["a", 2, "later"];
  b.ledger.reached = async () => { throw new DOMException("not here", "TimeoutError"); };
  assert.deepEqual(await invoke(local), { data: "saved", kept: 2, at: position, after: position });
  assert.deepEqual(await invoke(member), { data: "saved", pending: true });
});

test("I9: a forwarded result carries a read barrier, never a stale success", async t => {
  const b = fixture(t, "b"), a = fixture(t);
  b.ledger.apply(a.ledger.snapshot());
  const at = ["a", 9, "expected"];
  b.peer.request = async () => ({ data: "result", kept: 1, at });
  b.ledger.reached = async (seen, { ms }) => {
    assert.deepEqual(seen, { a: 9 });
    assert.equal(ms, 2000);
    throw new DOMException("pending", "TimeoutError");
  };
  const reply = await b.ledger.calls.send("a", { ...generation, device: "b", who: "user", key: "new", verb: "append",
    args: { words: ["first"] } });
  assert.deepEqual(reply.after, at);
});

test("S95 a linked outbox replays a pending review only at the caller's request", async t => {
  const a = fixture(t), b = fixture(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  let sent = 0;
  const at = ["a", 1, a.ledger.last("a")[1]];
  b.peer.request = async () => ++sent === 1 ? { pendingReview: true, data: { case: 1 }, at } : { data: "accepted", at };
  const run = () => b.ledger.calls.send("a", { ...generation, who: "user", device: "b", key: "review",
    verb: "append", args: { words: ["send"] } });
  assert.equal((await run()).data.case, 1);
  await b.ledger.calls.retry();
  assert.equal(sent, 1);
  assert.equal((await run()).data, "accepted");
  assert.equal((await run()).data, "accepted");
  assert.equal(sent, 2);
});

test("I7 I12: clock disagreement schedules the outbox again and a returned call stays returned", async t => {
  const a = fixture(t), b = fixture(t, "b");
  b.ledger.apply(a.ledger.snapshot());
  let timer;
  b.later = key => { timer = key; };
  const send = () => b.ledger.calls.send("a", { ...generation, who: "user", device: "b", key: "pending", verb: "append", args: { words: ["save"] } });
  b.peer.request = async () => { throw Error("Check the peer clocks before proceeding"); };
  assert.equal((await send()).kept, 1);
  assert.equal(timer, "outbox");
  b.peer.request = async () => { throw Object.assign(Error("back"), { code: "returned" }); };
  await assert.rejects(send(), { code: "returned" });
  await assert.rejects(send(), { code: "returned" });
});

test("I7 I9 I11 I12: only safe calls queue, preserve their base and order, and stop on a different generation", async t => {
  const b = fixture(t, "b"), a = fixture(t);
  b.ledger.apply(a.ledger.snapshot());
  const calls = b.ledger.calls, attempts = [];
  const send = (key, text) => calls.send("a", { ...generation, device: "b", who: "user", key, verb: "append",
    args: { words: [text] }, base: { version: 3 }, seen: b.ledger.vector() });
  b.peer.request = async () => { throw Object.assign(Error("offline"), { code: "away" }); };
  assert.equal((await send("first", "first")).kept, 1);
  await send("second", "second");
  await assert.rejects(send("first", "altered"), { code: "again" });
  assert.equal(b.store.value("SELECT count(*) FROM outbox"), 2);
  b.peer.request = async (_, op, request) => {
    attempts.push([request.key, request.base.version]);
    return { data: request.key, kept: 1, at: ["a", 1, a.ledger.last("a")[1]] };
  };
  await calls.retry();
  assert.deepEqual(attempts, [["first", 3], ["second", 3]]);
  assert.equal(b.store.value("SELECT count(*) FROM outbox WHERE state='done'"), 2);
  b.peer.request = async () => { throw Object.assign(Error("offline"), { code: "away" }); };
  await send("third", "pending words");
  b.peer.own.generation = { ...generation, incarnation: "another" };
  await calls.retry();
  const row = b.store.get("SELECT state,args FROM outbox WHERE key='third'");
  assert.equal(row.state, "maybe");
  assert.match(row.args, /pending words/);
});

test("I6 I7: keyed replies above 4 KiB replicate via peer content, stay isolated from windows, survive sweep until wiped, and >64 KiB replies do not crash", async t => {
  const a = kernel(t), b = kernel(t), [x, y] = duplexPair();
  const time = { a: 100000, b: 100000 };
  let calls = 0;
  const mod = {
    name: "bigreply",
    verbs: {
      "big.echo": {
        right: "work", place: "pzone", at: "zone", args: "<size:int> --zone:zone", say: "echo large reply", eg: ["swarm big echo 8000 --zone pzone"],
        run(_h, { size }) {
          calls++;
          return { n: calls, text: "abcdefgh".repeat(Math.ceil(size / 8)).slice(0, size) };
        }
      }
    }
  };
  for (const [id, h] of [["a", a], ["b", b]]) {
    h.use(mod);
    h.now = () => time[id];
    h.clock.steady = () => time[id];
    h.later = () => {};
    new Peers(h, { id, seed: "a" });
  }
  await Promise.all([a.peer.attach(x, { dial: true }), b.peer.attach(y)]);
  await b.ledger.wait("a", 1);
  await a.live.helm.tick();
  await Promise.all([a.ledger.numbers.refill(), b.ledger.numbers.refill()]);
  const sync = (one, two) => two.ledger.wait(one.ledger.id, one.ledger.seq(one.ledger.id));
  await a.do("zone.open", { words: ["pzone"], options: { home: "b" } }, local);
  await a.live.helm.propose(() => a.tx(() => {
    a.tables.person.add({ id: "alice", title: "alice", at: 100000, salt: "s" });
    a.tables.device.add({ id: "alice.desk", person: "alice", kind: "node", state: "open", pin: "pin-a", at: 100000 });
    a.tables.granted.add({ person: "alice", zone: "pzone", level: 4, by: "user", at: 100000 });
  }));
  await sync(a, b);
  await sync(b, a);
  const alice = { name: "alice", person: "alice", role: "member", end: "alice.desk", trust: "member", proof: "device", external: true };

  // 4 KiB..64 KiB keyed reply travels as line.call.answer.object without killing the peer link
  const med = await a.do("big.echo", { key: "k-med", args: { size: 7500, zone: "pzone" } }, alice);
  assert.equal(med.text.length, 7500);
  assert.equal(a.peer.ids().includes("b"), true);
  assert.equal(b.peer.ids().includes("a"), true);
  const [medLine] = [...b.ledger.follow("b", b.ledger.seq("b") - 1)];
  const objDigest = medLine.call.answer.object;
  assert.match(objDigest, /^[a-f0-9]{64}$/);
  assert.ok(b.peer.content.info(objDigest));
  assert.ok(a.peer.content.info(objDigest));
  const w = through(a, alice);
  t.after(() => closeWindows(a));
  assert.equal(w.objects.info(objDigest), undefined);
  await assert.rejects(w.objects.get(objDigest), { code: "content.missing" });
  const medReplay = await a.do("big.echo", { key: "k-med", args: { size: 7500, zone: "pzone" } }, alice);
  assert.deepEqual(medReplay, med);
  assert.equal(calls, 1);

  // Sweep keeps the answer object while its unwiped ledger line exists, then deletes it once wiped
  time.a += 2 * 86400000;
  time.b += 2 * 86400000;
  await b.objects.sweep();
  assert.ok(b.objects.info(objDigest));
  b.store.run("UPDATE ledger SET body='{}', wiped=1 WHERE name='b' AND n=?", medLine.n);
  assert.equal(b.peer.content.info(objDigest), undefined);
  await b.objects.sweep();
  assert.equal(b.objects.info(objDigest), undefined);

  // >64 KiB keyed reply (both two-hub and single-hub) does not crash objects.now() and replicates cleanly
  const huge = await a.do("big.echo", { key: "k-huge", args: { size: 75000, zone: "pzone" } }, alice);
  assert.equal(huge.text.length, 75000);
  assert.equal(a.peer.ids().includes("b"), true);
  const hugeReplay = await a.do("big.echo", { key: "k-huge", args: { size: 75000, zone: "pzone" } }, alice);
  assert.deepEqual(hugeReplay, huge);
  assert.equal(calls, 2);

  // Group-staged keyed reply >4 KiB keeps string answer so rolled-back stage() stays ready for voters
  const { line: stagedLine } = a.ledger.stage(() => ({ text: "z".repeat(6000) }),
    { end: "a", who: "user", key: "k-stage", of: "of-stage" }, { term: a.live.helm.term() });
  assert.equal(typeof stagedLine.call.answer, "string");
  assert.equal(a.ledger.ready(stagedLine), true);
});
