import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { extension } from "../modules/extension.mjs";
import { guard } from "../modules/guard.mjs";
import { member } from "../modules/member.mjs";
import { zoneProjection } from "./kernel.mjs";
import { read } from "../core/access.mjs";
import { through } from "../core/window.mjs";

function board(t) {
  const h = new Hub(new Store(":memory:"));
  t.after(async () => { await h.close(); h.store.close(); });
  return h.use(extension,
    { name: "log", must: true },
    guard,
    { name: "mailer", needs: ["log"], events: { "mail.sent": { keep: "year" } },
      verbs: { "mail.send": { say: "sends mail", eg: ["swarm mail send"], right: "say", run() { return "sent"; } } },
      on: { "mail.sent": () => {} } },
    { name: "digest", needs: ["mailer"] });
}

test("S82 a global administrator sees the same backlog as the owner, never after revocation", async t => {
  const h = board(t).use(member, zoneProjection);
  await h.start();
  h.tables.person.add({ id: "serveradmin", title: "Admin", state: "open", at: h.now(), salt: "aa".repeat(16) });
  h.tables.granted.add({ person: "serveradmin", zone: "*", level: 5, by: "user", at: h.now() });
  h.tables.device.add({ id: "dev1", person: "serveradmin", kind: "node", pin: "pin-1", state: "open", at: h.now() });
  const view = through(h, { role: "member", person: "serveradmin", name: "serveradmin", end: "dev1", trust: "local" });
  await h.do("extension.off", { words: ["mailer on mail.sent", "quiet"] });
  for (let i = 0; i < 5; i++) h.emit("mail.sent");
  const behind = source => read(source, "extensions", {}).rows.find(r => r.name === "mailer").behind;
  assert.ok(behind(h) >= 5);
  assert.equal(behind(view), behind(h));
  h.timings.set("mailer on mail.sent", { slow: 3, max: 55, reported: 42 });
  assert.deepEqual(read(view, "extension", { name: "mailer" }).slow, [{ step: "mailer on mail.sent", count: 3, max: 55 }]);
  h.store.run("DELETE FROM granted WHERE person='serveradmin'");
  assert.throws(() => behind(view));
  assert.equal(view.seq, undefined);
  assert.equal(view.timings.size, 0);
});

test("S82 pause and resume an optional watch, never a protected watch", async t => {
  const h = board(t).use({ name: "reader", watch: {
    "reader.ready": { table: "rest", open: () => [], look() {} },
    "guard.scan": { table: "rest", open: () => [], look() {} },
  } });
  await h.start();
  const step = "watch reader.ready";
  assert.equal((await h.do("extension.off", { words: [step, "quiet"] })).id, step);
  assert.equal(h.tables.rest.get(step).why, "quiet");
  await h.do("extension.on", { words: [step] });
  assert.equal(h.tables.rest.get(step), undefined);
  await assert.rejects(h.do("extension.off", { words: ["watch guard.scan", "quiet"] }), { code: "right" });
});

test("S82 extension controls stop and resume one named step, then its module and dependants", async t => {
  const h = board(t);
  const off = step => h.do("extension.off", { words: [step, "too", "loud"] });
  const on = step => h.do("extension.on", { words: [step] });
  const state = name => h.read("extension", { name }).state;
  await off("mailer on mail.sent");
  const list = h.read("extensions", { state: "rests" });
  assert.equal(list.rows.length, 1);
  assert.equal(list.rows[0].why, "too loud");
  assert.equal(list.rows[0].step, "mailer on mail.sent");
  assert.equal(await h.do("mail.send"), "sent");
  await on("mailer on mail.sent");
  assert.equal(state("mailer"), "works");
  await off("mailer");
  assert.equal(state("digest"), "rests");
  await assert.rejects(h.do("mail.send"), { code: "state", message: /rests since.*swarm extension show/ });
  await on("mailer");
  assert.equal(state("digest"), "works");
  assert.equal(await h.do("mail.send"), "sent");
  await assert.rejects(off("log"), { code: "right" });
  await assert.rejects(off("guard"), { code: "right" });
  await assert.rejects(off("absent"), { code: "missing" });
  assert.equal(h.store.value("SELECT count(*) FROM rest"), 0);
});

test("S82 global administration is required even if a window exposes a blank resting map", t => {
  const h = board(t);
  const restricted = { ...h, owner: false, resting: new Map(), access: { global: 1, reach: new Map() } };
  assert.throws(() => h.reads.get("extensions").run(restricted, {}), { code: "right" });
});
