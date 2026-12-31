import { fail } from "../core/answer.mjs";
import { times as mailTimes } from "../core/mail-store.mjs";
import { clusterTasks, rangeOf, zoneFilter } from "./view.mjs";
import { accountOf, keyOf } from "./session/models.mjs";

const HOUR = 3_600_000, MINUTE = 60_000, N = 60;
const SPLITS = ["all", "model", "zone", "role", "machine", "account", "class"];
const quantile = (values, p) => {
  const i = (values.length - 1) * p, a = Math.floor(i);
  return values[a] + (values[Math.ceil(i)] - values[a]) * (i - a);
};

// The observations are the entire population for the selected interval, not an estimate from a sample.
function summarize(list, log, bins) {
  const integers = list.length > 5000 && list.every(x => x === (x >>> 0));
  const values = (integers ? Uint32Array : Float64Array).from(list).sort(), n = values.length, min = values[0], max = values[n - 1];
  let sum = 0, variance = 0;
  for (let i = 0; i < n; i++) sum += values[i];
  const mean = sum / n;
  for (let i = 0; i < n; i++) variance += (values[i] - mean) ** 2;
  variance /= n;
  const q = p => quantile(values, p);
  const s = { n, sum, min, max, mean, variance, sd: Math.sqrt(variance), p25: q(.25), median: q(.5), p75: q(.75), p90: q(.9), p95: q(.95), p99: q(.99) };
  if (bins) {
    const first = q(.01), fifth = q(.05), last = s.p99, length = first === last ? 1 : 24, counts = Array(length).fill(0);
    log = log && fifth > 0 && s.p95 / fifth > 30;
    const scale = log ? Math.log1p : x => x, low = scale(first), width = (scale(last) - low) / length;
    const bounds = Array.from({ length }, (_, i) => log ? Math.expm1(low + i * width) : low + i * width);
    bounds[0] = first;
    bounds.push(last);
    let k = 0;
    for (let i = 0; i < n; i++) {
      while (k + 1 < length && values[i] >= bounds[k + 1]) k++;
      counts[k]++;
    }
    s.histogram = { bounds, counts, log };
  }
  return s;
}

const blank = value => Array(N).fill(value);
function timeline(start, end, by) {
  const step = (end - start) / N, all = {}, split = {}, metrics = new Map();
  const first = Math.floor(start / HOUR) * HOUR, width = Math.ceil((end - first) / (48 * HOUR)) * HOUR;
  const count = Math.ceil((end - first) / width), zones = new Map(), measures = ["finished", "tokens", "sent", "errors"];
  const hour = at => Math.floor((at - first) / width);
  const index = at => Math.min(N - 1, Math.floor((at - start) / step));
  function point(name, r, at, value = 1, method = "sum", splitBy = by) {
    const i = index(at);
    if (value == null || at >= end || (i < 0 && method !== "balance")) return;
    if (measures.includes(name)) {
      const zone = r.zone ?? "other";
      if (!zones.has(zone)) zones.set(zone, { zone, ...Object.fromEntries(measures.map(m => [m, Array(count).fill(null)])) });
      const row = zones.get(zone)[name], h = hour(at);
      row[h] = (row[h] ?? 0) + value;
    }
    if (!metrics.has(name)) metrics.set(name, { method, lines: new Map() });
    const { lines } = metrics.get(name);
    // Only estimates roll forward: each point looks back over an hour, or over five points where these are longer, so that a single case makes no peak. A sum is never counted twice.
    const roll = method === "latency" || name === "success" || name === "taskCost" || name === "answerRate";
    const stop = roll ? Math.max(i + 1, Math.min(N, Math.floor((at - start + Math.max(HOUR, 5 * step)) / step))) : Math.max(0, i) + 1;
    const put = key => {
      if (!lines.has(key)) lines.set(key, blank(["sum", "balance", "rate"].includes(method) ? 0 : null));
      const line = lines.get(key);
      for (let j = Math.max(i, 0); j < stop; j++) {
        if (method === "latency") (line[j] ??= []).push(value);
        else if (method === "mean") { const cell = line[j] ??= [0, 0]; cell[0] += value; cell[1]++; }
        else line[j] += value;
      }
    };
    put(null);
    if (splitBy !== "all" && (splitBy !== "class" || r.class)) put(r[splitBy] ?? "other");
  }
  function finish() {
    for (const [name, { method, lines }] of metrics) {
      for (const [key, line] of lines) {
        const give = (id, values) => {
          if (key === null) all[id] = values;
          else (split[id] ??= []).push({ key, values });
        };
        if (method === "latency") {
          for (let i = 0; i < N; i++) if (line[i]) line[i] = Float64Array.from(line[i]).sort();
          for (const p of [50, 95]) give(name + p, line.map(v => v && quantile(v, p / 100)));
        } else if (method === "mean") give(name, line.map(v => v && v[0] / v[1]));
        else if (method === "rate") give(name, line.map(v => v * MINUTE / step));
        else {
          if (method === "balance") for (let i = 1; i < N; i++) line[i] += line[i - 1];
          give(name, line);
        }
      }
    }
    return { start, end, step, count: N, all, split };
  }
  const heatmap = () => ({ start: first, step: width, count, rows: [...zones.values()].sort((a, b) => a.zone.localeCompare(b.zone)) });
  return { point, finish, index, hour, heatmap };
}

