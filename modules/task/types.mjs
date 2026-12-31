import { fail } from "../../core/answer.mjs";
import { compile } from "../../core/rule.mjs";
import { board, get, list } from "../type.mjs";
import { defaultsOf, givenData, matchesOf } from "../type/try.mjs";
import { outcome, roundsOf } from "./round.mjs";

function simulateTask(type, { task, rounds, itemType, defaults, defaultMost }) {
  const given = givenData(task.spec?.data, itemType, type, defaults);
  let data;
  try { data = type.fill(given, { now: task.created }); }
  catch (error) {
    if (error.code === "content") return { refused: error.message };
    throw error;
  }
  const until = type.rule("until"), best = type.rule("best");
  const most = type.take("most"), otherwise = type.take("else");
  const previous = [];
  let last = { round: null, next: "held", selected: null };
  for (const r of rounds) {
    const baseFacts = { ...(r.facts ?? {}) };
    delete baseFacts.best;
    const met = baseFacts.met ?? r.met ?? null;
    const score = baseFacts.score ?? r.score ?? null;
    const roundFacts = {
      ...data, ...baseFacts, met, score,
      round: previous.length + 1,
      due: task.due, now: r.ended ?? r.at ?? task.changed,
      last: previous.at(-1)?.facts ?? null,
      rounds: previous.map(p => p.facts)
    };
    let how;
    if (met === false) how = "again";
    else if (met === true) {
      if (!until) how = "enough";
      else {
        const stop = until.run(roundFacts);
        how = stop === true ? "enough" : stop === false ? "again" : "undecided";
      }
    } else how = "undecided";
    const simTask = {
      ...task,
      round: r.n,
      tries: previous.length,
      spec: {
        ...task.spec,
        data,
        limits: {
          ...task.spec?.limits,
          until: until?.source,
          best: best?.source,
          most,
          else: otherwise
        }
      }
    };
    const step = outcome(simTask, how, { ...baseFacts, met, score }, previous, defaultMost);
    previous.push(step.entry);
    last = { round: step.entry.n, next: step.next, selected: step.selected?.n ?? null };
    if (step.next !== "again") break;
  }
  return last;
}

function* replayTasks(window, { of, since, limit = 1001 }) {
  if (!window.tables?.task) return;
  const defaultMost = window.setting?.("tries") ?? 3;
  let yielded = 0, beforeAt = null, beforeId = null;
  for (;;) {
    const batch = window.tables.task.all(
      `WHERE state IN ('done','dropped') AND era IS NULL
        AND (? IS NULL OR changed >= ?)
        AND (? IS NULL OR changed < ? OR (changed = ? AND id < ?))
        ORDER BY changed DESC, id DESC LIMIT 200`,
      since ?? null, since ?? null, beforeAt, beforeAt, beforeAt, beforeId
    );
    if (!batch.length) return;
    for (const task of batch) {
      beforeAt = task.changed;
      beforeId = task.id;
      let itemType;
      try { itemType = get(window, "task", task.kind, task.spec?.v ?? undefined, { zone: task.zone ?? undefined }); }
      catch { continue; }
      if (itemType.aside || !matchesOf("task", itemType, of)) continue;
      const rounds = roundsOf(window, task);
      if (!rounds.length) continue;
      const defaults = defaultsOf(itemType, { now: task.created });
      const row = { what: "task/" + task.id, task, rounds, itemType, defaults, defaultMost };
      yield { ...row, before: simulateTask(itemType, row) };
      if (++yielded >= limit) return;
    }
    if (batch.length < 200) return;
  }
}

export const STATES = ["waiting", "ready", "doing", "verify", "landing", "held", "done", "dropped"];

