import { once } from "node:events";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { atTerminal } from "../../core/rights.mjs";
import { fail } from "../../core/answer.mjs";

export function scheduleDrill(hub, row, { force = false } = {}) {
  const ts = hub.now(), now = new Date(ts), month = now.toISOString().slice(0, 7);
  const due = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  const table = hub.tables.drill_schedule;
  if (!force) {
    if (row?.failures >= 3) return row.report;
    if (row?.month >= month && row.report) {
      if (!row.due) table.set(1, { due });
      return row.report;
    }
  }
  table.put({ id: 1, due, month, failures: row?.failures ?? 0, cause: row?.cause, report: null });
  const key = force ? month + ":" + ts : month;
  return hub.order("watch.drill", { key, by: "user" });
}

export const drillCommand = {
  at: "here", right: "own", final: true, preview: false, waits: true, args: "--on:flag --now:flag",
  say: "Run monthly fault drills on a disposable example or turn them off",
  eg: ["swarm server drill --on", "swarm server drill --on --now"],
  async run(hub, { on, now: force }, caller) {
    if (!atTerminal(caller)) fail("right", "Use the owner's local terminal.");
    const table = hub.tables.drill_schedule, row = table.get(1);
    if (on === false) {
      return caller.commit(() => {
        if (row) table.set(1, { due: null, failures: 0, cause: null });
        return { enabled: false, say: caller.lang === "zh" ? "已停止每月演练。" : "Monthly drills are off." };
      });
    }
    if (!on) fail("usage", "Use swarm doctor --drill or swarm doctor --no-drill.");
    const order = hub.commit(() => scheduleDrill(hub, row, { force: Boolean(force) }));
    return order.done ?? order;
  }
};

export function recordDrill(hub, jobKey, results, cause) {
  const month = String(jobKey).slice(0, 7);
  const table = hub.tables.drill_schedule, row = table.get(1);
  const failures = !cause ? 0 : cause === row.cause ? row.failures + 1 : 1;
  const due = failures >= 3 ? null : row.due;
  const zh = hub.setting("userLanguage") === "zh";
  const say = !cause ? (zh ? "示例中各类故障都已发现并解除。" : "The example detected and resolved every fault class.")
    : (zh ? "演练未通过：" : "The drill failed: ") + cause + (failures >= 3 ? (zh ? "。演练已暂停。" : ". Drills paused.") : "");
  const report = { month, ok: !cause, results, say };
  if (row.month === month) table.set(1, { due, failures, cause, report });
  hub.emit("drill.made", { by: "hub", level: cause ? 2 : 1, class: "hub", text: say, data: { month, ok: !cause } });
  return report;
}

export async function runDrillExample({ signal, lang = "en", now = Date.now(), tmpBase = tmpdir() } = {}) {
  const root = mkdtempSync(join(tmpBase, "swarm-example-"));
  let worker, results = [], cause = "";
  try {
    worker = new Worker(new URL("./example.mjs", import.meta.url), { execArgv: [], workerData: { example: root },
      env: { SWARM_ROOT: root, SWARM_HOME: root, HOME: root, SWARM_DEMO: "1" } });
    [results] = await once(worker, "message", { signal });
    cause = results.filter(r => !r.noticed || !r.handled || !r.closed || r.retried === false).map(r => r.class).join(", ");
  } catch (error) {
    if (signal?.aborted) throw error;
    cause = "example: " + (error.code || error.name);
  } finally {
    await worker?.terminate();
    rmSync(root, { recursive: true, force: true });
  }
  const month = new Date(now).toISOString().slice(0, 7);
  const zh = lang === "zh";
  const say = !cause ? (zh ? "示例中各类故障都已发现并解除。" : "The example detected and resolved every fault class.")
    : (zh ? "演练未通过：" : "The drill failed: ") + cause;
  return { month, ok: !cause, results, cause, say, offline: true };
}

export const drillJob = {
  at: "here", died: "repeat", tries: [], limit: 30000, most: 1,
  async run(hub, job, signal) {
    const { results, cause } = await runDrillExample({ signal, tmpBase: tmpdir() });
    return hub.commit(() => recordDrill(hub, job.key, results, cause));
  }
};
