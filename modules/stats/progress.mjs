import { slotOf, splitKey, splitFigure, seriesFor } from "./series.mjs";
import { HOUR, localDayBounds } from "./time.mjs";
import { graphOf } from "../task.mjs";
import { MAX_ROWS, buildMoreUrl, shapeFigure } from "./read-slice.mjs";
import { formatNano } from "./money.mjs";
import { WORK } from "../view.mjs";

const measures = ["weight", "done", "added", "accepted", "reopened", "dropped"];
const weight = "CASE lower(t.size) WHEN 's' THEN 1 WHEN 'small' THEN 1 WHEN 'l' THEN 5 WHEN 'large' THEN 5 ELSE 2 END";
const leaf = "t.kind NOT IN ('module','request') AND NOT EXISTS(SELECT 1 FROM task child WHERE child.parent=t.id)";
const numbers = measures.map(k => k + " INTEGER NOT NULL").join(", ");

export const progressSQL = `
  CREATE TABLE IF NOT EXISTS task_point(
    task TEXT, seq INTEGER, at INTEGER, zone TEXT, kind TEXT, era TEXT, ${numbers},
    PRIMARY KEY(task,seq)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS point_at ON task_point(era,at);
  CREATE TABLE IF NOT EXISTS task_sum(
    era TEXT, at INTEGER, zone TEXT, kind TEXT, ${numbers}, n INTEGER,
    PRIMARY KEY(era,at,zone,kind)) WITHOUT ROWID;`;

// Reconstruct just the affected life. The state event supersedes task.finished,
// which may be committed before that event or have arrived from a different hub.
const changed = row => `(${row}.kind IN ('task.done','task.dropped','task.reopen') OR
  (${row}.kind IN ('task.waiting','task.ready','task.doing') AND json_extract(${row}.data,'$.from') IN ('done','dropped')))`;
const rebuild = ids => `
  INSERT INTO task_point
  WITH selected AS (
    SELECT t.id,t.created,t.finished,t.state,coalesce(t.zone,'') zone,t.kind,coalesce(t.era,'') era,
      CASE WHEN ${leaf} THEN ${weight} ELSE 0 END w FROM task t ${ids ? "WHERE t.id IN (" + ids + ")" : ""}
  ), endings AS (
    SELECT s.id, e.at,e.seq,substr(e.kind,6) state FROM selected s CROSS JOIN event e
    WHERE e.ref='task/'||s.id AND ${changed("e")}
  ), steps AS (
    SELECT id,created at,0 seq,'added' state FROM selected UNION ALL
    SELECT * FROM endings UNION ALL
    SELECT id,finished,-1,state FROM selected s WHERE state IN ('done','dropped') AND finished IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM endings e WHERE e.id=s.id AND e.state=s.state AND e.at=s.finished)
  ), history AS (
    SELECT *,lag(state,1,'') OVER(PARTITION BY id ORDER BY at,seq) prior FROM steps
  )
  SELECT h.id,h.seq,h.at,s.zone,s.kind,s.era,
    s.w*((h.state='added')+(prior='dropped')-(h.state='dropped')),
    s.w*((h.state='done')-(prior='done')),
    h.state='added',h.state='done',h.state NOT IN ('done','dropped') AND prior='done',h.state='dropped'
    FROM history h JOIN selected s ON s.id=h.id;`;
const refresh = ids => `DELETE FROM task_point WHERE task IN (${ids}); ${rebuild(ids)}`;
const relevant = row => `${row}.ref GLOB 'task/*' AND ${changed(row)}`;

