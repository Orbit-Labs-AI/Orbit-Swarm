import "../home.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { copyFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { playground } from "../../surface/harbour.mjs";
import { pair } from "../pair.mjs";

test("S87 a copied board explains both recovery choices at startup and on refused operations", async t => {
  const world = await playground();
  t.after(world.stop);
  const { root, swarm } = world;
  await swarm("link", "init", "studio", "--port", "0");
  await swarm("down");
  const db = join(root, "state", "board.db");
  await rename(db, db + ".original");
  await copyFile(db + ".original", db);
  const guidance = /copy of studio.*swarm link rename NAME.*switch that one off.*SWARM_ROOT=FOLDER swarm server restore BACKUP/;
  await assert.rejects(swarm("up"), error => error.code === 5 && guidance.test(error.stderr));
  assert.match(await swarm("server", "show"), guidance);
  for (const args of [["state"], ["task", "add", "Not here", "--zone", "core"]]) {
    await assert.rejects(swarm(...args), error => guidance.test(error.stderr));
  }
});

async function stop({ child }) {
  const ended = once(child, "exit", { signal: AbortSignal.timeout(5000) });
  child.disconnect();
  await ended;
}
async function check(peer, other) {
  const { client } = peer;
  for await (const event of client.follow({ since: 0 }, { signal: AbortSignal.timeout(7000) })) {
    if (event.kind === "peer.split") break;
  }
  const { rows } = await client.read("machines");
  assert.match(rows.find(row => row.id === other)?.state, new RegExp("took over too, as " + other + "~2: choose one"));
  const troubles = await client.read("troubles");
  assert.equal(troubles.rows.filter(row => row.code === "two.boards").length, 1);
  assert.ok((await client.do("task.add", { title: "Local work", zone: "core" })).id);
}

test("S50 two isolated takeovers both report the split once, even across a restart", async t => {
  const peers = await pair(0, { three: true, elected: false });
  t.after(() => peers.close());
  const { a, b, c } = peers;
  await Promise.all([stop(a), stop(c)]);
  await b.client.do("lead.take", { confirm: "main" });
  await stop(b);
  const third = await c.restart();
  await third.client.do("lead.take", { confirm: "main" });
  await stop(third);
  const spare = await b.restart(), other = await c.restart();
  await Promise.all([check(spare, "third"), check(other, "spare")]);
  await stop(other);
  await check(await c.restart(), "spare");
});
