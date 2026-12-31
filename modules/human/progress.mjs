import { taskOf } from "../task.mjs";
import { weightOf } from "../task/graph.mjs";
import { fail } from "./types.mjs";

export const TERMINAL_MARKS = new Set(["later", "already", "no", "same", "note", "impossible"]);
const numeric = new Intl.Collator("en", { numeric: true });

export function parseCover(entry) {
  const raw = String(entry ?? "").trim();
  if (!raw) return null;
  const at = raw.indexOf("@");
  if (at >= 0) {
    const n = raw.slice(0, at).trim(), v = Number(raw.slice(at + 1));
    return n && Number.isInteger(v) && v >= 1 ? { n, v } : null;
  }
  return { n: raw, v: 1 };
}


export function computePointState({ point, hasOpenNotice = false, currentTasks = [], earlierTasks = [], hadCoverage = false }) {
  if (point.accepted != null) return "accepted";
  if (hasOpenNotice) return "asked";
  if (point.mark && TERMINAL_MARKS.has(point.mark) && point.agreed != null) return point.mark;
  const liveCurrent = currentTasks.filter(t => t.state !== "dropped");
  const liveEarlier = earlierTasks.filter(t => t.state !== "dropped");
  if (!liveCurrent.length && (hadCoverage || liveEarlier.length)) return "changed";
  if (liveCurrent.length) {
    if (liveCurrent.every(t => t.state === "done")) return "done";
    if (liveCurrent.some(t => ["doing", "verify", "landing", "done", "held"].includes(t.state))) return "doing";
    return "planned";
  }
  return "new";
}


export function tasksOfRequest(hub, request) {
  return hub.tables.task.all("WHERE (request=? OR parent=?) AND kind!='decision' ORDER BY number", request, request);
}

export const covers = task => (task.spec?.covers ?? []).map(parseCover).filter(Boolean);

function openQuestions(hub, id) {
  const asked = new Set(), prefix = "point/" + id + "/";
  const open = hub.store.each(`SELECT about, data FROM notice
    WHERE era IS NULL AND state IN ('below','open','back') AND (instr(about,?) OR data->>'request'=?)`, prefix, id);
  for (const row of open) {
    for (const ref of JSON.parse(row.about) ?? []) if (ref.startsWith(prefix)) asked.add(ref.slice(prefix.length));
    const data = JSON.parse(row.data);
    if (data.request === id) for (const p of data.points ?? []) asked.add(p.n + "@" + p.v);
  }
  return asked;
}

function evidence(hub, tasks) {
  if (!tasks.length) return { proof: null, cost: null, result: null, see: [] };
  const ids = JSON.stringify(tasks.map(t => t.id));
  const numbers = JSON.stringify(tasks.map(t => t.number));
  const { cost } = hub.store.get(`SELECT CASE WHEN sum(unpriced)=0 THEN round(sum(cost),4) END AS cost
    FROM usage WHERE task IN (SELECT value FROM json_each(?))`, ids);
  const checks = hub.store.get(`WITH current AS (
      SELECT p.id, v.id AS verdict, v.result, v.how, v.[by] AS verifier
      FROM proof p LEFT JOIN verdict v ON v.proof=p.id AND v.void IS NULL
      WHERE p.id IN (SELECT max(id) FROM proof WHERE era IS NULL AND about IN
        (SELECT 'task/T'||value FROM json_each(?)) GROUP BY about))
    SELECT count(DISTINCT id) AS proofs, count(verdict) AS total,
      count(verdict) FILTER (WHERE result IN ('pass','met','held')) AS held,
      (SELECT verifier FROM current WHERE verifier IS NOT NULL ORDER BY (how = 'command') ASC, id DESC, verdict DESC LIMIT 1) AS verifier
    FROM current`, numbers);
  let proof = checks.proofs ? { held: checks.held, of: checks.total || checks.proofs,
    by: checks.verifier ?? tasks.find(t => t.verifier)?.verifier ?? null } : null;
  if (!proof) {
    const judged = tasks.filter(t => t.spec?.verdict?.passed != null);
    if (judged.length) {
      const passed = judged.filter(t => t.spec.verdict.passed).length;
      proof = { held: passed, of: judged.length,
        by: judged.find(t => t.spec.verdict.by)?.spec.verdict.by ?? judged.find(t => t.verifier)?.verifier ?? null };
    }
  }
  const see = tasks.flatMap(t => hub.store.all(`SELECT id FROM artifact
    WHERE task=? AND kind IN ('report','picture','doc') ORDER BY at DESC LIMIT 2`, t.id).map(a => "A" + a.id));
  return { proof, cost, result: tasks.find(t => t.state === "done" && t.spec?.result)?.spec.result ?? null, see };
}

function descendantsOf(byParent, id) {
  const out = [], stack = [...(byParent.get(id) ?? [])], seen = new Set([id]);
  while (stack.length) {
    const task = stack.pop();
    if (!task || seen.has(task.id)) continue;
    seen.add(task.id);
    out.push(task);
    stack.push(...(byParent.get(task.id) ?? []));
  }
  return out;
}

