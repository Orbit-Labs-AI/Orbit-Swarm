import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { kernel, root } from "./kernel.mjs";
import { changed, local } from "../core/rights.mjs";
import { AGENTS, SWARM_HOME } from "../core/paths.mjs";
import { closeAgentDoor, door, openDoor, programDoors } from "../core/door.mjs";
import { doorFor } from "../modules/session/runtime.mjs";

function request(socketPath, target = "/api/tasks?name=user") {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: target, headers: { "x-swarm-user": "user" } }, res => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body: text }));
    });
    req.setTimeout(2000, () => req.destroy(Error("request timed out")));
    req.on("error", reject);
    req.end();
  });
}

function setup(t) {
  const h = kernel(t);
  h.tables.zone.add({ id: "docs", title: "Documents", opened: 1 });
  h.tables.session.add({ name: "writer", role: "build", zone: "docs", state: "working", since: 1 });
  h.tables.post.add({ session: "writer", zone: "docs", role: "build", state: "held", since: 1 });
  return h;
}

test("M2 concurrent post and launch requests share one listening agent door until revocation", async t => {
  const h = setup(t), file = path.join(root, "shared");
  h.door = () => file;
  const files = await Promise.all(Array.from({ length: 12 }, () => doorFor(h, "writer")));
  assert.deepEqual(files, Array(12).fill(file));
  assert.equal((await request(file, "/api/me")).status, 200);
  h.tables.session.set("writer", { ended: 10, state: "closed" });
  changed(h);
  assert.equal(existsSync(file), false);
  await assert.rejects(doorFor(h, "writer"), { status: 403 });
});

test("M2 a failed agent door leaves the existing listener intact and allows a fresh attempt", async t => {
  const h = setup(t), file = path.join(root, "retry");
  h.door = () => file;
  const close = await openDoor(h, "writer", file, (_req, res) => res.end("original"));
  t.after(close);
  const attempts = [doorFor(h, "writer"), doorFor(h, "writer")];
  await Promise.all(attempts.map(p => assert.rejects(p, /door is already open/)));
  assert.equal((await request(file)).body, "original");
  await close();
  assert.equal(await doorFor(h, "writer"), file);
  assert.equal((await request(file, "/api/me")).status, 200);
});

test("M2 revocation while an agent door is opening rejects all waiters and removes the socket", async t => {
  const h = setup(t), file = path.join(root, "revoked");
  h.door = () => file;
  const attempts = [doorFor(h, "writer"), doorFor(h, "writer")];
  h.tables.session.set("writer", { ended: 10, state: "closed" });
  changed(h);
  await Promise.all([closeAgentDoor(h, "writer"), ...attempts.map(p => assert.rejects(p, { status: 403 }))]);
  assert.equal(existsSync(file), false);
  assert.ok(!h.live.agentDoors.has("writer"));
});

test("M2 releasing a shift during startup closes its listener before a fresh bind", async t => {
  const h = setup(t), file = path.join(root, "released");
  h.door = () => file;
  const starting = doorFor(h, "writer");
  await Promise.all([closeAgentDoor(h, "writer"), assert.rejects(starting, { status: 403 })]);
  assert.equal(existsSync(file), false);
  assert.equal(await doorFor(h, "writer"), file);
  const closing = closeAgentDoor(h, "writer");
  const reopened = doorFor(h, "writer");
  await closing;
  assert.equal(await reopened, file);
  assert.equal((await request(file, "/api/me")).status, 200);
});

test("D1 concurrent successor requests must each authorize their own handoff", async t => {
  const h = setup(t), file = path.join(root, "staged");
  h.door = () => file;
  h.tables.session.set("writer", { state: "waiting", origin: "hub", noted: { target: "next", handoff: "handoff" } });
  h.tables.session.add({ name: "next", root: "next", before: "writer", state: "starting", origin: "hub",
    zone: "docs", role: "build", since: 2 });
  const denied = assert.rejects(doorFor(h, "next", "wrong"), { status: 403 });
  const allowed = doorFor(h, "next", "handoff");
  await Promise.all([denied, assert.rejects(doorFor(h, "next"), { status: 403 })]);
  assert.equal(await allowed, file);
  await assert.rejects(doorFor(h, "next", "wrong"), { status: 403 });
  assert.equal((await request(file, "/api/me")).status, 403);
  h.tx(() => h.modules.session.confirm(h, h.tables.session.get("next"), "handoff"));
  assert.equal((await request(file, "/api/me")).status, 200);
});