const publicTask = {
  kind: { parts: { state: { one: STATES }, round: "number", score: "number", met: "flag", type: "text" } },
  read(window, id) {
    const t = typeof id === "string"
      ? window.tables.task.first("WHERE id = ? AND era IS NULL", id)
      : window.tables.task.first("WHERE number = ? AND era IS NULL", id);
    if (!t || t.held && !window.owner) return { ref: typeof id === "string" ? "task/" + id : "task/T" + id };
    const values = { state: t.state, type: t.kind, round: t.round ?? 1 };
    if (t.score != null) values.score = t.score;
    if (t.met != null) values.met = Boolean(t.met);
    return { ref: "task/" + t.id, values };
  }
};

const preset = (type, order, about, options = {}) => ({ type, order, about, ...options });
const select = (order, about, choices) => preset("one", order, about, { choices });
const keys = {
  role: preset("text", "kin", "Role that receives an assignment", { kin: "role" }),
  branch: select("free", "When to use a branch", ["yes", "no", "repeat"]),
  judge: select("up", "Who judges each sentence", ["self", "agent", "person"]),
  done: preset("conditions", "adds", "Conditions required for every result", { starts: true }),
  most: preset("number", "less", "Maximum attempts per series", { min: 1, max: 100 }),
  until: preset("rule", "free", "When to stop repeating", { gives: "flag" }),
  best: preset("rule", "free", "How to rank passing results", { gives: "number" }),
  else: select("part", "When no attempts remain", ["hold", "drop", "accept"]),
  env: preset("text", "kin", "Execution environment", { kin: "env", starts: true }),
  cores: preset("number", "less", "Cores per check", { min: 1, max: 64, value: 2 }),
  memory: preset("number", "less", "Memory per check in GB", { min: .1, max: 512, value: 2 }),
  effort: select("part", "Requested effort", ["low", "medium", "high", "xhigh", "max"])
};
const facts = {
  must: "flag", met: "flag", score: "number", round: "number", due: "number", now: "number",
  last: { parts: "any" }, rounds: { list: { parts: "any" } },
  spent: { parts: { cost: "number", tokens: "number", hours: "number" } }
};

export function landingWhy(tables, row) {
  if (!row || row.state !== "landing") return null;
  const item = tables.landing_item?.first("WHERE task=? ORDER BY landing DESC", row.id);
  const batch = item && tables.landing?.get(item.landing);
  if (batch && !["landed", "failed"].includes(batch.state)) {
    return { for: "landing", say: `Waiting for landing batch L${batch.id} (${batch.state}).` };
  }
  if (row.pack) {
    const siblings = tables.task.all(
      "WHERE pack=? AND era IS NULL AND id!=? AND state NOT IN ('landing','done','dropped') ORDER BY number",
      row.pack, row.id
    );
    if (siblings.length) {
      return { for: "pack", say: "Waiting for pack siblings to reach landing: " + siblings.map(s => `T${s.number} (${s.state})`).join(", ") + "." };
    }
  }
  const deps = (tables.edge?.all("WHERE task=? AND state IN ('valid','asked')", row.id) ?? [])
    .map(e => tables.task.get(e.needs))
    .filter(d => d && !["landing", "done", "dropped"].includes(d.state));
  if (deps.length) {
    return { for: "needs", say: "Waiting for prerequisite tasks to land: " + deps.map(d => `T${d.number} (${d.state})`).join(", ") + "." };
  }
  const repoName = row.spec?.git?.repo ?? row.spec?.repo ?? "default";
  const repo = row.zone && tables.repo?.first("WHERE zone=? AND name=?", row.zone, repoName);
  if (repo && repo.trunk_state && repo.trunk_state !== "green") {
    return { for: "trunk", say: `Landing paused: repository trunk is ${repo.trunk_state}.` };
  }
  return { for: "landing", say: "Queued for the next landing batch." };
}

function explain(window, id) {
  const row = typeof id === "number" || /^T\d+$/.test(id)
    ? window.tables.task.first("WHERE number = ?", Number(String(id).replace(/^T/, "")))
    : window.tables.task.get(id);
  if (!row || row.era || row.held && !window.owner) return;
  const limits = row.spec?.limits ?? {}, rules = [];
  if (limits.when) rules.push({ key: "when", rule: compile(limits.when), from: row.kind });
  const landing = row.state === "landing" && !row.waits ? landingWhy(window.tables, row) : null;
  return { state: row.state, type: row.kind, until: row.due, open: !["done", "dropped"].includes(row.state),
    refs: [], rules, values: { ...row.spec?.data, now: window.now(), due: row.due },
    for: landing?.for ?? row.lacks, say: landing?.say ?? row.waits };
}

