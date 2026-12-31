/** Unified figures read (§3.1–3.3), S59 marks/before-after, own figure types, and cross-module helpers (§3.7). */
import { tagsOf } from "../task/types.mjs";
import { usage } from "../usage.mjs";
import { stats } from "../stats.mjs";
import { remember } from "../view.mjs";
import { compile } from "../../core/rule.mjs";
import { board as registerBoard, get as getType } from "../type/registry.mjs";
import { mergeBins, quantileOfBins } from "./bins.mjs";
import { allBooks } from "./book.mjs";
import { compareAtCommonMix, bootstrapInterval, sortedQuantile, wilson } from "./quality.mjs";
import { computeFiguresEtag, resolveScope } from "./rights.mjs";
import { MAX_FIGURES, nearest, parseTimeInput, readBookSlots, shapeFigure, canCompareMark, visibleMarks } from "./read-slice.mjs";
import { buildSlots, DAY, HOUR, localDayBounds, localWeekBounds, validateTz, WEEK } from "./time.mjs";
import { figureProgress, figureAccepted, figureModules } from "./progress.mjs";
export { statsProgress } from "./progress.mjs";
export { statsSkill, statsSpent } from "./advice.mjs";
import { figureFlow, figureOpen, figureFirst, figureRounds, figureModels, loadCourses } from "./fig-work.mjs";
import { figureChecks, figureTesters } from "./proof.mjs";
import { figureCost, figureCostTask, figureTokens, figureHit, figureContext } from "./fig-cost.mjs";
import { figureMessages, figureDelivery, figureAnswers, figureGuard, figureMissed } from "./communication.mjs";
import { figureFaults, figureMended, figureLog } from "./faults.mjs";
import { figureAllowance, figureAgents, figureLoad } from "./capacity.mjs";
import { fleetFigures } from "./fleet-read.mjs";

export const TOP_EIGHT = ["progress", "accepted", "flow", "first", "cost.task", "allowance", "agents", "faults"];

export const FIGURE_GROUPS = {
  progress: ["progress", "accepted", "modules"],
  flow: ["flow", "open"],
  proof: ["first", "rounds", "checks", "testers"],
  cost: ["cost.task", "cost", "tokens", "hit", "context", "allowance"],
  messages: ["messages", "delivery", "answers"],
  talk: ["messages", "delivery", "answers"],
  guard: ["guard", "missed"],
  agents: ["agents", "models", "load"],
  faults: ["faults", "mended", "log"],
  fleet: ["fleet.installs", "fleet.use", "fleet.faults", "fleet.quality"]
};

const BUILTIN_BUILDERS = {
  progress: figureProgress,
  accepted: figureAccepted,
  modules: figureModules,
  flow: figureFlow,
  open: figureOpen,
  first: figureFirst,
  rounds: figureRounds,
  checks: figureChecks,
  testers: figureTesters,
  "cost.task": figureCostTask,
  cost: figureCost,
  tokens: figureTokens,
  hit: figureHit,
  context: figureContext,
  allowance: figureAllowance,
  messages: figureMessages,
  delivery: figureDelivery,
  answers: figureAnswers,
  guard: figureGuard,
  missed: figureMissed,
  agents: figureAgents,
  models: figureModels,
  load: figureLoad,
  faults: figureFaults,
  mended: figureMended,
  log: figureLog,
  ...fleetFigures
};

const SUPPORTED_SPLITS = {
  progress: ["zone", "size", "person", "tag"],
  accepted: ["zone", "size", "person", "tag", "model", "role", "machine"],
  modules: ["zone"],
  flow: ["zone", "module", "type", "tag", "size", "model", "harness", "role", "person", "machine"],
  open: ["zone", "type", "tag"],
  first: ["zone", "module", "type", "tag", "size", "class", "model", "harness", "role", "person", "machine"],
  rounds: ["zone", "type", "size", "class", "model", "person"],
  checks: ["zone", "check"],
  testers: ["zone", "model", "type"],
  "cost.task": ["zone", "module", "type", "tag", "model"],
  cost: ["zone", "module", "type", "tag", "model", "harness", "role", "person", "account", "machine"],
  tokens: ["zone", "model", "harness", "role", "person", "account", "machine"],
  hit: ["zone","model","role","machine","harness","account"],
  context: ["zone", "model", "harness"],
  allowance: ["account"],
  messages: ["zone", "type", "person", "machine", "role", "model"],
  delivery: ["zone", "type", "machine"],
  answers: ["zone", "type", "machine"],
  guard: ["zone", "rule", "class", "origin"],
  missed: ["zone"],
  agents: ["zone", "model", "role", "harness", "person", "machine"],
  models: ["zone", "type", "class"],
  load: ["machine"],
  faults: ["zone", "class", "cause", "code", "thing", "machine", "model", "role", "person", "harness"],
  mended: ["zone", "class", "cause", "how", "machine"],
  log: ["zone", "kind", "class", "machine", "level", "by"],
  "fleet.installs": ["version", "system"],
  "fleet.use": ["version", "system"],
  "fleet.faults": ["version", "system"],
  "fleet.quality": ["version", "system"]
};



