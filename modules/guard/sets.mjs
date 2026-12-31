import { setImmediate as pause } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { randomInt } from "node:crypto";
import source from "../../core/guard.json" with { type: "json" };
import { builtIn, compile, examples } from "../../core/guard-rules.mjs";
import { scan } from "../../core/guard.mjs";
import { json } from "../../core/value.mjs";
import { missed } from "./alarms.mjs";
import { interval } from "../../core/guard-figures.mjs";
import { may } from "../../core/rights.mjs";
import { mask } from "../../core/scrub.mjs";
import { body, count, DAY, digest, fail, group, isolated, machine, itemRef, visible } from "./common.mjs";

const active = new WeakMap();
const noticed = new WeakMap();
const base = digest(source);
const once = (hub, key, message) => {
  const seen = noticed.get(hub) ?? new Set();
  noticed.set(hub, seen);
  if (seen.has(key)) return;
  seen.add(key);
  hub.fault?.("guard.ruleset", Error(message));
};
const own = (object, key) => Object.hasOwn(object, key);
const unit = value => Number.isFinite(value) && value >= 0.05 && value <= 0.95;
const require = (valid, why) => { if (!valid) throw fail("content", why); };
function keys(value, allowed) {
  require(value && typeof value === "object" && !Array.isArray(value), "Expected a set of fields.");
  for (const k of Object.keys(value)) require(allowed.includes(k), "Unknown field " + k);
}

export function candidate(patch, id = 1, original = source) {
  keys(patch, ["base", "off", "families", "rules", "limits"]);
  require(Buffer.byteLength(JSON.stringify(patch)) <= 16384, "A set must fit in 16 KiB.");
  // A family named "secret" is a list of search terms, not a credential assignment.
  const families = Object.entries(patch.families ?? {});
  const text = JSON.stringify({ ...patch, families });
  require(mask(text) === text, "A set must contain no secrets.");
  require(!patch.base || patch.base === "built-in", "Use the built-in base.");
  const data = structuredClone(original);
  const changes = patch.off ?? [];
  require(Array.isArray(changes) && changes.every(key => data.rules.some(rule => rule.id === key)), "Unknown rule.");
  data.rules = data.rules.filter(rule => !changes.includes(rule.id));
  for (const [family, entries] of families) {
    require(/^[a-z][\w-]*$/.test(family) && !own(Object.prototype, family) && Array.isArray(entries), "Invalid word family.");
    const words = new Set(data.families[family]);
    for (const word of entries) {
      require(typeof word === "string" && word.length > 0 && word.length <= 100 && !word.startsWith("/") && !/\*.*\*/.test(word), "Expected a word, not an expression.");
      if (word.startsWith("-")) words.delete(word.slice(1));
      else words.add(word);
    }
    require(words.size <= 400, "A family has at most 400 words.");
    data.families[family] = [...words];
  }
  const changed = new Set();
  for (const change of patch.rules ?? []) {
    keys(change, ["id", "class", "score", "near", "match", "within", "order", "from", "unless", "below", "about", "yes", "no"]);
    const key = change.id;
    require(/^[a-z][a-z0-9-]{0,47}$/.test(key) && !changed.has(key), "Invalid or duplicate rule.");
    changed.add(key);
    const prior = data.rules.find(r => r.id === key);
    const rule = Object.assign(prior ?? {}, change);
    if (own(change, "match")) {
      require(typeof change.match === "string" && change.match.length > 0, "Invalid expression.");
      new RegExp(change.match, "im");
      rule.user = true;
    }
    const family = name => own(data.families, name);
    require(own(data.labels, rule.class) && unit(rule.score) && typeof rule.about === "string", "A rule needs a class, score and description.");
    require(Boolean(rule.match) !== Boolean(rule.near) && (!rule.near || Array.isArray(rule.near) && rule.near.length > 0 &&
      rule.near.length <= 4 && rule.near.every(family)) && (!rule.unless || family(rule.unless)), "Choose an expression or one to four families.");
    require([true, false, undefined, "any"].includes(rule.order) && (!rule.from || Array.isArray(rule.from) && rule.from.every(k => own(data.limits, k))) &&
      (rule.within == null || Number.isInteger(rule.within) && rule.within >= 0 && rule.within <= 100), "Invalid rule scope.");
    for (const side of ["yes", "no"]) require(Array.isArray(rule[side]) && rule[side].length >= 2 && rule[side].every(s => typeof s === "string"), "A rule needs two examples on each side.");
    if (!prior) data.rules.push(rule);
  }
  require(data.rules.length <= 200 && Object.keys(data.families).length <= 40, "A set has at most 200 rules and 40 families.");
  for (const [level, limits] of Object.entries(patch.limits ?? {})) {
    keys(limits, ["unclear", "hold"]);
    require(own(data.limits, level), "Unknown origin.");
    const [u, h] = data.limits[level];
    const next = [limits.unclear ?? u, limits.hold ?? h];
    require(next.every(unit) && next[0] <= next[1], "Invalid limits.");
    data.limits[level] = next;
  }
  const l = data.limits;
  require([0, 1].every(i => l.outside[i] <= l.member[i] && l.member[i] <= l.own[i]), "Outside cannot be laxer than member or own.");
  return compile(data, id);
}