export const progressBook = {
  made: 1,
  triggers: `
    CREATE INDEX IF NOT EXISTS stats_repair_target ON task(json_extract(spec,'$.of'));
    CREATE INDEX IF NOT EXISTS stats_task_created ON task(created);
    CREATE INDEX IF NOT EXISTS stats_task_finished ON task(finished) WHERE finished IS NOT NULL;
    CREATE INDEX IF NOT EXISTS stats_task_kind ON task(kind,id);
    CREATE INDEX IF NOT EXISTS stats_event_time ON event(kind,at);
    CREATE TRIGGER point_add AFTER INSERT ON task_point BEGIN
      INSERT INTO task_sum VALUES(new.era,(new.at/${HOUR})*${HOUR},new.zone,new.kind,
        ${measures.map(k => "new." + k)},1)
      ON CONFLICT DO UPDATE SET ${measures.map(k => k + "=" + k + "+excluded." + k)}, n=n+1;
    END;
    CREATE TRIGGER point_drop AFTER DELETE ON task_point BEGIN
      UPDATE task_sum SET ${measures.map(k => k + "=" + k + "-old." + k)}, n=n-1
        WHERE era=old.era AND at=(old.at/${HOUR})*${HOUR} AND zone=old.zone AND kind=old.kind;
      DELETE FROM task_sum WHERE era=old.era AND at=(old.at/${HOUR})*${HOUR} AND zone=old.zone AND kind=old.kind AND n=0;
    END;
    CREATE TRIGGER point_new AFTER INSERT ON task BEGIN ${refresh("new.id,new.parent")} END;
    CREATE TRIGGER point_over AFTER DELETE ON task BEGIN ${refresh("old.id,old.parent")} END;
    CREATE TRIGGER point_move AFTER UPDATE OF zone,kind,size,state,parent,created,finished,era ON task
      BEGIN ${refresh("new.id,old.parent,new.parent")} END;
    CREATE TRIGGER point_event AFTER INSERT ON event WHEN ${relevant("new")}
      BEGIN ${refresh("substr(new.ref,6)")} END;
    CREATE TRIGGER point_forget AFTER DELETE ON event WHEN ${relevant("old")}
      BEGIN ${refresh("substr(old.ref,6)")} END;
    CREATE TRIGGER point_edit AFTER UPDATE OF at,kind,ref,data ON event WHEN (${relevant("new")}) OR (${relevant("old")})
      BEGIN ${refresh("substr(old.ref,6),substr(new.ref,6)")} END;`,
  fill: "DELETE FROM task_sum;" + rebuild()
};

const marks = items => [...items].map(() => "?").join(",");
export const tree = ids => `WITH RECURSIVE tree(root,id) AS (
  SELECT column1,column1 FROM (VALUES ${ids.map(() => "(?)")})
  UNION SELECT tree.root,t.id FROM tree JOIN task t ON t.parent=tree.id
)`;

export function statsProgress(hub, ids, scope, zone) {
  const out = new Map(ids.map(id => [id, { done: 0, all: 0, tasks: {} }]));
  if (!ids.length) return out;
  const expense = scope ? `, CAST(sum((SELECT sum(u.nano) FROM usage u WHERE u.task=t.id AND u.zone=t.zone)) AS TEXT) cost` : "";
  const rows = hub.store.each(`${tree(ids)} SELECT root,t.zone,t.state,sum(${weight}) weight,count(*) n${expense}
    FROM tree CROSS JOIN task t WHERE t.id=tree.id AND t.state!='dropped' AND ${leaf}
    GROUP BY root,t.zone,t.state`, ...ids);
  for (const row of rows) {
    if (scope && !scope.rowVisible("modules", row.zone, zone)) continue;
    const item = out.get(row.root);
    item.all += row.weight;
    if (row.state === "done") item.done += row.weight;
    item.tasks[row.state] = (item.tasks[row.state] ?? 0) + row.n;
    if (scope && scope.canWorkZone(row.zone)) item.cost = (item.cost ?? 0n) + BigInt(row.cost ?? 0);
  }
  return out;
}

function selection({ zone, scope, filters }, task = "task") {
  const where = [], values = [];
  const zones = scope.visibleZoneSet(zone);
  if (zones) { where.push(`zone IN (${marks(zones)})`); values.push(...zones); }
  if (filters.type) { where.push("kind=?"); values.push(filters.type); }
  if (filters.module) {
    where.push(`${task} IN (${tree([filters.module])} SELECT id FROM tree)`);
    values.push(filters.module);
  }
  if (filters.tag) { where.push(task + " IN (SELECT task FROM tagged WHERE tag=?)"); values.push(filters.tag); }
  return { where, values };
}

/** The sums before the first slot, then those at the end of each. */
function levels(store, ctx) {
  const { slots, filters } = ctx;
  const { where, values } = selection(ctx);
  where.push("era=?");
  values.push(filters.period ?? "");
  const columns = measures.map(k => "sum(" + k + ") AS " + k);
  const sql = table => `SELECT ${columns} FROM ${table} WHERE ${where.join(" AND ")} AND at>=? AND at<?`;
  const raw = sql("task_point"), hours = sql("task_sum");
  const totals = Object.fromEntries(measures.map(k => [k, 0]));
  function add(query, start, end) {
    if (end <= start) return;
    const row = store.get(query, ...values, start, end);
    for (const k of measures) totals[k] += row[k] ?? 0;
  }
  function slice(start, end) {
    const left = Math.ceil(start / HOUR) * HOUR, right = Math.floor(end / HOUR) * HOUR;
    if (filters.tag || filters.module || left >= right) return add(raw, start, end);
    add(raw, start, left);
    add(hours, left, right);
    add(raw, right, end);
  }
  return [0, ...slots].slice(0, -1).map((from, i) => {
    slice(from, slots[i]);
    return { ...totals };
  });
}