const totals = owner => ({ opened: 0, finished: 0, tested: 0, first: 0, returns: 0, sessions: 0, runs: 0, failed: 0, messages: 0, questions: 0,
  answered: 0, errors: 0, tokens: 0, input: 0, output: 0, read: 0, write: 0, turns: 0, unpriced: 0, uncounted: 0, ...(owner && { cost: 0 }) });

function book(hub, args, owner, from, to, by) {
  const start = from - (to - from), now = totals(owner), before = totals(owner), samples = {}, prior = {};
  const series = timeline(from, to, by), groups = { model: new Map(), zone: new Map() };
  const options = Object.fromEntries(SPLITS.filter(k => k !== "all" && (owner || k !== "account")).map(k => [k, new Set()]));
  const group = args.cluster && clusterTasks(args, { owner });
  const tasks = group && new Set(hub.store.all(group.sql, ...group.values).map(row => row.id));
  const hidden = tasks && (args.outside || !owner) && new Set(hub.store.all("SELECT id FROM zone WHERE isolated").map(row => row.id));
  const visible = zoneFilter(hub, args.zone);
  const include = r => {
    if (tasks && (!tasks.has(r.task) || hidden && hidden.has(r.zone))) return false;
    if (!visible(r.zone) || args.machine && args.machine !== r.machine || args.role && args.role !== r.role) return false;
    if (args.model && (keyOf(args.model) ?? args.model) !== r.model) return false;
    if (r.machine) options.machine.add(r.machine);
    if (r.zone) options.zone.add(r.zone);
    if (r.role) options.role.add(r.role);
    if (r.model) options.model.add(r.model);
    if (owner && r.account) options.account.add(r.account);
    return true;
  };
  const side = at => at == null || at < start || at >= to ? null : at < from ? before : now;
  const observe = (key, value, r, at, mode = "latency") => {
    const bucket = side(at);
    if (!bucket || !Number.isFinite(value) || value < 0) return;
    ((bucket === now ? samples : prior)[key] ??= []).push(value);
    if (mode) series.point(key, r, at, value, mode);
  };
  function compare(r, take) {
    for (const dim of ["model", "zone"]) {
      const key = r[dim] ?? "other", table = groups[dim];
      if (!table.has(key)) table.set(key, { key, finished: 0, tested: 0, first: 0, returns: 0, tokens: 0, errors: 0, times: [], ...(owner && { cost: 0 }) });
      take(table.get(key));
    }
  }
  const summarizeAll = (rows, bins) => Object.fromEntries(Object.entries(rows).map(([k, v]) =>
    [k, summarize(v, !["returns", "cache", "context"].includes(k), bins)]));
  function result() {
    for (const t of [now, before]) t.unanswered = t.questions - t.answered;
    const comparison = {};
    for (const [dim, group] of Object.entries(groups)) comparison[dim] = Array.from(group.values(), ({ times, ...r }) => {
      times.sort((a, b) => a - b);
      if (times.length) Object.assign(r, { median: quantile(times, .5), p95: quantile(times, .95),
        perTask: r.tokens / r.finished, ...(owner && { perTaskCost: r.cost / r.finished }) });
      return r;
    });
    return { from, to, by, totals: now, before, summary: summarizeAll(samples, true), previous: summarizeAll(prior, false),
      series: series.finish(), heatmap: series.heatmap(), comparison, choices: Object.fromEntries(Object.entries(options).map(([k,v]) => [k,v.size])) };
  }
  return { db: hub.store, args, options, era: args.period || null, start, from, to, by, owner, now, before,
    include, side, observe, compare, result, ...series, samples, prior };
}