test("D1 a reserved successor binds a closed door until transfer commits at ready", async t => {
  const h = setup(t), file = path.join(root, "transfer");
  h.tables.session.set("writer", { state: "waiting", origin: "hub", noted: { target: "next", handoff: "handoff" } });
  h.tables.session.add({ name: "next", root: "next", before: "writer", state: "starting", origin: "hub",
    zone: "docs", role: "build", since: 2 });
  const handler = (_req, res, who) => res.end(who.name);
  await assert.rejects(openDoor(h, "next", file, handler, "wrong"), { status: 403 });
  const close = await openDoor(h, "next", file, handler, "handoff");
  t.after(close);
  assert.equal((await request(file)).status, 403);
  h.tx(() => h.modules.session.confirm(h, h.tables.session.get("next"), "handoff"));
  assert.deepEqual(await request(file), { status: 200, body: "next" });
  assert.equal(h.tables.post.count("session='writer' AND state='held'"), 0);
});

test("D1 moving with bound work does not revoke the door between the two post changes", async t => {
  const h = setup(t), socket = path.join(root, "move");
  h.tables.zone.add({ id: "next-zone", title: "Next", opened: 1, joins: "free" });
  h.tables.task.add({ id: "story", number: 1, zone: "docs", owner: "writer", kind: "build", state: "doing", created: 1, changed: 1 });
  const close = await openDoor(h, "writer", socket, (_req, res, who) => res.end(who.zone));
  t.after(close);
  assert.equal((await request(socket)).body, "docs");
  await h.do("agent.move", { words: ["writer", "next-zone/docs"], options: { from: "docs/build" } });
  assert.equal(h.tables.post.first("WHERE session='writer' AND zone='docs'").state, "leaving");
  assert.equal((await request(socket)).body, "next-zone");
  assert.equal(h.modules.post.leavingRight(h, "writer", h.tables.task.get("story")), 3);
});

test("M2 a door names its session regardless of request fields and closes at the end of the session", async t => {
  const h = setup(t), socket = path.join(root, "d");
  const close = await openDoor(h, "writer", socket, async (_req, res, caller) => res.end(JSON.stringify(caller)));
  t.after(close);
  const { status, body } = await request(socket);
  assert.equal(status, 200);
  const who = JSON.parse(body);
  assert.equal(who.name, "writer");
  assert.equal(who.person, "user");
  assert.equal(who.proof, null);
  assert.equal(who.zone, "docs");
  h.tables.session.set("writer", { ended: 10, state: "closed" });
  changed(h);
  await assert.rejects(request(socket), { code: /ENOENT|ECONNREFUSED|ECONNRESET/ });
  await close();
  assert.equal(existsSync(socket), false);
});

test("M2 a door never replaces an ordinary file and never shortens into a shared temporary directory", async t => {
  const h = setup(t), file = path.join(root, "f");
  writeFileSync(file, "retain");
  await assert.rejects(openDoor(h, "writer", file, () => {}));
  assert.equal(readFileSync(file, "utf8"), "retain");
  assert.notEqual(door("a/b"), door("a-b"));
  assert.ok([AGENTS, path.join(SWARM_HOME, "doors")].some(dir => door("writer").startsWith(dir + path.sep)));
  assert.throws(() => door("../user"));
});

test("S127 program sockets are restored from active rows, never from token-only entries, and close on revocation", async t => {
  const h = setup(t);
  h.door = name => path.join(root, name);
  for (const [name, token] of [["bot", false], ["key", true]])
    h.tx(() => h.verbs.get("program.add").run(h, { name, token, zone: ["docs"], right: "see" }, local));
  const service = await programDoors(h, async (_req, res, caller) => res.end(caller.name));
  t.after(service.stop);
  assert.equal((await request(h.door("bot"))).body, "bot");
  assert.equal(existsSync(h.door("key")), false);
  h.tx(() => h.verbs.get("program.drop").run(h, { name: "bot" }, local));
  changed(h);
  await service.settled();
  assert.equal(existsSync(h.door("bot")), false);
});

