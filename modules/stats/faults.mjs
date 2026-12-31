import { LEVELS } from "../../core/hub.mjs";
import { eventFilter } from "../log.mjs";
import { CLASSES } from "../trouble/codes.mjs";
import { troubleFilter } from "../trouble/views.mjs";
import { sortedQuantile } from "./quality.mjs";
import { buildMoreUrl, MAX_ROWS, nearest, shapeFigure } from "./read-slice.mjs";
import { seriesFor, slotOf } from "./series.mjs";

function viewOf(scope) {
  return { owner: scope.owner, person: scope.person, zones: scope.owner ? undefined : [...scope.visibleZoneSet()] };
}

function gaps(hub, slots) {
  const thinnedBefore = hub.live.thinnedBefore ?? null;
  return { until: slots.at(-1), thinnedBefore, incomplete: thinnedBefore != null && slots[0] < thinnedBefore };
}

function events(hub, { slots, zone, filters, scope }, level) {
  const filter = eventFilter(hub, { zone, level, period: filters.period, machine: filters.machine, cut: filters.cut,
    class: filters.class, code: filters.code, by: filters.author, from: slots[0], to: slots.at(-1) }, viewOf(scope));
  if (hub.ledger) filter.and("origin IS NOT NULL");
  return filter;
}

export function figureLog(hub, ctx) {
  const { slots, zone, by } = ctx, groups = seriesFor(ctx);
  const { where, values } = events(hub,ctx);
  const kinds = new Map(), points = LEVELS.map(() => Array(slots.length-1).fill(0));
  const split = { level:"level", class:"class", kind:"kind", zone:"zone", by:"[by]", machine:"machine" };
  const column = split[by] ?? "level";
  let total = 0;
  for (let i=0; i<slots.length-1; i++) {
    const rows = hub.store.all(`SELECT level,kind,${column} category,count(*) n FROM event
      WHERE ${where.join(" AND ")} AND at>=? AND at<? GROUP BY level,kind,category`,...values,slots[i],slots[i+1]);
    for (const r of rows) {
      total += r.n;
      points[r.level][i] += r.n;
      kinds.set(r.kind,(kinds.get(r.kind) ?? 0) + r.n);
      const key = by === "level" ? LEVELS[r.level] : r.category ?? "none";
      groups.add({ [by]:key },i,r.n,null,r.n);
    }
  }
  const lines = points.map((p,i) => {
    const n = p.reduce((a,b) => a+b,0);
    return { key:"log."+i, value:n, low:null, high:null, n, points:p };
  });
  const rows = [...kinds].sort((a,b) => b[1]-a[1]).slice(0,MAX_ROWS).map(([kind,count]) => ({
    kind, count, more: buildMoreUrl("/log",{ kind,zone,class:ctx.filters.class },slots[0],slots.at(-1))
  }));
  return groups.finish(shapeFigure({
    name:"log", group:"faults", title:"Log", zh:"日志", unit:"count", adds:true, value:total, n:total, lines,
    gaps:gaps(hub,slots), columns:[
      { key:"kind",title:"kind",zh:"类别" },{ key:"count",title:"count",zh:"次数",unit:"count" }
    ], rows, more:buildMoreUrl("/log",{ zone,class:ctx.filters.class },slots[0],slots.at(-1))
  }));
}

function troubles(hub, { zone, scope, filters }) {
  if (filters.class && !CLASSES.includes(filters.class)) {
    const near = nearest(filters.class,CLASSES);
    throw Object.assign(Error(`there is no fault class ${filters.class}${near.length ? "; near: "+near.join(", ") : ""}`),
      { code:"unknown" });
  }
  return troubleFilter(hub,{ zone, machine:filters.machine, period:filters.period,
    class:filters.class, code:filters.code, thing:filters.thing, state:"all" },viewOf(scope));
}