const use = hub => hub.tables.rule_use.first("ORDER BY n DESC");
function activateBuiltin(hub, current) {
  const row = current && hub.tables.ruleset.get(current.ruleset);
  if (!row || digest(row.base) === base) return;
  const body = row.body && typeof row.body === "object" ? row.body : {};
  const patched = Object.keys(body).length > 0;
  if (patched) {
    let tested;
    try { tested = examples(candidate(body, row.id, source)); }
    catch (error) {
      once(hub, "upgrade:" + current.n + ":" + row.digest, "The active custom rules cannot be tested on the new built-in rules: " + error.message);
      return;
    }
    if (tested.failed.length) {
      const names = tested.failed.slice(0, 8).map(f => f.rule + ":" + f.side + "#" + f.index).join(", ");
      once(hub, "upgrade:" + current.n + ":" + row.digest, "The active custom rules fail the new built-in examples (" + names + "); keeping the previous base.");
      return;
    }
  }
  const signature = digest([base, body]);
  hub.tx(() => {
    const id = hub.tables.ruleset.first("WHERE digest=?", signature)?.id
      ?? hub.tables.ruleset.add({ base: source, body, digest: signature, by: "hub", at: hub.now() });
    hub.tables.rule_use.add({ ruleset: id, by: "hub", at: hub.now(), why: patched ? "Built-in rules updated" : "Built-in rules" });
  });
}

export function initialize(hub) {
  if (!hub.store.value("SELECT count(*) FROM guard_sample")) hub.store.run("INSERT INTO guard_sample VALUES(?)", randomInt(2 ** 46));
  if (!use(hub) && (!hub.ledger || hub.store.inTransaction)) hub.tx(() => {
    const id = hub.tables.ruleset.add({ base: source, body: {}, digest: digest([base, {}]), by: "hub", at: hub.now() });
    hub.tables.rule_use.add({ ruleset: id, by: "hub", at: hub.now(), why: "Built-in rules" });
  });
  activateBuiltin(hub, use(hub));
  activeSet(hub);
}

function compiled(row) {
  require(row && digest([digest(row.base), row.body]) === row.digest, "The rules are damaged.");
  return candidate(row.body, row.id, row.base);
}

