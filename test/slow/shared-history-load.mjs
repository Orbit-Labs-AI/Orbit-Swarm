// Usage: node test/slow/shared-history-load.mjs [10 25 50]
// Isolated two-Hub board, member entrance and program credentials. No language model calls.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { pair } from "../pair.mjs";
import { connect } from "../../surface/client.mjs";
import { historyRequest } from "../../surface/history-client.mjs";

const unwrap = r => r.data ?? r;
const pct = (values, fraction) => Math.round(values.toSorted((a, b) => a - b)[Math.ceil(values.length * fraction) - 1]);
const distribution = values => ({ p50: pct(values, .5), p95: pct(values, .95), max: Math.max(...values) });
const storage = db => db.prepare("SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()").get().bytes;
const memory = p => process.platform === "linux"
  ? Number(/^VmHWM:\s+(\d+)/m.exec(readFileSync("/proc/" + p.child.pid + "/status", "utf8"))?.[1]) : null;

async function until(check) {
  const end = Date.now() + 30000;
  do {
    const answer = await check();
    if (answer) return answer;
    await delay(25);
  } while (Date.now() < end);
  throw Error("timed out waiting for " + check);
}

async function load(count) {
  const peers = await pair(), { a, b, laptop } = peers, bots = [];
  try {
    await a.client.do("set", { name: "dispatch", value: "false" });
    await a.client.do("zone.open", { id: "second", title: "Second" });
    await b.visible("second");
    await a.client.do("zone.move", { zone: "second", home: "spare" });
    const { session_id } = unwrap(await a.client.do("history.enable"));
    const call = (c, method, params = {}) => historyRequest(c, method, { session_id, ...params });
    await until(async () => (await b.client.read("history.status")).active);
    for (let i = 0; i < count; i++) {
      const name = "writer" + i, zone = i % 2 ? "second" : "core";
      const { door } = unwrap(await a.client.do("program.add", { name, zone: [zone], right: "work" }));
      bots.push({ name, zone, client: await connect({ door, timeout: 30000 }) });
    }
    const all = fn => Promise.all(bots.map(fn));
    await all(async bot => {
      bot.task = unwrap(await bot.client.do("task.add", { zone: bot.zone, title: "Test " + bot.name }, { once: "add" })).id;
      assert.ok(bot.task);
    });
    await all(bot => bot.client.do("task.take", { id: bot.task }, { once: "take" }));
    const start = await call(a.client, "snapshot");
    const memberStart = await call(laptop.client, "snapshot");
    using db = new DatabaseSync(join(a.root, "state", "board.db"), { readOnly: true });
    const before = storage(db), began = performance.now();
    const attempts = await all(async (bot, i) => {
      const partners = bots.filter(b => b.zone === bot.zone);
      const reader = partners[(partners.indexOf(bot) + 1) % partners.length];
      const marker = "shared-format-" + i + "-received";
      const command = { verb: "history.publish", args: { task: bot.task, text: marker } };
      const params = { command, once: "publish", preconditions: { task: bot.task, round: 1, state: "doing" } };
      const t0 = performance.now();
      const result = await call(bot.client, "submit", params);
      assert.ok(["pending", "confirmed"].includes(result.status), JSON.stringify(result));
      const receipt = result.status === "confirmed" ? result : await until(async () => {
        const r = await call(bot.client, "receipt", { key: "once:publish" });
        return r.status === "confirmed" && r;
      });
      const context = await until(async () => {
        const r = await call(reader.client, "context", { task: bot.task, after: receipt.after });
        return r.status !== "pending" && r;
      });
      assert.ok(context.text.includes(marker));
      assert.ok(context.bytes <= 8192);
      assert.equal(context.bytes, Buffer.byteLength(context.text));
      const ms = performance.now() - t0;
      const retry = await call(bot.client, "submit", params);
      assert.equal(retry.status, "confirmed");
      assert.deepEqual(retry.after, receipt.after);
      if (result.result?.id) assert.equal(retry.result.id, result.result.id);
      return { ms, bytes: context.bytes, id: retry.result.id, after: receipt.after };
    });
    const publishMs = Math.round(performance.now() - began);
    const ids = attempts.map(a => a.id), after = attempts.flatMap(a => a.after);
    assert.equal(new Set(ids).size, count);
    async function pages(c, cursor, only) {
      const ids = [];
      do {
        const page = await call(c, "changes", { cursor, limit: 7, after });
        assert.equal(page.status, undefined, JSON.stringify(page.status));
        for (const e of page.rows.flatMap(row => row.entries)) if (e.kind === "contribution.result") {
          if (only) assert.equal(e.zone, only);
          ids.push(e.id);
        }
        if (!page.more) break;
        cursor = page.cursor;
      } while (true);
      return ids.sort();
    }
    assert.deepEqual(await pages(a.client, start.cursor), ids.toSorted());
    const core = ids.filter((_, i) => bots[i].zone === "core").sort();
    assert.deepEqual(await pages(laptop.client, memberStart.cursor, "core"), core);
    const replica = await until(async () => {
      const r = await call(b.client, "snapshot", { after, scope: { kind: "contribution.result" } });
      return r.status !== "pending" && r;
    });
    const onB = await call(b.client, "list", { at: replica.at, after, limit: 100 });
    assert.deepEqual(onB.rows.flatMap(r => r.entries.map(e => e.id)).sort(), ids.toSorted());
    await assert.rejects(call(bots[0].client, "get", { ref: ids[1] }), { status: 404 });
    const rows = db.prepare("SELECT source, count(*) AS n FROM history_entry WHERE kind='contribution.result' GROUP BY source").all();
    assert.equal(rows.length, 2);
    const dbGrowthBytes = storage(db) - before;
    await all(bot => bot.client.do("task.hand", { id: bot.task, note: "Check " + bot.name }, { once: "hand" }));
    for (const hub of [a, b]) await until(async () => {
      const tasks = await Array.fromAsync(hub.client.all("tasks"));
      return bots.every(bot => tasks.some(t => t.id === bot.task && t.owner === bot.name && t.state === "verify"));
    });
    console.log(JSON.stringify({ count, rows, memberResults: core.length, publishWithRetryMs: publishMs,
      submitToContextMs: distribution(attempts.map(a => a.ms)), contextBytes: distribution(attempts.map(a => a.bytes)),
      dbGrowthBytes, peakRssKiB: { main: memory(a), spare: memory(b), member: memory(laptop) },
      verifiedHandoffs: bots.length }));
  } finally {
    for (const { client } of bots) client.close();
    await peers.close();
  }
}

for (const count of process.argv.length > 2 ? process.argv.slice(2).map(Number) : [10, 25, 50]) {
  assert.ok(Number.isSafeInteger(count) && count >= 4 && count <= 100);
  await load(count);
}
