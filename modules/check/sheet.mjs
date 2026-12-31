import { fail as problem } from "../../core/answer.mjs";
import { digest, registry } from "../type/registry.mjs";
import { span } from "../type.mjs";
import { compile } from "../../core/rule.mjs";

export { digest };
const protectedNames = new Set("must met score round last rounds spent due size class priority tags now exact is hub tests_changed true false none and or not in constructor prototype __proto__".split(" "));
const option = /^(?:agent|person|self|judges|scale|at least|may|weight|valid|read|env|times|first fails|reads|keep|alone|on|\d+(?:\.\d+)? (?:cores|GB|min|dollars))\b/;
const words = text => text.toLowerCase().match(/[\p{L}\p{N}_]+/gu)?.slice(0, 4).join("_").slice(0, 40);
const resources = { cores: "cores", GB: "memory", "GB disk": "disk", min: "minutes", dollars: "dollars" };
function fail(why) { problem("usage", why); }
function parseRule(expr, opts) { try { return compile(expr, opts); } catch (e) { fail(e.message); } }
export function pathOf(path) {
  if (typeof path !== "string" || !path.trim() || /^[/\\]|^[A-Za-z]:|(^|[/\\])\.\.([/\\]|$)|\0/.test(path)) fail("A check needs relative paths");
  return path;
}

function apply(c, token) {
  let m;
  if (token === "may") c.must = false;
  else if ((m = /^weight (\d+)$/.exec(token)) && +m[1] > 0 && +m[1] <= 100) c.weight = +m[1];
  else if ((m = /^valid (\S+)$/.exec(token))) {
    c.valid = span(m[1]);
    if (!Number.isSafeInteger(c.valid) || !c.valid) fail("Invalid validity period");
  } else if (c.by === "command") {
    if ((m = /^read (\S+)(?: (\S+))?$/.exec(token))) { c.read = m[1]; if (m[2]) c.source = pathOf(m[2]); }
    else if ((m = /^env (\S+)$/.exec(token))) c.env = m[1];
    else if ((m = /^times (\d+)$/.exec(token)) && +m[1] > 0 && Number.isSafeInteger(+m[1])) c.times = +m[1];
    else if (token === "first fails") c.first = true;
    else if (token === "alone") c.needs.alone = true;
    else if ((m = /^on (\S+)$/.exec(token))) c.needs.has.push(m[1]);
    else if ((m = /^(reads|keep) (\S+)$/.exec(token))) (c[m[1]] ??= []).push(pathOf(m[2]));
    else if ((m = /^(\d+(?:\.\d+)?) (cores|GB|GB disk|min|dollars)$/.exec(token)) && +m[1] > 0 && Number.isFinite(+m[1])) c.needs[resources[m[2]]] = +m[1];
    else fail("Unknown command option: " + token);
  } else if (c.text && (m = /^(agent|person|self)(?: (\S+))?$/.exec(token)) && (!m[2] || m[1] === "person")) {
    c.by = m[1];
    if (m[2]) c.person = m[2];
  } else if (c.text && (m = /^judges ([123])$/.exec(token))) c.judges = +m[1];
  else if (c.text && (m = /^(scale|at least) (\d+)$/.exec(token)) && +m[2] <= 100 && (+m[2] || m[1] === "at least"))
    c[m[1] === "scale" ? "scale" : "least"] = +m[2];
  else fail("Unknown condition option: " + token);
}