/**
 * What became of the tasks in each slot, and how many were `open` at its end and `done`: finished since the first slot and still so. Each task is followed from its first point on, so that one which was
 * reported twice, opened again or dropped after it was done counts once; at present it stands as its own row says. CHOSEN are the only ones that count, where there is such a set.
 */
function course(store, ctx, chosen) {
  const { slots, filters } = ctx, { where, values } = selection(ctx);
  where.push("era=?", WORK);
  values.push(filters.period ?? "");
  const rows = slots.slice(1).map(() => ({ added: 0, accepted: 0, reopened: 0, dropped: 0, open: 0, done: 0 })), ends = { done: "accepted", dropped: "dropped" };
  let task, own, state, isOurs, open = 0, done = 0;
  const turn = (row, next) => {
    const before = state, step = (next === "open") - (before === "open");
    if (next === before) return;
    state = next;
    if (!row) { open += step; return; }
    row.open += step;
    row.done += (next === "accepted") - isOurs;
    isOurs = next === "accepted";
    if (next !== "open") row[next]++;
    else if (before !== "dropped") row[before ? "reopened" : "added"]++;
  };
  const leave = () => { if (task && ctx.current) turn(rows.at(-1), ends[own] ?? "open"); };
  for (const p of store.each(`SELECT p.*,t.state own FROM (SELECT task,at,seq,added,accepted,dropped FROM task_point WHERE ${where.join(" AND ")} AND at<?) p
    JOIN task t ON t.id=p.task ORDER BY p.task,p.at,p.added DESC,p.seq`, ...values, slots.at(-1))) {
    if (chosen && !chosen.has(p.task)) continue;
    if (p.task !== task) { leave(); [task, own, state, isOurs] = [p.task, p.own, undefined, false]; }
    turn(rows[slotOf(slots, p.at)], p.accepted ? "accepted" : p.dropped ? "dropped" : "open");
  }
  leave();
  for (const row of rows) { row.open = open += row.open; row.done = done += row.done; }
  return rows;
}

export function forecastPlans(hub) {
  if (hub.closing || !hub.owner || !hub.modules.dispatch) return;
  const { since, until } = localDayBounds(hub.now(), hub.setting("tz"));
  const roots = hub.store.all(`SELECT id,zone FROM task WHERE era IS NULL AND kind IN ('module','request')
    AND state NOT IN ('done','dropped') AND NOT coalesce(private,0) AND NOT coalesce(held,0) ORDER BY number`);
  if (!roots.length) return;
  hub.at("stats forecast", until, () => forecastPlans(hub));
  const active = roots.filter(t => hub.mine("task/" + t.id));
  let index = 0;
  function nextPlan() {
    if (hub.closing || hub.now() >= until || index >= active.length) return;
    const root = active[index++];
    if (index < active.length) hub.later("stats plan", 0, nextPlan);
    const ref = "task/" + root.id;
    if (!hub.mine(ref) || hub.store.value("SELECT 1 FROM event WHERE ref=? AND kind='stats.forecast' AND at>=? AND at<? LIMIT 1", ref, since, until)) return;
    const plan = graphOf(hub, `id IN (${tree([root.id])} SELECT id FROM tree) AND state NOT IN ('done','dropped')`, root.id);
    if (plan.some(t => t.private || t.held || t.zone !== root.zone) || !plan.some(t => t.id === root.id)) return;
    const open = plan.filter(t => !["module","request","decision"].includes(t.kind));
    if (!open.length || hub.setting("most") < 1) return;
    let offers = hub.read("offers", { zone: root.zone });
    if (!offers.length && !open.some(t => t.budget?.dollars != null || t.budget?.cost != null)) {
      const models = hub.store.all("SELECT DISTINCT model FROM usage WHERE model IS NOT NULL AND model != '' LIMIT 4").map(r => ({ model: r.model }));
      offers = models.length ? models : [{ model: hub.settings?.has("model") && hub.setting("model") || "default" }];
    }
    if (!offers.length) return;
    const now = hub.now();
    const { hours: [middle, last], known } = hub.modules.dispatch.forecast(hub, { open, offers, now });
    hub.emit("stats.forecast", { ref, zone: root.zone, by: "hub",
      data: { eta: now + Math.round(middle * HOUR), low: now, high: now + Math.round(last * HOUR), level: .9, known } });
  }
  nextPlan();
}