const dimensions = (r, s) => ({ task: r.task ?? s?.task, zone: r.zone ?? s?.zone, machine: r.machine ?? s?.machine ?? "here", model: keyOf(r.model ?? s?.model) ?? r.model ?? s?.model,
  role: r.role ?? s?.role, account: accountOf(r.account ?? s?.account) || undefined });
const taskStates = { waiting: "waiting", held: "waiting", ready: "waiting", doing: "working", verify: "verify", landing: "landing", done: null, dropped: null };
function flow({ db, era, include, side, start, to, now, point, observe, compare, owner }, sessions, spend) {
  const changes = new Map();
  for (const e of db.all(`SELECT ref, kind, at FROM event WHERE era IS ?
      AND kind >= 'task.' AND kind < 'task/' AND at < ? ORDER BY seq`, era, to)) {
    const id = e.ref?.slice(5), state = e.kind.slice(5);
    if (!Object.hasOwn(taskStates, state)) continue;
    if (!changes.has(id)) changes.set(id, []);
    changes.get(id).push([e.at, taskStates[state]]);
  }
  for (const t of db.all(`SELECT id,id AS task,zone,owner,model,created,finished,started,state,tries,machine FROM task
    WHERE era IS ? AND created < ? AND (finished IS NULL OR finished >= ?)`, era, to, start)) {
    const r = dimensions(t, sessions.get(t.owner));
    if (!include(r)) continue;
    const opened = side(t.created);
    if (opened) { opened.opened++; point("opened", r, t.created); }
    let state = "waiting", since = t.created, returns = 0, tested = false;
    const spans = {};
    const move = (at, next) => {
      if (state === next) return;
      if (next === "verify") tested = true;
      if (state === "verify" && next === "working") returns++;
      if (state) spans[state] = (spans[state] ?? 0) + Math.max(0, at - since);
      if (state) point(state === "waiting" ? "queue" : "active", r, at, -1, "balance");
      if (next) point(next === "waiting" ? "queue" : "active", r, at, 1, "balance");
      state = next; since = at;
    };
    point("queue", r, t.created, 1, "balance");
    const path = changes.get(t.id) ?? [];
    if (t.started && !path.some(([, state]) => state === "working")) path.push([t.started, "working"]);
    for (const [at, state] of path.sort((a,b) => a[0] - b[0])) move(at, state);
    if (t.finished != null) move(t.finished, null);
    const bucket = side(t.finished);
    if (t.state !== "done" || !bucket) continue;
    const elapsed = t.finished - t.created;
    returns = Math.max(returns, t.tries ?? 0);
    const record = row => { row.finished++; row.returns += returns; if (tested) { row.tested++; if (!returns) row.first++; } };
    record(bucket);
    point("finished", r, t.finished);
    if (tested) point("success", r, t.finished, Number(!returns), "mean");
    observe("cycle", elapsed, r, t.finished);
    observe("returns", returns, r, t.finished, "sum");
    for (const [k,v] of Object.entries(spans)) { observe(k, v, r, t.finished); point("sum-" + k, r, t.finished, v); }
    const bill = spend?.get(bucket).task.get(t.id);
    if (bucket === now) compare(r, row => { record(row); row.times.push(elapsed); });
    if (owner && bill) observe("taskCost", bill.cost, r, t.finished, "mean");
  }
}

