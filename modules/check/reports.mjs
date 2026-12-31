import { stripVTControlCharacters } from "node:util";

function counts(passed, failed, skipped, names = []) {
  const total = passed + failed + skipped;
  return [passed, failed, skipped, total].every(n => Number.isSafeInteger(n) && n >= 0)
    ? { passed, failed, skipped, total, names: names.slice(0, 100) } : {};
}

export function countsIn(output) {
  let last = {}, names = [], passed = 0, failed = 0, skipped = 0, junit = {}, plan, nodePass;
  const record = (good, bad, skip) => {
    last = counts(good, bad, skip, names);
    names = [];
    passed = failed = skipped = 0;
  };
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    const row = line.trim();
    let m;
    if (row === "TAP version 13") {
      names = []; passed = failed = skipped = 0;
      last = {}; nodePass = plan = undefined;
    } else if ((m = /^(?:(not ok|ok)\s+\d+\s*-?\s*|([✔✖﹣])\s+|--- (PASS|FAIL|SKIP): )(.+)$/.exec(row))) {
      const [, tap, spec, go, name] = m;
      if (/^(?:\S+|.*[/\\].*\.test)\.[cm]?[jt]sx?(?:\s+\([^)]*\))?$/.test(name) || /(?:^|\s)# (?:SKIP|TODO)\b/i.test(name) || spec === "﹣" || go === "SKIP") ++skipped;
      else if (tap === "not ok" || spec === "✖" || go === "FAIL") {
        ++failed;
        names.push(name.replace(/\s+\([\d.]+m?s\)$/, ""));
      } else ++passed;
    } else if ((m = /^1\.\.(\d+)$/.exec(line))) {
      plan = +m[1];
      last = plan === passed + failed + skipped ? counts(passed, failed, skipped, names) : {};
    } else if ((m = /^(?:#|ℹ) pass (\d+)/.exec(row))) nodePass = +m[1];
    else if ((m = /^(?:#|ℹ) fail (\d+)/.exec(row)) && nodePass != null) {
      const bad = +m[1];
      record(Math.min(nodePass, passed), Math.min(bad, failed), skipped);
      if (bad > last.failed) last = {};
      nodePass = undefined;
    } else if (/^(?:PASS|FAIL)$/.test(row)) record(passed, failed, skipped);
    else if ((m = /^\[\s*(\d+) tests? (successful|failed|skipped)\s*\]/.exec(row))) {
      junit[m[2]] = +m[1];
      if (m[2] === "failed") {
        record(junit.successful, junit.failed, junit.skipped ?? 0);
        junit = {};
      }
    } else if ((m = /^(?:FAILED |FAIL\s+|× |● |test )(.+?)(?: - | \.\.\. FAILED$|$)/.exec(row)) && (!row.startsWith("test ") || row.endsWith("FAILED"))) {
      names.push(m[1]);
    } else if (/^(?:Tests:?\s+|=+\s*|test result: (?:ok|FAILED)\.\s*|\d+ (?:passed|failed|skipped|errors?|xfailed)\b)/.test(row)
      && /\d+ (?:passed|failed|skipped|errors?)\b/.test(row)) {
      const n = word => Number(new RegExp("(\\d+) " + word + "\\b").exec(row)?.[1] ?? 0);
      record(n("passed"), n("failed") + n("errors?"), n("skipped") + n("ignored") + n("todo") + n("xfailed"));
    }
  }
  return last;
}

const attr = (tag, name) => new RegExp("\\s" + name + "=['\"]([^'\"]*)['\"]").exec(tag)?.[1];
export function junit(text) {
  const xml = text.trim().replace(/^<\?xml[^>]*>\s*/, "");
  if (!/^<testsuites?\b/.test(xml) || !/(?:<\/testsuites?>|\/>)$/.test(xml)) return;
  const stack = [], names = [];
  let passed = 0, failed = 0, skipped = 0, current, roots = 0, total = 0, failures = 0, disabled = 0;
  const tags = /<(\/?)(testsuites?|testcase|failure|error|skipped)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/g;
  for (const [tag, close, kind] of xml.matchAll(tags)) {
    if (close) {
      if (stack.pop() !== kind) return;
    } else {
      if (!stack.length && ++roots > 1) return;
      if (kind === "testsuite" && !stack.includes("testsuite")) {
        total += Number(attr(tag, "tests") ?? 0);
        failures += Number(attr(tag, "errors") ?? 0) + Number(attr(tag, "failures") ?? 0);
        disabled += Number(attr(tag, "skipped") ?? 0) + Number(attr(tag, "disabled") ?? 0);
      }
      if (kind === "testcase") {
        if (current || !stack.includes("testsuite")) return;
        current = { name: attr(tag, "name"), skip: /^(?:notrun|disabled|skipped)$/.test(attr(tag, "status")) };
      }
      if (current && (kind === "failure" || kind === "error")) current.failure = true;
      if (current && kind === "skipped") current.skip = true;
      if (!tag.endsWith("/>")) { stack.push(kind); continue; }
    }
    if (kind === "testcase" && current) {
      if (current.failure) { ++failed; if (current.name) names.push(current.name); }
      else if (current.skip) ++skipped;
      else ++passed;
      current = null;
    }
  }
  if (stack.length || total && total !== passed + failed + skipped || failures > failed || disabled > skipped) return;
  return counts(passed, failed, skipped, names);
}

export function coverage(text, changed) {
  if (!changed) return;
  const files = new Map();
  let file, branches = 0, taken = 0;
  for (const part of text.split(/\r?\n|(?=<)/)) {
    if (part.startsWith("SF:") || part.startsWith("<class ")) {
      const path = part.startsWith("SF:") ? part.slice(3) : attr(part, "filename");
      file = files.get(path) ?? new Map();
      files.set(path, file);
    } else if (file && part.startsWith("DA:")) {
      const [line, hits] = part.slice(3).split(",");
      file.set(+line, file.get(+line) || +hits > 0);
    } else if (part.startsWith("BRDA:")) {
      ++branches;
      if (+part.split(",")[3] > 0) ++taken;
    } else if (file && part.startsWith("<line ")) {
      const line = +attr(part, "number");
      file.set(line, file.get(line) || +attr(part, "hits") > 0);
      const branch = /\((\d+)\/(\d+)\)/.exec(attr(part, "condition-coverage"));
      if (branch) { branches += +branch[2]; taken += +branch[1]; }
    }
  }
  const share = hits => hits.length ? hits.filter(Boolean).length / hits.length : undefined;
  if (files.size) return {
    lines: share([...files.values()].flatMap(lines => [...lines.values()])),
    branches: branches ? taken / branches : undefined,
    changed: share(Object.entries(changed).flatMap(([path, lines]) => lines.map(n => files.get(path)?.get(n))))
  };
}

export function lastObject(text) {
  let start, depth = 0, string = false, result;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n" && string) { depth = 0; string = false; }
    if (c === "{" && depth && text[i - 1] === "\n" && !/[{[,:]\s*$/.test(text.slice(Math.max(0, i - 64), i))) depth = 0;
    if (string && c === "\\") ++i;
    else if (depth && c === '"') string = !string;
    else if (!string && c === "{") { if (!depth++) start = i; }
    else if (!string && c === "}" && depth && !--depth) {
      try { result = JSON.parse(text.slice(start, i + 1)); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    }
  }
  return result;
}

export function formal(id, text, driver, code) {
  const required = new Set(driver.required);
  if (id === "lean") {
    const found = new Set(), trusted = new Set(["propext", "Classical.choice", "Quot.sound"]);
    let foreign = 0;
    for (const [, name, axioms] of text.matchAll(/^'([^']+)' (?:depends on axioms: \[([^\]]*)\]|does not depend on any axioms)\s*$/gm)) {
      if (!required.has(name)) continue;
      found.add(name);
      if (axioms) foreign += axioms.split(",").filter(a => !trusted.has(a.trim())).length;
    }
    return { required: required.size, axioms: found.size, foreign };
  }
  if (id === "tla") {
    if (!required.size || ![...required].every(p => driver.configured?.includes(p))) return;
    const match = [...text.matchAll(/([\d,]+) states generated, ([\d,]+) distinct states found, ([\d,]+) states left on queue/g)].at(-1);
    if (!match) return;
    const [, states, distinct, left] = match.map(s => Number(s.replaceAll(",", "")));
    const depth = Number(/depth of the complete state graph search is (\d+)/.exec(text)?.[1]);
    const broken = Number(code >= 10 && code <= 14 || /(?:invariant|property).*violated/i.test(text));
    if (broken || /Model checking completed\./.test(text)) return { states, distinct, left, depth: Number.isFinite(depth) ? depth : null, broken };
  }
  if (id === "smt") {
    const replies = text.trim().split(/\s+/);
    if (!["sat", "unsat"].includes(driver.premises?.trim()) || !replies.every(r => r === "sat" || r === "unsat")) return;
    const sat = replies.filter(r => r === "sat").length;
    return { consistent: driver.premises.trim() === "sat", unsat: replies.length - sat, sat, open: 0 };
  }
}