export function pointsOf(hub, ref, { state: filter, details = true } = {}) {
  const { id } = typeof ref === "string" ? hub.tables.task.get(ref) ?? taskOf(hub, ref) : ref;
  const rows = hub.store.all("SELECT * FROM point WHERE request=? ORDER BY n,v", id);
  if (!rows.length) return [];
  const versions = Map.groupBy(rows, p => p.n), all = tasksOfRequest(hub, id);
  const byId = new Map(all.map(task => [task.id, task])), byParent = Map.groupBy(all.filter(task => task.parent), task => task.parent);
  const children = task => byParent.get(task.id) ?? [], isModule = task => children(task).length > 0;
  const current = new Map(), earlier = new Set(), asked = openQuestions(hub, id);
  for (const task of all) {
    if (task.state === "dropped") continue;
    const linked = new Set();
    for (const { n, v } of covers(task)) {
      const p = versions.get(n)?.at(-1);
      if (!p || v > p.v || linked.has(n)) continue;
      if (v < p.v) { earlier.add(n); continue; }
      if (!current.has(n)) current.set(n, []);
      current.get(n).push(task);
      linked.add(n);
    }
  }

  const out = [];
  for (const n of [...versions.keys()].sort(numeric.compare)) {
    const history = versions.get(n), p = history.at(-1), covered = current.get(n) ?? [];
    const leaves = new Map(), gates = new Map();
    const addGate = task => {
      if (task && task.state !== "dropped" && task.id !== id && task.kind !== "request" && isModule(task)) gates.set(task.id, task);
    };
    for (const task of covered) {
      if (isModule(task)) {
        addGate(task);
        for (const descendant of descendantsOf(byParent, task.id))
          if (!isModule(descendant) && descendant.state !== "dropped") leaves.set(descendant.id, descendant);
      } else if (task.state !== "dropped") leaves.set(task.id, task);
      for (let ancestor = task.parent && byId.get(task.parent); ancestor && ancestor.id !== id; ancestor = ancestor.parent && byId.get(ancestor.parent))
        addGate(ancestor);
    }
    const scoring = [...leaves.values()];
    const currentTasks = [...new Map([...scoring, ...gates.values()].map(task => [task.id, task])).values()];
    const state = computePointState({ point: p, hasOpenNotice: asked.has(n) || asked.has(n + "@" + p.v),
      currentTasks, hadCoverage: earlier.has(n) });
    if (filter?.length && !filter.includes(state)) continue;
    const allWeight = scoring.reduce((sum, task) => sum + weightOf(task), 0);
    const doneWeight = scoring.reduce((sum, task) => sum + (task.state === "done" ? weightOf(task) : 0), 0);
    if (!details) { out.push({ ...p, state }); continue; }
    out.push({
      ...p, state, tasks: scoring.map(t => t.id), all: allWeight, done: doneWeight,
      ...evidence(hub, covered), other: p.instead,
      was: history.slice(0,-1).map(({ v, words, mark, at }) => ({ v, words, mark, at }))
    });
  }
  return out;
}

export const ready = p => p.state === "done" || p.state === "accepted" || (TERMINAL_MARKS.has(p.mark) && p.agreed != null);

export function isRequestReadyForReview(hub, request) {
  const rows = pointsOf(hub, request, { details: false });
  return rows.length > 0 && rows.every(ready);
}

export function checkPlanCoverage(hub, request, tasks = [], { allowUnagreedProposal = false } = {}) {
  const points = new Map(pointsOf(hub, request, { details: false }).map(p => [p.n, p]));
  const covered = new Set(), stale = [], unknown = [], missing = [];
  if (points.size) for (const task of tasks) for (const raw of task.covers ?? []) {
    const cover = parseCover(raw), p = points.get(cover?.n);
    if (!p || cover.v > p.v) unknown.push({ task: task.id, cover: String(raw) });
    else if (cover.v < p.v) stale.push({ task: task.id, n: p.n, covered: cover.v, current: p.v });
    else covered.add(p.n);
  }
  for (const p of points.values()) {
    if (covered.has(p.n) || p.accepted != null || TERMINAL_MARKS.has(p.mark) && (p.agreed != null || allowUnagreedProposal)) continue;
    missing.push({ n: p.n, v: p.v, words: p.words });
  }
  return { ok: !missing.length && !stale.length && !unknown.length, missing, stale, unknown };
}

export function reviewBatch(hub, request, pinned) {
  const live = pointsOf(hub, request);
  if (!live.length) throw fail("state", "no points to accept");
  const pins = new Map(pinned.map(p => [p.n, p]));
  if (pins.size !== live.length || pins.size !== pinned.length) throw fail("clash", "request points changed since review opened");
  for (const p of live) {
    const pin = pins.get(p.n);
    if (!pin || pin.v !== p.v || ["words","mark","result","tasks","see","proof"].some(k =>
      k in pin && JSON.stringify(pin[k]) !== JSON.stringify(p[k]))) {
      throw fail("clash", `point ${p.n} changed since review opened`);
    }
    if (!ready(p)) throw fail("clash", `point ${p.n} is not finished (state: ${p.state})`);
  }
  return live;
}

export const pointReads = {
  points: {
    command: "point.list", right: "see", args: "<id:task> --state,",
    row: p => [p.n + "@" + p.v, p.state, p.words, p.all ? p.done + "/" + p.all : ""],
    say: "the points of a request with results", eg: ["swarm point list T5"],
    run: (hub, { id, state }) => pointsOf(hub, id, { state })
  }
};