const parts = ["input", "read", "write", "output", "tokens"], gaps = ["unpriced", "uncounted"];
const bucket = () => ({ input: 0, read: 0, write: 0, output: 0, cost: 0, turns: 0, unpriced: 0, uncounted: 0 });
function bills(c, sessions, detail) {
  const { db, start, from, to, owner, include, point, observe, compare, now, before, samples, prior, index } = c;
  const groups = new Map([[now, { task: new Map(), session: new Map() }], [before, { task: new Map(), session: new Map() }]]);
  const measures = owner ? [...parts, "cost"] : parts;
  function charge(row, r, at, batch) {
    const total = at < from ? before : now;
    batch.tokens = batch.input + batch.read + batch.write + batch.output;
    for (const k of measures) {
      total[k] += batch[k];
      point(k, r, at, batch[k]);
    }
    total.turns += batch.turns;
    for (const k of gaps) total[k] += batch[k];
    point("rpm", r, at, batch.turns, "rate");
    if (total === now) compare(r, item => { item.tokens += batch.tokens; if (owner) item.cost += batch.cost; });
    for (const [dim, group] of Object.entries(groups.get(total))) {
      const key = row[dim];
      if (!key) continue;
      if (!group.has(key)) group.set(key, { ...bucket(), tokens: 0, r, at });
      const bill = group.get(key);
      for (const k of measures) bill[k] += batch[k];
      bill.turns += batch.turns;
    }
  }
  const cols = "hour,session,task,model,account,role,zone,input,read,write,output,cost,turns,unpriced,uncounted,samples";
  for (const row of db.each(`SELECT ${cols} FROM usage WHERE era IS ? AND hour >= ? AND hour < ?`, c.era, Math.floor(start / HOUR) * HOUR, to)) {
    const r = dimensions(row, sessions.get(row.session));
    if (!include(r)) continue;
    if (!row.samples || !detail && row.hour >= start && index(row.hour) === index(row.hour + HOUR - 1) && row.hour + HOUR <= to) {
      if (row.hour >= start) charge(row, r, row.hour, row);
      continue;
    }
    let slot, stamp, b;
    for (const a of JSON.parse(row.samples)) {
      const [offset, input, read, write, output, elapsed, nano, , , , turns = 1] = a;
      const at = row.hour + offset;
      if (at < start || at >= to) continue;
      const i = index(at);
      if (i !== slot || c.hour(at) !== c.hour(stamp)) {
        if (b) charge(row, r, stamp, b);
        slot = i; stamp = at; b = bucket();
      }
      const isWhole = input !== null && read !== null && write !== null && output !== null;
      b.input += input; b.read += read; b.write += write; b.output += output; b.turns += turns; b.cost += Number(nano) / 1e9;
      if (nano == null) b.unpriced += turns;
      if (!isWhole) b.uncounted += turns;
      if (!detail) continue;
      const s = at < from ? prior : samples, all = input + read + write + output;
      if (isWhole) (s.answerTokens ??= []).push(all);
      if (input !== null) (s.answerInput ??= []).push(input);
      if (output !== null) (s.answerOutput ??= []).push(output);
      if (read !== null) (s.answerRead ??= []).push(read);
      if (write !== null) (s.answerWrite ??= []).push(write);
      if (isWhole && all > output) (s.cache ??= []).push(read / (all - output));
      if (elapsed != null && elapsed >= 0) observe("turn", elapsed, r, at);
    }
    if (b) charge(row, r, stamp, b);
  }
  for (const bills of groups.values()) for (const [dim, group] of Object.entries(bills)) for (const bill of group.values()) {
    for (const k of parts) observe(dim + k[0].toUpperCase() + k.slice(1), bill[k], bill.r, bill.at, null);
  }
  return groups;
}