const BUILTIN_FIGURE_CATALOG = [
  ["progress", "Progress", "进度", "Weighted share of finished tasks.", "Tracks completion across all tasks."],
  ["accepted", "Accepted", "通过的任务", "Net verified tasks accepted in the window.", "Counts accepted minus reopened tasks."],
  ["modules", "Modules", "模块", "Per-module completion, holds, overdue and cost.", "Breaks work down by module."],
  ["flow", "Lead time", "从提出到合入", "Median duration and stage shares of finished tasks.", "Measures end-to-end task lead time."],
  ["open", "Open work", "在办的工作", "Current stage and dwell time of open tasks.", "Inspects currently unfinished tasks."],
  ["first", "First pass", "一次通过率", "Share of judged tasks passing without rework.", "Measures first-attempt verification rate."],
  ["rounds", "Rounds", "轮次", "Distribution of verification rounds per judged task.", "Counts rework rounds across tasks."],
  ["checks", "Checks", "检查", "Execution count, pass rate, flakiness and duration of checks.", "Tracks automated check reliability."],
  ["testers", "Testers", "测试者", "Verification outcomes grouped by tester.", "Compares verification outcomes across testers."],
  ["cost", "Cost", "花费", "Total model spending in the window.", "Tracks total spend across turns."],
  ["cost-task", "Cost per task", "单任务花费", "Average spend per accepted task.", "Measures cost divided by accepted tasks."],
  ["tokens", "Tokens", "Token", "Input, cache read, cache write and output tokens.", "Tracks token consumption by kind."],
  ["hit", "Cache hit", "缓存命中率", "Share of prompt tokens served from cache.", "Measures cache read share."],
  ["context", "Context fill", "上下文占用", "Context window utilization distribution.", "Tracks prompt context fullness."],
  ["allowance", "Allowance", "额度", "Remaining allowance and hours until depletion.", "Forecasts account quota headroom."],
  ["messages", "Messages", "消息", "Messages sent and letters delivered by type.", "Counts communication volume."],
  ["delivery", "Delivery", "送达", "Median and p95 message handoff and read latency.", "Measures message delivery speed."],
  ["answers", "Answers", "答复", "Closed questions answered on time and response time.", "Tracks question closure quality."],
  ["guard", "Guard", "内容审查", "Held texts per 1,000 screened and false alarm share.", "Measures guard hold and false-alarm rates."],
  ["missed", "Missed", "漏过率", "Sampled post-hoc audit of unheld texts.", "Measures guard miss rate."],
  ["agents", "Agents", "Agent", "Time agents spend working, waiting, blocked or idle.", "Tracks agent time allocation."],
  ["models", "Models", "模型", "Per-model verification pass rate, common mix and cost.", "Compares model effectiveness."],
  ["load", "Machine load", "机器负载", "Host utilization across machines.", "Tracks machine load."],
  ["faults", "Faults", "故障", "Fault frequency and open incidents by class and cause.", "Measures system trouble incidence."],
  ["mended", "Mended", "修复", "Repaired troubles and time to resolution.", "Tracks trouble recovery."],
  ["log", "Log", "日志", "Event counts by severity level and kind.", "Counts logged hub events."]
];

const FIGURE_SPLIT_CHOICES = [...new Set(Object.values(SUPPORTED_SPLITS).flat())];
const TYPE_ID = /^[a-z][a-z0-9-]{0,31}$/;
const mapBaseName = id => id === "cost-task" ? "cost.task" : id;

