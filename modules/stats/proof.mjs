import { sortedQuantile, wilson } from "./quality.mjs";
import { buildMoreUrl, MAX_ROWS, shapeFigure } from "./read-slice.mjs";
import { DAY } from "./time.mjs";

export function figureChecks(hub, ctx) {
  const { slots, scope, zone, filters } = ctx;
  const store = hub.store, since = slots[0], until = slots.at(-1);
  const byCheck = new Map();
  let totalRuns = 0, totalPassed = 0, totalLost = 0;
  const hasChecks = Boolean(store.tableInfo ? store.tableInfo("checks").length : store.value("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='checks'"));
  const hasVerdict = Boolean(store.tableInfo ? store.tableInfo("verdict").length : store.value("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='verdict'"));
  const runs = store.all(
    `SELECT r.at, r.zone, r.label, r.state, r.seconds, coalesce(r.input, r."commit") AS tree,
            r.proof, r.about, r.origin${hasChecks ? ", c.name AS checkName" : ""}${hasVerdict ? ", (SELECT v.name FROM verdict v WHERE v.run = r.id LIMIT 1) AS verdictName" : ""}
     FROM run r${hasChecks ? " LEFT JOIN checks c ON c.id = r.\"check\"" : ""}
     WHERE r.at >= ? AND r.at < ? ORDER BY r.at`,
    since, until
  );
  for (const r of runs) {
    if (["waiting", "preparing", "running", "stopped"].includes(r.state)) continue;
    // Planted-fault challenge runs deliberately inject failures to test check strength, not normal check runs.
    if (r.proof == null && r.origin === 0 && typeof r.about === "string" && r.about.startsWith("check/")) continue;
    if (!scope.rowVisible("checks", r.zone ?? "", zone)) continue;
    const key = r.label || r.checkName || r.verdictName || "check";
    if (filters.check && key !== filters.check) continue;
    const rec = byCheck.get(key) ?? { check: key, runs: 0, passed: 0, failed: 0, lost: 0, flips: 0, times: [], machineMs: 0, lastByTree: new Map() };
    if (r.state === "lost" || r.state === "unknown") { rec.lost++; totalLost++; byCheck.set(key, rec); continue; }
    rec.runs++; totalRuns++;
    if (r.state === "passed") { rec.passed++; totalPassed++; }
    else rec.failed++;
    if (r.seconds != null && r.seconds >= 0) {
      const ms = Math.round(r.seconds * 1000);
      rec.times.push(ms);
      rec.machineMs += ms;
    }
    if (r.tree && (r.state === "passed" || r.state === "failed")) {
      const prev = rec.lastByTree.get(r.tree);
      if (prev && prev !== r.state) rec.flips++;
      rec.lastByTree.set(r.tree, r.state);
    }
    byCheck.set(key, rec);
  }
  const ci = wilson(totalPassed, totalRuns);
  const rows = [...byCheck.values()].sort((a, b) => b.runs - a.runs).slice(0, MAX_ROWS).map(r => {
    r.times.sort((a, b) => a - b);
    const c = wilson(r.passed, r.runs);
    return {
      check: r.check, runs: r.runs, passed: r.passed, lost: r.lost,
      share: c.value, low: c.low, high: c.high, flips: r.flips,
      half: sortedQuantile(r.times, 0.5), p95: sortedQuantile(r.times, 0.95),
      machineMs: r.machineMs,
      more: buildMoreUrl("/runs", { check: r.check, zone }, since, until)
    };
  });
  return shapeFigure({
    name: "checks", group: "proof", title: "Checks", zh: "检查", unit: "share", adds: false,
    value: ci.value, low: ci.low, high: ci.high, n: totalRuns, all: totalRuns + totalLost,
    beside: totalLost > 0 ? { name: "lost", title: "lost runs", zh: "丢失运行", unit: "count", value: totalLost } : null,
    columns: [
      { key: "check", title: "check", zh: "检查" },
      { key: "runs", title: "runs", zh: "次数", unit: "count" },
      { key: "share", title: "passed", zh: "通过率", unit: "share" },
      { key: "flips", title: "flips", zh: "抖动", unit: "count" },
      { key: "half", title: "half", zh: "中位用时", unit: "ms" }
    ],
    rows,
    more: buildMoreUrl("/runs", { zone }, since, until)
  });
}

