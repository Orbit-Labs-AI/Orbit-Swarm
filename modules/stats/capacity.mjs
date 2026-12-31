import { forecast } from "../allowance.mjs";
import { BUILTIN_BOOKS } from "./book.mjs";
import { readBookSlots, shapeFigure } from "./read-slice.mjs";
import { seriesFor, slotOf } from "./series.mjs";
import { HOUR, MINUTE, utcHour } from "./time.mjs";

export function figureAllowance(hub, { scope, slots }) {
  const now = hub.now(), rows = [], accounts = new Map();
  let empty = null;
  for (const r of hub.store.each("SELECT account,window,used,resets,at,trail FROM allowance ORDER BY account,window")) {
    const account = scope.accountLabel(r.account);
    if (!account) continue;
    const trail = JSON.parse(r.trail ?? "[]");
    const due = forecast({ ...r, trail }, r.at);
    const when = due == null ? null : Math.round(due);
    if (when != null && (empty == null || when < empty)) empty = when;
    rows.push({ account, window: r.window, used: r.used, resets: r.resets, empty: when,
      ...(now-r.at > 30*MINUTE && { reportedAt: r.at }) });
    const cell = accounts.get(account) ?? { key: account, title: account, value: 0, points: Array(slots.length-1).fill(null) };
    cell.value = Math.max(cell.value,r.used);
    const points = Array(slots.length-1).fill(null);
    for (const [at, used] of [...trail, [r.at,r.used]]) {
      const i = slotOf(slots,at);
      if (i >= 0) points[i] = used;
    }
    for (const [i, used] of points.entries()) if (used != null) cell.points[i] = Math.max(cell.points[i] ?? 0,used);
    accounts.set(account,cell);
  }
  return shapeFigure({
    name: "allowance", group: "cost", title: "Allowance", zh: "额度", unit: "ms", adds: false,
    value: empty == null ? null : Math.max(0,empty-now), n: rows.length, all: rows.length, grid: [...accounts.values()], rows
  });
}

export function figureAgents(hub, ctx) {
  const { slots, scope, zone, filters } = ctx;
  const numSlots = slots.length - 1, groups = seriesFor(ctx), times = [];
  const read = readBookSlots(hub.store, BUILTIN_BOOKS.time, slots, { figName: "agents", scope, zone, filters, ownFilter: ctx.ownFilter, ownFilterKey: ctx.ownFilterKey });
  const states = ["working", "waiting", "blocked", "idle"];
  const totals = { working: 0, waiting: 0, blocked: 0, idle: 0 };
  const pts = Object.fromEntries(states.map(s => [s, Array(numSlots).fill(null)]));
  let totalAway = 0, totalMeasured = 0;

  for (let i = 0; i < numSlots; i++) {
    const slotLen = slots[i + 1] - slots[i];
    let slotAway = 0;
    const slotMs = { working: 0, waiting: 0, blocked: 0, idle: 0 };
    for (const e of read.perSlot[i].entries) {
      if (e.name === "time.away") slotAway += Number(e.sum ?? 0);
      else if (e.name.startsWith("time.")) {
        const st = e.name.slice(5);
        if (st in slotMs) {
          slotMs[st] += Number(e.sum);
          groups.add(e.dims, i, Number(e.sum));
        }
      }
    }
    totalAway += slotAway;
    const measured = Math.max(0, slotLen - slotAway);
    times.push(measured);
    totalMeasured += measured;
    for (const st of states) {
      totals[st] += slotMs[st];
      pts[st][i] = measured > 0 ? slotMs[st] / measured : null;
    }
  }
  const allStateMs = totals.working + totals.waiting + totals.blocked + totals.idle;
  let working = totalMeasured > 0 ? totals.working / totalMeasured : null;
  let headN = 0, headAll = 0;
  if (ctx.current && !filters.period) {
    working = 0;
    const where = ["ended IS NULL", "era IS NULL"], values = [];
    for (const key of ["role", "machine", "model", "person"]) if (filters[key]) {
      where.push(key + "=?");
      values.push(filters[key]);
    }
    for (const row of hub.store.each(`SELECT zone,state,count(*) n FROM session WHERE ${where.join(" AND ")} GROUP BY zone,state`, ...values)) {
      if (!scope.rowVisible("agents", row.zone, zone)) continue;
      headAll += row.n;
      if (row.state === "working") { working += row.n; headN += row.n; }
    }
  } else {
    const where = ["(ended IS NULL OR ended>?)", "since<?", "era IS ?"], values = [slots[0], slots.at(-1), filters.period ?? null];
    for (const key of ["role", "machine", "model", "person"]) if (filters[key]) {
      where.push(key + "=?");
      values.push(filters[key]);
    }
    for (const row of hub.store.each(`SELECT zone,count(*) n FROM session WHERE ${where.join(" AND ")} GROUP BY zone`, ...values)) {
      if (!scope.rowVisible("agents", row.zone, zone)) continue;
      headAll += row.n;
      headN += row.n;
    }
  }
  const gaps = { until: slots.at(-1) };
  if (totalAway > 0) gaps.away = totalAway;

  return groups.finish(shapeFigure({
    name: "agents", group: "agents", title: "Agents", zh: "工作中的 Agent", unit: "agents", adds: true,
    value: working,
    n: headN, all: headAll,
    beside: allStateMs > 0 ? { name: "working", title: "share working", zh: "工作占比", unit: "share", value: totals.working / allStateMs } : null,
    lines: states.map(st => ({
      key: st, value: totalMeasured > 0 ? totals[st] / totalMeasured : null,
      low: null, high: null, n: numSlots, points: pts[st]
    })),
    gaps
  }), times);
}