function forecastBeside(store, scope, zone, remainingWeight, filters) {
  const rows = store.all(`SELECT e.ref,e.at,e.zone,e.data,t.state,t.finished FROM event e
    LEFT JOIN task t ON e.ref GLOB 'task/*' AND t.id=substr(e.ref,6)
    WHERE e.kind='stats.forecast' AND e.era IS ? AND NOT coalesce(e.held,0)
      AND (? IS NULL OR e.ref='task/'||?) AND (e.ref NOT LIKE 'task/%' OR (t.id IS NOT NULL AND NOT coalesce(t.held,0) AND NOT coalesce(t.private,0)))
    ORDER BY e.at DESC LIMIT 500`, filters.period, filters.module, filters.module);
  const latestByModule = new Map();
  let held = 0, total = 0;
  for (const e of rows) {
    if (zone && e.zone && !scope.isDescendant(e.zone, zone)) continue;
    if (e.zone && !scope.canSeeZone(e.zone)) continue;
    const d = e.data ? JSON.parse(e.data) : {};
    if (e.state === "dropped") continue;
    const actual = e.state === "done" ? e.finished : d.actual;
    if (actual != null && d.low != null && d.high != null) {
      total++;
      if (actual >= d.low && actual <= d.high) held++;
    } else if (d.eta != null && !latestByModule.has(e.ref)) {
      latestByModule.set(e.ref, d);
    }
  }
  const active = [...latestByModule.values()][0];
  if (!active && total === 0) return null;
  if (total < 10) {
    return { name: "forecast", title: "not yet tried", zh: "尚未校验", unit: "count", value: remainingWeight, n: total, held };
  }
  if (held / total < 0.7) {
    return { name: "left", title: "left", zh: "剩余", unit: "count", value: remainingWeight, n: total, held };
  }
  return {
    name: "forecast",
    title: `${held} of ${total} held`,
    zh: `${total} 次中命中 ${held} 次`,
    unit: "ms",
    value: active?.eta ?? null,
    low: active?.low ?? null,
    high: active?.high ?? null,
    level: active?.level ?? 0.8,
    n: total,
    held
  };
}


function progressLines(store, ctx) {
  const { by, slots, filters } = ctx, rows = new Map();
  const { where, values } = selection(ctx, "id");
  where.push("era IS ?");
  values.push(filters.period);
  const tags = by === "tag";
  const query = `SELECT p.at,p.done,p.weight,t.zone,t.size,t.owner person${tags ? ",g.tag" : ""}
    FROM (SELECT id,zone,size,owner FROM task WHERE ${where.join(" AND ")}) t
    JOIN task_point p ON p.task=t.id ${tags ? "JOIN tagged g ON g.task=t.id" : ""}
    WHERE p.at<? AND (p.done OR p.weight)`;
  for (const r of store.each(query, ...values, slots.at(-1))) {
    const key = splitKey(ctx, r);
    if (!key) continue;
    if (!rows.has(key)) rows.set(key, { key, done: Array(slots.length - 1).fill(0), all: Array(slots.length - 1).fill(0) });
    const row = rows.get(key), i = Math.max(0, slotOf(slots, r.at));
    row.done[i] += r.done;
    row.all[i] += r.weight;
  }
  return [...rows.values()].map(row => {
    let n = 0, all = 0;
    const points = row.done.map((done, i) => {
      n += done;
      all += row.all[i];
      return all ? n / all : null;
    });
    return { key: row.key, points, value: points.at(-1), n, low: null, high: null };
  });
}

export function figureProgress(hub, ctx) {
  const { slots, zone, filters, scope } = ctx;
  const [prior, ...points] = levels(hub.store, ctx);
  const { weight: all, done } = points.at(-1);
  const line = (key, value, field) => ({ key, value, n: value, low: null, high: null, points: points.map(p => p[field]) });
  const figure = shapeFigure({
    name: "progress", group: "progress", title: "Progress", zh: "进度", unit: "share", adds: false,
    value: all ? done / all : null, n: done, all, before: prior.weight ? prior.done / prior.weight : null,
    beside: all ? forecastBeside(hub.store, scope, zone, all - done, filters) : null,
    lines: all ? [line("all", all, "weight"), line("done", done, "done")] : [],
    more: buildMoreUrl("/tasks", { zone, module: filters.module }, slots[0], slots.at(-1))
  });
  return ctx.by ? splitFigure(ctx, figure, progressLines(hub.store, ctx)) : figure;
}

