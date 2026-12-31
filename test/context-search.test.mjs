import test from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { through } from "../core/rights.mjs";
import { write } from "../modules/context.mjs";

test("E10 repeated headings keep their line and version; hidden, held or stale hits cannot take the last slot", async t => {
  const hub = kernel(t);
  hub.modules.search.start(hub);
  for (const id of ["core", "other"]) hub.tables.zone.add({ id, title: id, opened: 1, isolated: id === "other" });
  const owner = { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", zone: "core" };
  const path = "core:/example.md";
  const first = await write(hub, { path, text: "# Example\nindigo\n# Example\nindigo again" }, owner);
  const hidden = await write(hub, { path: "other:/other.md", text: "indigo hidden" }, owner);
  hub.tables.person.add({ id: "viewer", at: 1, salt: "synthetic" });
  hub.store.run("INSERT INTO granted(person,zone,level,at,by) VALUES('viewer','core',1,1,'user')");
  const view = through(hub, { name: "viewer", person: "viewer", trust: "member" });
  const result = view.read("search", { q: "indigo" });
  assert.deepEqual(result.map(r => r.line).sort(), [1, 3]);
  assert.ok(result.every(r => r.version === 1 && r.part === "Example" && r.ref === "artifact/" + first.id));
  assert.equal(view.read("search", { q: "indigo", limit: 1 }).length, 1);
  assert.equal(view.read("search", { q: "A" + hidden.id }).length, 0);
  assert.equal(view.read("search", { q: "hidden" }).length, 0);
  assert.equal(view.store.value("SELECT count(*) FROM words WHERE words MATCH 'hidden'"), 0);
  hub.store.run("UPDATE artifact SET version=2 WHERE id=?", first.id);
  assert.equal(view.read("search", { q: "indigo" }).length, 0);
  assert.equal(view.store.value("SELECT count(*) FROM words WHERE words MATCH 'indigo'"), 0);
  hub.store.run("UPDATE artifact SET version=1,held=1 WHERE id=?", first.id);
  assert.equal(view.read("search", { q: "indigo" }).length, 0);
});

test("E10 marking a message held or a task field private removes its words even for an exact match", t => {
  const hub = kernel(t);
  hub.modules.search.start(hub);
  const id = hub.tables.message.add({ sender: "writer", to: ["reader"], at: 1, zone: "core", text: "hidden prose", kind: "note", held: 1 });
  hub.tx(() => hub.touch("message/" + id));
  assert.equal(hub.read("search", { q: "hidden" }).length, 0);
  assert.equal(hub.read("search", { q: "#" + id }).length, 0);
});
