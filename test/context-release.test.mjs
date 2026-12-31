import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { kernel, person, root } from "./kernel.mjs";
import { openZone } from "../modules/zone.mjs";
import { keep, read } from "../modules/context.mjs";

const user = { name: "user", role: "user", person: "user", trust: "own", proof: "terminal" };
test("S27 human-only file.release checks guard & zone names, creates clean v1 without source link, logs context.released inside isolated zone only", async t => {
  const hub = kernel(t);
  openZone(hub, "core", { title: "Core" }, "user");
  openZone(hub, "core.staff", { title: "Staff", isolated: true }, "user");
  const staffAgent = { ...person(hub, "staff-a", { zone: "core.staff", role: "coord" }), person: "user", trust: "swarm" };
  const outsider = { ...person(hub, "outsider", { zone: "core" }), person: "user", trust: "swarm" };
  hub.tables.post.add({ session: outsider.name, zone: "core", role: "build", state: "held", since: 1, by: "user" });

  // File containing secret -> blocked by guard
  const secretFile = root + "/secret-leak.md";
  fs.writeFileSync(secretFile, "Token is sk-ant-api03-1234567890abcdefghijklmnop1234567890");
  const badSecret = keep(hub, { path: secretFile, zone: "core.staff", session: "staff-a", title: "Leak" }, "staff-a");
  await assert.rejects(
    hub.do("file.release", { words: ["A" + badSecret.id, "release summary"], options: { to: "core:/out.md" } }, user),
    err => err.code === "clash" && /guard blocked/.test(err.message)
  );

  // File mentioning isolated zone name -> blocked
  const namedFile = root + "/named-leak.md";
  fs.writeFileSync(namedFile, "Summary from core.staff internal review.");
  const badNamed = keep(hub, { path: namedFile, zone: "core.staff", session: "staff-a", title: "Named" }, "staff-a");
  await assert.rejects(
    hub.do("file.release", { words: ["A" + badNamed.id, "release summary"], options: { to: "core:/out.md" } }, user),
    err => err.code === "clash" && /isolated zone name/.test(err.message)
  );

  // Clean file: agent caller refused with person (403)
  const cleanFile = root + "/clean-summary.md";
  fs.writeFileSync(cleanFile, "Quarterly headcount approved for Q3.");
  const cleanArt = keep(hub, { path: cleanFile, zone: "core.staff", session: "staff-a", title: "Summary" }, "staff-a");
  await assert.rejects(
    hub.do("file.release", { words: ["A" + cleanArt.id, "release summary"], options: { to: "core:/summary.md" } }, staffAgent),
    err => err.status === 403 || err.status === 404
  );

  // Human releases clean file -> clean v1 at target with ZERO source metadata, context.released logged ONLY inside core.staff
  fs.writeFileSync(cleanFile, "a later unrelated source");
  const res = await hub.do("file.release", { words: ["A" + cleanArt.id, "release summary"], options: { to: "core:/summary.md" } }, user);
  assert.equal(res.version, 1);
  assert.equal(res.zone, "core");
  assert.equal(res.text, "Quarterly headcount approved for Q3.");

  const releasedId = Number(res.released.slice(1));
  const releasedRow = hub.tables.artifact.get(releasedId);
  assert.equal(releasedRow.zone, "core");
  assert.equal(read(hub, "core:/summary.md", user).text, res.text);
  assert.equal(releasedRow.path, null, "no source file path metadata leaked");
  assert.equal(releasedRow.session, null, "no isolated author session metadata leaked");
  assert.equal(releasedRow.task, null, "no isolated source task metadata leaked");

  // context.released logged ONLY in core.staff, invisible to outsider
  const ev = hub.events.first("WHERE kind = 'context.released'");
  assert.ok(ev);
  assert.equal(ev.zone, "core.staff");
  hub.emit("note", { zone: "core", text: "visible to outsiders" });
  const outsiderLog = JSON.stringify(await hub.do("log.list", {}, outsider));
  assert.match(outsiderLog, /visible to outsiders/);
  assert.doesNotMatch(outsiderLog, /core\.staff|context\.released/);
});
