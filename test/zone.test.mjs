import { kernel, person, root } from "./kernel.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { addTask } from "../modules/task.mjs";
import { openZone } from "../modules/zone.mjs";
import { keep } from "../modules/context.mjs";
import { read } from "../core/access.mjs";
import { book } from "../modules/usage.mjs";

test("an isolated zone is invisible in either direction, including direct handles and coordinator actions", async t => {
  const hub = kernel(t, root + "/zone-usage.db");
  const seed = (zone, isolated) => {
    openZone(hub, zone, { isolated, title: zone }, "user");
    const who = person(hub, zone + "-writer", { zone, role: "coord", title: zone });
    const task = addTask(hub, { id: zone + "-work", zone, title: zone, owner: who.name }, who.name);
    const path = root + "/" + zone + ".md";
    fs.writeFileSync(path, zone);
    const file = keep(hub, { path, task: task.id }, who.name);
    book(hub, { ...who, task: task.id }, [{ at: hub.now(), account: "engine/test", input: 8, output: 6, read: 0, write: 0, cost: 0 }]);
    hub.emit("note", { text: zone, zone, by: who.name });
    hub.tables.post.add({ session: who.name, zone, role: "build", state: "held", since: 1, by: "user" });
    return { zone, who: { ...who, person: "user", trust: "own" }, file: "A" + file.id, task: "T" + task.number };
  };
  const a = seed("cardamom", true), b = seed("cinnamon", false);
  for (const [actor, other] of [[a, b], [b, a]]) {
    const { zone, task, file, who } = other;
    const give = (verb, words = [], options) => hub.do(verb, { words, options }, actor.who);
    await assert.rejects(give("set", ["dispatch", "true"]), { status: 403 });
    await assert.rejects(give("set", ["public"]), { status: 403 });
    for (const [verb, options] of [["task.list"], ["file.list"], ["state"], ["zone.list"], ["task.graph"],
      ["stats.show", { by: "session" }], ["stats.show", { by: "task" }]]) {
      const text = await give(verb, verb === "stats.show" ? ["usage"] : [], options);
      assert.doesNotMatch(typeof text === "string" ? text : JSON.stringify(text), new RegExp(zone), verb);
    }
    assert.doesNotMatch(JSON.stringify(read(hub, "log", {}, actor.who)), new RegExp(zone));
    assert.throws(() => read(hub, "log", { zone }, actor.who), { status: 404, message: "there is no zone " + zone });
    for (const by of ["session", "task"]) {
      const { rows } = await read(hub, "figures", { names: "usage", by }, actor.who);
      assert.deepEqual(rows.map(r => r.key), [actor.zone + (by === "task" ? "-work" : "-writer")]);
    }
    assert.doesNotMatch(JSON.stringify(read(hub, "sessions", {}, actor.who)), new RegExp(zone));
    for (const key of ["session", "said"])
      assert.throws(() => read(hub, key, { id: who.name }, actor.who), { status: 404 });
    for (const [verb, words, options] of [["task.show", [task]], ["read", [file], {}],
      ["agent.find", [who.name, "work"]], ["zone.set", [zone], { isolated: "no" }],
      ["zone.close", [zone], { anyway: true }], ["agent.close", [who.name]], ["task.set", [task], { line: ["title: new"] }],
      ["task.hold", [task, "stop"]], ["task.free", [task]], ["agent.start", ["work"], { zone }], ["task.add", ["plant"], { zone }],
      ["write", ["report"], { task, text: "report" }], ["log.note", ["plant"], { ref: "task/" + zone + "-work" }]]) {
      await assert.rejects(give(verb, words, options), error => error.status === 404 || /isolated/.test(error.message), verb);
    }
    assert.equal(hub.tables.session.get(who.name).ended, null);
    assert.equal(hub.tables.zone.get(zone).state, "open");
  }
  assert.match((await hub.do("task.show", { words: [a.task] })).title, /cardamom/);
  assert.match((await hub.do("read", { words: [a.file] })).text, /cardamom/);
});

test("forced close drops open work with the reason, ends its workers and leaves other work alone", async t => {
  const h = kernel(t);
  const one = person(h, "writer"), peer = person(h, "tester", { role: "verify" });
  addTask(h, { id: "job", title: "write", zone: "core", owner: one.name, state: "doing" }, "user");
  addTask(h, { id: "peer", title: "test", zone: "core", verifier: peer.name, state: "verify" }, "user");
  addTask(h, { id: "other", title: "other", zone: "elsewhere" }, "user");
  await assert.rejects(h.do("zone.close", { words: ["core"] }), /open/);
  await h.do("zone.close", { words: ["core", "plan changed"], options: { anyway: true } });
  assert.equal(h.tables.task.count("state = 'dropped'"), 2);
  assert.equal(h.tables.session.count("ended IS NOT NULL"), 2);
  assert.match(h.events.first("WHERE kind = 'task.dropped'").detail, /plan changed/);
  assert.equal(h.tables.task.get("other").state, "ready");
});
