import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const code = path.resolve(import.meta.dirname, ".."), root = { lang: "zh-CN", dataset: {} };
Object.assign(globalThis, {
  document: { documentElement: root, addEventListener() {}, getElementById: () => null, querySelector: () => null, createElement: () => ({ getContext: () => ({}) }) },
  location: { hash: "", search: "", pathname: "/" }, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} })
});

const lines = ["core", "modules"].flatMap(folder => fs.readdirSync(path.join(code, folder), { recursive: true }).filter(name => name.endsWith(".mjs"))
  .flatMap(name => fs.readFileSync(path.join(code, folder, name), "utf8").split("\n").map(line => [line, folder + "/" + name])));
/** Whatever the hub writes into the log with a name to fill in is read by the user on the page. */
const sentences = new Map(lines.flatMap(([line, file]) => [...line.matchAll(/"((?:[^"\\]|\\.)*)"/g)]
  .filter(([, text]) => /\{\w+\}/.test(text) && /[a-z]{2} |[a-z]\.$/.test(text) && !text.includes("$"))
  .map(([, text]) => [text, file])));
/** And so are its reasons, next steps, notes and titles without a name in them, unless the line has their Chinese beside it. */
const reasons = new Map(lines.filter(([line, file]) => file !== "core/words.mjs" && !/\bzh\b|\bfail\(|\bargs: /.test(line)).flatMap(([line, file]) =>
  [...line.matchAll(/(?:\b(?:next|why|note|effect|title|text|what|detail)\s*[:=]|\b(?:failure|expireNotices|finish|repair|stopProof|cancel|reopen|unknown)\()[^"`]*"([A-Z][a-z]+ [^"\\{$]*[a-z][.?!]?)"/g), ...(file.startsWith("modules/") ? line.matchAll(/\b(?:closeZone|leave|drop|close)\([^"`]*"([a-z]+ [^"\\{$]*[a-z])"/g) : [])].map(([, text]) => [text, file])));

test("every sentence of the hub has a Chinese one, with no name in it that the hub doesn't give", async () => {
  for (const name of fs.readdirSync(path.join(code, "web")).filter(name => name.endsWith(".js") && !["app.js", "early.js"].includes(name))) {
    await import("../web/" + name);
  }
  const { t } = await import("../web/say.js"), names = text => new Set([...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name));
  assert.ok(sentences.size > 80, "the sentences are found in the code");
  const missing = [], strange = [];
  for (const [text, file] of sentences) {
    const said = t(text);
    if (said === text) missing.push(`${file}: ${text}`);
    else if (!names(said).isSubsetOf(names(text))) strange.push(`${text} -> ${said}`);
  }
  assert.deepEqual({ missing, strange }, { missing: [], strange: [] });
});

test("every reason, next step and title that the hub writes has a Chinese one", async () => {
  const { t } = await import("../web/say.js");
  assert.ok(reasons.size > 40, "they are found in the code: " + reasons.size);
  assert.deepEqual([...reasons].filter(([text]) => [text, text.replace(/\.$/, "")].every(one => t(one) === one)).map(([text, file]) => file + ": " + text), []);
});

test("every kind of event says something, in both languages, and what is missing in one is left out of its sentence", async () => {
  const { told, tell } = await import("../modules/log/told.mjs"), { t } = await import("../web/say.js"), { filled } = await import("../web/plain.js"), names = (text) => [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name);
  await import("../web/log-view.js");
  for (const [kind, sentences] of Object.entries(told)) for (const one of sentences) {
    assert.notEqual(t(one), one, "no Chinese: " + kind);
    assert.deepEqual(names(t(one)).filter((name) => !names(one).includes(name)), [], kind);
  }
  const hub = { tables: { task: { get: (id) => (id === "T7" ? { title: "Read a PDF" } : undefined) }, artifact: { get: () => undefined }, resource: { get: () => undefined } } }, words = { speaker: (name) => name ?? "The hub", span: (ms) => ms / 1000 + " s" };
  const said = (kind, more = {}) => tell(hub, { kind, ...more }, words)?.text;
  for (const kind of Object.keys(told)) assert.doesNotMatch(said(kind.split(" ")[0]) ?? "", /undefined|null|\{|“”|# |  /, kind);
  assert.equal(said("proof.unmet", { ref: "proof/3", data: { about: "task/T7", round: 2, lacked: ["speed", "guide"] } }), "“Read a PDF” missed 2 of its conditions in round 2.");
  assert.equal(said("context.changed", { by: "ada", data: { title: "Plan", version: 4 } }), "ada wrote version 4 of “Plan”.");
  assert.equal(said("context.changed", { by: "ada", data: { title: "Plan", version: 1, new: true } }), "ada added “Plan” to the library.");
  assert.equal(said("context.changed", { by: "ada" }), "ada updated a file in the library.");
  assert.equal(said("halt.on", { by: "user", data: { scope: "*", why: "too expensive" } }), "user stopped the whole swarm: too expensive.");
  assert.equal(said("session.ceiling", { ref: "session/ada", data: { who: "ada", share: 0.85 } }), "ada has used 85% of its budget ceiling.");
  assert.equal(said("session.ceiling", { ref: "session/ada", data: { who: "ada" } }), "ada has nearly reached its budget ceiling.");
  assert.equal(said("session.ceiling", { ref: "session/ada", data: { who: "ada", share: 1.06, held: true } }), "ada has reached its budget ceiling.");
  assert.equal(t("{who} has used {percent}% of its budget ceiling.", { who: "ada", percent: 85 }), "ada 的会话预算已用 85%。");
  assert.equal(t("{who} has nearly reached its budget ceiling.", { who: "ada" }), "ada 的会话预算快用完了。");
  assert.equal(t("{who} has reached its budget ceiling.", { who: "ada" }), "ada 已达到会话预算上限。");
  assert.equal(said("hub.unknown"), undefined);
  assert.equal(filled("{who} sent a message to {other}: {what}.", { who: "ada", other: "ben", what: "" }), "{who} sent a message to {other}.");
  assert.equal(filled("Half within {time}, the slowest after {most}.", { time: "" }), undefined);
});
