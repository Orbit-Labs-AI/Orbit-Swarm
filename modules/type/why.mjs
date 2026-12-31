import { isDeepStrictEqual } from "node:util";
import { registry } from "./registry.mjs";
import { own, refuse } from "./fields.mjs";

function unavailable() { refuse("unavailable", "missing"); }
function target(path, links, values, external) {
  const [root,...tail] = path, linked = links.includes(root) && tail.length;
  const key = linked ? values[root] : root;
  if (linked && key === null) return;
  const numeric = /^([a-zA-Z#])(\d+)(?:@(\d+))?$/.exec(key);
  if (numeric) {
    const prefix = numeric[1] === "#" ? "M" : numeric[1];
    return { root, prefix, id: Number(numeric[2]), version: numeric[3] ? Number(numeric[3]) : undefined, linked };
  }
  if (/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*-[1-9]\d*$/.test(key) && external.has("T")) {
    return { root, prefix: "T", id: key, linked };
  }
  if (linked) return { root, linked };
  if (external.has(root) && tail.length >= 2) return { root, prefix: root, id: tail.slice(0,-1).join("."), path: tail.slice(0,-1) };
}

function put(values, path, value) {
  const [key, ...tail] = path;
  if (!tail.length) return { ...values, [key]: value };
  const prior = own(values,key) && values[key] ? values[key] : {};
  return { ...values, [key]: put(prior, tail, value) };
}

// Each window must be current and must expose the same fact, not merely the same item.
export function gather(hub, { rules, values = {}, links = [], ref, author, audience, refs = [], write = false, scope }) {
  const { external } = registry(hub), seen = new Map(), needs = new Set(refs);
  if (ref) needs.add(ref);
  let projected = { ...values }, blocked = false;
  const unshared = [];
  for (const rule of rules) for (const path of rule.names.values()) {
    const binding = target(path, links, values, external);
    if (!binding) continue;
    if (scope && !seen.size) {
      const views = scope();
      author = views.author;
      audience = views.audience;
      for (const ref of views.refs) needs.add(ref);
    }
    const { root, prefix, id, version, linked } = binding;
    const provider = external.get(prefix);
    const key = prefix + "/" + id + "@" + (version ?? "");
    if (!seen.has(key)) {
      const windows = [author,...(audience ?? [])];
      for (const w of windows) {
        const who = w?.access?.caller ?? w;
        const person = who?.person ?? who?.name;
        if (person) needs.add("person/" + person);
        if (who?.name && who.name !== person) needs.add("session/" + who.name);
        if (who?.zone) needs.add("zone/" + who.zone);
      }
      const rows = windows.map(w => w && provider && id != null ? provider.read(w,id,version) : undefined);
      for (const row of rows) {
        if (row?.ref) needs.add(row.ref);
        for (const dep of row?.refs ?? []) needs.add(dep);
      }
      seen.set(key,rows);
    }
    const [mine,...others] = seen.get(key);
    const present = mine?.values != null && mine.ref;
    const shared = present && Array.isArray(audience) && others.every(one => one?.ref === mine.ref && isDeepStrictEqual(one?.values,mine.values));
    if (!shared) {
      if (write && !present) unavailable();
      if (write) refuse("not every reader can see " + path.join("."), "right");
      blocked = true;
      const item = linked ? values[root] : root;
      if (item && !unshared.includes(item)) unshared.push(item);
    }
    const value = !shared ? undefined : linked ? { ...mine.values, is: values[root] } : mine.values;
    projected = put(projected,[root,...binding.path ?? []],value);
  }
  return { values: projected, refs: needs, blocked, unshared };
}

function evidence({ says, is, values }, key, from) {
  const safe = {};
  for (const [label,text] of values) {
    if (text === "unknown") continue;
    const value = text === "none" ? null : JSON.parse(text);
    if (value === null || typeof value === "boolean" || typeof value === "number") safe[label] = value;
  }
  if (!Object.keys(safe).length && typeof is === "boolean") safe[says] = is;
  return { key, from, says, is, values: safe };
}
export function trace(key, rule, facts, refs, from) {
  const detail = { refs: [...refs], waits: rule.why(facts,{ includeTrue:true }).map(item => evidence(item,key,from)) };
  if (Buffer.byteLength(JSON.stringify(detail)) <= 1024) return detail;
}

export function why(hub, what, window) {
  const [board, ...parts] = what.split("/"), raw = parts.join("/");
  const owner = registry(hub).boards.get(board), id = /^\d+$/.test(raw) ? Number(raw) : raw;
  if (!owner?.why) {
    const table = { message:"message", context:"artifact", check:"checks", run:"run" }[board];
    const row = table && window.tables[table]?.get(id);
    if (!row || row.era || row.held && !window.owner) unavailable();
    return { what, state:row.state, type:row.kind ?? row.read ?? board, until:row.due ?? row.expires };
  }
  const item = owner.why(window, id);
  if (!item || item.blocked) unavailable();
  const { state, type, until, trace: history } = item;
  const answer = { what, state, type, until };
  if (history) {
    if (!history.refs.every(ref => item.can?.(ref) === true)) unavailable();
    answer.waits = history.waits;
  } else if (item.open) {
    if (!item.refs?.every(ref => item.can?.(ref) === true)) unavailable();
    answer.waits = item.rules.flatMap(({ key, rule, from }) => rule.why(item.values).map(e => evidence(e,key,from)));
    if (item.for) answer.for = item.for;
    if (item.say) answer.say = item.say;
    if (item.next) answer.next = item.next;
  }
  return answer;
}