export function registerFigureBoard(hub) {
  if (registerBoard(hub, "figure")) return;
  const builtins = BUILTIN_FIGURE_CATALOG.map(([id, title, zh, about, differs]) => ({
    board: "figure", id, format: 1, title, zh, about, differs
  }));
  const seen = new Set(builtins.map(b => b.id));
  for (const [name, def] of hub?.figures ?? []) {
    if (!TYPE_ID.test(name) || seen.has(name) || typeof def === "function") continue;
    seen.add(name);
    builtins.push({
      board: "figure", id: name, format: 1,
      title: def.title ?? name, zh: def.zh ?? def.title ?? name,
      about: def.about ?? ("Module figure " + name + "."),
      differs: def.differs ?? ("Declared by module " + (def.module ?? "custom") + ".")
    });
  }
  registerBoard(hub, "figure", {
    title: "Figures", zh: "统计指标", builtins,
    uses(window, id) {
      if (!window.tables?.alert) return { items: 0, open: 0, last: null };
      const fig = mapBaseName(id);
      const re = new RegExp("\\b" + fig.replace(/\./g, "\\.") + "\\b");
      let items = 0, last = null;
      for (const row of window.store.each("SELECT rule, at FROM alert WHERE gone IS NULL")) {
        if (!re.test(row.rule)) continue;
        items++;
        if (last == null || row.at > last) last = row.at;
      }
      return { items, open: items, last };
    },
    keys: {
      only: { type: "rule", order: "and", gives: "flag", about: "Narrows which rows count in this figure" },
      by: { type: "one", order: "free", choices: FIGURE_SPLIT_CHOICES, about: "Default split dimension for this figure" },
      goal: { type: "rule", order: "and", gives: "flag", about: "Target condition on the figure value" }
    },
    facts: {
      zone: "text", type: "text", tags: { list: "text" }, size: "text", class: "text",
      model: "text", harness: "text", role: "text", person: "text", machine: "text",
      account: "text", kind: "text", word: "text", module: "text", code: "text",
      thing: "text", how: "text", value: "number"
    }
  });
}

function zoneScopeChain(zone) {
  const list = [];
  if (zone) {
    for (let cur = zone; cur; ) {
      list.push(cur);
      const dot = cur.lastIndexOf(".");
      cur = dot > 0 ? cur.slice(0, dot) : "";
    }
  }
  list.push("");
  return list;
}

export function loadOwnFigures(hub, scope = null, requestedZone = null) {
  const own = new Map();
  if (!hub?.tables?.type || !hub?.store) return own;
  const rows = hub.store.all("SELECT scope, id, version, base, body, [by] FROM type WHERE board='figure' AND state='valid'");
  const parsed = [];
  for (const row of rows) {
    if (row.by === "program" || !row.base) continue;
    if (scope && row.scope && !scope.canSeeZone(row.scope)) continue;
    let body;
    try { body = JSON.parse(row.body); } catch { continue; }
    let resolved = null;
    if (hub.modules?.type && registerBoard(hub, "figure")) {
      try {
        const ref = (row.scope ? row.scope + ":" : ":") + row.id;
        resolved = getType(hub, "figure", ref, undefined, { zone: row.scope || undefined, read: true });
      } catch { resolved = null; }
    }
    const rootBase = mapBaseName(resolved?.program?.id ?? String(body.base ?? row.base).replace(/^:/, ""));
    const onlySource = resolved?.rules?.only?.rule ?? body.rules?.only ?? null;
    const onlyRule = resolved?.rule?.("only")?.run ?? (onlySource ? compile(onlySource).run : null);
    const goalSource = resolved?.rules?.goal?.rule ?? body.rules?.goal ?? null;
    const goalRule = resolved?.rule?.("goal")?.run ?? (goalSource ? compile(goalSource).run : null);
    const by = resolved?.rules?.by?.value ?? body.rules?.by ?? null;
    const entry = {
      id: row.id, scope: row.scope ?? "", base: body.base, rootBase,
      title: resolved?.title ?? body.title, zh: resolved?.zh ?? body.zh,
      onlySource, onlyRule, by, goalSource, goalRule,
      rules: { ...(body.rules ?? {}), ...(onlySource && { only: onlySource }), ...(by && { by }), ...(goalSource && { goal: goalSource }) }
    };
    parsed.push(entry);
    if (row.scope) own.set(row.scope + ":" + row.id, entry);
  }
  const chain = zoneScopeChain(requestedZone);
  const rank = s => { const i = chain.indexOf(s); return i >= 0 ? i : chain.length + 1; };
  parsed.sort((a, b) => rank(a.scope) - rank(b.scope) || a.scope.localeCompare(b.scope));
  for (const entry of parsed) {
    if (!own.has(entry.id)) own.set(entry.id, entry);
  }
  return own;
}

function findBookForField(books, moduleName, field, kind) {
  const list = Object.values(books);
  const has = b => kind === "bins"
    ? Boolean(b.bins?.[field] || b.binFields?.includes(field))
    : Boolean(b.counts?.[field] || b.sums?.[field] || b.scalarFields?.includes(field));
  return list.find(b => b.module === moduleName && has(b))
    ?? list.find(b => has(b))
    ?? list.find(b => b.module === moduleName && b.name === field)
    ?? list.find(b => b.name === field)
    ?? null;
}

