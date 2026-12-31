/** Stats module declaration: unified figures read, stats.check, S58 stats.close, S59 stats.mark, and cross-module helpers. */
import { fail } from "../../core/answer.mjs";
import { usageWords } from "../usage.mjs";
import { span } from "../../core/text.mjs";
import { boardSQL, countTable } from "./board.mjs";
import { progressSQL, progressBook, forecastPlans } from "./progress.mjs";
import { allBooks, BOOK_SQL, bookForm, BUILTIN_BOOKS, checkBookHour, drainStale } from "./book.mjs";
import { installBookTriggers, safeThrough, foldDue, trim } from "./maintenance.mjs";
import { COURSE_SQL, writeTaskCourses } from "./course.mjs";
import { CLOSE_REPORT_SQL, closeMonth, publishReportArtifacts, scheduleClose, sealLocalHours, stripClosedMonthSamples } from "./close.mjs";
import { fleetSummary } from "./fleet-read.mjs";
import { FLEET_SQL, detectOddFaults, materializeFleetWeek, pruneDailyFigures } from "./fleet.mjs";
import { FIGURE_GROUPS, readFigures, registerFigureBoard, statsFact, statsProgress, statsSkill, statsSpent } from "./figures.mjs";
import { detectModelRegression } from "./advice.mjs";
import { parseTimeInput } from "./read-slice.mjs";
import { DAY, HOUR, MINUTE, utcHour } from "./time.mjs";
import { heldByAlerts } from "../alert.mjs";

function figureWords(result, lang) {
  if (result.total) return usageWords(result, lang);
  if (result.totals) {
    const { finished, messages, tokens } = result.totals;
    return lang === "zh" ? `完成了 ${finished} 项任务，收发了 ${messages} 条消息，共用 ${tokens} 个词元。`
      : `Finished ${finished} tasks and exchanged ${messages} messages using ${tokens} tokens.`;
  }
  if (result.all) return lang === "zh" ? `共 ${result.count} 段，每段 ${span(result.step)}。用 --json 查看各段的数值。`
    : `${result.count} intervals of ${span(result.step)} each. Use --json for the values in each interval.`;
  const { figures, split } = result;
  const value = (unit, number) => {
    if (number == null) return "unknown";
    if (unit === "ms") return span(number);
    if (unit === "share") return (100 * number).toFixed(1) + "%";
    if (unit === "dollar") return "$" + number;
    return unit === "count" ? String(number) : number + " " + unit;
  };
  return figures.map(f => {
    if (f.name === "missed") {
      if (!f.n) return (lang === "zh" ? f.zh + "：未抽样" : f.title + ": not sampled");
      const strata = (f.rows ?? []).map(r => {
        if (r.reviewed >= 5 && r.missed === 0 && r.high != null) {
          const pct = Math.round(r.high * 100);
          return "  " + r.population + ": " + (lang === "zh"
            ? `漏拦率至多 ${pct}% (${r.missed} of ${r.reviewed})`
            : `miss rate at most ${pct}% (${r.missed} of ${r.reviewed})`);
        }
        return "  " + r.population + ": " + (r.reviewed >= 5 && r.share != null
          ? value("share", r.share) + " (" + r.missed + " of " + r.reviewed + ")"
          : r.missed + " of " + r.reviewed);
      });
      return [f.title + ": " + f.n + " sampled", ...strata].join("\n");
    }
    if (f.name === "guard") {
      const rate = f.value == null ? "unknown" : Number(f.value).toFixed(1) + " per 1,000";
      const head = f.title + ": " + rate + " (" + f.n + " of " + f.all + ")";
      const b = f.beside;
      if (!b || (!b.n && !f.n)) return head;
      const fa = b.n === 0 ? `0 of ${f.n} decided`
        : b.n < 5 || b.value == null ? `${b.good} of ${b.n}`
        : `${value("share", b.value)} (${b.good} of ${b.n}, 95% ${(100 * b.low).toFixed(1)}–${(100 * b.high).toFixed(1)}%)`;
      return head + "\n  false alarms: " + fa;
    }
    const details = [f.n + " of " + f.all];
    if (f.gaps.unpriced) details.push(f.gaps.unpriced + " unpriced");
    if (f.gaps.unjudged) details.push(f.gaps.unjudged + " unjudged");
    if (f.gaps.incomplete || f.gaps.detail?.length) details.push("incomplete");
    if (f.gaps.completeUntil != null) {
      const d = new Date(f.gaps.completeUntil);
      const hhmm = String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0");
      details.push(lang === "zh" ? `完整到 ${hhmm}` : `complete until ${hhmm}`);
    }
    if (f.gaps.missing?.length) details.push((lang === "zh" ? "缺少 " : "missing ") + f.gaps.missing.join(", "));
    if (f.gaps.skew > 0) details.push(lang === "zh" ? `时钟偏差 ${f.gaps.skew} 次` : `${f.gaps.skew} clock skew`);
    const goalText = f.goal && typeof f.goal === "object"
      ? (lang === "zh"
        ? ` · 目标 ${f.goal.rule}：${f.goal.of} 段中 ${f.goal.kept} 段达标`
        : ` · goal ${f.goal.rule}: kept in ${f.goal.kept} of ${f.goal.of}`)
      : "";
    const line = f.title + ": " + value(f.unit,f.value) + " (" + details.join(", ") + ")" + goalText;
    const keys = split && f.split !== false ? f.lines.filter(l => split.keys.includes(l.key)) : [];
    return [line, ...keys.map(l => "  " + l.key + ": " + value(f.unit,l.value))].join("\n");
  }).join("\n");
}