function people(c, sessions) {
  const { include, point, observe, side, db, to } = c;
  for (const s of sessions.values()) {
    if (!include(s)) continue;
    const t = side(s.since);
    if (t) { t.sessions++; point("sessions", s, s.since); }
    if (!side(s.ended)) continue;
    observe("session", s.ended - s.since, s, s.ended);
    observe("context", s.context, s, s.ended, "mean");
  }
  const live = new Set();
  for (const e of db.all(`SELECT ref, at, kind FROM event WHERE kind IN
    ('session.working','session.starting','session.closed','session.idle','session.lost','session.blocked','session.waiting')
    AND era IS ? AND at < ? ORDER BY seq`, c.era, to)) {
    const s = sessions.get(e.ref.slice(8)), work = e.kind === "session.working";
    if (!s || !include(s) || work === live.has(e.ref)) continue;
    if (work) live.add(e.ref); else live.delete(e.ref);
    point("workers", s, e.at, work ? 1 : -1, "balance");
  }
}

function talk({ db, era, by, include, side, start, to, point, observe }, sessions) {
  const rows = db.each(`SELECT at, sender, task, kind, zone, machine, answered, (SELECT min(read) FROM ${mailTimes} WHERE message=m.id) AS seen,
      (SELECT min(handed) FROM ${mailTimes} WHERE message=m.id) AS handed
    FROM message m WHERE era IS ? AND at >= ? AND at < ?`, era, start, to);
  for (const m of rows) {
    const r = dimensions(m, sessions.get(m.sender));
    if (!include(r)) continue;
    const total = side(m.at);
    r.kind = m.kind;
    total.messages++; point("sent", r, m.at, 1, "sum", by === "all" ? "kind" : by);
    if (m.handed) observe("handed", m.handed - m.at, r, m.at);
    if (m.seen) observe("seen", m.seen - m.at, r, m.at);
    if (m.kind !== "question") continue;
    total.questions++; point("questions", r, m.at);
    point("answerRate", r, m.at, Number(Boolean(m.answered)), "mean");
    if (m.answered) { total.answered++; point("answered", r, m.at); observe("reply", m.answered - m.at, r, m.at); }
  }
}

