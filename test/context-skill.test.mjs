import test from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { kernel, person, speaker } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { accept, write } from "../modules/context.mjs";
import { of } from "../modules/context/kit.mjs";
import { upload } from "../modules/context/upload.mjs";
import { addTask } from "../modules/task.mjs";
import { compare, heard, completed, lessons } from "../modules/context/skill.mjs";

test("E4 exact tails distinguish a single unlucky first pass from a regression, with early and ties", () => {
  const rows = (n, good) => Array.from({ length: n }, (_, i) => ({ first: i < good, seconds: i + 1 }));
  const old = rows(50, 50);
  const one = compare(rows(8, 7), old), two = compare(rows(8, 6), old);
  assert.equal(one.verdict, "same");
  assert.ok(Math.abs(one.p - 8 / 58) < 1e-10);
  assert.ok(Math.abs(two.p - 28 / 1653) < 1e-10);
  assert.equal(two.verdict, "worse");
  assert.equal(two.tail, "lower");
  assert.equal(two.seconds, 4.5);
  assert.equal(compare(rows(8, 8), []).verdict, "early");
  assert.equal(compare(rows(7, 0), old).verdict, "early");
  assert.equal(compare(rows(8, 8), rows(8, 0)).verdict, "better");
  assert.equal(compare(rows(8, 0), rows(8, 0)).verdict, "same");
});

test("E4 three first-pass tasks with two writers propose a skill only once, and bad lessons leave the brief", t => {
  const h = kernel(t);
  const task = title => addTask(h, { title, zone: "core", state: "done", finished: h.now(), proof: "none" }, "user");
  const saved = heard(h, task("first"), { learned: "Inspect the other side." }, "writer");
  assert.match(saved.lesson, /^A\d+@1$/);
  assert.equal(lessons(h, "core").length, 1);
  for (const [i, by] of ["one", "one", "two"].entries()) {
    const a = task("attempt " + i);
    heard(h, a, { used: [saved.lesson] }, by);
    completed(h, a);
    completed(h, a);
    assert.equal(h.store.value("SELECT count(*) FROM skill_proposal"), i === 2 ? 1 : 0);
  }
  const proposed = h.store.value("SELECT task FROM skill_proposal");
  assert.match(h.tables.task.get(proposed).title, /skill/i);
  assert.equal(h.store.value("SELECT count(*) FROM used"), 3);
  for (let i = 0; i < 4; i++) heard(h, task("misled " + i), { wrong: [saved.lesson] }, "one");
  assert.equal(lessons(h, "core").length, 0);
});

test("E4 the person can review an agent's skill, not another agent of the same person", async t => {
  const h = kernel(t);
  const ada = speaker(h, person(h, "ada")), cora = speaker(h, person(h, "cora", { role: "coord" }));
  const guide = name => "---\nname: " + name + "\ndescription: Try it\n---\n# Try";
  const skill = await write(h, { path: "core:/kit/skill/plain/SKILL.md", text: guide("plain") }, ada);
  const ref = "A" + skill.id + "@1";
  await assert.rejects(accept(h, ref, "checked", ada), err => err.code === "right" && err.status === 403 && /yourself/.test(err.message));
  await assert.rejects(accept(h, ref, "checked", cora), err => err.code === "right" && err.status === 403 && /same person/.test(err.message));
  await accept(h, ref, "tried the example", local);
  assert.ok(of(h, ada).skills.some(s => s.slot === "skill/plain"));

  const files = [];
  for (const [path, text] of [["SKILL.md", guide("verify")], ["scripts/check.mjs", "export const ok = true;"]]) {
    const digest = hash("sha256", text), bytes = Buffer.byteLength(text);
    await upload(h, { who: cora.name, device: "here", boundary: "" }, digest, text, { bytes, length: bytes });
    files.push({ path, digest, bytes });
  }
  const folder = await write(h, { path: "core:/kit/skill/verify/", files }, cora);
  await accept(h, "core:/kit/skill/verify/SKILL.md@1", "checked the script", local);
  assert.ok(folder.entries.every(e => h.tables.artifact.get(e.id).version === 1));
  assert.ok(!of(h, ada).skills.some(s => s.slot === "skill/verify"));
});