export function buildLoadPointsFrames(hub, req = {}) {
  const names = Array.isArray(req.names) ? req.names : ["load.cpu"];
  const sinceH = Number.isFinite(req.since) ? Math.floor(req.since) : 0;
  const untilH = Number.isFinite(req.until) ? Math.floor(req.until) : sinceH;
  const frames = [], skipped = [];
  const wantCpu = names.includes("load.cpu"), wantMem = names.includes("load.memory");
  for (const n of names) if (n !== "load.cpu" && n !== "load.memory") skipped.push(n);
  const buckets = new Map();
  const bump = (name, hour, machine, val) => {
    if (val == null || !Number.isFinite(val)) return;
    const k = name + "|" + hour + "|" + machine;
    const rec = buckets.get(k) ?? { name, hour, by: { machine }, n: 0, sum: 0, bins: null };
    rec.n++;
    rec.sum += val;
    buckets.set(k, rec);
  };
  if ((wantCpu || wantMem) && untilH > sinceH) {
    for (const row of hub.store.each(
      "SELECT machine, at, cpu/100.0 cpu, (1.0-free/memory) memory FROM sample WHERE at>=? AND at<?",
      sinceH * HOUR, untilH * HOUR
    )) {
      const h = utcHour(row.at);
      if (wantCpu) bump("load.cpu", h, row.machine, row.cpu);
      if (wantMem) bump("load.memory", h, row.machine, row.memory);
    }
  }
  frames.push(...buckets.values());
  return { frames, end: true, until: untilH * HOUR, skipped };
}

export function figureLoad(hub, { slots, scope, filters }) {
  const until = slots.at(-1), machines = new Map(), gaps = { until };
  if (hub.live?.statsClockSkew > 0) gaps.skew = hub.live.statsClockSkew;
  if (hub.live?.statsOfflineUntil != null) gaps.completeUntil = hub.live.statsOfflineUntil;
  const series = () => ({ sum: 0, n: 0, bins: Array.from({ length: slots.length-1 }, () => [0,0]) });
  const avg = (sum, n) => n ? sum/n : null;
  const total = { cpu: series(), memory: series() };
  function add(machine, kind, at, value, n = 1) {
    if (!n || value == null || !scope.canSeeMachine(machine) || filters.machine && machine !== filters.machine) return;
    const i = slotOf(slots,at);
    if (i < 0) return;
    if (!machines.has(machine)) machines.set(machine,{ cpu: series(), memory: series() });
    for (const data of [machines.get(machine)[kind], total[kind]]) {
      data.sum += value;
      data.n += n;
      data.bins[i][0] += value;
      data.bins[i][1] += n;
    }
  }
  for (const row of hub.store.each(`SELECT machine, at, cpu/100.0 cpu, (1.0-free/memory) memory
    FROM sample WHERE at>=? AND at<? AND era IS ?`, slots[0], until, filters.period)) {
    add(row.machine,"cpu",row.at,row.cpu);
    add(row.machine,"memory",row.at,row.memory);
  }

  const points = data => data.bins.map(([sum,n]) => avg(sum,n));
  const grid = [...machines].sort(([a],[b]) => a.localeCompare(b)).map(([key,{ cpu,memory }]) => ({
    key, title: key, value: avg(cpu.sum,cpu.n), n: cpu.n, points: points(cpu),
    memory: avg(memory.sum,memory.n), memoryPoints: points(memory)
  }));
  const lines = grid.map(({ key,value,n,points }) => ({ key, value, n, points, low: null, high: null }));
  return shapeFigure({
    name: "load", group: "agents", title: "Machine load", zh: "机器负载", unit: "share", adds: false,
    value: avg(total.cpu.sum,total.cpu.n), n: total.cpu.n, all: total.cpu.n, grid, lines, gaps,
    beside: { name: "memory", title: "Memory in use", zh: "内存占用", unit: "share", value: avg(total.memory.sum,total.memory.n) }
  });
}