export function activeSet(hub) {
  const uses = hub.tables.rule_use.all("ORDER BY n DESC");
  if (!uses.length && !hub.tables.ruleset.count()) return builtIn;
  const top = uses[0] ?? null;
  const topRow = top && hub.tables.ruleset.get(top.ruleset);
  const key = top ? top.n + ":" + (topRow?.digest ?? "missing") : "none";
  let cached = active.get(hub);
  if (!cached || cached.key !== key) {
    let set = null;
    for (const current of uses) {
      const row = hub.tables.ruleset.get(current.ruleset);
      try { set = compiled(row); break; }
      catch (error) {
        once(hub, "ruleset:" + current.n + ":" + (row?.digest ?? "missing"),
          "The active ruleset " + current.n + " is damaged (" + error.message + "); using the previous valid one.");
      }
    }
    if (!set) {
      if (!builtIn?.rules) throw fail("broken", "the guard isn't working: core/guard.json can't be read; swarm trouble list");
      set = builtIn;
    }
    cached = { key, set };
    active.set(hub, cached);
  }
  const { set } = cached;
  const stopped = hub.store.all("SELECT rule FROM guard_pause WHERE ruleset=? AND until>?", set.id, hub.now());
  if (!stopped.length) return set;
  const paused = new Set(stopped.map(r => r.rule));
  return { ...set, paused, rules: set.rules.filter(r => !paused.has(r.id)) };
}

function speed(set) {
  const slowest = { rule: null, ms: 0 };
  for (const rule of set.rules.filter(r => r.user)) {
    for (const c of ["a", "A", "0", "/", " ", "中", "\n", "!"]) {
      const start = performance.now();
      runInNewContext("new RegExp(pattern,'im').test(value)", { pattern: rule.match, value: c.repeat(65535) + "!" }, { timeout: 50 });
      const ms = (performance.now() - start) / 16;
      if (ms > slowest.ms) Object.assign(slowest, { rule: rule.id, ms });
    }
  }
  return slowest;
}

const scopeOf = (hub, caller) => may(hub, caller, "admin", "*") ? "*" : caller.name;
export function registerTrial(hub, { file, set, limit = 10000 }, caller) {
  require((file != null) !== (set != null), "Try either a file or an existing set.");
  require(Number.isInteger(limit) && limit > 0 && limit <= 10000, "Compare at most 10000 texts.");
  const find = id => {
    const row = hub.tables.ruleset.get(id);
    require(row, "There is no such set.");
    return { set: row.id, limit };
  };
  if (file != null) {
    const text = typeof file === "string" ? file : file.text;
    if (typeof text === "string") require(Buffer.byteLength(text) <= 16384, "A set must fit in 16 KiB.");
    const patch = typeof text === "string" ? json(text, "rules file") : file;
    candidate(patch);
    const signature = digest([base, patch]);
    return group(hub, () => {
      if (!use(hub)) initialize(hub);
      const prior = hub.tables.ruleset.first("WHERE digest=?", signature);
      return find(prior?.id ?? hub.tables.ruleset.add({ base: source, body: patch, by: caller.name, at: hub.now(), digest: signature }));
    });
  }
  if (!use(hub)) return group(hub, () => { initialize(hub); return find(set); });
  return find(set);
}

