import "../home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { pair } from "../pair.mjs";

test("S52 a copy missing at the nightly comparison is repaired on return, then compared the following night", async t => {
  const peers = await pair(0, { demo: true });
  t.after(() => peers.close());
  const { a: { client: main }, b } = peers;
  const since = (await b.client.read("boot")).seq;
  const { id } = await main.do("task.add", { title: "Verified title", zone: "core" });
  for await (const e of b.client.follow({ since }, { signal: AbortSignal.timeout(5000) })) {
    if (e.kind === "task.added" && e.ref === "task/" + id) break;
  }
  const exit = once(b.child, "exit", { signal: AbortSignal.timeout(5000) });
  b.child.disconnect();
  await exit;
  const db = new DatabaseSync(join(b.root, "state", "board.db"));
  try { assert.equal(db.prepare("UPDATE task SET title='Damaged' WHERE id=?").run(id).changes, 1); }
  finally { db.close(); }
  const start = (await main.read("boot")).seq;
  const advance = (client, by = "+25h") => client.do("demo.clock", { by });
  const { wall } = await advance(main, "+1s");
  // Reach the next 03:00 UTC with the task still inside the 24-hour ledger retention window.
  const untilNight = 86400 - ((Math.floor(wall / 1000) + 21 * 3600) % 86400);
  await advance(main, "+" + untilNight + "s");
  const { client: spare } = await b.restart();
  await advance(spare, "+" + (untilNight + 1) + "s");
  for await (const e of main.follow({ since: start }, { signal: AbortSignal.timeout(12000) })) {
    if (e.kind === "peer.drift") break;
  }
  const report = async () => (await main.read("machines")).rows.find(m => m.id === "spare")?.compared;
  const first = await report();
  assert.equal(first?.repaired, true, JSON.stringify(first));
  assert.equal((await spare.read("task", { id })).title, "Verified title");
  await Promise.all([advance(main), advance(spare)]);
  await t.waitFor(async () => {
    const next = await report();
    assert.ok(next?.at > first.at && next.equal);
  }, { timeout: 12000, interval: 200 });
  for (const c of [main, spare]) {
    const faults = (await c.read("troubles")).rows.filter(x => x.class === "hub" && x.code !== "overdue");
    assert.deepEqual(faults.map(({ code, title, text, what }) => ({ code, title, text, what })), []);
  }
});