export function figureTesters(hub, ctx) {
  const { slots, scope, zone } = ctx;
  const store = hub.store, since = slots[0], until = slots.at(-1), now = hub.now();
  const byModel = new Map();
  const verdicts = store.all(`SELECT v.at,v.zone,v.result,v.[by],v.input, t.id task, s.model,
      EXISTS(SELECT 1 FROM task_point a WHERE a.task=t.id AND a.reopened AND a.at>v.at AND a.at<=v.at+?) OR
      EXISTS(SELECT 1 FROM task fix WHERE json_extract(fix.spec,'$.of')=t.id) missed
    FROM verdict v JOIN proof p ON p.id=v.proof
    JOIN task t ON p.about LIKE 'task/T%' AND t.number=CAST(substr(p.about,7) AS INTEGER)
    LEFT JOIN session s ON s.name=v.[by]
    WHERE v.at>=? AND v.at<? AND v.void IS NULL AND v.result IN ('pass','fail') AND NOT v.own
      AND v.[by] IS NOT t.owner ORDER BY v.at`, 30 * DAY, since, until)
    .filter(v => scope.rowVisible("testers", v.zone, zone));
  const verdictTasks = new Set(verdicts.map(v => v.task));
  // Also include manual independent verifications (task pass / task fail) that did not create a proof verdict row.
  const hasCourse = Boolean(store.tableInfo ? store.tableInfo("course").length : store.value("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='course'"));
  if (hasCourse) {
    const manualPasses = store.all(`SELECT c.ended AS at, c.zone, 'pass' AS result, c.judge AS [by], NULL AS input, c.task, s.model,
        EXISTS(SELECT 1 FROM task_point a WHERE a.task=c.task AND a.reopened AND a.at>c.ended AND a.at<=c.ended+?) OR
        EXISTS(SELECT 1 FROM task fix WHERE json_extract(fix.spec,'$.of')=c.task) missed
      FROM course c LEFT JOIN session s ON s.name=c.judge
      WHERE c.ended>=? AND c.ended<? AND c.how='done' AND c.judged>0 AND c.judge IS NOT NULL
        AND c.judge != 'hub' AND c.judge IS NOT c.author ORDER BY c.ended`, 30 * DAY, since, until)
      .filter(v => !verdictTasks.has(v.task) && scope.rowVisible("testers", v.zone, zone));
    const manualFails = store.all(`SELECT e.at, coalesce(e.zone, t.zone) AS zone, 'fail' AS result, e.[by], NULL AS input,
        t.id AS task, s.model, 0 AS missed
      FROM event e JOIN task t ON e.ref='task/'||t.id LEFT JOIN session s ON s.name=e.[by]
      WHERE e.at>=? AND e.at<? AND e.kind IN ('task.doing','task.ready','task.held')
        AND json_extract(e.data,'$.from')='verify'
        AND e.[by] IS NOT NULL AND e.[by] != 'hub' AND e.[by] IS NOT t.owner ORDER BY e.at`, since, until)
      .filter(v => !verdictTasks.has(v.task) && scope.rowVisible("testers", v.zone, zone));
    verdicts.push(...manualPasses, ...manualFails);
  }
  const passed = new Set(verdicts.filter(v => v.result === "pass" && v.input).map(v => v.input));
  for (const v of verdicts) {
    const model = v.model ?? v.by ?? "unknown";
    const rec = byModel.get(model) ?? { model, judged: 0, sentBack: 0, overruled: 0, passed: 0, missed: 0, provisional: false };
    rec.judged++;
    if (v.result === "fail") {
      rec.sentBack++;
      if (passed.has(v.input)) rec.overruled++;
    } else {
      rec.passed++;
      if (v.missed) rec.missed++;
      if (now - v.at < 30 * DAY) rec.provisional = true;
    }
    byModel.set(model, rec);
  }
  const rows = [...byModel.values()].sort((a, b) => b.judged - a.judged).map(r => {
    const missCi = wilson(r.missed, r.passed);
    const backCi = wilson(r.sentBack, r.judged);
    return {
      ...r,
      backShare: backCi.value, backLow: backCi.low, backHigh: backCi.high,
      missShare: missCi.value, missLow: missCi.low, missHigh: missCi.high
    };
  });
  const totalJudged = rows.reduce((s, r) => s + r.judged, 0);
  const totalMissed = rows.reduce((s, r) => s + r.missed, 0);
  const totalPassed = rows.reduce((s, r) => s + r.passed, 0);
  const ci = wilson(totalMissed, totalPassed);
  return shapeFigure({
    name: "testers", group: "proof", title: "Testers", zh: "测试员", unit: "share", adds: false,
    value: ci.value, low: ci.low, high: ci.high, n: totalPassed, all: totalJudged,
    columns: [
      { key: "model", title: "model", zh: "模型" },
      { key: "judged", title: "judged", zh: "已验证", unit: "count" },
      { key: "sentBack", title: "sent back", zh: "退回", unit: "count" },
      { key: "overruled", title: "overruled", zh: "误退", unit: "count" },
      { key: "missed", title: "missed", zh: "漏过", unit: "count" }
    ],
    rows: rows.slice(0, MAX_ROWS)
  });
}