export function figureAccepted(hub, ctx) {
  const { slots, zone, filters } = ctx, groups = seriesFor(ctx), named = ["model","role","person"].filter(key => filters[key]);
  let chosen;
  if (ctx.by || named.length || filters.machine) {
    const { where, values } = selection(ctx, "id");
    where.push(WORK, "era IS ?");
    values.push(filters.period);
    if (filters.machine) { where.push("machine=?"); values.push(filters.machine); }
    const tags = ctx.by === "tag" ? "(SELECT json_group_array(tag) FROM tagged WHERE task=t.id)" : "NULL";
    const tasks = hub.store.each(`SELECT ${tags} tags,t.id,t.state,t.finished,t.zone,t.size,t.owner person,coalesce(t.model,s.model) model,
      coalesce(s.machine,t.machine) machine,s.role,s.harness,t.kind type,t.parent module
      FROM (SELECT * FROM task WHERE ${where.join(" AND ")}) t LEFT JOIN session s ON s.name=t.owner`, ...values);
    chosen = new Set();
    for (const r of tasks) {
      if (named.some(key => r[key] !== filters[key])) continue;
      chosen.add(r.id);
      if (!ctx.by || r.state !== "done" || r.finished < slots[0] || r.finished >= slots.at(-1)) continue;
      const i = slotOf(slots, r.finished);
      if (r.tags) for (const tag of JSON.parse(r.tags)) groups.add({ tag }, i, 1);
      else groups.add(r, i, 1);
    }
  }
  const rows = course(hub.store, ctx, chosen), { open, done } = rows.at(-1);
  const lines = ["added","accepted","reopened","dropped","open","done"].map(key => {
    const points = rows.map(row => row[key]), n = ["open","done"].includes(key) ? points.at(-1) : points.reduce((a,b) => a+b, 0);
    return { key, value: n, n, low: null, high: null, points };
  });
  return groups.finish(shapeFigure({
    name: "accepted", group: "progress", title: "Accepted", zh: "通过的任务", unit: "count", adds: false,
    value: done, n: lines[1].n, all: open + done, lines,
    more: buildMoreUrl("/tasks", { zone, state: "done" }, slots[0], slots.at(-1))
  }));
}

export function figureModules(hub, ctx) {
  const { slots, scope, zone } = ctx;
  const visible = scope.visibleZoneSet(zone);
  const where = visible ? `AND zone IN (${marks(visible)})` : "";
  const modules = hub.store.all(`SELECT id,title,zone FROM task WHERE kind IN ('module','request')
    ${where} ORDER BY kind,id LIMIT ?`, ...(visible ?? []), MAX_ROWS);
  const counts = statsProgress(hub, modules.map(m => m.id), scope, zone);
  const rows = modules.map(m => {
    const { done, all, tasks, cost } = counts.get(m.id);
    return { module: m.id, title: m.title ?? m.id, zone: m.zone ?? "", done, all,
      share: all ? done / all : null, held: tasks.held ?? 0,
      ...(scope.canWorkZone(m.zone) && { cost: formatNano(cost ?? 0n) }),
      more: buildMoreUrl("/tasks", { module: m.id, zone: m.zone }, slots[0], slots.at(-1)) };
  });
  const canAnyCost = scope.owner || scope.canWorkZone(zone ?? "");
  const columns = [
    { key: "title", title: "module", zh: "模块" },
    { key: "done", title: "done", zh: "已完成", unit: "count" },
    { key: "all", title: "all", zh: "全部", unit: "count" },
    { key: "held", title: "held", zh: "搁置", unit: "count" },
    ...(canAnyCost ? [{ key: "cost", title: "cost", zh: "花费", unit: "dollar" }] : [])
  ];
  return shapeFigure({
    name: "modules", group: "progress", title: "Modules", zh: "模块", unit: "count", adds: false,
    value: rows.length, n: rows.length, all: rows.length, columns, rows,
    more: buildMoreUrl("/tasks", { zone }, slots[0], slots.at(-1))
  });
}
