import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CODE } from "../core/paths.mjs";
import { MODULES } from "../core/modules.mjs";
import { declared } from "../core/frame.mjs";
import { declare, split, take } from "../core/text.mjs";
import { help } from "../surface/help.mjs";
import { guide } from "../surface/guides.mjs";

const DOC_ROOTS = ["docs", "docs/guide", "docs/wiki", "docs/release"];
const PAGES = [
  "README.md",
  "CONTRIBUTING.md",
  ...DOC_ROOTS.flatMap(dir => fs.readdirSync(path.join(CODE, dir))
    .filter(name => name.endsWith(".md") && !name.endsWith(".zh-CN.md") && (dir !== "docs" || name === "README.md"))
    .map(name => dir + "/" + name))
];
const chinese = file => file.replace(/\.md$/, ".zh-CN.md");

// Files containing prose event/hub templates rather than interactive UI labels to press or open.
const NON_UI_WEB_FILES = new Set(["xterm.js", "hub-words.js", "log-words.js"]);

/** Scan JS source into string literals inside learn({...}) without eval. */
function scanLearnPairs(source) {
  const pairs = [];
  let i = 0;
  const n = source.length;
  const readString = quote => {
    let out = "";
    i++;
    while (i < n && source[i] !== quote) {
      if (source[i] === "\\") {
        i++;
        const ch = source[i++];
        out += ch === "n" ? "\n" : ch === "t" ? "\t" : ch === "r" ? "\r" : ch;
      } else {
        out += source[i++];
      }
    }
    i++;
    return out;
  };
  const skipWsAndComments = () => {
    while (i < n) {
      if (/\s/.test(source[i])) { i++; continue; }
      if (source[i] === "/" && source[i + 1] === "/") { while (i < n && source[i] !== "\n") i++; continue; }
      if (source[i] === "/" && source[i + 1] === "*") { i += 2; while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i++; i += 2; continue; }
      break;
    }
  };
  while (i < n) {
    if (source[i] === '"' || source[i] === "'") { readString(source[i]); continue; }
    if (source[i] === "`") {
      i++;
      while (i < n && source[i] !== "`") { if (source[i] === "\\") i++; i++; }
      i++;
      continue;
    }
    if (source[i] === "/" && source[i + 1] === "/") { while (i < n && source[i] !== "\n") i++; continue; }
    if (source[i] === "/" && source[i + 1] === "*") { i += 2; while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i++; i += 2; continue; }
    if (source.startsWith("learn(", i) && (i === 0 || !/[\w$]/.test(source[i - 1]))) {
      i += 6;
      skipWsAndComments();
      if (source[i] !== "{") continue;
      i++;
      let depth = 1;
      while (i < n && depth > 0) {
        skipWsAndComments();
        if (source[i] === "}") { depth--; i++; break; }
        if (source[i] === ",") { i++; continue; }
        let key = null;
        if (source[i] === '"' || source[i] === "'") {
          key = readString(source[i]);
        } else if (/[A-Za-z_$]/.test(source[i])) {
          const start = i;
          while (i < n && /[\w$-]/.test(source[i])) i++;
          key = source.slice(start, i);
        } else {
          i++;
          continue;
        }
        skipWsAndComments();
        if (source[i] !== ":") continue;
        i++;
        skipWsAndComments();
        if (source[i] === '"' || source[i] === "'") {
          const val = readString(source[i]);
          if (key) pairs.push([key, val]);
        } else {
          let sub = 0;
          while (i < n) {
            if (source[i] === '"' || source[i] === "'") { readString(source[i]); continue; }
            if (source[i] === "{" || source[i] === "(" || source[i] === "[") { sub++; i++; continue; }
            if (source[i] === "}" || source[i] === ")" || source[i] === "]") {
              if (sub === 0) break;
              sub--; i++; continue;
            }
            if (source[i] === "," && sub === 0) break;
            i++;
          }
        }
      }
      continue;
    }
    i++;
  }
  return pairs;
}

/**
 * Collect every real UI label and CLI command/help entry directly from web/, types/, and the CLI table,
 * plus the English -> Chinese mapping used by the live web UI.
 */