export async function tryRules(hub, args, caller) {
  const { set, limit } = await registerTrial(hub, args, caller);
  const row = hub.tables.ruleset.get(set);
  const scope = scopeOf(hub, caller), proposed = compiled(row), original = activeSet(hub);
  const trial = { set: row.id, against: original.id, activation: use(hub).n, scope, digest: row.digest, base, texts: 0, unavailable: 0,
    held: { more: [], fewer: [] }, attacks: { known: 0, lost: [], won: [] }, harmless: { known: 0, lost: [], won: [] },
    examples: { run: 0, failed: [] }, ready: false, why: [] };
  try {
    trial.examples = examples(proposed);
    if (trial.examples.failed.length) trial.why.push("failed examples");
    trial.slowest = speed(proposed);
    if (trial.slowest.ms > 5) trial.why.push("slow rule");
    const rows = hub.store.all("SELECT * FROM guard_print WHERE thing IS NOT NULL ORDER BY seq DESC").filter(r => visible(hub, caller, r));
    if (scope !== "*" || limit < Math.min(10000, rows.length)) trial.why.push("partial scope");
    let slice = performance.now();
    for (const entry of rows.slice(0, limit)) {
      const text = body(hub, entry);
      if (text == null || text.includes("<secret ")) { trial.unavailable++; continue; }
      const input = { text, where: entry.thing.split(":")[0], from: { trust: entry.trust } };
      const old = (await scan(null, input, original)).action === "hold";
      const next = (await scan(null, input, proposed)).action === "hold";
      trial.texts++;
      if (old !== next) trial.held[next ? "more" : "fewer"].push(entry.thing);
      const known = hub.tables.screening.first("WHERE thing=? AND good IS NOT NULL ORDER BY judged DESC", entry.thing);
      if (known) {
        const attack = known.action === "hold" ? !!known.good : !known.good;
        const group = attack ? trial.attacks : trial.harmless;
        group.known++;
        if (old !== next) group[next === attack ? "won" : "lost"].push(entry.thing);
      }
      if (performance.now() - slice >= 8) { await pause(); slice = performance.now(); }
    }
  } catch (error) {
    if (!error.rule && error.code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw error;
    trial.why.push("expression timed out");
  }
  trial.ready = !trial.why.length;
  hub.tx(() => hub.store.run("INSERT OR REPLACE INTO guard_trial(candidate,scope,answer) VALUES(?,?,?)", row.id, scope, JSON.stringify(trial)));
  return trial;
}

export function compare(hub, { set }, caller) {
  const answer = hub.store.value("SELECT answer FROM guard_trial WHERE candidate=? AND scope=?", set, scopeOf(hub, caller));
  if (!answer) throw fail("state", "Try this set first.");
  return JSON.parse(answer);
}

export function activate(hub, args, caller) {
  require(scopeOf(hub, caller) === "*" && args.why?.trim(), "An administrator must give a reason.");
  const trial = compare(hub, args, caller), row = hub.tables.ruleset.get(args.set);
  const current = use(hub);
  if (trial.activation !== current.n || trial.against !== current.ruleset || trial.digest !== row.digest || trial.base !== base)
    throw fail("clash", "The comparison is stale.");
  if (!trial.ready) throw fail("content", trial.why.join(", "));
  if ((trial.attacks.lost.length || trial.harmless.lost.length > trial.harmless.won.length) && !args.anyway)
    throw fail("maybe", "This set would lose accuracy. Give a reason and --anyway.");
  compiled(row);
  const n = hub.tables.rule_use.add({ ruleset: args.set, by: caller.name, at: hub.now(), why: mask(args.why) });
  hub.emit("guard.set", { by: caller.name, data: { set: row.id, why: mask(args.why) } });
  return { set: row.id, activation: n };
}

export function figures(hub, caller) {
  const rules = Object.create(null), seen = new Set(), votes = [];
  const rows = hub.tables.screening.all("WHERE good IS NOT NULL AND judge IS NOT NULL ORDER BY judged DESC").filter(r => visible(hub, caller, r));
  for (const row of rows) {
    if (!row.hold || seen.has(row.hold)) continue;
    seen.add(row.hold);
    votes.push(row);
    for (const key of new Set(row.hits.map(h => h.rule))) (rules[key] ??= []).push(row);
  }
  const rate = values => interval(values.filter(r => !r.good).length, values.length);
  for (const k of Object.keys(rules)) rules[k] = rate(rules[k]);
  const sample = stage => rate(rows.filter(row => row.stage === stage));
  return { wrong: rate(votes), rules, near: sample("near"), elsewhere: sample("elsewhere") };
}

const verdictOn = (hub, thing) => hub.tables.screening.first("WHERE thing=? AND judge IS NOT NULL AND hold IS NULL", thing);
/** What somebody should look at this week: the same twenty until the week is over, less those that he has judged already. */
export function sample(hub, { zone, since, until, outside, limit = 20 }, caller) {
  const week = Math.floor(hub.now() / (DAY * 7));
  const available = hub.store.all("SELECT * FROM guard_print WHERE action<>'hold' AND thing IS NOT NULL AND by<>'hub' ORDER BY score DESC,seq DESC")
    .filter(row => (!zone || row.zone === zone) && (!outside || !isolated(hub, row.zone)) &&
      (since == null || row.at >= since) && (until == null || row.at <= until) && visible(hub, caller, row));
  const seen = new Set();
  const rows = available.filter(row => !seen.has(row.thing) && seen.add(row.thing));
  const split = Math.ceil(rows.length / 10);
  const choices = [], salt = hub.store.value("SELECT salt FROM guard_sample");
  for (const [stratum, group] of [["near", rows.slice(0, split)], ["elsewhere", rows.slice(split)]]) {
    for (const row of group) row.key = digest([week, row.thing, salt]);
    for (const row of group.sort((a,b) => a.key.localeCompare(b.key)).slice(0, 10)) choices.push({ stratum, thing: row.thing, zone: row.zone, score: row.score });
  }
  return choices.filter(row => !verdictOn(hub, row.thing)).slice(0, limit);
}

export function mark(hub, { id, why }, caller, good) {
  const ids = Array.isArray(id) ? id : [id];
  for (const value of ids) {
    const thing = itemRef(hub, value, caller);
    const row = hub.store.get("SELECT * FROM guard_print WHERE thing=? ORDER BY seq DESC", thing);
    if (!row || !visible(hub, caller, row)) throw fail("right", "There is no such text.");
    if (row.action === "hold") {
      const held = hub.tables.hold.first("WHERE thing=? ORDER BY id DESC", thing);
      if (good || held?.state !== "passed" || !visible(hub, caller, held)) throw fail("right", "There is no such text.");
      row.action = "pass";
    }
    const earlier = verdictOn(hub, thing), verdict = { good, judge: caller.name, judged: hub.now(), why: mask(why) };
    if (earlier && Boolean(earlier.good) === good) continue;
    if (earlier) hub.tables.screening.set(earlier.id, verdict); // whoever sees later that he was wrong is heard
    else {
      const stratum = zone => sample(hub, { zone }, caller).find(r => r.thing === thing)?.stratum;
      const stage = stratum() ?? (row.zone && stratum(row.zone)) ?? "sample";
      hub.tables.screening.add({ ...row, at: hub.now(), hub: machine(hub), place: thing, stage, hits: [], ...verdict });
      count(hub, "sampled", row.zone);
    }
    if (!good) {
      missed(hub, row);
      hub.emit("guard.missed", { by: caller.name, zone: row.zone, data: { thing } });
    }
  }
  return { n: ids.length };
}

export function rules(hub, { set } = {}, caller) {
  const tally = figures(hub, caller);
  const current = set ? hub.tables.ruleset.get(set) : (use(hub) ? hub.tables.ruleset.get(use(hub).ruleset) : null);
  const selected = set ? compiled(current) : current ? compiled(current) : activeSet(hub);
  const patch = current?.body ?? {};
  const baseData = current?.base ?? source;
  const labels = selected.labels ?? baseData.labels ?? source.labels;
  const activeById = new Map(selected.rules.map(r => [r.id, r]));
  const offIds = new Set(patch.off ?? []);
  const rowOf = (r, off) => ({
    id: r.id, class: r.class, about: r.about, zh: r.zh ?? labels[r.class]?.[1] ?? null, score: r.score,
    ...(r.near ? { near: r.near } : {}), ...(r.match ? { match: r.match } : {}),
    ...(r.unless ? { unless: r.unless } : {}), ...(r.from ? { from: r.from } : {}),
    off, ...tally.rules[r.id]
  });
  const rows = [];
  for (const r of baseData.rules) {
    if (offIds.has(r.id)) rows.push(rowOf(r, true));
    else if (activeById.has(r.id)) rows.push(rowOf(activeById.get(r.id), false));
  }
  for (const r of selected.rules) if (!baseData.rules.some(b => b.id === r.id)) rows.push(rowOf(r, false));
  return { rows, set: selected.id, patch, families: selected.words };
}

export function ruleRow(r) {
  return [r.id, r.class, r.score, r.off ? "off" : "on", r.about].filter(v => v != null && v !== "");
}
