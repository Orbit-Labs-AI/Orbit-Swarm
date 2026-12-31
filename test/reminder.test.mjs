import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";

test("K5 the guide's reminder rechecks task and permission at delivery and never rings twice", async t => {
  const guide = await readFile(new URL("../guide/module.md", import.meta.url), "utf8");
  const source = /\x60{3}js\n([\s\S]*?)\n\x60{3}/.exec(guide)[1].replace("../core/answer.mjs", new URL("../core/answer.mjs", import.meta.url).href);
  const { reminderModule } = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  let allowed = true;
  const sent = [], jobs = [], rings = [];
  const module = reminderModule({ may: () => allowed, notify: (...args) => rings.push(args) });
  let now = 0, next = 0;
  const h = new Hub(new Store(":memory:"), { now: () => now });
  t.after(async () => { await h.close(); h.store.close(); });
  h.use(module, { name: "zone" }, { name: "message", send: (_, m) => sent.push(m) },
    { name: "session", sql: "CREATE TABLE session(name TEXT PRIMARY KEY, person TEXT)", tables: { session: { key: "name" } } },
    { name: "task", sql: "CREATE TABLE task(id TEXT PRIMARY KEY, zone TEXT, state TEXT)", tables: { task: {} },
      events: { "task.done": { keep: "ever" } } });
  h.order = (kind, input) => jobs.push([kind, input]);
  const author = { name: "writer", person: "person", zone: "core" };
  h.tables.session.add({ name: author.name, person: author.person });
  h.tables.task.add({ id: "T1", zone: "core", state: "done" });
  const add = () => h.tx(() => h.verbs.get("remind.add").run(h, { text: "private", at: ++next, task: "T1" }, author)).id;
  const deliver = id => {
    const row = h.tables.reminder.get(id);
    now = row.at;
    h.tx(() => module.due["remind.give"].run(h, row));
  };
  assert.throws(add, { code: "state" });
  h.tables.task.set("T1", { state: "doing" });
  const changed = add(), revoked = add(), due = add();
  h.tables.task.set("T1", { state: "done" });
  deliver(changed);
  h.tables.task.set("T1", { state: "doing" });
  allowed = false;
  deliver(revoked);
  allowed = true;
  deliver(due);
  deliver(due);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].from.person, author.person);
  assert.equal(jobs.length, 1);
  const [[kind, input]] = jobs;
  await module.jobs[kind].run(h, input, h.signal);
  assert.deepEqual(rings[0].slice(0, 2), [author.name, "You have a reminder."]);
});
