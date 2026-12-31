import "./home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { leaving } from "../core/leaving.mjs";
import { mask } from "../core/scrub.mjs";

const hub = {
  modules: { member: { private: (_h, where) => where.zone === "quiet" } },
  tables: {
    zone: { all: () => [{ id: "quiet", isolated: 1 }] },
    task: { all: () => [{ id: "T17", title: "Private proposal", private: 1 }] },
    machine: { all: () => [{ name: "desk-unit", address: "198.51.100.20" }] }
  }
};

test("S99 secrets, homes, private names and encoded forms never go out, including on task pushes", t => {
  const word = "always-" + "synthetic-".repeat(2);
  t.after(mask.also("sample", word));
  const comment = leaving(hub, { text: "About quiet: /home/example/project and " + word, to: "issue" });
  assert.equal(comment.action, "mask");
  assert.match(comment.text, /<zone-\d+>.*<path-\d+>.*<secret sample>/);
  assert.doesNotMatch(comment.text, /quiet|example|synthetic/);
  for (const raw of ["quiet", "desk-unit", "198.51.100.20", "/home/example/notes", "Private proposal", word]) {
    for (const value of [raw, encodeURIComponent(raw), Buffer.from(raw).toString("hex"), Buffer.from(raw).toString("base64")]) {
      const answer = leaving(hub, { text: value, to: "issue" });
      assert.equal(answer.action, "mask");
      assert.ok(!answer.text.includes(value));
    }
  }
  const stopped = leaving(hub, { text: "ok\n" + word, to: "push", file: "changes.js" });
  assert.equal(stopped.action, "refuse");
  assert.match(stopped.say, /line 2/);
  assert.doesNotMatch(JSON.stringify(stopped), /synthetic/);
});

test("S99 private places and opaque external URLs are refused, ordinary links survive", () => {
  assert.equal(leaving(hub, { zone: "quiet", text: "ok" }).action, "refuse");
  const token = "Ab1c".repeat(6);
  for (const url of ["https://example.org/" + token, "https://" + token + ".example.org", "https://example.org/#" + token]) {
    assert.equal(leaving(hub, { text: url, by: { name: "writer", origin: 1 } }).action, "refuse");
  }
  assert.equal(leaving(hub, { text: "See https://example.org/notes", to: "comment" }).action, "pass");
});