function collectProgramLabels() {
  const en = new Set(["Swarm", "Orbit Swarm"]);
  const zh = new Set(["Swarm", "Orbit Swarm"]);
  const enToZh = new Map([["Swarm", new Set(["Swarm"])], ["Orbit Swarm", new Set(["Orbit Swarm"])]]);
  const addPair = (e, z) => {
    if (e) en.add(e);
    if (z) zh.add(z);
    if (e && z) {
      if (!enToZh.has(e)) enToZh.set(e, new Set());
      enToZh.get(e).add(z);
    }
  };

  const webDir = path.join(CODE, "web");
  for (const name of fs.readdirSync(webDir)) {
    if (!name.endsWith(".js") || NON_UI_WEB_FILES.has(name)) continue;
    const src = fs.readFileSync(path.join(webDir, name), "utf8");
    for (const [k, v] of scanLearnPairs(src)) {
      // Skip sentence-length prose or template placeholders; keep UI labels (pages, tabs, buttons, menus, fields, states)
      if (k.includes("{") || /[.。?!？！]$/.test(k)) continue;
      addPair(k, v);
    }
  }

  const typesDir = path.join(CODE, "types");
  for (const entry of fs.readdirSync(typesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const file of fs.readdirSync(path.join(typesDir, entry.name))) {
      if (!file.endsWith(".json")) continue;
      const spec = JSON.parse(fs.readFileSync(path.join(typesDir, entry.name, file), "utf8"));
      addPair(spec.title, spec.zh);
    }
  }

  const table = declared(MODULES);
  for (const fn of table.functions) {
    if (fn.quiet) continue;
    const spaced = fn.name.replaceAll(".", " ");
    for (const form of [fn.name, spaced, "swarm " + spaced]) addPair(form, form);
    for (const lang of ["en", "zh"]) {
      const target = lang === "en" ? en : zh;
      for (const line of help(table, fn.name.split("."), { lang, shared: false }).split("\n")) {
        const trimmed = line.trim();
        if (trimmed) target.add(trimmed);
      }
    }
  }
  return { en, zh, enToZh };
}

const EN_UI_CUE = /\b(?:open|under|in|beside|above|page|pages|tab|button|switch|bell|choose|click|press|stands|shows|lists|bar|menu|window|check|dialog|section|row|line|sends|to her|to his|to your)\b/i;
const ZH_UI_CUE = /(?:打开|在|里|中|下方|上方|旁边|网页|页面|按钮|开关|标签|菜单|选中|点击|按|出现|显示|核对|查看|铃铛|框|页|栏|一行)/;
const LOWER_PROSE = /^[a-z][a-z\s-]+$/;

/**
 * Extract UI labels put in bold (**Label**) or corner brackets (「标签」) as things to press or to open.
 * Skips sentence-ending lead-ins (**Rights.**), paragraph-opening headings (**From source**, …),
 * and non-UI architecture definitions.
 */
export function extractUiLabels(markdown, lang) {
  const withoutFences = markdown.replace(/\x60{3}[\s\S]*?\x60{3}/g, "");
  const found = [];
  const lines = withoutFences.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^#/.test(line.trim())) continue;
    const plain = line.replace(/\x60[^\x60\n]+\x60/g, m => " ".repeat(m.length));
    for (const m of plain.matchAll(/\*\*([^*\n]+)\*\*|「([^」\n]+)」/g)) {
      const isBracket = m[2] !== undefined;
      const label = (m[1] ?? m[2]).trim();
      if (!label) continue;
      if (isBracket) {
        found.push({ label, line: i + 1, kind: "bracket" });
        continue;
      }
      if (/[.。:：!?！？]$/.test(label)) continue;
      const start = m.index;
      const end = start + m[0].length;
      const before = plain.slice(Math.max(0, start - 40), start);
      const after = plain.slice(end, Math.min(plain.length, end + 40));
      const near = before + " " + after;
      const atStartOfLine = /^\s*(?:[-*+]\s+)?$/.test(plain.slice(0, start));
      const isBreadcrumb = /→\s*$/.test(before) || /^\s*→/.test(after);
      if (!isBreadcrumb) {
        if (lang === "en" && LOWER_PROSE.test(label)) continue;
        const hasCue = lang === "en" ? EN_UI_CUE.test(near) : ZH_UI_CUE.test(near);
        if (!hasCue) continue;
        if (atStartOfLine && !/^(?:\s*[-*+]?\s*)(?:\*\*[^*]+\*\*\s*(?:,\s*\*\*[^*]+\*\*\s*)?(?:shows|lists|opens|把|的|里|中|上|下|旁边))/i.test(plain.slice(start))) {
          continue;
        }
        if (lang === "zh" && /^[:：]/.test(after) && /(?:包括|下面是|是|最下面的)$/.test(before.trim())) {
          continue;
        }
      }
      found.push({ label, line: i + 1, kind: "bold" });
    }
  }
  return found;
}

