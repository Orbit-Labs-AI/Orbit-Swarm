import test from "node:test";
import assert from "node:assert/strict";
import { kernel, person, speaker } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { read, write, context } from "../modules/context.mjs";
import { change, drop, landed, follow, notify, undo } from "../modules/context/fresh.mjs";

function board(t) {
  const h = kernel(t);
  for (const id of ["core", "private"]) h.tables.zone.add({ id, title: id, opened: 1, project: { repo: id }, isolated: id === "private" });
  const agent = name => speaker(h, person(h, name));
  let clock = 1000;
  h.now = () => ++clock;
  return { h, ada: agent("ada"), ben: agent("ben") };
}

test("S20 a similar title names the visible current entry, not a hidden or stale one", async t => {
  const { h, ada } = board(t);
  await h.start();
  const add = (path, title, who) => write(h, { path, title, text: "Unique words" }, who);
  const title = "Renew sample subscriptions";
  await add("private:/secret.md", title, local);
  const one = await add("core:/first.md", "Renew sample plans", ada);
  assert.equal(one.similar, undefined);
  const two = await add("core:/second.md", title, ada);
  assert.equal(two.similar?.id, one.id);
  assert.ok(!JSON.stringify(two).includes("secret.md"));
  h.tables.artifact.set(one.id, { stale: "changed" });
  h.tables.artifact.set(two.id, { stale: "changed" });
  assert.equal((await add("core:/third.md", title, ada)).similar, undefined);
});

test("E7.3 an unresolved clash wakes the current coordinator after half an hour", async t => {
  const { h, ada, ben } = board(t), path = "core:/merge.md";
  person(h, "captain", { role: "coord", zone: "core" });
  h.tables.zone.set("core", { chief: "captain" });
  h.tables.post.add({ session: "captain", role: "coord", chiefRole: "coord", zone: "core", state: "held", since: h.now() });
  const first = await write(h, { path, text: "base" }, ada);
  await write(h, { path, text: "left", base: 1 }, ada);
  const clash = await write(h, { path, text: "right", base: 1 }, ben);
  assert.equal(clash.cause, "clash");
  const due = h.tables.file_notice.first("WHERE entry=?", first.id);
  assert.equal(due?.n, clash.version);
  const version = h.store.get("SELECT at FROM version WHERE entry=? AND n=?", first.id, clash.version);
  assert.equal(due.due, version.at + 30 * 60000);
  h.now = () => due.due;
  h.tx(() => notify(h, due));
  const message = h.tables.message.first("WHERE text LIKE ?", "%A" + first.id + "@" + clash.version + "%");
  assert.ok(message?.to.includes("captain"));
});

test("S20 directory and file changes mark only this repository, and an explicit check is recorded", async t => {
  const { h } = board(t), path = "core:/one.md";
  const { id } = await write(h, { path, text: "describes a parser" }, local);
  change(h, { what: path, covers: ["src/parser/**"] }, local);
  const changed = (repo, files) => landed(h, { zone: "core", data: { repo, files } });
  changed("private", ["src/parser/read.mjs"]);
  assert.ok(!read(h, path, local).stale);
  changed("core", ["src/parser/read.mjs"]);
  assert.ok(read(h, path, local).stale);
  change(h, { what: path, checked: "only names changed" }, local);
  assert.ok(!read(h, path, local).stale);
  assert.equal(h.store.value("SELECT why FROM file_action WHERE entry=? AND kind='checked'", id), "only names changed");
  changed("core", ["src/"]);
  assert.ok(read(h, path, local).stale);
});

test("S26 move follows the entry, not a chain, and reuse of the original path takes precedence", async t => {
  const { h } = board(t), path = "core:/one.md";
  const { id } = await write(h, { path, text: "old" }, local);
  change(h, { what: path, to: "core:/new.md" }, local);
  change(h, { what: "A" + id, to: "core:/last.md" }, local);
  assert.equal(read(h, path, local).path, "core:/last.md");
  await write(h, { path, text: "fresh" }, local);
  assert.equal(read(h, path, local).text, "fresh");
  assert.throws(() => change(h, { what: path, to: "private:/copy.md" }, local), /release/);
  drop(h, { what: path, why: "unused" }, local);
  await write(h, { path: "A" + (id + 1), back: 1 }, local);
  assert.equal(read(h, path, local).text, "fresh");
});