function makeBookAccessors(hub, figName, moduleName, ctx) {
  const books = allBooks(hub);
  const numSlots = Math.max(0, ctx.slots.length - 1);
  const sums = field => {
    const book = findBookForField(books, moduleName, field, "sums");
    if (!book) return { n: 0, sum: null, points: Array(numSlots).fill(0), sumPoints: Array(numSlots).fill(0), byKey: new Map(), gaps: [] };
    const read = readBookSlots(hub.store, book, ctx.slots, {
      figName, scope: ctx.scope, zone: ctx.zone, by: ctx.by, filters: ctx.filters,
      ownFilter: ctx.ownFilter, ownFilterKey: ctx.ownFilterKey
    });
    let totalN = 0n, totalSum = 0n, hasSum = false;
    const points = Array(numSlots).fill(0), sumPoints = Array(numSlots).fill(0), byKey = new Map();
    const record = (e, slotIdx) => {
      if (e.name !== field) return;
      totalN += e.n;
      if (e.sum != null) { totalSum += e.sum; hasSum = true; }
      if (slotIdx >= 0) {
        points[slotIdx] += Number(e.n);
        if (e.sum != null) sumPoints[slotIdx] += Number(e.sum);
      }
      if (ctx.by) {
        const k = e.dims?.[ctx.by] ?? "";
        if (k) {
          const rec = byKey.get(k) ?? { n: 0, sum: 0, points: Array(numSlots).fill(0) };
          rec.n += Number(e.n);
          if (e.sum != null) rec.sum += Number(e.sum);
          if (slotIdx >= 0) rec.points[slotIdx] += Number(e.n);
          byKey.set(k, rec);
        }
      }
    };
    for (let i = 0; i < numSlots; i++) for (const e of read.perSlot[i].entries) record(e, i);
    for (const e of read.unslotted ?? []) record(e, -1);
    return { n: Number(totalN), sum: hasSum ? Number(totalSum) : null, points, sumPoints, byKey, gaps: read.detailGaps };
  };
  const bins = field => {
    const book = findBookForField(books, moduleName, field, "bins");
    if (!book) return { n: 0, sum: null, bins: null, p50: null, p90: null, p95: null, p99: null, gaps: [] };
    const read = readBookSlots(hub.store, book, ctx.slots, {
      figName, scope: ctx.scope, zone: ctx.zone, by: ctx.by, filters: ctx.filters,
      ownFilter: ctx.ownFilter, ownFilterKey: ctx.ownFilterKey, needsBins: true
    });
    const bufs = [];
    let totalN = 0n, totalSum = 0n, hasSum = false;
    for (const s of [...read.perSlot, { entries: read.unslotted ?? [] }]) {
      for (const e of s.entries) {
        if (e.name !== field) continue;
        totalN += e.n;
        if (e.sum != null) { totalSum += e.sum; hasSum = true; }
        if (e.bins) bufs.push(e.bins);
      }
    }
    const merged = mergeBins(bufs);
    return {
      n: Number(totalN), sum: hasSum ? Number(totalSum) : null, bins: merged,
      p50: quantileOfBins(merged, 0.5), p90: quantileOfBins(merged, 0.9),
      p95: quantileOfBins(merged, 0.95), p99: quantileOfBins(merged, 0.99), gaps: read.detailGaps
    };
  };
  return { sums, bins };
}