test("every UI label put in bold or 「」 in the documents exists on a page or command of that language and matches across EN/ZH", () => {
  const { en, zh, enToZh } = collectProgramLabels();
  const errors = [];
  let checked = 0;

  for (const rel of PAGES) {
    const zhRel = chinese(rel);
    const enLabels = extractUiLabels(fs.readFileSync(path.join(CODE, rel), "utf8"), "en");
    const zhLabels = extractUiLabels(fs.readFileSync(path.join(CODE, zhRel), "utf8"), "zh");

    for (const { label, line } of enLabels) {
      checked++;
      if (!en.has(label)) errors.push(`${rel}:${line} [en] unknown UI label "${label}"`);
    }
    for (const { label, line } of zhLabels) {
      checked++;
      if (!zh.has(label)) errors.push(`${zhRel}:${line} [zh] unknown UI label "${label}"`);
    }

    // Verify EN and ZH twins name the exact same UI labels in the same order
    if (enLabels.length !== zhLabels.length) {
      errors.push(`${rel} vs ${zhRel}: UI label count differs (${enLabels.length} EN vs ${zhLabels.length} ZH)`);
    } else {
      for (let i = 0; i < enLabels.length; i++) {
        const expected = enToZh.get(enLabels[i].label);
        if (expected && !expected.has(zhLabels[i].label)) {
          errors.push(`${zhRel}:${zhLabels[i].line} translates "${enLabels[i].label}" as "${zhLabels[i].label}", expected ${[...expected].map(s => `"${s}"`).join(" or ")}`);
        }
      }
    }
  }

  assert.ok(checked >= 60, `expected at least 60 documented UI labels, checked ${checked}`);
  assert.deepEqual(errors, [], "Documented UI labels must exist in the live UI/CLI and match across EN and ZH");
});

test("UI label check catches stale or mismatched labels in English bold, Chinese bold, and Chinese 「」", () => {
  const { en, zh, enToZh } = collectProgramLabels();
  const fakeEn = extractUiLabels("Open **For you** and click **Nonexistent Tab**.", "en");
  assert.deepEqual(fakeEn.map(x => x.label), ["For you", "Nonexistent Tab"]);
  assert.equal(en.has("For you"), true);
  assert.equal(en.has("Nonexistent Tab"), false);

  const fakeZhBold = extractUiLabels("达到上限时会在**等你处理**里发出通知。", "zh");
  assert.deepEqual(fakeZhBold.map(x => x.label), ["等你处理"]);
  assert.equal(enToZh.get("For you")?.has("等你处理") ?? false, false);
  assert.equal(enToZh.get("For you")?.has("待你处理"), true);

  const fakeZhBracket = extractUiLabels("在「不存在的页面」中核对任务。", "zh");
  assert.deepEqual(fakeZhBracket.map(x => x.label), ["不存在的页面"]);
  assert.equal(zh.has("不存在的页面"), false);
});

function lookupCommand(table, words) {
  const byName = new Map(table.functions.map(f => [f.name, f]));
  for (const f of table.functions) for (const a of f.aka ?? []) if (!byName.has(a)) byName.set(a, f);
  const [first, second, ...rest] = words;
  if (second && byName.has(first + "." + second)) return { fn: byName.get(first + "." + second), words: rest };
  if (byName.has(first)) return { fn: byName.get(first), words: second === undefined ? [] : [second, ...rest] };
  return null;
}