export function condition(line, { judge = "agent", self = false, first = false } = {}) {
  const [head, ...grades] = line.trim().split(/\r?\n/);
  const [, label, body] = /^(?:(?!check:|rubric:)([\w-]+):\s*)?(.*)$/.exec(head);
  if (label && !/^[a-z_][a-z0-9_]{0,39}$/.test(label)) fail("Invalid condition name: " + label);
  const tail = /\s+\(([^()]*)\)$/.exec(body);
  const tokens = tail?.[1].split(",").map(s => s.trim()) ?? [];
  const options = /^(\x60|check:|rubric:)/.test(body) || tokens.some(t => option.test(t));
  const value = options && tail ? body.slice(0, tail.index) : body;
  const c = { name: label, must: true, weight: 1 };
  if (value.startsWith("\x60")) {
    const match = /^\x60([^\x60]+)\x60(?:\s*(?:->|→)\s*(.+))?$/.exec(value);
    if (!match?.[1].trim()) fail("Expected a command in backticks");
    Object.assign(c, { by: "command", command: match[1], read: "exit", env: "clean", times: 1,
      needs: { cores: 1, memory: 2, disk: 5, minutes: 10, has: [], alone: false, things: {} } });
    if (match[2]) {
      const parsed = parseRule(match[2], { gives: "flag" });
      c.rule = match[2];
      if (["failed", "passed", "skipped", "total"].some(name => parsed.names.has(name))) c.read = "tests";
    }
    if (first) c.first = true;
    c.name ??= words(c.command);
  } else if (/^(?:rubric|check):/.test(value)) {
    const ref = /^(rubric|check):\s*(\S+)$/.exec(value);
    if (!ref) fail("Missing check or rubric");
    c.by = ref[1]; c[c.by] = ref[2];
    c.name ??= ref[1] === "check" ? ref[2].replaceAll(".", "_") : ref[2].split("/").at(-1).replace(/(?:\.md)?(?:@\d+)?$/, "");
  } else {
    if (/^hub:/.test(value)) fail("Reserved condition: hub");
    c.text = value; c.by = judge; c.name ??= words(value);
  }
  if (!value || !c.name || !/^[\p{L}_][\p{L}\p{N}_]{0,39}$/u.test(c.name) || protectedNames.has(c.name)) fail("Invalid condition: " + head);
  const seen = new Set();
  if (options) for (const token of tokens) {
    const key = token.replace(/^(agent|person|self)\b.*/, "judge").replace(/^\d+(?:\.\d+)? /, "").replace(/^(?!GB disk)(\S+).*/, "$1");
    if (seen.has(key) && !["on", "reads", "keep"].includes(key)) fail("Repeated option: " + token);
    seen.add(key);
    apply(c, token);
  }
  if (c.by === "self" && !self) fail("Self judgement is not allowed");
  if (c.least != null && (!c.scale || c.least > c.scale)) fail("Invalid grade threshold");
  if (c.scale) c.least ??= c.scale;
  for (const row of grades) {
    const m = /^\s+(\d+):\s*(.+)$/.exec(row);
    if (!c.scale || !m || +m[1] > c.scale || c.grades?.[+m[1]]) fail("Invalid grade: " + row);
    (c.grades ??= {})[+m[1]] = m[2];
  }
  return c;
}