export function allRegisteredBuilders(hub) {
  const map = { ...BUILTIN_BUILDERS };
  const add = (name, def, moduleName) => {
    if (Object.hasOwn(BUILTIN_BUILDERS, name) || Object.hasOwn(map, name)) return;
    if (typeof def === "function") map[name] = def;
    else if (typeof def?.run === "function") {
      const builder = (h, ctx) => {
        const { sums, bins } = makeBookAccessors(h, name, moduleName, ctx);
        const asked = { ...ctx, since: ctx.slots[0], until: ctx.slots.at(-1), sums, bins };
        const res = def.run(h, asked) ?? {};
        if (res?.figure) return res;
        const merged = { name, ...def, ...res };
        if (merged.low == null && merged.high == null) {
          if (merged.unit === "share" && Number.isFinite(merged.n) && merged.n >= 5) {
            const good = merged.good != null ? merged.good : (merged.value != null ? Math.round(merged.value * merged.n) : null);
            if (good != null) {
              const ci = wilson(good, merged.n);
              if (ci.low != null && ci.high != null) { merged.low = ci.low; merged.high = ci.high; }
            }
          } else if (Array.isArray(merged.values) && merged.values.length >= 8 && ["ms", "ratio", "dollar", "count", "share"].includes(merged.unit)) {
            const nums = merged.values.filter(v => typeof v === "number" && Number.isFinite(v));
            if (nums.length >= 8) {
              const ci = bootstrapInterval(nums, arr => arr.reduce((a, b) => a + b, 0) / arr.length);
              if (ci.low != null && ci.high != null) { merged.low = ci.low; merged.high = ci.high; }
            }
          }
        }
        if ((!Array.isArray(merged.lines) || !merged.lines.length) && ctx.slots.length > 2 && def.slotLines !== false) {
          const points = [];
          let anyPoint = false;
          for (let i = 0; i < ctx.slots.length - 1; i++) {
            const s0 = ctx.slots[i], s1 = ctx.slots[i + 1];
            const slotCtx = { ...ctx, slots: [s0, s1] };
            const acc = makeBookAccessors(h, name, moduleName, slotCtx);
            const sr = def.run(h, { ...slotCtx, since: s0, until: s1, sums: acc.sums, bins: acc.bins }) ?? {};
            const val = sr?.figure ? sr.figure.value : sr.value;
            const pt = val != null && Number.isFinite(Number(val)) ? Number(val) : null;
            if (pt != null) anyPoint = true;
            points.push(pt);
          }
          if (anyPoint) merged.lines = [{ key: "all", value: merged.value ?? null, low: merged.low ?? null, high: merged.high ?? null, n: merged.n ?? 0, points }];
        }
        return shapeFigure(merged);
      };
      builder.def = def;
      map[name] = builder;
    }
  };
  if (hub?.figures instanceof Map) {
    for (const [name, def] of hub.figures) add(name, def, def?.module);
  }
  for (const mod of Object.values(hub?.modules ?? {})) {
    for (const [name, def] of Object.entries(mod?.figures ?? {})) add(name, def, mod.name);
  }
  return map;
}

function expandRequestedNames(rawNames, builders, ownFigures, scope, zone) {
  const known = new Set([...Object.keys(builders), ...ownFigures.keys()]);
  const tokens = !rawNames || (Array.isArray(rawNames) && !rawNames.length)
    ? null
    : (Array.isArray(rawNames) ? rawNames : String(rawNames).split(/[,\s]+/)).map(s => s.trim()).filter(Boolean);

  if (!tokens) return TOP_EIGHT.filter(n => known.has(n) && scope.mayReadFigure(n, zone).ok);

  const chosen = new Set();

  for (const tok of tokens) {
    if (known.has(tok)) {
      const base = ownFigures.get(tok)?.rootBase ?? tok;
      const perm = scope.mayReadFigure(base, zone);
      if (!perm.ok) throw Object.assign(new Error(perm.message), { code: perm.code ?? "right" });
      chosen.add(tok);
      continue;
    }
    if (tok.endsWith(".*")) {
      const grp = tok.slice(0, -2);
      const extra = Object.entries(builders).filter(([, b]) => b?.def?.group === grp).map(([n]) => n);
      const members = FIGURE_GROUPS[grp] ? [...new Set([...FIGURE_GROUPS[grp], ...extra])] : (extra.length ? extra : null);
      if (!members) {
        const near = nearest(grp, Object.keys(FIGURE_GROUPS));
        throw Object.assign(new Error(`there is no figure group ${grp}${near.length ? "; near: " + near.join(", ") : ""}`), { code: "unknown" });
      }
      for (const m of members) if (known.has(m) && scope.mayReadFigure(m, zone).ok) chosen.add(m);
      continue;
    }
    const near = nearest(tok, [...known, ...Object.keys(FIGURE_GROUPS).map(g => g + ".*")]);
    throw Object.assign(new Error(`there is no figure ${tok}${near.length ? "; near: " + near.join(", ") : ""}`), { code: "unknown" });
  }

  if (chosen.size > MAX_FIGURES) {
    throw Object.assign(new Error(`at most ${MAX_FIGURES} distinct figures per call; asked for ${chosen.size}`), { code: "much" });
  }
  return [...chosen];
}

function visibleChoices(hub, scope, zone) {
  const choices = {};
  function count(dim, values) {
    const n = new Set(values.filter(Boolean)).size;
    if (n > 1) choices[dim] = n;
  }
  count("zone", [...scope.zoneMap.keys()].filter(id => scope.rowVisible("progress", id, zone)));
  if (hub.tables.usage_scope) {
    const rows = hub.store.all("SELECT model, zone, machine, account FROM usage_scope")
      .filter(r => scope.rowVisible("cost", r.zone, zone));
    count("model", rows.map(r => r.model));
    count("machine", rows.map(r => scope.canSeeMachine(r.machine) && r.machine));
    count("account", rows.map(r => scope.accountLabel(r.account)));
  }
  return choices;
}