test("page help hints and all skill markdown files only name valid installed CLI commands and flags", () => {
  const table = declared(MODULES);
  const errors = [];

  const webChecks = [
    ["web/connect-view.js", /command:\s*"(swarm [^"]+)"/g],
    ["web/operations.js", /"(?:SWARM_ROOT=\S+\s+)?(swarm [^"]+)"/g],
    ["web/work-view.js", /(swarm repo set [^"”]+)/g],
    ["web/file-acts.js", /(swarm type show [^"”]+)/g],
    ["web/members.js", /"(swarm public on [^"]+)"/g],
  ];
  for (const [rel, re] of webChecks) {
    const src = fs.readFileSync(path.join(CODE, rel), "utf8");
    for (const m of src.matchAll(re)) {
      const words = m[1].trim().split(/\s+/).slice(1);
      const found = lookupCommand(table, words);
      if (!found) { errors.push(`${rel}: unknown command "${m[1]}"`); continue; }
      try { take(declare(found.fn.usage ?? ""), split(found.words)); }
      catch (e) { errors.push(`${rel}: "${m[1]}" -> ${e.message}`); }
    }
  }
  assert.doesNotMatch(fs.readFileSync(path.join(CODE, "web/connect-view.js"), "utf8"), /"swarm connect "/);
  assert.match(fs.readFileSync(path.join(CODE, "web/members.js"), "utf8"), /swarm member allow " \+ one\.device \+ " CODE/);

  const skillFiles = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".md")) skillFiles.push(path.relative(CODE, full));
    }
  };
  walk(path.join(CODE, "skills"));
  const tokenize = line => {
    const stripped = line.replace(/\s+#.*$/, "").trim();
    const tokens = [...stripped.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
    let i = 0;
    while (i < tokens.length && /^[A-Z_][A-Z0-9_]*=/.test(tokens[i])) i++;
    return tokens.slice(i);
  };
  for (const rel of skillFiles.sort()) {
    const text = fs.readFileSync(path.join(CODE, rel), "utf8");
    const cmds = [];
    for (const m of text.matchAll(/\x60{3}(?:sh|bash|shell)\n([\s\S]*?)\n\x60{3}/g)) {
      for (const line of m[1].replace(/\\\n\s*/g, " ").split("\n")) {
        const toks = tokenize(line);
        if (toks[0] === "swarm") cmds.push({ raw: line.trim(), args: toks.slice(1) });
      }
    }
    const noFence = text.replace(/\x60{3}[\s\S]*?\x60{3}/g, "");
    for (const m of noFence.matchAll(/\x60([^\x60\n]+)\x60/g)) {
      const raw = m[1].trim();
      if (!raw.startsWith("swarm ") || /[<>|]/.test(raw)) continue;
      const toks = tokenize(raw);
      if (toks[0] === "swarm" && toks.length > 1) cmds.push({ raw, args: toks.slice(1) });
    }
    for (const { raw, args } of cmds) {
      const words = [];
      for (let i = 0; i < args.length; i++) {
        if (args[i] === "--") { words.push(...args.slice(i)); break; }
        if (["--json", "--dry", "--help"].includes(args[i])) continue;
        if (args[i] === "--once") { i++; continue; }
        words.push(args[i].replace(/^--no-/, "--"));
      }
      if (!words.length) continue;
      try {
        if (words[0] === "guide") { if (words[1]) guide(words[1]); }
        else if (words[0] === "help") {
          if (words[1]) assert.ok(lookupCommand(table, words.slice(1)) || table.functions.some(f => f.name.startsWith(words[1] + ".")));
        } else {
          const found = lookupCommand(table, words);
          if (!found) throw new Error("unknown command");
          if (found.words.length) {
            const sep = found.words.indexOf("--");
            const checkWords = sep >= 0 ? [...found.words.slice(0, sep), "cmd"] : found.words;
            const parsed = take(declare(found.fn.usage ?? ""), split(checkWords));
            if (found.fn.name === "need" && parsed.update) {
              assert.match(String(parsed.update), /^N?\d+$/, "need --update requires a notice ID such as N12");
            }
          }
        }
      } catch (e) {
        errors.push(`${rel}: ${raw} -> ${e.message}`);
      }
    }
  }
  assert.doesNotMatch(fs.readFileSync(path.join(CODE, "skills/swarm-person/references/steps.md"), "utf8"), /--update\s+T\d+/);
  assert.deepEqual(errors, []);
});