function reconcileBookList(hub, list, h0, h1) {
  let checked = 0, repaired = 0;
  const wrong = [];
  for (const book of list) {
    if (![book.table, ...book.deps ?? []].every(name => name === "event" || hub.tables[name])) continue;
    const fold = hub.store.get("SELECT since, until FROM fold WHERE book = ?", book.name);
    let hours;
    if (!fold) {
      hours = [];
      for (let h = h0; h < h1; h++) hours.push(h);
    } else {
      const startH = Math.max(h0, Math.floor(fold.since / HOUR));
      const endH = Math.min(h1, Math.floor(fold.until / HOUR));
      if (startH >= endH) continue;
      const set = new Set(hub.store.all(
        "SELECT DISTINCT h.hour FROM hour h CROSS JOIN line l ON l.id = h.line WHERE l.book = ? AND h.hour >= ? AND h.hour < ?",
        book.name, startH, endH
      ).map(r => r.hour));
      if (book.name === "turns") {
        for (const r of hub.store.all(
          "SELECT DISTINCT CAST(hour / ? AS INTEGER) AS h FROM usage WHERE hour >= ? AND hour < ?",
          HOUR, startH * HOUR, endH * HOUR
        )) set.add(r.h);
      }
      hours = [...set].sort((a, b) => a - b);
    }
    for (const h of hours) {
      if (hub.store.value("SELECT 1 FROM stale WHERE book = ? AND hour = ?", book.name, h)) continue;
      const res = checkBookHour(hub.store, book, h, {
        repair: true,
        onWrong: m => wrong.push({
          book: m.book, hour: m.hour, lines: m.lines,
          old: { lines: m.was.length, n: m.was.reduce((s, r) => s + Number(r.n ?? 0), 0) },
          new: { lines: m.is.length, n: m.is.reduce((s, r) => s + Number(r.n ?? 0), 0) }
        })
      });
      if (!res.skipped) checked++;
      if (res.repaired) repaired++;
    }
  }
  for (const m of wrong) {
    hub.emit("stats.wrong", {
      ref: "book/" + m.book, by: "hub", level: 2,
      class: "data", code: "sum.wrong", thing: "book/" + m.book,
      data: { book: m.book, hour: m.hour, lines: m.lines, old: m.old, new: m.new }
    });
    hub.count("stats.wrong", 1);
  }
  return { checked, repaired, wrong };
}