export function rubric(text) {
  const page = { lines: [], good: [], bad: [] };
  for (const line of text.split(/\r?\n/)) {
    const m = /^(pass|good|bad):\s*(.*)$/.exec(line);
    if (/^\s*$|^#/.test(line)) continue;
    if (/^- /.test(line)) page.lines.push(line.slice(2));
    else if (/^\s+\d+:/.test(line) && page.lines.length) page.lines[page.lines.length - 1] += "\n" + line;
    else if (m?.[1] === "pass" && !page.pass) page.pass = m[2];
    else if (m?.[1] === "good") page.good.push(m[2]);
    else if (m?.[1] === "bad") {
      const [path, names] = m[2].split(/\s*(?:→|->)\s*/);
      if (!names) fail("Name the conditions that the bad example fails");
      page.bad.push({ path, names: names.split(/\s*,\s*/) });
    } else fail("Invalid rubric line: " + line);
  }
  if (!page.lines.length) fail("No conditions in rubric");
  return page;
}

export function readerFor(type) {
  return { base: type.program.id, find: type.rules.find.value, join: type.rules.join.value,
    holds: type.rule("holds")?.source, unknown: type.rule("unknown")?.source };
}

function pin(hub, board, ref, zone, condition) {
  const [, name, version] = /^(.+?)(?:@(\d+))?$/.exec(ref);
  if (!registry(hub).boards.has(board)) hub.modules[board]?.types?.(hub);
  const t = hub.modules.type.get(hub, board, name, version ? +version : undefined, { zone });
  if (!t?.v || t.aside) fail("Unavailable " + board + ": " + name);
  if (board === "check" && t.scope) condition.reader = readerFor(t);
  const id = (t.scope ?? "") + ":" + t.id;
  return board + "/" + id + "@" + t.v;
}

export function execution(c) {
  const { command, read, source, rule, env, times, reads, first, needs, keep, text, scale, least, grades } = c;
  return digest(command ? { command, read, source, rule, env, times, reads, first, needs, keep } : { text, scale, least, grades });
}

export function registered(row) {
  const { id, name, command, read, reader, source, rule, env, times, needs, first, reads, keep, code, valid, version, state, digest } = row;
  return { by: "command", check: id, name, command, read, reader, source, rule, env, times, needs, reads, keep,
    first: row.awaits && state !== "ahead" ? false : first, code, valid, version, state, digest };
}

export function sheet(hub, lines, options = {}, stack = [], room = { left: 200 }) {
  if (lines.length > 30) fail("A sheet can have at most 30 conditions");
  const { zone, type, caller, pass = "must", until = null, wants = [] } = options;
  const policy = type?.rules ?? type;
  const judge = policy?.judge?.value ?? policy?.judge;
  const names = new Set();
  const conditions = lines.map((line, i) => {
    try {
      const labeled = /^(?:(?!check:|rubric:)([\w-]+):\s*)/.test(line.trim());
      const c = condition(line, { judge, self: judge === "self" && options.self === true,
        first: type === "fix" || type?.id === "fix" || policy?.first === true });
      if (c.by !== "rubric" && --room.left < 0) fail("A sheet can have at most 200 conditions with rubrics opened");
      if (c.by === "rubric") {
        const entry = hub.modules.context.read(hub, c.rubric, caller);
        const path = (entry.path ?? c.rubric).replace(/@\d+$/, "");
        if (!labeled && entry.path) {
          const derived = path.split("/").at(-1).replace(/(?:\.md)?(?:@\d+)?$/, "");
          if (derived && /^[\p{L}_][\p{L}\p{N}_]{0,39}$/u.test(derived) && !protectedNames.has(derived)) c.name = derived;
        }
        if (names.has(c.name)) fail("Duplicate condition: " + c.name);
        names.add(c.name);
        if (stack.includes(path) || stack.length >= 3) fail("Rubric path: " + [...stack, path].join(" → "));
        if (entry.type !== "rubric" || !entry.version) fail("Not a rubric: " + path);
        const { lines, pass, good, bad } = rubric(entry.text);
        c.version = entry.version;
        c.author = entry.by;
        c.rubric = (entry.path ?? path) + "@" + entry.version;
        c.sheet = sheet(hub, lines, { zone, type, caller, pass, good, bad }, [...stack, path], room);
        c.digest = c.sheet.digest;
      } else {
        if (names.has(c.name)) fail("Duplicate condition: " + c.name);
        names.add(c.name);
        if (c.by === "check") {
          const row = hub.tables.checks.first("WHERE zone = ? AND name = ?", zone, c.check);
          if (!row || row.state !== "on") fail("Not an active check: " + c.check);
          const valid = row.valid && c.valid ? Math.min(row.valid, c.valid) : row.valid ?? c.valid;
          Object.assign(c, registered(row), { name: c.name, valid });
        } else {
          if (c.command) {
            c.read = pin(hub, "check", c.read, zone, c);
            c.env = pin(hub, "env", c.env, zone);
          }
          c.digest = execution(c);
        }
      }
      return c;
    } catch (error) { problem(error.error && error.error !== "broken" ? error.error : "usage", "Condition " + (i + 1) + ": " + error.message); }
  });
  if (parseRule(pass, { gives: "flag" }).names.has("met")) fail("pass cannot use met");
  if (until) parseRule(until, { gives: "flag" });
  for (const expr of wants) parseRule(expr, { gives: "number" });
  if (options.recheck) for (const c of leaves(options.recheck)) {
    if (!c.command || !c.must || conditions.some(other => other.must && other.digest === c.digest)) continue;
    conditions.push({ ...c, name: "module." + c.name, recheck: true });
  }
  const s = { pass, until, wants, conditions };
  if (options.good) Object.assign(s, { good: options.good, bad: options.bad });
  return { ...s, digest: digest(s) };
}

export function leaves(s, prefix = "") {
  return [...s.conditions, ...s.gates ?? []].flatMap(c => c.sheet ? leaves(c.sheet, prefix + c.name + ".") : [{ ...c, name: prefix + c.name }]);
}
export const conditionDigests = sheet => Object.fromEntries(leaves(sheet).map(c => [c.name, c.digest]));

export function diff(before, after) {
  const map = s => new Map(leaves(s).map(c => [c.name, c.digest]));
  const a = map(before), b = map(after);
  return [...new Set([...a.keys(), ...b.keys()])].filter(name => a.get(name) !== b.get(name));
}

const gcd = (a, b) => b ? gcd(b, a % b) : a;
function score(conditions, facts) {
  let sum = 0n, lcm = 1n, weights = 0n;
  for (const { name, scale, weight } of conditions) {
    if (!weight) continue;
    const f = facts[name], value = scale ? f?.value : typeof f?.is === "boolean" ? Number(f.is) : undefined;
    if (!Number.isInteger(value) || value < 0 || value > (scale ?? 1)) return;
    const n = BigInt(scale ?? 1), w = BigInt(weight), next = lcm * n / gcd(lcm, n);
    sum = sum * (next / lcm) + w * BigInt(value) * (next / n);
    weights += w; lcm = next;
  }
  if (!weights) return;
  const denominator = weights * lcm, reduce = gcd(sum, denominator);
  return [String(sum / reduce), String(denominator / reduce)];
}

export function assess(s, answers, extra = {}, prefix = "") {
  const facts = { ...extra, exact: {} };
  const required = [];
  for (const c of s.conditions) {
    const key = prefix + c.name;
    const f = c.sheet ? assess(c.sheet, answers, {}, key + ".") : answers[key];
    if (c.sheet) {
      f.is = f.met;
      for (const [name, pair] of Object.entries(f.exact)) facts.exact[c.name + "." + name] = pair;
    }
    facts[c.name] = f ?? {};
    if (c.must) required.push(f?.is);
  }
  facts.must = required.includes(false) ? false : required.every(is => is === true) ? true : undefined;
  const pair = score(s.conditions, facts);
  if (pair) { facts.exact.score = pair; facts.score = Number(pair[0]) / Number(pair[1]); }
  facts.met = compile(s.pass).run(facts, facts);
  return facts;
}
