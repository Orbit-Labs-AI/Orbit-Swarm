import { below, boundaryOf, fail } from "../zone.mjs";
import { familyOf, sessionFamily } from "../session/models.mjs";
import { addr, lineage, posts } from "./roles.mjs";

const FAMILY_HINTS = [
  [/^(claude|opus|sonnet|haiku|anthropic)/i, "claude"],
  [/^(gpt|o[134]|codex|astra|openai)/i, "gpt"],
  [/^(gemini|neon|helium|google)/i, "gemini"],
  [/^deepseek/i, "deepseek"],
  [/^(kimi|moonshot)/i, "kimi"],
  [/^minimax/i, "minimax"]
];

export function inferFamily(model) {
  if (!model || typeof model !== "string") return null;
  const known = familyOf(model);
  if (known) return known;
  const tail = model.split("/").at(-1);
  for (const [re, fam] of FAMILY_HINTS) {
    if (re.test(model) || re.test(tail)) return fam;
  }
  return null;
}

function ancestry(hub, member, depth = 0, roots = new Set()) {
  if (roots.has(member.root)) return roots;
  roots.add(member.root);
  if (depth < 3) for (const name of member.sessions) {
    const parent = hub.tables.session.get(name)?.parent;
    if (parent) ancestry(hub, lineage(hub, parent), depth + 1, roots);
  }
  return roots;
}

function submission(hub, task) {
  const spec = task.spec ?? {}, authors = new Set(), families = new Set();
  const add = value => {
    const name = typeof value === "string" && value.replace(/^@/, "");
    if (name && !["hub", "system", "user"].includes(name)) authors.add(name);
  };
  for (const name of [task.owner, spec.handedBy, ...spec.participants ?? [], ...spec.authors ?? []]) add(name);
  for (const s of spec.submissions ?? []) add(s.author ?? s.by ?? s.session);
  const events = hub.events.all(`WHERE ref=? AND kind IN ('task.doing','task.verify','task.hand','task.handed')`, "task/" + task.id);
  for (const e of events) {
    add(e.data?.author);
    add(e.data?.owner);
    if (e.kind === "task.verify" && e.by && e.by !== task.verifier && hub.tables.session.get(e.by)) add(e.by);
  }
  function include(model) {
    if (model) families.add(inferFamily(model) ?? model.toLowerCase());
  }
  for (const value of [spec.authorFamily, spec.authorModel, spec.submissionFamily, spec.submissionModel]) include(value);
  if (!families.size && authors.size) {
    for (const r of hub.store.each(`SELECT DISTINCT model FROM usage
      WHERE task=? AND session IN (${[...authors].map(() => "?")}) AND hour<=?`, task.id, ...authors,
      task.handed ?? task.changed ?? hub.now())) include(inferFamily(r.model));
  }
  if (!families.size) for (const e of events) include(e.data?.family ?? e.data?.model);
  if (!families.size) for (const author of authors) {
    const s = hub.tables.session.get(author);
    include(sessionFamily(s) ?? inferFamily(s?.model));
  }
  return { authors, families };
}