export function reconcileNextBook(hub, { now = hub.now() } = {}) {
  const books = Object.values(allBooks(hub))
    .filter(book => [book.table, ...book.deps ?? []].every(name => name === "event" || hub.tables[name]));
  if (!books.length) return { book: null, checked: 0, repaired: 0, wrong: [] };
  const idx = (hub.live.statsReconcileCursor ?? 0) % books.length;
  hub.live.statsReconcileCursor = (idx + 1) % books.length;
  const book = books[idx];
  const openHour = utcHour(now);
  const res = reconcileBookList(hub, [book], openHour - 24, openHour);
  return { book: book.name, ...res };
}

export const statsModule = {
  name: "stats", skill: "swarm-team",
  sql: BOOK_SQL + COURSE_SQL + CLOSE_REPORT_SQL + FLEET_SQL + progressSQL + boardSQL,
  derived: { task_point: progressBook },
  tables: {
    board_count: countTable,
    task_point: { key: "json_array(task,seq)", sees: "zone" },
    task_sum: { key: "json_array(era,at,zone,kind)", sees: "zone" },
    line: {
      key: "id", sees: "book='turns' AND zone IN (SELECT zone FROM reach WHERE level>=3)",
      hides: { account: "person IN (SELECT name FROM me)",
        person: "person IN (SELECT name FROM me) OR zone IN (SELECT zone FROM reach WHERE level>=4)" }
    },
    hour: {
      key: "json_array(line,hour)",
      sees: `EXISTS (SELECT 1 FROM line l WHERE l.id=hour.line)
        AND EXISTS (SELECT 1 FROM main.fold f WHERE f.book='turns' AND f.form='${bookForm(BUILTIN_BOOKS.turns)}'
          AND f.retained<=hour.hour*${HOUR} AND f.until>=(hour.hour+1)*${HOUR})
        AND NOT EXISTS (SELECT 1 FROM main.stale s WHERE s.book='turns' AND s.hour=hour.hour)
        AND NOT EXISTS (SELECT 1 FROM main.fold_skip s WHERE s.book='turns' AND s.hour=hour.hour)`
    },
    hour_space: { key: "source", local: true, sees: "0" },
    fold: { key: "book", sees: "0" },
    stale: { key: "book", sees: "0" },
    fold_skip: { key: "book", sees: "0" },
    course: { key: "json_array(task,life)", sees: "zone IN (SELECT zone FROM reach) AND EXISTS(SELECT 1 FROM task t WHERE t.id=course.task)", hides: { nano: "work", tokens: "work" } },
    stats_report: { key: "json_array(month,audience,revision)", sees: "0" },
    figure: { key: "day", sees: "0" },
    fleet: { key: "week", sees: "0" },
    fleet_seal: { key: "week", sees: "0" }
  },
  events: {
    "stats.forecast": { keep: "year", data: "low:int high:int" },
    "stats.wrong": { keep: "ever", data: "book:text hour:int" },
    "stats.marked": { keep: "ever", data: "title:text" },
    "stats.closed": { keep: "ever", data: "month:text entry:text" }
  },
  settings: {
    tz: { global: true, value: "UTC", say: "time zone for alert days and monthly closings" },
    autoClose: { global: true, value: false, say: "close the previous month on the fifth in the configured time zone" },
    detailDays: { value: 35, say: "days to retain sample detail after a month closes" },
    hourDays: { value: 400, say: "maximum age in days of retained hourly summaries" },
    hourRoom: { value: 256 * 1024 * 1024, say: "soft byte budget for hourly summaries" },
    unusual: { value: 1e-5, say: "upper-tail threshold for unusual fleet faults" },
    collect: { value: false, say: "enable telemetry collection receiver" },
    collectDisk: { value: 512, say: "maximum database megabytes before pausing telemetry and report intake" }
  },
  counters: [
    "time.held", "time.person", "time.plan", "time.need", "time.model", "time.place",
    "time.repair", "time.work", "time.test", "time.land",
    "stats.wrong",
    "stats.seen.progress", "stats.seen.flow", "stats.seen.proof", "stats.seen.cost",
    "stats.seen.messages", "stats.seen.guard", "stats.seen.agents", "stats.seen.faults", "stats.seen.fleet"
  ],
  progress: statsProgress,
  quality: statsSkill,
  spent: statsSpent,
  held: heldByAlerts,
  fact: statsFact,
  through: (hub, table) => safeThrough(hub.store, table, allBooks(hub)),
  types(hub) { registerFigureBoard(hub); },
  fleet: fleetSummary,
  detectOddFaults,
  detectModelRegression,
  materializeFleetWeek,
  pruneDailyFigures,
  join(hub) {
    hub.peer?.handle("points", async (req, from) => {
      const { buildLoadPointsFrames } = await import("./capacity.mjs");
      return buildLoadPointsFrames(hub, req, from);
    });
  },
  follow: {
    course: {
      made: 1, kinds: ["task.done", "task.dropped"],
      run(hub, event) {
        if (event.ref?.startsWith("task/")) writeTaskCourses(hub.store, event.ref.slice(5), {
          onClockError: n => { hub.live.statsClockSkew = (hub.live.statsClockSkew ?? 0) + n; }
        });
      }
    }
  },
  due: {
    "stats.fold": { table: "fold", at: "next", open: "next IS NOT NULL", run: foldDue }
  },
  on: {
    "stats.closed": { at: () => "each", run: sealLocalHours },
    "task.added"(hub) {
      if (hub.owner && !hub.closing) hub.later("stats forecast", 500, () => forecastPlans(hub));
    },
    "setting.changed"(hub, { data }) {
      if (["autoClose","tz","detailDays"].includes(data?.name)) scheduleClose(hub);
      if (["hourDays", "hourRoom"].includes(data?.name)) trim(hub);
      if (data?.name === "tz") hub.later("stats forecast", 0, () => forecastPlans(hub));
    }
  },
  check(hub, verb, args) {
    const name = typeof verb === "string" ? verb : verb.name;
    if (name === "agent.start") {
      if (args.after) return;
      const task = args.task && hub.tables.task.get(args.task);
      const z = args.zone ?? task?.zone;
      if (!task?.spec?.trouble && heldByAlerts(hub, z)) {
        fail("state", `new work in ${z ?? "this board"} is held by an active alert`);
      }
    } else if (name === "task.take") {
      const task = args.id && hub.tables.task.get(args.id);
      if (task && task.state !== "verify" && !task.spec?.trouble && heldByAlerts(hub, task.zone)) {
        fail("state", `new work in ${task.zone ?? "this board"} is held by an active alert`);
      }
    }
  },
  stop(hub) { hub.at("stats retention"); hub.at("stats close"); hub.at("stats forecast"); hub.at("stats reconcile"); hub.later("stats plan"); },
  start(hub) {
    scheduleClose(hub);
    trim(hub);
    if (hub.owner) hub.later("stats forecast", 0, () => forecastPlans(hub));
    if (hub.owner && !hub.closing && !hub.store.readOnly) {
      const scheduleReconcile = () => {
        if (hub.closing || hub.store.readOnly) return;
        const now = hub.now();
        const nextAt = (Math.floor(now / DAY) + 1) * DAY + 4 * HOUR + 30 * MINUTE;
        hub.at("stats reconcile", nextAt, () => {
          reconcileNextBook(hub);
          scheduleReconcile();
        });
      };
      scheduleReconcile();
    }
    installBookTriggers(hub.store, Object.values(allBooks(hub)).filter(book =>
      [book.table, ...book.deps ?? []].every(name => name === "event" || hub.tables[name])));
  },
  verbs: {
    "stats.check": {
      right: "admin", place: "*", at: "here",
      say: "compares retained hours with original rows and repairs complete differences",
      args: "--since:time --until:time",
      eg: ["swarm stats check --since 24h"],
      run(hub, args) {
        const now = hub.now();
        const until = parseTimeInput(args.until, now) ?? now;
        const since = parseTimeInput(args.since, now) ?? (until - 24 * HOUR);
        const openHour = utcHour(now);
        const h0 = utcHour(since), h1 = Math.min(Math.ceil(until / HOUR), openHour);
        const books = allBooks(hub);
        // Drain completed stale hours first so pending background folds are not misreported as corruption.
        for (const row of hub.store.all("SELECT book, hour FROM stale WHERE hour < ? ORDER BY hour DESC, book", openHour)) {
          const b = books[row.book];
          if (b) drainStale(hub.store, new Map([[b.name, b]]), { limit: 64 });
        }
        const out = reconcileBookList(hub, Object.values(books), h0, h1);
        return { ...out, say: `checked ${out.checked} hours, repaired ${out.repaired}` };
      }
    },
    "stats.close": {
      right: "admin", place: "*", at: "lead", waits: true,
      say: "verifies and closes a month, writes scoped reports, strips aged detail",
      args: "<month:text>",
      eg: ["swarm stats close 2026-11"],
      async run(hub, { month }, caller) {
        const tz = hub.setting("tz");
        const detailDays = hub.setting("detailDays");
        const now = hub.now();
        hub.live.closeStripped?.delete(month);
        const result = closeMonth(hub, { month, tz, detailDays, now }, caller);
        if (hub.ledger || hub.localLedger) {
          const fromSeal = hub.live.closeStripped?.get(month) ?? 0;
          hub.live.closeStripped?.delete(month);
          result.strippedRows += fromSeal;
          const row = hub.store.get("SELECT * FROM stats_close WHERE month=?", month);
          if (row) result.strippedRows += stripClosedMonthSamples(hub, row, { detailDays, now });
        }
        await publishReportArtifacts(hub, month, caller);
        return result;
      }
    },
    "stats.mark": {
      right: "work", at: "here",
      say: "records a visible change mark for before-and-after comparisons",
      about: { at: "Timestamp for this change mark (defaults to now)" },
      args: "<title:text...> --zone:zone --at:time",
      eg: ["swarm stats mark \"switched default model\" --zone core"],
      run(hub, { title, zone, at }, caller) {
        const when = at ?? hub.now();
        const ev = hub.emit("stats.marked", {
          ref: zone ? "zone/" + zone : "swarm",
          zone: zone ?? null,
          by: caller?.name ?? "user",
          at: when,
          level: 0,
          text: title,
          data: { title }
        });
        return { id: ev.seq, at: when, zone: zone ?? null, title, say: `mark ${ev.seq}: ${title}` };
      }
    }
  },
  reads: {
    figures: {
      command: "stats.show",
      right: "see",
      long: true,
      say: "figures of a zone, a module or a span, with what they rest on",
      about: { session: "The agent session to include", last: "How many groups to list", span: "Time before the end to include", cut: "Upper event sequence bound for consistent log snapshots",
        check: "Filter figures by check ID or name", author: "Filter figures by commit or task author", from: "Start timestamp (ms)", to: "End timestamp (ms)", tab: "Saved view or preset name", step: "Time bucket size (auto, quarter, hour, day, or week)", mark: "Change mark sequence number to compare before and after",
        names: "Use usage, window or series, or choose up to twelve figures: " + [...new Set(Object.values(FIGURE_GROUPS).flat())].join(", ") + "." },
      args: "[names:text...] FILTERS --module:task --tag:type --model:text --role:type --session:agent --task:task --class:text --code:text --thing:text --check:text --person:text --author:text --cut:int --hours:int --last:int --from:int --to:int --span:span --tab --by:(zone,module,type,tag,size,class,model,harness,role,person,account,machine,check,rule,origin,cause,version,system,how,code,thing,level,by,kind,task,session,all) --step:(auto,quarter,hour,day,week)=auto --tz:text --mark:int",
      eg: ["swarm stats", "swarm stats show flow --zone core --since 7d", "swarm stats show first --by model", "swarm stats show usage --by model --hours 24", "swarm stats show window --by zone", "swarm stats show series --by model"],
      words: figureWords,
      run: readFigures
    }
  }
};
