import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { kernel } from "./kernel.mjs";
import { Ledger } from "../core/ledger.mjs";
import { node } from "../modules/node.mjs";

const identity = { board: "team", device: "member.machine" };
const window = who => ({ who, revision: 1, window: "work", filter: "tasks" });
const auth = { ...identity, state: "open", life: 1, incarnation: "original", turn: 0, windows: [window("amy"), window("lee")] };
const record = (ref, row, isolated = false) => ({ ref, row, isolated });
const make = t => {
  let time = 1000;
  const hub = new Hub(new Store(":memory:"), { now: () => time }).use(node);
  hub.verbs.set("post", { later: true });
  t.after(async () => { await hub.close(); hub.store.close(); });
  const sent = [], frames = new Map();
  const link = {
    async request(op, args) {
      sent.push({ op, args });
      if (op === "read") return { position: "fresh", rows: [record("task/one", { text: "reloaded" })] };
      if (op === "do") return { data: "posted", after: "receipt", kept: 1 };
      return { ack: [] };
    },
    async *stream(op, args) {
      sent.push({ op, args });
      for (const entry of frames.get(args.who) ?? []) yield Buffer.from(JSON.stringify(entry) + "\n");
    }
  };
  const local = node.attach(hub, identity);
  const login = async (data = auth) => {
    await local.connect(link, async () => data, () => ({ n: 1, leases: [{ id: "unacknowledged" }], seen: { office: 8 } }));
    await local.settled();
  };
  return { hub, local, sent, frames, link, login, advance: ms => { time += ms; } };
};

test("S89 a later attachment transfers active sessions without moving private local columns", t => {
  const a = kernel(t), b = kernel(t);
  a.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  a.tables.person.add({ id: "amy", salt: "s", at: 1 });
  a.tables.device.add({ id: "desk", person: "amy", kind: "node", pin: "pin", state: "open", at: 1 });
  a.peer = b.peer = { seed: "a" };
  a.ledger = new Ledger(a, "a");
  b.ledger = new Ledger(b, "b");
  a.tables.attached.add({ device: "desk", hub: "a", turn: 1, since: 1 });
  a.tables.session.add({ name: "amy/test", person: "amy", end: "desk", zone: "core", role: "build", cwd: "private-folder",
    state: "working", since: 1, hub: "a", turn: 1 });
  b.ledger.apply(a.ledger.snapshot());
  const caller = { end: "desk", person: "amy", trust: "member" };
  const report = { n: 1, full: true, turn: 2, boot: "boot", leases: [], resources: [], shares: [], harness: [] };
  b.modules.node.state(b, caller, report);
  const current = b.tables.session.get("amy/test");
  assert.deepEqual([current.hub, current.turn, current.cwd], ["b", 2, null]);
  b.tables.session.set(current.name, { cwd: "new-private-folder" });
  for (const line of b.ledger.follow("b", 0)) a.ledger.apply(line);
  assert.equal(a.tables.attached.get("desk").turn, 2);
  assert.equal(a.tables.session.get(current.name).cwd, "private-folder");
  assert.throws(() => a.modules.node.state(a, caller, report), { status: 409 });
});

test("S89 offline work is caller-scoped, dated, bounded, never isolated and scrubbed before reopening", async t => {
  const { hub, local, frames, login, advance } = make(t);
  frames.set("amy", [{ position: "p", rows: [record("task/one", { text: "hello" }), record("task/private", { text: "hidden" }, true),
    record("task/secret", { credentials: "never cache" })] }]);
  frames.set("lee", [{ position: "other", rows: [record("task/one", { text: "other" })] }]);
  await login();
  local.disconnect();
  assert.deepEqual(local.read("amy", "task/one"), { row: { text: "hello" }, asOf: 1000 });
  assert.equal(local.read("lee", "task/one").row.text, "other");
  assert.equal(local.read("amy", "task/private"), undefined);
  assert.equal(local.read("amy", "task/secret"), undefined);
  assert.equal(hub.store.value("SELECT count(*) FROM shelf"), 2);
  frames.clear();
  await login({ ...auth, windows: [{ ...window("amy"), revision: 2 }, window("lee")] });
  assert.equal(local.read("amy", "task/one"), undefined);
  assert.equal(local.read("lee", "task/one").row.text, "other");
  advance(31 * 86400000);
  assert.equal(local.read("lee", "task/one"), undefined);
});