test("M2 a root lead can enter before any zone opens", async t => {
  const h = kernel(t);
  h.tables.session.add({ name: "chief", role: "lead", state: "working", since: 1 });
  h.tables.post.add({ session: "chief", zone: "", role: "lead", chiefRole: "lead", state: "held", since: 1 });
  const file = path.join(root, "g");
  const close = await openDoor(h, "chief", file, (_req, res, who) => res.end(who.name));
  t.after(close);
  assert.equal((await request(file)).body, "chief");
});

test("S127 one blocked socket cannot prevent healthy programs starting or closing at expiry", async t => {
  const h = setup(t), failures = [];
  h.now = () => 100;
  h.door = name => path.join(root, name);
  h.fault = (where, error) => failures.push([where, error.message]);
  for (const name of ["one", "bad", "two"])
    h.tx(() => h.verbs.get("program.add").run(h, { name, zone: ["docs"], right: "see", ends: 10000 }, local));
  writeFileSync(h.door("bad"), "reserved");
  const service = await programDoors(h, (_req, res, who) => res.end(who.name));
  t.after(service.stop);
  assert.equal((await request(h.door("two"))).body, "two");
  assert.equal(failures.length, 1);
  assert.equal(h.dueAt("access expiry"), 10000);
  h.now = () => 10000;
  changed(h);
  await service.settled();
  assert.equal(existsSync(h.door("two")), false);
  assert.equal(readFileSync(h.door("bad"), "utf8"), "reserved");
});

test("S127 a member can open and list a personal program using the real door handler", async t => {
  const h = setup(t), person = "reader";
  h.door = name => path.join(root, name);
  h.tables.person.add({ id: person, at: 1, salt: "test" });
  h.tables.granted.add({ person, zone: "docs", level: 3, by: "user", at: 1 });
  const caller = { name: person, person, role: "member", proof: "device", trust: "member" };
  const added = await h.do("program.add", { args: { name: "reader-bot", zone: ["docs"], right: "see" } }, caller);
  assert.equal(added.id, "reader-bot");
  assert.deepEqual(h.read("programs", {}, caller).rows.map(r => r.id), [added.id]);
  assert.deepEqual(h.read("programs", {}, local).rows, []);
  const service = await programDoors(h);
  t.after(service.stop);
  assert.equal((await request(added.door)).status, 400);
  const response = await request(added.door, "/api/tasks");
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body).rows, []);
});

test("Ch22: through() during hub.closing throws status 503 away problem without raising hub.fault", async t => {
  const { through } = await import("../core/window.mjs");
  const { isProblem } = await import("../core/answer.mjs");
  const { handler } = await import("../core/http.mjs");
  const h = setup(t);
  const caller = { name: "reader", person: "reader", role: "member", proof: "device", trust: "member" };
  h.tables.person.add({ id: "reader", at: 1, salt: "test" });
  h.tables.granted.add({ person: "reader", zone: "docs", level: 3, by: "user", at: 1 });
  const view = through(h, caller);
  t.after(() => h.store.close());
  const faultsBefore = h.events.count("kind='hub.fault'");
  await h.close();
  assert.throws(() => view.access, err => isProblem(err) && err.status === 503 && err.code === "away" && err.message === "this entrance is closed");
  // Serving a request through core/requests.mjs while hub.closing returns 503 with zero hub.fault
  const http = await import("node:http");
  const srv = http.createServer((req, res) => handler(h)(req, res, caller));
  await new Promise(resolve => srv.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => srv.close(resolve)));
  const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/tasks`);
  const body = await res.json();
  assert.equal(res.status, 503);
  assert.equal(body.error, "away");
  assert.equal(h.events.count("kind='hub.fault'"), faultsBefore);
});