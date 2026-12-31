import { once } from "node:events";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { atTerminal } from "../../core/rights.mjs";
import { fail } from "../../core/answer.mjs";

export function scheduleDrill(hub, row) {
  const now = new Date(hub.now()), month = now.toISOString().slice(0, 7);
  const due = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const table = hub.tables.drill_schedule;
  if (row?.failures >= 3) return row.report;
  if (row?.month >= month && row.report) {
    if (!row.due) table.set(1, { due });
    return row.report;
  }
  table.put({ id: 1, due, month, failures: row?.failures ?? 0, cause: row?.cause, report: null });
  return hub.order("watch.drill", { key: month, by: "user" });
}

export const drillCommand = {
  at: "here", right: "own", final: true, preview: false, waits: true, args: "--on:flag",
  say: "Run monthly fault drills on a disposable example or turn them off",
  eg: ["swarm server drill --on"],
  async run(hub, { on }, caller) {
    if (!atTerminal(caller)) fail("right", "Use the owner's local terminal.");
    const table = hub.tables.drill_schedule, row = table.get(1);
    if (on === false) {
      return caller.commit(() => {
        if (row) table.set(1, { due: null, failures: 0, cause: null });
        return { enabled: false, say: caller.lang === "zh" ? "已停止每月演练。" : "Monthly drills are off." };
      });
    }
    if (!on) fail("usage", "Use swarm doctor --drill or swarm doctor --no-drill.");
    const order = hub.commit(() => scheduleDrill(hub, row));
    return order.done ?? order;
  }
};

export function recordDrill(hub, month, results, cause) {
  const table = hub.tables.drill_schedule, row = table.get(1);
  const failures = !cause ? 0 : cause === row.cause ? row.failures + 1 : 1;
  const due = failures >= 3 ? null : row.due;
  const zh = hub.setting("userLanguage") === "zh";
  const say = !cause ? (zh ? "示例中各类故障都已发现并解除。" : "The example detected and resolved every fault class.")
    : (zh ? "演练未通过：" : "The drill failed: ") + cause + (failures >= 3 ? (zh ? "。演练已暂停。" : ". Drills paused.") : "");
  const report = { month: month, ok: !cause, results, say };
  if (row.month === month) table.set(1, { due, failures, cause, report });
  hub.emit("drill.made", { by: "hub", level: cause ? 2 : 1, class: "hub", text: say, data: { month: month, ok: !cause } });
  return report;
}

export const drillJob = {
  at: "here", died: "repeat", tries: [], limit: 30000, most: 1,
  async run(hub, job, signal) {
    const root = mkdtempSync(join(tmpdir(), "swarm-example-"));
    let worker, results = [], cause = "";
    try {
      worker = new Worker(new URL("./example.mjs", import.meta.url), { execArgv: [], workerData: { example: root },
        env: { SWARM_ROOT: root, SWARM_HOME: root, HOME: root, SWARM_DEMO: "1" } });
      [results] = await once(worker, "message", { signal });
      cause = results.filter(r => !r.noticed || !r.handled || !r.closed || r.retried === false).map(r => r.class).join(", ");
    } catch (error) {
      if (signal.aborted) throw error;
      cause = "example: " + (error.code || error.name);
    } finally {
      await worker?.terminate();
      rmSync(root, { recursive: true, force: true });
    }
    return hub.commit(() => recordDrill(hub, job.key, results, cause));
  }
};