export function independent(hub, what, who, { apart, candidateModel, candidateFamily } = {}) {
  const task = typeof what === "object" ? what : /^T\d+$/.test(what)
    ? hub.tables.task.first("WHERE number=?", Number(what.slice(1))) : what && hub.tables.task.get(what);
  const candidate = typeof who === "string" ? hub.tables.session.get(who.replace(/^@/, "")) : who;
  const no = why => ({ ok: false, why });
  if (!task) return no("task not found");
  if (!candidate) return no("candidate session not found");
  if (task.spec?.ambiguousAuthor) return no("submission authorship is ambiguous");
  const { authors, families } = submission(hub, task);
  if (!authors.size) return no("submission authorship is unknown; cannot verify independence");
  const agent = lineage(hub, candidate.name), ancestors = ancestry(hub, agent);
  if (agent.conflict) return no(`candidate lineage @${agent.root} has conflicting active tips`);
  for (const author of authors) {
    if (candidate.name === author) return no(`@${candidate.name} authored this task`);
    const prior = lineage(hub, author);
    if (prior.conflict || !prior.sessions.length) return no(`submission author @${author} has ambiguous lineage`);
    if (agent.root === prior.root) return no(`@${candidate.name} shares lineage @${agent.root} with author @${author}`);
    const [shared] = ancestors.intersection(ancestry(hub, prior));
    if (shared) return no(`@${candidate.name} shares helper ancestry (@${shared}) with author @${author}`);
  }
  const rule = apart ?? task.spec?.apart ?? task.apart;
  if (rule) {
    const family = (candidateFamily && (inferFamily(candidateFamily) ?? candidateFamily.toLowerCase())) ?? inferFamily(candidateModel) ?? sessionFamily(candidate) ?? inferFamily(candidate.model);
    if (!family) return no(`cannot determine model family for candidate @${candidate.name} under apart requirement`);
    if (typeof rule === "string" || Array.isArray(rule)) {
      if ([rule].flat().some(f => (inferFamily(f) ?? String(f).toLowerCase()) === family))
        return no(`candidate model family ${family} is excluded by apart`);
    } else {
      if (!families.size) return no("cannot determine actual submission author model family under apart requirement");
      if (families.has(family)) return no(`candidate family ${family} matches actual submission author family`);
    }
  }
  return { ok: true, why: null };
}

const bad = new Set(["fail", "unmet", "returned", "reject"]);
const passed = new Set(["pass", "met", "ok"]);
const fraction = (n, total) => total ? Number((n / total).toFixed(3)) : null;

function history(hub, task) {
  let attempts = 0, returns = 0, role = task.spec?.postRole ?? task.spec?.role;
  const events = hub.store.each(`SELECT kind,data FROM event WHERE ref=?
    AND kind IN ('task.verify','task.doing','task.done') ORDER BY seq`, "task/" + task.id);
  let checking = false;
  for (const e of events) {
    if (e.kind === "task.doing") {
      const data = JSON.parse(e.data);
      role = data?.postRole ?? data?.role ?? role;
      if (checking) returns++;
    }
    checking = e.kind === "task.verify";
    if (checking) attempts++;
  }
  const verdicts = new Map();
  for (const v of hub.store.each(`SELECT v.id,v.outcome,v.result FROM proof p JOIN verdict v ON p.id=v.proof
    WHERE p.about IN (?,?,?) AND v.era IS NULL ORDER BY v.at,v.id`, "task/T" + task.number, "task/" + task.id, task.id)) {
    const result = v.outcome ?? v.result;
    if (bad.has(result) || passed.has(result)) verdicts.set(v.id, bad.has(result));
  }
  for (const v of task.spec?.verdicts ?? [task.spec?.verdict]) {
    if (!v || verdicts.has(v.id)) continue;
    const result = v.verdict ?? v.result;
    if (v.passed != null || bad.has(result) || passed.has(result))
      verdicts.set(v.id ?? [v.at,v.by,result,v.passed].join("/"), v.passed === false || bad.has(result));
  }
  const rework = Math.max(returns, [...verdicts.values()].filter(Boolean).length);
  return { known: attempts || verdicts.size, rework, role: role ?? task.kind ?? "unknown" };
}

function median(values) {
  values.sort((a,b) => a-b);
  const mid = values.length >> 1;
  const raw = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  return Math.round(raw * 10) / 10;
}