test("S21 undo two contributions without erasing another writer, including a merged head", async t => {
  const { h, ada, ben } = board(t), path = "core:/a.md";
  const text = "a\nb\nc\nd\ne";
  await write(h, { path, text }, local);
  await write(h, { path, text: "A\nb\nc\nd\ne", base: 1 }, ada);
  await write(h, { path, text: "A\nb\nC\nd\ne", base: 2 }, ben);
  await write(h, { path, text: "A\nb\nc\nd\nE", base: 2 }, ada);
  const other = "core:/b.md";
  await write(h, { path: other, text }, local);
  await write(h, { path: other, text: "untouched", base: 1 }, ben);
  const before = read(h, path, local).version;
  const plan = await undo(h, "ada", 0, "reverse", local, { dry: true });
  assert.equal(plan.entries.length, 1);
  assert.equal(read(h, path, local).version, before);
  await undo(h, "ada", 0, "reverse", local);
  assert.equal(read(h, path, local).text, "a\nb\nC\nd\ne");
  assert.equal(read(h, other, local).text, "untouched");
});

test("S21 the creation and edit brakes are durable and never leave a partial batch", async t => {
  const { h, ada } = board(t);
  for (let n = 0; n < 60; n++) await write(h, { path: "core:/task" + n, text: "first" }, ada);
  await assert.rejects(write(h, { path: "core:/another", text: "more" }, ada), /60/);
  const path = "core:/owned";
  await write(h, { path, text: "original" }, local);
  for (let n = 0; n < 30; n++) await write(h, { path, text: String(n), base: n + 1 }, ada);
  await assert.rejects(write(h, { path, text: "more", base: 31 }, ada), /30/);
  assert.equal(read(h, path, local).version, 31);
});

test("E7 a follower gets one coalesced line, never their own edits", async t => {
  const { h, ada, ben } = board(t), path = "core:/one.md";
  await write(h, { path, text: "first" }, ada);
  follow(h, { what: path }, ben);
  await write(h, { path, text: "second", base: 1 }, ben);
  assert.equal(h.store.value("SELECT count(*) FROM file_notice"), 0);
  await write(h, { path, text: "third", base: 2 }, ada);
  await write(h, { path, text: "fourth", base: 3 }, ada);
  const rows = h.tables.file_notice.all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].n, 4);
  h.tx(() => notify(h, rows[0]));
  assert.equal(h.store.value("SELECT count(*) FROM receipt WHERE reader='ben'"), 1);
  assert.equal(h.store.value("SELECT count(*) FROM file_notice"), 0);
});

test("E7 a follower still receives one coalesced notice when they write after another author before due", async t => {
  const { h, ada, ben } = board(t), path = "core:/coalesce.md";
  // Real sessions created on a hub store empty string for person; notify must resolve them cleanly.
  h.tables.session.set("ben", { person: "" });
  await write(h, { path, text: "v1" }, ada);
  follow(h, { what: path }, ben);
  await write(h, { path, text: "v2", base: 1 }, ada);
  await write(h, { path, text: "v3", base: 2 }, ben);
  const rows = h.tables.file_notice.all("WHERE reader='ben'");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].by, "ada");
  assert.equal(rows[0].n, 3);
  h.tx(() => notify(h, rows[0]));
  assert.equal(h.store.value("SELECT count(*) FROM receipt WHERE reader='ben'"), 1);
  assert.equal(h.store.value("SELECT count(*) FROM file_notice"), 0);
});

test("S26 file drop refuses entries linked by markdown links or vault paths until --anyway or linker drop", async t => {
  const { h } = board(t);
  const a = await write(h, { path: "core:/notes/old-ref.md", text: "Target A" }, local);
  const b = await write(h, { path: "core:/notes/other.md", text: "Target B" }, local);
  const priv = await write(h, { path: "private:/hidden.md", text: "Isolated" }, local);
  const linker = await write(h, {
    path: "core:/notes/linker.md",
    text: "See core:/notes/old-ref.md and [other](other.md) and private:/hidden.md."
  }, local);
  assert.throws(() => drop(h, { what: "core:/notes/old-ref.md", why: "cleanup" }, local), /needs this file/);
  assert.throws(() => drop(h, { what: "core:/notes/other.md", why: "cleanup" }, local), /needs this file/);
  // Cross-boundary reference from core does not pin or leak private isolated entry
  assert.equal(drop(h, { what: "private:/hidden.md", why: "isolated cleanup" }, local)[0].dropped, true);
  // --anyway overrides reference check
  assert.equal(drop(h, { what: "core:/notes/old-ref.md", why: "forced", anyway: true }, local)[0].dropped, true);
  // Dropping the linker unblocks dropping target B without --anyway
  drop(h, { what: "A" + linker.id, why: "linker gone" }, local);
  assert.equal(drop(h, { what: "A" + b.id, why: "now unreferenced" }, local)[0].dropped, true);
  assert.ok(a.id > 0 && priv.id > 0);
});