function operations(c, sessions) {
  const { db, start, from, to, args, point, side, include, observe, compare, now, owner, by } = c;
  for (const r of db.each("SELECT at, machine, session, task, zone, state, seconds FROM run WHERE era IS ? AND at >= ? AND at < ?", c.era, start, to)) {
    const d = dimensions(r, sessions.get(r.session));
    if (!include(d)) continue;
    const t = side(r.at);
    t.runs++; point("runs", d, r.at);
    if (r.state !== "passed" && r.state !== "running") { t.failed++; point("failed", d, r.at); }
    if (r.seconds != null) observe("test", r.seconds * 1000, d, r.at);
  }
  for (const e of db.each(`SELECT ref, at, kind, zone, machine, class, level, "by" AS sender FROM event
    WHERE era IS ? AND level >= 2 AND at >= ? AND at < ?`, c.era, start, to)) {
    const s = sessions.get(e.ref?.startsWith("session/") ? e.ref.slice(8) : e.sender);
    const r = dimensions(e, s);
    if (e.ref?.startsWith("task/")) r.task = e.ref.slice(5);
    if (!include(r)) continue;
    r.class = e.class || "hub";
    c.options.class.add(r.class);
    const t = side(e.at);
    t.errors++;
    if (t === now) compare(r, item => { item.errors++; });
    point("errors", r, e.at, 1, "sum", by === "all" ? "class" : by);
  }
  if (args.tab === "models" || args.cluster) return;
  for (const s of db.each("SELECT machine, at, cpu, free, memory FROM sample WHERE era IS ? AND at >= ? AND at < ?", c.era, from, to)) {
    if (args.machine && args.machine !== s.machine) continue;
    c.options.machine.add(s.machine);
    point("cpu", s, s.at, s.cpu, "mean", "machine");
    if (s.memory && s.free != null) point("memory", s, s.at, 100 * (1 - s.free / s.memory), "mean", "machine");
  }
  if (!owner || args.machine === "mini") return;
  const allowance = (at, account, window, used) => point("allowance", { account: account + "/" + window }, at, used * 100, "mean", "account");
  if (!c.era) for (const row of db.each("SELECT account, window, trail FROM allowance WHERE at >= ?", from)) {
    for (const [at, used] of JSON.parse(row.trail ?? "[]")) allowance(at, row.account, row.window, used);
  }
  for (const { allowances } of db.each(`SELECT allowances FROM sample WHERE machine='here' AND era IS ? AND allowances IS NOT NULL
    AND at BETWEEN ? AND ?`, c.era, from - MINUTE, to + MINUTE)) {
    for (const [at, data] of JSON.parse(allowances)) for (const [account, windows] of Object.entries(data)) {
      for (const [window, used] of Object.entries(windows)) allowance(at, account, window, used);
    }
  }
}

export function stats(hub, args = {}, { owner }) {
  const { tab = "all", by = "all" } = args;
  if (!SPLITS.includes(by)) fail("usage", "Unknown split");
  if (by === "account" && !owner) fail("right", "Only the owner sees accounts");
  const range = rangeOf(hub, args);
  // A partial chapter can contain sessions and answers older than its first event.
  if (!args.from && !args.span) {
    const era = args.period || null;
    const row = hub.store.get(`SELECT min(t) AS first FROM (
      SELECT min(since) AS t FROM session WHERE era IS ? UNION ALL SELECT min(created) FROM task WHERE era IS ?
      UNION ALL SELECT min(at) FROM message WHERE era IS ? UNION ALL SELECT min(at) FROM run WHERE era IS ?
      UNION ALL SELECT min(at) FROM sample WHERE era IS ?
      UNION ALL SELECT min(hour + coalesce(json_extract(samples, '$[0][0]'),0)) FROM usage
        WHERE era IS ? AND hour = (SELECT min(hour) FROM usage WHERE era IS ?))`, era, era, era, era, era, era, era);
    if (row.first != null) range.from = Math.min(range.from, row.first);
  }
  const to = Number(args.to ?? range.to ?? hub.now()), from = args.span ? Math.max(range.from, to - Number(args.span)) : Number(args.from ?? range.from);
  if (!Number.isFinite(to) || !Number.isFinite(from) || from >= to) fail("usage", "Invalid time range");
  const c = book(hub, args, owner, from, to, by), sessions = new Map();
  for (const s of c.db.all("SELECT name, task, zone, machine, model, role, account, since, ended, context FROM session WHERE era IS ? AND since < ?", c.era, to)) {
    s.account = accountOf(s.account);
    sessions.set(s.name, s);
  }
  const need = (...names) => tab === "all" || names.includes(tab);
  const spend = need("models", "tokens") ? bills(c, sessions, need("tokens")) : null;
  if (need("flow", "models", "tokens")) flow(c, sessions, spend);
  if (need("flow", "models", "machines")) people(c, sessions);
  if (need("talk")) talk(c, sessions);
  if (need("models", "machines")) operations(c, sessions);
  return c.result();
}