export function buildRecord(hub, { agent, zone, since }, caller) {
  const clean = agent === "me" ? caller.name : agent.replace(/^@/, "");
  const { root, current, sessions } = lineage(hub, clean);
  if (!sessions.length) throw fail("missing", `there is no agent @${clean}`, { next: ["swarm agent list"] });
  const db = hub.store, marks = sessions.map(() => "?"), range = zone && below("zone", zone);
  const inZone = range ? " AND " + range.sql : "", args = [...sessions, since ?? 0, ...range?.values ?? []];
  const seats = posts(hub, clean, { lineage: true }).filter(p => p.state === "held" &&
    (!zone || p.zone === zone || p.zone.startsWith(zone + ".")));
  const totals = { done: 0, firstPass: 0, firstRate: null, rework: 0, verdicts: 0, lessonsUsed: 0, lessonsWrong: 0 };
  const roles = new Map();
  function bucket(zone, role) {
    const key = zone + "/" + role;
    if (!roles.has(key)) roles.set(key, { zone, role, first: 0, known: 0, durations: [] });
    return roles.get(key);
  }
  let known = 0;
  const done = db.each(`SELECT id,number,zone,kind,spec,started,finished FROM task WHERE owner IN (${marks}) AND era IS NULL
    AND state='done' AND coalesce(finished,changed)>=?${inZone}`, ...args);
  for (const row of done) {
    const task = hub.tables.task.read(row), quality = history(hub, task), part = bucket(task.zone, quality.role);
    totals.done++;
    part.done = (part.done ?? 0) + 1;
    if (quality.known) {
      known++;
      part.known++;
      if (!quality.rework) { totals.firstPass++; part.first++; }
      totals.rework += quality.rework;
    }
    if (row.started != null && row.finished >= row.started) part.durations.push((row.finished - row.started) / 60000);
  }
  totals.firstRate = fraction(totals.firstPass, known);
  const verdicts = new Set();
  for (const v of db.each(`SELECT id,zone,coalesce(outcome,result) AS result FROM verdict
      WHERE [by] IN (${marks}) AND era IS NULL AND at>=?${inZone}
    UNION ALL SELECT key,zone,result FROM post_fact
      WHERE actor IN (${marks}) AND kind='verdict' AND at>=?${inZone}`, ...args, ...args)) {
    if (verdicts.has(String(v.id))) continue;
    verdicts.add(String(v.id));
    const b = bucket(v.zone, "verify");
    b.verdicts = (b.verdicts ?? 0) + 1;
    b.caught = (b.caught ?? 0) + Number(bad.has(v.result));
  }
  totals.verdicts = verdicts.size;
  const seen = new Set();
  for (const a of db.each(`SELECT id FROM artifact WHERE session IN (${marks}) AND era IS NULL
      AND kind='lesson' AND at>=?${inZone}`, ...args)) {
    for (const e of hub.events.all(`WHERE ref=? AND at>=?
      AND kind IN ('lesson.used','lesson.wrong','lesson.misled','lesson.rated')`, "artifact/" + a.id, since ?? 0)) {
      const d = e.data ?? {}, key = d.ratingId ?? d.id ?? "event/" + e.seq;
      if (seen.has(key)) continue;
      seen.add(key);
      if (e.kind === "lesson.used" || d.useful || d.outcome === "used") totals.lessonsUsed++;
      if (e.kind === "lesson.wrong" || e.kind === "lesson.misled" || d.wrong || d.outcome === "wrong") totals.lessonsWrong++;
    }
    for (const r of db.each(`SELECT kind,count(*) AS n FROM post_fact
      WHERE actor=? AND kind!='verdict' AND at>=?${inZone} GROUP BY kind`, String(a.id), since ?? 0, ...range?.values ?? []))
      totals[r.kind === "used" ? "lessonsUsed" : "lessonsWrong"] += r.n;
  }
  const byRole = [...roles.values()].map(({ first, known, durations, ...row }) => ({
    ...row, ...(row.done && { firstRate: fraction(first, known) }), ...(durations.length && { medianMin: median(durations) })
  }));
  const last = hub.tables.session.get(sessions.at(-1));
  return { root, current, person: last.person ?? "user", isolated: !!(last.boundary || boundaryOf(hub, last.zone)),
    sessions, posts: [...new Set(seats.map(addr))].sort(), totals, byRole };
}