export async function readLoadWithPeers(hub, { slots, scope, filters }, {
  timeoutMs = 2000, peerIds, requestPeer
} = {}) {
  const until = slots.at(-1), machines = new Map();
  const gaps = { until };
  if (hub.live?.statsClockSkew > 0) gaps.skew = hub.live.statsClockSkew;
  const series = () => ({ sum: 0, n: 0, bins: Array.from({ length: slots.length - 1 }, () => [0, 0]) });
  const avg = (sum, n) => n ? sum / n : null;
  const total = { cpu: series(), memory: series() };
  function add(machine, kind, at, value, n = 1) {
    if (!n || value == null || !scope.canSeeMachine(machine) || filters?.machine && machine !== filters.machine) return;
    const i = slotOf(slots, at);
    if (i < 0) return;
    if (!machines.has(machine)) machines.set(machine, { cpu: series(), memory: series() });
    for (const data of [machines.get(machine)[kind], total[kind]]) {
      data.sum += value;
      data.n += n;
      data.bins[i][0] += value;
      data.bins[i][1] += n;
    }
  }
  for (const row of hub.store.each(`SELECT machine, at, cpu/100.0 cpu, (1.0-free/memory) memory
    FROM sample WHERE at>=? AND at<? AND era IS ?`, slots[0], until, filters?.period ?? null)) {
    add(row.machine, "cpu", row.at, row.cpu);
    add(row.machine, "memory", row.at, row.memory);
  }
  const ids = peerIds ?? hub.peer?.ids?.() ?? [];
  const ask = requestPeer ?? (id => hub.peer.request(id, "points", {
    op: "points", v: 1, names: ["load.cpu", "load.memory"],
    since: utcHour(slots[0]), until: Math.ceil(until / HOUR)
  }, timeoutMs));
  const missing = [];
  let completeUntil = until;
  const settled = await Promise.all(ids.map(async id => {
    let timer;
    try {
      const res = await Promise.race([
        Promise.resolve().then(() => ask(id)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error("timeout")), timeoutMs); timer.unref?.(); })
      ]);
      if (Array.isArray(res)) {
        const tail = res.at(-1);
        if (!tail?.end) return { id, ok: false };
        return { id, ok: true, frames: res.slice(0, -1), until: tail.until ?? until };
      }
      if (!res?.end) return { id, ok: false };
      return { id, ok: true, frames: res.frames ?? [], until: res.until ?? until };
    } catch {
      return { id, ok: false };
    } finally {
      clearTimeout(timer);
    }
  }));
  for (const item of settled) {
    if (!item.ok) {
      missing.push(item.id);
      continue;
    }
    if (item.until != null && item.until < completeUntil) completeUntil = item.until;
    for (const f of item.frames) {
      const machine = f?.by?.machine ?? item.id;
      const kind = f?.name === "load.memory" ? "memory" : f?.name === "load.cpu" ? "cpu" : null;
      if (!kind || !f.n) continue;
      add(machine, kind, f.hour * HOUR, f.sum, f.n);
    }
  }
  if (missing.length) {
    gaps.missing = missing;
    const latestLocal = hub.store.value("SELECT max(at) FROM sample WHERE at<?", until);
    gaps.completeUntil = latestLocal ?? slots[0];
  } else if (completeUntil < until) {
    gaps.completeUntil = completeUntil;
  }
  const points = data => data.bins.map(([sum, n]) => avg(sum, n));
  const grid = [...machines].sort(([a], [b]) => a.localeCompare(b)).map(([key, { cpu, memory }]) => ({
    key, title: key, value: avg(cpu.sum, cpu.n), n: cpu.n, points: points(cpu),
    memory: avg(memory.sum, memory.n), memoryPoints: points(memory)
  }));
  const lines = grid.map(({ key, value, n, points }) => ({ key, value, n, points, low: null, high: null }));
  return shapeFigure({
    name: "load", group: "agents", title: "Machine load", zh: "机器负载", unit: "share", adds: false,
    value: avg(total.cpu.sum, total.cpu.n), n: total.cpu.n, all: total.cpu.n, grid, lines, gaps,
    beside: { name: "memory", title: "Memory in use", zh: "内存占用", unit: "share", value: avg(total.memory.sum, total.memory.n) }
  });
}
