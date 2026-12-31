import { isDeepStrictEqual } from "node:util";
import { setImmediate as pause } from "node:timers/promises";
import { check, object, own, refuse } from "./fields.mjs";

function facts(type, example, { trusted = false } = {}) {
  const readers = example.facts?.readers;
  if (own(example,"set")) return type.fill(example.set, { readers, trusted });
  const data = {};
  for (const [name,f] of Object.entries(type.fields)) {
    if (f.of) continue;
    if (f.value !== undefined && f.value !== null) {
      const value = check(f, f.value, name, data, { readers, preset:true, trusted });
      if (f.type !== "count" || typeof value === "number") data[name] = value;
    }
    else if (!f.must) data[name] = null;
  }
  for (const [name,f] of Object.entries(type.fields)) if (f.of) {
    if (f.value != null) data[name] = check(f,f.value,name,data,{ readers, trusted });
    else if (!f.must) data[name] = null;
  }
  return data;
}
const say = x => x === undefined ? "undecided" : JSON.stringify(x);
export function play(type, outputs = new Map(), options = {}) {
  for (const [index, example] of (type.cases ?? []).entries()) {
    if (!object(example) || typeof example.say !== "string" || !example.say.trim()) refuse(type.id + " needs a named case");
    const where = type.id + ": in the case " + JSON.stringify(example.say) + " ";
    if (example.facts !== undefined && !object(example.facts)) refuse(where + "expected facts");
    const hasTake = own(example, "take");
    if (hasTake) {
      if (!object(example.take) || !Object.keys(example.take).length) refuse(where + "expected rule values");
      for (const key of Object.keys(example.take)) if (!own(type.rules, key)) refuse(where + "there is no rule " + key);
    }
    if ((example.then === "accepted" || example.then === "refused") && !own(example, "set") && !hasTake)
      refuse(where + "expected set or take");
    if (example.then === "accepted" && (own(example, "facts") || own(example, "output")))
      refuse(where + "accepted checks set or take only");
    let data;
    try {
      data = facts(type, example, options);
      if (hasTake) for (const [key, value] of Object.entries(example.take)) type.take(key, value, 0);
    } catch (err) {
      if (example.then === "refused" && err.code === "content") continue;
      refuse(where + err.message);
    }
    if (example.then === "refused") refuse(where + "expected a refusal");
    if (example.then === "accepted") continue;
    if (!object(example.then) || !Object.keys(example.then).length) refuse(where + "expected a result");
    if (own(example,"output") && !outputs.has(index)) refuse(where + "needs a checked output");
    const f = { now: 0, ...data, ...example.facts, ...outputs.get(index) };
    if (Array.isArray(f.replies)) {
      const empty = Object.fromEntries(Object.keys(type.rules.reply?.value ?? {}).map(k => [k,null]));
      f.replies = f.replies.map(r => ({ ...empty, ...r }));
    }
    for (const [key, wanted] of Object.entries(example.then)) {
      const rule = type.rule(key);
      if (!rule) refuse(where + "there is no rule " + key);
      const actual = rule.run(f);
      if (!isDeepStrictEqual(actual, wanted === "?" ? undefined : wanted)) refuse(where + key + " is " + say(actual) + ", not " + say(wanted));
    }
  }
}

export function matchesOf(board, itemType, of) {
  if (!of) return true;
  if (of.includes("/") && !of.startsWith(board + "/")) return false;
  const target = of.replace(new RegExp("^" + board + "/"), "").replace(/@\d+$/, "");
  return itemType.is(target);
}

export function defaultsOf(type, context = {}) {
  const out = {};
  for (const pass of [false, true]) {
    for (const [k, f] of Object.entries(type.fields)) {
      if (Boolean(f.of) !== pass || f.value === undefined || f.value === null) continue;
      try { out[k] = check(f, f.value, k, out, { ...context, preset: true }); } catch {}
    }
  }
  return out;
}

export function givenData(saved, itemType, candidate, defaults = {}) {
  const data = {};
  for (const [k, v] of Object.entries(saved ?? {})) {
    if (v === null || v === undefined) continue;
    if (candidate !== itemType && own(defaults, k) && isDeepStrictEqual(v, defaults[k]) &&
        candidate.fields[k]?.value != null && !isDeepStrictEqual(candidate.fields[k].value, itemType.fields[k]?.value)) continue;
    data[k] = v;
  }
  return data;
}

export async function trial(hub, type, window, { now = () => performance.now(), of, since } = {}) {
  const conf = type.definition, result = { items: 0, same: 0, changed: 0, examples: [] };
  if (!conf.replay || !conf.simulate) return { ...result, why: "this board has no replay" };
  const target = of ?? type.base;
  if (target?.includes("/") && !target.startsWith(type.board + "/"))
    refuse("choose a " + type.board + " type for --of", "usage");
  const start = now();
  const rows = conf.replay(window, { type, of: target, since, limit: 1001 });
  let seen = 0;
  for await (const row of rows) {
    if (now() - start >= 2000) { result.limit = "time"; break; }
    if (row.skipped) {
      result.skipped = (result.skipped ?? 0) + 1;
      if (++seen % 32 === 0) await pause();
      continue;
    }
    if (result.items >= 1000) { result.limit = "items"; break; }
    const after = await conf.simulate(type, row);
    if (now() - start >= 2000) { result.limit = "time"; break; }
    result.items++;
    if (isDeepStrictEqual(row.before, after)) result.same++;
    else {
      result.changed++;
      if (result.examples.length < 20) result.examples.push({ what: row.what, before: row.before, after });
    }
    if (++seen % 32 === 0) await pause();
  }
  hub.count?.("type.tried", 1, { zone: type?.scope || undefined });
  return result;
}