export function types(hub) {
  if (board(hub, "task")) return;
  if (!board(hub, "role")) hub.modules?.post?.types(hub);
  if (!board(hub, "env")) hub.modules?.env?.types(hub);
  board(hub, "task", { folder: new URL("../../types/task/", import.meta.url), keys, facts, public: { T: publicTask }, why: explain, replay: replayTasks, simulate: simulateTask });
  board(hub, "tag", { folder: new URL("../../types/tag/", import.meta.url),
    keys: { colour: preset("text", "free", "Colour of this tag") } });
}

export function taskType(hub, kind, v, zone) {
  types(hub);
  if (hub.modules.check && !board(hub, "check")) hub.modules.check.types(hub);
  return get(hub, "task", kind, v, { zone });
}

const tagKey = tag => tag.scope ? tag.scope + ":" + tag.id : tag.id;

function tagOf(hub, name, zone, { read = false } = {}) {
  try {
    return tagKey(get(hub, "tag", name, undefined, { zone, read }));
  } catch (error) {
    if (error.code !== "missing") throw error;
    const all = list(hub, "tag", { zone });
    const score = id => [...name].reduce((n, c, i) => n + (c === id[i] ? 2 : Number(id.includes(c))), 0) - Math.abs(id.length - name.length);
    const nearest = all.map(t => t.id).sort((a, b) => score(b) - score(a))[0];
    fail("missing", "there is no tag {tag}; did you mean {near}? Add a tag with swarm type add tag.json", { tag: name, near: nearest });
  }
}

export function tagsOf(hub, tags = [], zone, options) {
  types(hub);
  return [...new Set(tags.map(name => tagOf(hub, name, zone, options)))];
}

export function tagRef(hub, word, zone, read = false) {
  return "tag/" + tagsOf(hub, [word], zone, { read })[0];
}
tagRef.board = "tag";

export function storeTags(hub, task, tags) {
  hub.store.run("DELETE FROM tagged WHERE task = ?", task.id);
  const counted = new Set();
  for (const tag of tags) {
    for (let type = get(hub, "tag", tag, undefined, { zone: task.zone }); type; type = type.parent) counted.add(tagKey(type));
  }
  for (const tag of counted) hub.store.run("INSERT INTO tagged(task, tag, zone) VALUES (?, ?, ?)", task.id, tag, task.zone);
}

export function prepare(hub, t, say) {
  let type;
  try { type = taskType(hub, t.type, t.v, t.zone); }
  catch (error) { say(error.message, "type"); return; }
  if (type.abstract || type.is("request")) say("choose a concrete task type, not " + t.type, "type");
  t.v = type.v;
  t.type = type.scope ? type.scope + ":" + type.id : type.id;
  try { t.tags = tagsOf(hub, t.tags, t.zone); }
  catch (error) { say(error.message, "tags"); }
  const unknown = Object.keys(t.data).filter(k => !Object.hasOwn(type.fields, k));
  for (const key of unknown) say("unknown field " + key, key);
  if (!unknown.length) {
    try { t.data = type.fill(t.data, { now: hub.now() }); }
    catch (error) { say(error.message, Object.keys(t.data).find(k => error.message.includes(k))); }
  }
  for (const name of ["most", "else", "effort", "env", "until", "best", "cores", "memory"]) {
    try {
      const expr = name === "until" || name === "best";
      const value = expr && t[name] != null ? t[name] : type.take(name, t[name]);
      if (value !== undefined) t[name] = value;
    } catch (error) { say(error.message, name); }
  }
  t.done = [...(type.take("done") ?? []), ...t.done];
}
