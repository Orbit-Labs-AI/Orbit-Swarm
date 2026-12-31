import { board, get } from "../type.mjs";
import { matchesOf } from "../type/try.mjs";
import { fixtureOf } from "./read.mjs";

function findCondition(sheet, name, prefix = "") {
  for (const c of [...sheet?.conditions ?? [], ...sheet?.gates ?? []]) {
    const full = prefix + c.name;
    if (c.sheet) {
      const hit = findCondition(c.sheet, name, full + ".");
      if (hit) return hit;
    } else if (full === name) return c;
  }
}

async function simulateCheck(type, { run, source, rule }) {
  const reader = {
    base: type.program.id,
    find: type.rules.find?.value,
    join: type.rules.join?.value,
    holds: type.rule("holds")?.source,
    unknown: type.rule("unknown")?.source
  };
  const res = await fixtureOf({ read: type.id, reader, source, rule }, run);
  return res.text ? { result: res.result, why: res.text } : { result: res.result };
}

async function* replayChecks(window, { of, since, limit = 1001 }) {
  if (!window.tables?.run) return;
  let yielded = 0, beforeAt = null, beforeId = null;
  for (;;) {
    const batch = window.tables.run.all(
      `WHERE era IS NULL AND ended IS NOT NULL
        AND (? IS NULL OR at >= ?)
        AND (? IS NULL OR at < ? OR (at = ? AND id < ?))
        ORDER BY at DESC, id DESC LIMIT 200`,
      since ?? null, since ?? null, beforeAt, beforeAt, beforeAt, beforeId
    );
    if (!batch.length) return;
    for (const r of batch) {
      beforeAt = r.at;
      beforeId = r.id;
      let readName, source, rule;
      if (r.check != null) {
        const c = window.tables.checks?.get(r.check);
        if (c) ({ read: readName, source, rule } = c);
      } else if (r.proof != null) {
        const p = window.tables.proof?.get(r.proof);
        const v = window.tables.verdict?.first("WHERE run=?", r.id);
        const c = p?.sheet && v && findCondition(p.sheet, v.name);
        if (c) ({ read: readName, source, rule } = c);
      }
      if (!readName) continue;
      let itemType;
      try { itemType = get(window, "check", readName, undefined, { zone: r.zone ?? undefined }); }
      catch { continue; }
      if (itemType.aside || !matchesOf("check", itemType, of)) continue;
      const digest = source ? r.kept?.[source] : r.log;
      let output;
      if (digest) {
        try { output = (await window.objects.get(digest)).toString("utf8"); }
        catch { continue; }
      } else if (!source && itemType.program.id === "exit" && Number.isInteger(r.code)) {
        output = "";
      } else {
        continue;
      }
      const run = {
        code: r.code, seconds: r.seconds, signal: r.signal, state: r.state, cut: r.cut,
        ...(source ? { kept: { [source]: output } } : { output })
      };
      const row = { what: "run/R" + r.id, run, source, rule };
      yield { ...row, before: await simulateCheck(itemType, row) };
      if (++yielded >= limit) return;
    }
    if (batch.length < 200) return;
  }
}

export const sql = `
CREATE TABLE IF NOT EXISTS proof (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE,
  at INTEGER NOT NULL, zone TEXT, person TEXT, by TEXT,
  about TEXT,
  round INTEGER, epoch TEXT, kind TEXT NOT NULL,
  subject TEXT NOT NULL, input TEXT, sheet TEXT NOT NULL,
  state TEXT NOT NULL,
  asked TEXT, due INTEGER,
  met INTEGER, score REAL, facts TEXT, lacked TEXT,
  planted TEXT, origin INTEGER, ended INTEGER, held INTEGER, era TEXT);
CREATE INDEX IF NOT EXISTS proof_about ON proof(about, id);
CREATE INDEX IF NOT EXISTS proof_open ON proof(state) WHERE ended IS NULL;

CREATE TABLE IF NOT EXISTS verdict (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, proof INTEGER, zone TEXT, name TEXT NOT NULL, digest TEXT NOT NULL,
  input TEXT, change TEXT, envd TEXT,
  how TEXT NOT NULL, by TEXT, family TEXT, class TEXT,
  own INTEGER NOT NULL DEFAULT 0,
  result TEXT NOT NULL, why TEXT, outcome TEXT,
  value REAL, facts TEXT, text TEXT, saw TEXT,
  "check" INTEGER, run INTEGER, took INTEGER,
  until INTEGER, detach INTEGER, void TEXT, cost REAL, seconds REAL, held INTEGER, era TEXT);
CREATE INDEX IF NOT EXISTS verdict_proof ON verdict(proof, name, id);
CREATE INDEX IF NOT EXISTS verdict_check ON verdict("check", id) WHERE "check" IS NOT NULL;
CREATE INDEX IF NOT EXISTS verdict_same ON verdict(digest, input, envd) WHERE result <> 'unknown';
CREATE INDEX IF NOT EXISTS verdict_at ON verdict(at);
CREATE INDEX IF NOT EXISTS verdict_source ON verdict(took) WHERE took IS NOT NULL;

CREATE TABLE IF NOT EXISTS checks (
  id INTEGER PRIMARY KEY, zone TEXT, name TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
  command TEXT NOT NULL, read TEXT NOT NULL, reader TEXT, source TEXT, rule TEXT, env TEXT NOT NULL, times INTEGER NOT NULL DEFAULT 1,
  needs TEXT NOT NULL, first INTEGER,
  covers TEXT, reads TEXT, code TEXT, keep TEXT,
  turn TEXT NOT NULL, every INTEGER, next INTEGER, awaits TEXT,
  digest TEXT NOT NULL, state TEXT NOT NULL, allowed TEXT, pending TEXT,
  made TEXT, by TEXT, person TEXT,
  runs INTEGER NOT NULL DEFAULT 0, flips INTEGER NOT NULL DEFAULT 0, incidents TEXT, strength REAL, until INTEGER,
  valid INTEGER, dirty INTEGER, faults TEXT, history TEXT, reason TEXT, created INTEGER NOT NULL, changed INTEGER NOT NULL, held INTEGER, era TEXT, UNIQUE (zone, name));
CREATE INDEX IF NOT EXISTS checks_digest ON checks(zone, digest);
`;

