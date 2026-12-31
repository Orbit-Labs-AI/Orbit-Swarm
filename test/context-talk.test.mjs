import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { kernel, root, person } from "./kernel.mjs";
import { duplexPair } from "node:stream";
import { Peers } from "../modules/peer.mjs";
import { local } from "../core/rights.mjs";
import { format } from "../core/answer.mjs";
import { talks, talk } from "../modules/context/talk.mjs";

function fixtures(t) {
  const h = kernel(t);
  const files = [
    ["pi", "2026_pi-one.jsonl", [{ type: "session", id: "pi-one" }, { type: "message", message: { role: "user", content: [{ type: "text", text: "Importer for notes" }] } }]],
    ["codex", "rollout-2026-codex-one.jsonl", [{ type: "session_meta", payload: { id: "codex-one" } }, { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "text", text: "Importer for data" }] } }]],
    ["claude", "project/claude-one.jsonl", [{ type: "user", message: { role: "user", content: "Importer for lists" } }]]
  ];
  const dirs = {};
  for (const [id, name, rows] of files) {
    dirs[id] = fs.mkdtempSync(path.join(root, id));
    const file = path.join(dirs[id], name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, [...rows.map(row => JSON.stringify(row)), "broken"].join("\n") + "\n");
  }
  h.live.talkDirs = dirs;
  return h;
}

test("E5 a linked lookup keeps machine and harness identity and names an unreachable copy", { timeout: 5000 }, async t => {
  const a = fixtures(t), b = fixtures(t);
  new Peers(a, { id: "home" });
  new Peers(b, { id: "away", seed: "home" });
  const [x, y] = duplexPair();
  await Promise.all([a.peer.attach(x, { dial: true }), b.peer.attach(y)]);
  await b.ledger.wait("home", 1);
  const result = await talks(b, { words: "importer", machine: "home", harness: "pi" }, local);
  assert.equal(result.rows[0].ref, "home/pi/pi-one");
  const got = await talk(b, { id: result.rows[0].ref }, local);
  assert.equal(got.rows[0].text, "Importer for notes");
  assert.match(format(b.reads.get("recording"), got, { lang: "en" }).text, /damaged line/);
  b.peer.link("home").close();
  const partial = await talks(b, { words: "importer" }, local);
  assert.deepEqual(partial.missing, ["home"]);
  const read = b.reads.get("talks");
  assert.match(format(read, partial, { lang: "en" }).text, /home could not be asked.*3 damaged lines/);
  assert.match(format(read, partial, { lang: "zh" }).text, /home.*3 行/);
  const empty = await talks(b, { words: "importer", machine: "home" }, local);
  assert.match(format(read, empty, { lang: "en" }).text, /home could not be asked/);
});

test("E5 scoped search across three harnesses counts damaged rows and does not index the transcripts", { timeout: 5000 }, async t => {
  const h = fixtures(t);
  const found = await talks(h, { words: "importer" }, local);
  assert.deepEqual(found.rows.map(r => r.harness).sort(), ["claude", "codex", "pi"]);
  assert.equal(found.damaged, 3);
  assert.deepEqual(found.missing, []);
  const row = found.rows.find(r => r.harness === "pi");
  assert.equal((await talk(h, row, local)).rows[0].text, "Importer for notes");
  assert.equal(h.store.value("SELECT count(*) FROM words WHERE words MATCH 'Importer'"), 0);
  const agent = { ...person(h, "reader"), person: "user", trust: "own" };
  assert.equal((await talks(h, { words: "importer" }, agent)).rows.length, 0);
  await assert.rejects(talk(h, row, agent), /no conversation/);
});