test("S89 a wipe removes exact queued references without touching other calls", async t => {
  const { hub, local, sent, login } = make(t);
  hub.verbs.set("say", { later: true, boards: { type: "message" } });
  hub.verbs.set("answer", { later: true, parts: [{ type: "message", word: "n" }, { type: "text", word: "text" }] });
  await login();
  hub.store.run("INSERT INTO outbox(who,key,verb,args,of,seen,base,life,incarnation,state,at,destination,answer) VALUES('amy','created','say','{}','x','{}','null',1,'original','done',1,'door',?)", JSON.stringify({ data: { id: 1 } }));
  local.disconnect();
  await local.send("amy", "answer", { n: "M1", text: "quoted" }, { key: "handle" });
  await local.send("amy", "answer", { n: "1", text: "unsent" }, { key: "typed" });
  await local.send("amy", "answer", { n: "10", text: "1" }, { key: "unrelated" });
  await local.send("amy", "post", { re: "message/1" }, { key: "erase" });
  await local.send("amy", "post", { re: "message/10" }, { key: "keep" });
  await login({ ...auth, erased: ["message/1"] });
  assert.deepEqual(sent.filter(r => r.op === "do").map(r => r.args.key), ["unrelated", "keep"]);
  assert.equal(hub.store.value("SELECT count(*) FROM outbox WHERE key='created'"), 0);
});

test("S89 a cut on reload discards both the response and the shelf", async t => {
  const { hub, frames, login, link } = make(t);
  frames.set("amy", [{ position: "next", rows: [record("task/one", { text: "old" })] }, { gap: 401 }]);
  const request = link.request;
  link.request = async (op, args) => op === "read" ? { cut: true } : request(op, args);
  await login();
  assert.equal(hub.store.value("SELECT cut FROM node_identity"), 1);
  assert.equal(hub.store.value("SELECT count(*) FROM shelf"), 0);
});

test("S89 I9 I11 reconnect advances turn before state and ordered replay; a cut removes late output and waiting text", async t => {
  const { hub, local, frames, login, sent } = make(t);
  frames.set("amy", [{ position: "opaque", rows: [record("task/one", { text: "old" })] }]);
  await login();
  local.disconnect();
  for (const key of ["first", "second"]) assert.ok((await local.send("amy", "post", { text: key }, { key })).queued);
  sent.length = 0;
  frames.set("amy", [{ gap: 401 }]);
  await login({ ...auth, turn: 22 });
  assert.equal(sent[0].op, "state");
  assert.equal(sent[0].args.turn, 23);
  assert.ok(sent[0].args.full);
  assert.equal(sent[0].args.leases[0].id, "unacknowledged");
  assert.deepEqual(sent.slice(1, 3).map(s => s.args.key), ["first", "second"]);
  assert.equal(sent[3].args.since, "opaque");
  assert.deepEqual(sent[3].args.cached, ["task/one"]);
  assert.ok(!("seen" in sent[1].args));
  assert.equal(local.read("amy", "task/one").row.text, "reloaded");
  local.disconnect();
  await local.send("amy", "post", { text: "unsent" }, { key: "third" });
  await assert.rejects(login({ ...auth, state: "cut" }), /cut/);
  assert.equal(hub.store.value("SELECT count(*) FROM shelf"), 0);
  assert.equal(hub.store.value("SELECT count(*) FROM outbox"), 0);
  assert.equal(local.read("amy", "task/one"), undefined);
});