function hasDataBefore(hub, since) {
  return [["usage", "hour"], ["task", "created"], ["message", "at"], ["event", "at"], ["run", "at"]]
    .some(([table, column]) => (table === "event" || hub.tables[table]) &&
      hub.store.value(`SELECT 1 FROM ${table} WHERE ${column} < ? LIMIT 1`, since));
}

function computeMarkChange(hub, figName, markEvent, spanMs, ctx) {
  const half = Math.max(1, Math.floor(spanMs / 2));
  const bSince = markEvent.at - half, bUntil = markEvent.at;
  const aSince = markEvent.at, aUntil = markEvent.at + half;
  const store = hub.store;

  const others = visibleMarks(store, [bSince, aUntil], ctx.scope, ctx.zone)
    .filter(m => m.id !== markEvent.seq)
    .map(m => ({ id: m.id, at: m.at, title: m.title }));

  if (figName === "first") {
    const beforeC = loadCourses(store, { since: bSince, until: bUntil, scope: ctx.scope, zone: ctx.zone, filters: ctx.filters, figName }).filter(c => c.how === "done" && c.judged > 0);
    const afterC = loadCourses(store, { since: aSince, until: aUntil, scope: ctx.scope, zone: ctx.zone, filters: ctx.filters, figName }).filter(c => c.how === "done" && c.judged > 0);
    const bMap = {}, aMap = {}, mix = {};
    for (const c of beforeC) {
      bMap[c.type] ??= { good: 0, n: 0 }; bMap[c.type].n++; if (c.rounds === 0) bMap[c.type].good++;
      mix[c.type] = (mix[c.type] ?? 0) + 1;
    }
    for (const c of afterC) {
      aMap[c.type] ??= { good: 0, n: 0 }; aMap[c.type].n++; if (c.rounds === 0) aMap[c.type].good++;
      mix[c.type] = (mix[c.type] ?? 0) + 1;
    }
    const cmp = compareAtCommonMix(bMap, aMap, mix);
    return { ...cmp, otherMarks: others };
  }

  if (figName === "flow") {
    const beforeD = loadCourses(store, { since: bSince, until: bUntil, scope: ctx.scope, zone: ctx.zone, filters: ctx.filters, figName }).filter(c => c.how === "done").map(c => c.ended - c.begun);
    const afterD = loadCourses(store, { since: aSince, until: aUntil, scope: ctx.scope, zone: ctx.zone, filters: ctx.filters, figName }).filter(c => c.how === "done").map(c => c.ended - c.begun);
    const median = data => sortedQuantile(data.sort((a, b) => a - b), 0.5);
    const before = median(beforeD), after = median(afterD);
    const { low, high } = bootstrapInterval(beforeD, (a, b) => median(b) - median(a), { other: afterD });
    return { before, after, value: before == null || after == null ? null : after - before,
      low, high, sure: low != null && (low > 0 || high < 0), otherMarks: others };
  }
  const sampled = figName === "tokens" || figName === "cost";
  const measure = start => {
    const n = sampled ? Math.max(1, Math.min(168, Math.floor(half / HOUR))) : 1;
    const slots = Array.from({ length: n + 1 }, (_, i) => start + Math.floor(i * half / n));
    return ctx.runOne(slots).figure;
  };
  const a = measure(bSince), b = measure(aSince);
  const before = a.value, after = b.value;
  const rawDiff = before == null || after == null ? null : Number(after) - Number(before);
  const value = rawDiff == null ? null : figName === "cost" ? Number(rawDiff.toFixed(9)) : rawDiff;
  let low = null, high = null;
  if (sampled && a.n >= 8 && b.n >= 8 && !a.gaps.detail && !b.gaps.detail && a.lines?.length && b.lines?.length) {
    const counts = f => f.lines[0].points.map((_, i) => f.lines.reduce((n, line) => n + Number(line.points[i] ?? 0), 0));
    const total = values => values.reduce((n, x) => n + x, 0);
    ({ low, high } = bootstrapInterval(counts(a), (x, y) => total(y) - total(x), { other: counts(b) }));
    if (figName === "cost" && low != null && high != null) {
      low = Number(low.toFixed(9));
      high = Number(high.toFixed(9));
    }
  }
  return { before, after, value, low, high, sure: low != null && (low > 0 || high < 0), otherMarks: others };
}