const zone = { writer: "zone", home: (_, row) => row.zone };
export const tables = {
  proof: { ...zone, json: ["epoch", "subject", "sheet", "asked", "facts", "lacked", "planted"],
    sees: `zone IN (SELECT zone FROM reach) AND (coalesce(json_extract(sheet, '$.private'),0)=0 OR person IN (SELECT name FROM me)
      OR EXISTS (SELECT 1 FROM json_each(asked) WHERE json_extract(value,'$.agent') IN (SELECT name FROM me)
        AND json_extract(value,'$.void') IS NULL))` },
  verdict: { ...zone, json: ["facts", "saw"], sees: "EXISTS (SELECT 1 FROM proof p WHERE p.id = verdict.proof)" },
  checks: { ...zone, json: ["needs", "reader", "covers", "reads", "code", "keep", "allowed", "pending", "incidents", "history", "faults"],
    ref: row => "check/" + row.id, sees: "zone" }
};

const CHECK_STATES = ["ahead", "new", "on", "aside", "off"];
const publicCheck = {
  kind: { parts: { met: "flag", score: "number", state: { one: CHECK_STATES } } },
  read(window, id) {
    const c = window.tables.checks.get(id);
    if (!c || c.era || c.held && !window.owner) return { ref: "check/" + id };
    const p = window.tables.proof?.first(
      "WHERE about = ? AND ended IS NOT NULL AND state != 'void' AND era IS NULL ORDER BY id DESC",
      "check/" + c.id
    );
    const values = { state: c.state };
    if (p?.met != null) values.met = Boolean(p.met);
    if (p?.score != null) values.score = p.score;
    return { ref: "check/" + c.id, values };
  }
};

export function types(hub) {
  if (board(hub, "check")) return;
  const numbers = keys => Object.fromEntries(keys.split(" ").map(n => [n, "number"]));
  const tests = { ...numbers("passed failed skipped total"), names: { list: "text" } };
  const protectedFacts = { tests, junit: tests, cover: numbers("lines branches changed"), lean: numbers("required axioms foreign"),
    tla: numbers("states distinct depth left broken"), smt: { ...numbers("unsat sat open"), consistent: "flag" } };
  board(hub, "check", {
    title: "Readers", zh: "结果读取器", folder: new URL("../../types/check/", import.meta.url),
    keys: {
      holds: { type: "rule", gives: "flag", order: "and", about: "Conditions of success" },
      unknown: { type: "rule", gives: "flag", order: "or", about: "Unusable reports" },
      find: { type: "patterns", order: "adds", about: "Numbers to extract" },
      join: { type: "flag", order: "fixed", about: "Join indented continuations" }
    },
    facts: numbers("code seconds"), protected: id => protectedFacts[id] ?? {},
    public: { C: publicCheck },
    replay: replayChecks, simulate: simulateCheck
  });
}

const handle = (kind, mark) => ({
  id: row => mark + row.id,
  find: (window, name) => window.tables[kind].get(Number(String(name).replace(mark, "")))
});
export const handles = { proof: handle("proof", "P"), check: handle("checks", "C") };
export const events = {
  "proof.revised": { keep: "year", data: "rubric version:int changed:json why" },
  "proof.asked": { keep: "year", data: "about round:int kind commands:int sentences:int" },
  "proof.needed": { keep: "year", data: "proof:int about person names:json apart:json exclude:json security:flag kind private:flag zone" },
  ...Object.fromEntries(["met", "unmet", "undecided"].map(state => ["proof." + state,
    { keep: "year", data: "about round:int score:num lacked:json why seconds:num cost:num" }])),
  ...Object.fromEntries("added allowed changed dropped turned aside steady shaky weak".split(" ").map(what => ["check." + what, { keep: "year", data: "check:int version:int state" }])),
  "judge.missed": { keep: "year", data: "class name" },
  "judge.thin": { keep: "year", data: "class name" },
  "check.judged": { keep: "year", data: "name result how value:num own:flag took:int" }
};
