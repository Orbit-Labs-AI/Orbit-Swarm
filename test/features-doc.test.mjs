import "./home.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CODE } from "../core/paths.mjs";
import { declared } from "../core/frame.mjs";
import { MODULES } from "../core/modules.mjs";
import {
  loadDatabase,
  renderFeatures,
  scanAcpHarnesses,
  scanCommandsMd,
  scanCoreTables,
  scanModulesMd,
  summarizeCoverage,
  validateDatabase
} from "../tools/features.mjs";

const table = declared(MODULES);
const db = loadDatabase();
const BT = String.fromCharCode(96);
const slug = s => s.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
const clone = v => structuredClone(v);

test("features.json covers every module, core table, command, and ACP harness with zero errors", () => {
  const errors = validateDatabase(db, { root: CODE, modules: MODULES, table });
  assert.deepEqual(errors, []);
  const stats = summarizeCoverage(db, { root: CODE, modules: MODULES, table });
  assert.equal(stats.modules.covered, MODULES.length);
  assert.equal(stats.modules.covered, scanModulesMd(CODE).length);
  assert.equal(stats.coreTables.covered, scanCoreTables(CODE, MODULES).length);
  assert.equal(stats.commands.covered, table.functions.length);
  assert.equal(stats.commands.covered, scanCommandsMd(CODE).length);
  assert.equal(stats.harnesses.acp, scanAcpHarnesses(CODE).length);
  assert.deepEqual(Object.keys(stats.byLayer), ["kernel", "boards", "execution", "operations"]);
});

test("generated bilingual feature matrices are fresh, structurally matched, and have zero broken links", () => {
  const rendered = renderFeatures(db, { root: CODE, modules: MODULES, table });
  for (const [name, expected] of Object.entries(rendered)) {
    const file = path.join(CODE, "docs", "reference", name);
    assert.equal(fs.readFileSync(file, "utf8"), expected, name + " is stale; run node tools/features.mjs");
  }
  const en = rendered["features.md"];
  const zh = rendered["features.zh-CN.md"];
  const shape = text => ({
    headings: [...text.matchAll(/^(#+) /gm)].map(m => m[1].length),
    ids: [...text.matchAll(new RegExp("^\\| " + BT + "([A-Z]{3}-\\d{2})" + BT + " \\|", "gm"))].map(m => m[1]),
    rows: text.split("\n").filter(l => l.startsWith("| ")).length,
    statuses: [...text.matchAll(new RegExp("\\| " + BT + "(0\\.1\\.1-rc\\.1|0\\.1\\.0|experimental|deprecated)" + BT + " \\|", "g"))].map(m => m[1])
  });
  assert.deepEqual(shape(zh), shape(en));
  assert.match(en, /features\.zh-CN\.md/);
  assert.match(zh, /features\.md/);
  assert.doesNotMatch(en, /\.\.\/\.\.\/docs\//);
  assert.doesNotMatch(zh, /\.\.\/\.\.\/docs\//);

  const anchorCache = new Map();
  const anchors = abs => {
    if (!anchorCache.has(abs)) {
      const fence = new RegExp(BT + "{3}[\\s\\S]*?" + BT + "{3}", "g");
      const text = fs.readFileSync(abs, "utf8").replace(fence, "");
      anchorCache.set(abs, new Set([...text.matchAll(/^#+ (.+)$/gm)].map(m => slug(m[1]))));
    }
    return anchorCache.get(abs);
  };
  const broken = [];
  for (const [name, text] of Object.entries(rendered)) {
    const baseDir = path.join(CODE, "docs", "reference");
    for (const m of text.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
      const target = m[1];
      if (/^(?:https?:|mailto:)/.test(target)) continue;
      const [rel, jump] = target.split("#");
      const dest = rel ? path.resolve(baseDir, rel) : path.join(baseDir, name);
      if (!fs.existsSync(dest)) broken.push(name + " -> missing " + target);
      else if (jump && !anchors(dest).has(decodeURIComponent(jump))) broken.push(name + " -> missing anchor " + target);
    }
  }
  assert.deepEqual(broken, []);
});

test("validateDatabase rejects drift, duplicates, broken links, private paths, and filler prose", () => {
  const cases = [
    ["uncovered module", d => { d.features.find(f => f.id === "KRN-04").modules = []; }, /uncovered module: log/],
    ["unknown module", d => { d.features[0].modules.push("ghost_mod"); }, /unknown module ghost_mod/],
    ["uncovered command", d => { d.features.find(f => f.id === "EXT-03").commands = []; }, /uncovered command: translate/],
    ["duplicate command", d => { d.features.find(f => f.id === "KRN-04").commands.push("translate"); }, /assigned to both/],
    ["duplicate id", d => { d.features[1].id = d.features[0].id; }, /duplicate feature id/],
    ["invalid status", d => { d.features[0].status = "beta"; }, /invalid status beta/],
    ["broken doc path", d => { d.features[0].docs.push({ path: "docs/wiki/nope.md", label: { en: "No", zh: "无" } }); }, /broken doc path/],
    ["missing anchor", d => { d.features[0].docs.push({ path: "docs/wiki/01-structure.md#nope", label: { en: "No", zh: "无" } }); }, /missing anchor/],
    ["private path", d => { d.features[0].summary.en = "See " + "/" + "home/alice/repo"; }, /user home path/],
    ["banned prose", d => { d.features[0].summary.zh = "提供丝滑体验"; }, /banned prose/],
    ["missing packageVersion", d => { d.packageVersion = "9.9.9"; }, /packageVersion/],
    ["missing ACP harness", d => { d.harnesses = d.harnesses.filter(h => h.id !== "kimi"); }, /uncovered ACP harness: kimi/]
  ];
  for (const [label, mutate, pattern] of cases) {
    const copy = clone(db);
    mutate(copy);
    const errs = validateDatabase(copy, { root: CODE, modules: MODULES, table });
    assert.ok(errs.some(e => pattern.test(e)), label + ": expected " + pattern + ", got " + JSON.stringify(errs));
  }
});

test("tools/features.mjs --check exits cleanly from CLI", () => {
  const out = execFileSync(process.execPath, [path.join(CODE, "tools", "features.mjs"), "--check"], {
    cwd: CODE,
    encoding: "utf8"
  });
  assert.match(out, /^features ok: \d+ features, \d+\/\d+ modules, \d+\/\d+ core tables, \d+\/\d+ commands/);
});