export function figureFaults(hub, ctx) {
  const { slots, zone, filters } = ctx, since = slots[0], until = slots.at(-1);
  const { where, values } = troubles(hub,ctx), match = where.join(" AND ");
  const strikes = events(hub,ctx,2);
  const faultEvents = hub.store.value(`SELECT count(*) FROM event WHERE ${strikes.where.join(" AND ")}`,...strikes.values);
  const openNow = hub.store.value(`SELECT count(*) FROM trouble WHERE solved IS NULL AND ${match}`,...values);
  const groups = seriesFor({ ...ctx, by:ctx.by ?? "class" }), causes = new Map();
  let newTroubles = 0;
  const opened = hub.store.each(`SELECT t.*,s.role,s.model,s.harness FROM
    (SELECT first,last,cause,class,thing,code,task,session,zone,machine,person FROM trouble
      WHERE first>=? AND first<? AND ${match}) t LEFT JOIN session s ON s.name=t.session`,since,until,...values);
  for (const r of opened) {
    newTroubles++;
    groups.add(r,slotOf(slots,r.first),1);
    const cause = (() => {
      if (!r.cause) return r.thing || r.class;
      if (r.cause.startsWith("[")) {
        try {
          const arr = JSON.parse(r.cause);
          if (Array.isArray(arr)) return arr.filter(p => p != null && p !== "").join(" / ") || r.thing || r.class;
        } catch {}
      }
      if (r.cause.includes("|")) return [r.thing, r.code && r.code !== "unknown" ? r.code : null].filter(Boolean).join(" · ") || r.class;
      return r.cause;
    })();
    const rec = causes.get(cause) ?? { cause, class:r.class, count:0, first:r.first, last:r.last, tasks:new Set() };
    rec.count++;
    rec.first = Math.min(rec.first,r.first);
    rec.last = Math.max(rec.last,r.last);
    if (r.task) rec.tasks.add(r.task);
    causes.set(cause,rec);
  }
  const rows = [...causes.values()].sort((a,b) => b.count-a.count).slice(0,MAX_ROWS).map(r => ({
    ...r,tasks:r.tasks.size,more:buildMoreUrl("/troubles",{ class:r.class,cause:r.cause,zone },since,until)
  }));
  const result = groups.finish({
    ...shapeFigure({
      name:"faults", group:"faults", title:"New troubles", zh:"新增故障", unit:"count", adds:true, value:newTroubles, n:newTroubles,
      beside:{ name:"open", title:"open now", zh:"当前未解决", unit:"count", value:openNow },
      columns:[{ key:"cause",title:"cause",zh:"原因" }, { key:"class",title:"class",zh:"类别" },
        { key:"count",title:"count",zh:"次数",unit:"count" }, { key:"tasks",title:"tasks waited",zh:"受影响任务",unit:"count" }],
      rows, gaps:gaps(hub,slots), more:buildMoreUrl("/troubles",{ class:filters.class,zone },since,until)
    }), newTroubles, openNow, faultEvents
  });
  return ctx.by ? result : result.figure ?? result;
}

export function figureMended(hub, ctx) {
  const { slots, scope } = ctx, { where, values } = troubles(hub,ctx);
  const groups = new Map(), durations = [];
  let tries = 0, repairTokens = 0, known = true;
  for (const r of hub.store.each(`SELECT first,solved,zone,how,tries,helper,machine,class,cause FROM trouble
      WHERE solved>=? AND solved<? AND ${where.join(" AND ")}`,slots[0],slots.at(-1),...values)) {
    const duration = Math.max(0,r.solved-r.first);
    durations.push(duration);
    tries += r.tries;
    if (!scope.canWorkZone(r.zone)) known = false;
    else if (r.helper) repairTokens += hub.store.value(`SELECT sum(input+output+read+write) FROM usage
      WHERE task=? AND zone=?`,r.helper,r.zone ?? "") ?? 0;
    const key = r[ctx.by ?? "how"] ?? "self";
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(duration);
  }
  durations.sort((a,b) => a-b);
  const mean = arr => arr.reduce((a,b) => a+b,0)/arr.length;
  const parts = [...groups].map(([key,arr]) => {
    arr.sort((a,b) => a-b);
    return { key,title:key,zh:key,value:mean(arr),share:arr.length/durations.length,
      half:sortedQuantile(arr,.5),p95:sortedQuantile(arr,.95),n:arr.length };
  });
  return { ...shapeFigure({ name:"mended",group:"faults",title:"Time to mend",zh:"修复",unit:"ms",adds:false,
      value:sortedQuantile(durations,.5),n:durations.length,parts,gaps:gaps(hub,slots) }),
    ended:durations.length,meanMinutes:durations.length ? mean(durations)/60000 : 0,totalTries:tries,
    ...(known && { repairTokens }) };
}