/** Main unified read for swarm stats show and GET /api/figures (§3.1, §3.2). */
const activity = remember(stats), spending = remember(usage);

export function readFigures(hub, args = {}, caller = { owner: true }) {
  const requested = Array.isArray(args.names) ? args.names.join(" ") : args.names;
  if (["usage", "window", "series"].includes(requested)) {
    const { names, since, until, ...range } = args;
    if (since != null) range.from = since;
    if (until != null) range.to = until;
    if (requested === "usage") return spending(hub, range, caller);
    const result = activity(hub, range, caller);
    return requested === "window" ? result : result.series;
  }
  const now = hub.now();
  const scope = resolveScope(hub, caller);
  const tz = validateTz(args.tz ?? hub.setting("tz"));
  const zone = args.zone || null;
  const by = args.by || null;

  if (by) {
    const mode = scope.splitMode(by, zone);
    if (!mode.ok) throw Object.assign(new Error(mode.message), { code: mode.code ?? "right" });
  }
  let tag = args.tag || null;
  if (tag && !hub.store.value("SELECT 1 FROM tagged WHERE tag=? LIMIT 1", tag)) {
    try { [tag] = tagsOf(hub, [tag], zone ?? undefined, { read: true }); }
    catch (error) {
      if (error.code !== "missing") throw error;
      throw Object.assign(new Error(error.message), { code: "unknown" });
    }
  }

  let markEvent = null;
  if (args.mark != null) {
    const seq = Number(args.mark);
    if (!Number.isSafeInteger(seq)) throw Object.assign(new Error("mark must be an integer event number"), { code: "usage" });
    const ev = hub.store.get("SELECT seq, at, kind, zone, text, data FROM event WHERE seq = ? AND NOT coalesce(held,0)", seq);
    if (!ev || !canCompareMark(ev, scope, zone)) {
      throw Object.assign(new Error(`there is no mark ${seq}`), { code: "unknown" });
    }
    markEvent = ev;
  }

  const chapter = args.period && hub.store.get("SELECT start,end FROM period WHERE name=?", args.period);
  if (args.period && !chapter) throw Object.assign(Error("there is no period " + args.period), { code: "unknown" });
  const until = parseTimeInput(args.until, now) ?? chapter?.end ?? now;
  const since = parseTimeInput(args.since, now) ?? chapter?.start ?? (until - 7 * DAY);
  const { step, slots } = buildSlots(since, until, args.step ?? "auto", tz);

  const builders = allRegisteredBuilders(hub);
  const ownFigures = loadOwnFigures(hub, scope, zone);
  const names = expandRequestedNames(args.names, builders, ownFigures, scope, zone);

  const filters = {
    module: args.module || null,
    tag,
    type: args.type || null,
    model: args.model || null,
    role: args.role || null,
    machine: args.machine || null,
    class: args.class || null, code: args.code, thing: args.thing, author: args.author, cut: args.cut,
    check: args.check || null,
    person: args.person || null,
    period: args.period || null
  };

  const prevSpan = until - since;
  const canCompareBefore = !args.skipBefore && hasDataBefore(hub, since);
  const beforeSlots = canCompareBefore ? [since - prevSpan, since] : null;
  const marks = visibleMarks(hub.store, slots, scope, zone);

  let splitHeader = null;
  const figures = [];

  for (const name of names) {
    const own = ownFigures.get(name);
    const baseName = own ? own.rootBase : name;
    const builder = builders[baseName];
    if (!builder) continue;

    if (own) {
      const perm = scope.mayReadFigure(baseName, zone);
      if (!perm.ok) throw Object.assign(new Error(perm.message), { code: perm.code ?? "right" });
    }

    const effZone = own?.scope
      ? (!zone ? own.scope : scope.isDescendant(zone, own.scope) ? zone : "__disjoint__")
      : zone;
    const effBy = by ?? own?.by ?? null;
    const supported = SUPPORTED_SPLITS[baseName] ?? builder?.def?.by ?? [];
    const splitSupported = !effBy || supported.includes(effBy);
    const ownFilter = own?.onlyRule ?? null;
    const ownFilterKey = own ? (own.scope + ":" + own.id + ":" + (own.onlySource ?? "")) : null;

    const runOne = (sList, overrideBy = undefined) => {
      const useBy = overrideBy !== undefined ? overrideBy : (splitSupported && sList === slots ? effBy : null);
      if (effZone === "__disjoint__") {
        return { figure: shapeFigure({ name, group: builder?.def?.group ?? "flow", title: own?.title ?? name, zh: own?.zh ?? name, unit: "count", value: null, n: 0, all: 0 }), splitMeta: null };
      }
      const res = builder(hub, {
        slots: sList, scope, zone: effZone, filters, current: sList === slots && until >= (chapter?.end ?? now), comparison: sList !== slots,
        by: useBy, ownFilter, ownFilterKey
      });
      return res?.figure ? res : { figure: res, splitMeta: null };
    };

    const main = runOne(slots);
    const fig = main.figure;
    if (own) {
      fig.name = name;
      if (own.title) fig.title = own.title;
      if (own.zh) fig.zh = own.zh;
      if (own.goalRule) {
        const numVal = fig.value == null ? null : Number(fig.value);
        const met = numVal != null && Number.isFinite(numVal) ? own.goalRule({ value: numVal }) === true : null;
        const ptsFig = effBy && splitSupported ? runOne(slots, null).figure : fig;
        const slotPoints = ptsFig.lines?.[0]?.points ?? [];
        let kept = 0, of = 0;
        for (const p of slotPoints) {
          if (p == null) continue;
          const v = Number(p);
          if (!Number.isFinite(v)) continue;
          of++;
          if (own.goalRule({ value: v }) === true) kept++;
        }
        fig.goal = { rule: own.goalSource, met, kept, of };
      }
    }
    if (!splitSupported) fig.split = false;
    if (!splitHeader && main.splitMeta?.keys.length) splitHeader = { titles: main.splitMeta.keys, ...main.splitMeta };

    if (beforeSlots && baseName !== "progress") {
      const prior = runOne(beforeSlots);
      fig.before = prior.figure.value;
    }
    if (markEvent) {
      fig.change = computeMarkChange(hub, baseName, markEvent, until - since, { scope, zone, filters, runOne });
    }
    figures.push(fig);
    if (fig.group && !("access" in hub)) hub.count("stats.seen." + fig.group, 1, { zone });
  }

  const body = {
    at: now, since, until, tz, step, slots,
    split: splitHeader, marks,
    choices: visibleChoices(hub, scope, zone),
    figures
  };
  const normalized = { names, zone, filters, by, step, tz, since, until, mark: args.mark ?? null };
  body.etag = computeFiguresEtag(normalized, scope, body);
  return body;
}

