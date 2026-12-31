import "./home.mjs";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { startDemo, waitForDemo } from "../surface/demo.mjs";
import { playground } from "../surface/harbour.mjs";
import { words } from "../surface/story.en.mjs";

test("S19 missing Git names the failing step and removes the private board", async () => {
  await assert.rejects(startDemo({ check: true, open: false, env: { PATH: "" }, probeWall: async () => ({ ok: true }) }), error => {
    assert.match(error.message, /repository.*git/i);
    assert.ok(error.dir && !existsSync(error.dir));
    return true;
  });
});

test("J8.4 a demo terminal moves its running board's clock", { timeout: 12000 }, async t => {
  const world = await playground();
  t.after(world.stop);
  const advance = async (...args) => JSON.parse(await world.swarm("demo", "clock", ...args, "--json"));
  await assert.rejects(advance("forever"), /swarm demo clock/);
  const { wall, steady } = await advance("+1m");
  assert.ok(wall > Date.now() + 30000);
  const jump = await advance("+26h", "--jump");
  assert.ok(jump.wall - wall >= 26 * 3600000);
  assert.ok(jump.steady - steady < 3600000);
});

test("J8.4 what a visitor breaks ends the story, not his board", { timeout: 12000 }, async t => {
  const world = await playground();
  t.after(world.stop);
  const said = t.mock.method(console, "error", () => {});
  const told = Promise.withResolvers();
  const waits = waitForDemo({ ...words, root: world.root, finished: Promise.reject(Error("the walk was halted")) }, told.promise);
  assert.equal(await Promise.race([waits, world.swarm("state").then(() => "still open")]), "still open");
  assert.match(said.mock.calls[0].arguments[0], /the walk was halted[\s\S]*Ctrl-C/);
  told.resolve();
  await waits;
});

test("J8.4 after the last step a foreground launcher still receives a stop from another terminal", { timeout: 12000 }, async t => {
  const world = await playground();
  t.after(world.stop);
  const stopped = waitForDemo({ root: world.root, finished: Promise.resolve() }, new Promise((_, reject) => {
    t.signal.addEventListener("abort", () => reject(t.signal.reason), { once: true });
  }));
  await world.swarm("down");
  await stopped;
  await world.stop();
  assert.equal(existsSync(world.dir), false);
});