const SHARE_FIGURES = new Set(["first", "hit", "context", "answers", "guard", "missed", "checks", "testers"]);

export function statsFact(hub, zone, rawName, caller = { owner: true }) {
  const now = hub.now(), tz = hub.setting("tz");
  const parts = String(rawName).split(".");
  const suffix = ["hour","today","week"].includes(parts.at(-1)) ? parts.pop() : null;
  const scope = resolveScope(hub, caller);
  const builders = allRegisteredBuilders(hub);
  const ownFigures = loadOwnFigures(hub, scope, zone);
  const hasFig = k => Object.hasOwn(builders, k) || ownFigures.has(k);
  const partKey = hasFig(parts.join(".")) ? null : parts.pop();
  const figName = parts.join(".");
  if (!hasFig(figName)) return undefined;
  const baseName = ownFigures.get(figName)?.rootBase ?? figName;
  let since = now-WEEK, until = now;
  if (suffix === "today") ({ since,until } = localDayBounds(now,tz));
  if (suffix === "week") ({ since,until } = localWeekBounds(now,tz));
  if (suffix === "hour") {
    since = Math.floor(now/HOUR)*HOUR;
    until = since+HOUR;
  }
  let ans;
  try {
    ans = readFigures(hub, { names: [figName], zone, since, until, tz, skipBefore: true }, caller);
  } catch (error) {
    if (error.code === "right" || error.code === "unknown") return undefined;
    throw error;
  }
  const fig = ans.figures[0];
  if (!fig) return undefined;

  if (partKey) {
    if (partKey === "open" && fig.beside?.name === "open") return fig.beside.value;
    if (partKey === "open" && baseName === "answers") return Math.max(0, (fig.all ?? 0) - (fig.n ?? 0));
    const found = fig.parts?.find(p => p.key === partKey);
    if (!found) return undefined;
    if (baseName === "flow") return found.share;
    return found.value == null ? undefined : (fig.unit === "dollar" ? Number(found.value) : found.value);
  }

  if (SHARE_FIGURES.has(baseName) && (fig.n ?? 0) < 20) return undefined;
  if (fig.value === null || fig.value === undefined) return undefined;
  if (fig.unit === "dollar") return Number(fig.value);
  if (baseName === "allowance") return fig.value / HOUR;
  return fig.value;
}
