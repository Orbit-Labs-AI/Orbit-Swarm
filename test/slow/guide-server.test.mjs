import "../home.mjs";
import { playground } from "../../surface/harbour.mjs";
import { cpSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";

test("S148 S108 the two owners follow the guide in separate installations and only the example drills", { timeout: 38000 }, async t => {
  const first = await playground();
  t.after(() => first.stop());
  await first.swarm("zone", "open", "core");
  const dest = join(first.dir, "package"), command=["server", "handoff", dest];
  const preview = JSON.parse(await first.swarm(...command, "--json"));
  assert.ok(preview.preview && preview.digest.length === 64);
  const packed = JSON.parse(await first.swarm(...command, "--confirm", preview.digest, "--json"));
  assert.equal(packed.digest, preview.digest);
  const second = await playground();
  t.after(() => second.stop());
  const accepted = JSON.parse(await second.swarm("server", "inherit", dest, preview.digest, "--json"));
  assert.equal(accepted.digest, preview.digest);
  assert.match(await second.swarm("zone", "list"), /core/);
  const drill = JSON.parse(await second.swarm("doctor", "--drill", "--json"));
  assert.equal(drill.ok, true);

  assert.equal(drill.results.length, 12);
  assert.equal(JSON.parse(await second.swarm("doctor", "--no-drill", "--json")).enabled, false);
});

test("M7.1 up cannot report a working board while it is resting; the owner can resume it", { timeout: 38_000 }, async t => {
  const board = await playground();
  t.after(() => board.stop());
  const { swarm } = board;
  await swarm("server", "rest", "--on");
  for (const command of ["up", "restart"]) {
    await assert.rejects(swarm(command), { code: 5, stderr: /swarm server rest --off/ });
  }
  assert.match(await swarm("state"), /swarm server rest --off/);
  assert.match(await swarm("server", "show"), /swarm server rest --off/);
  await swarm("server", "rest", "--off");
  assert.doesNotMatch(await swarm("state"), /swarm server rest --off/);
  assert.match(await swarm("up"), /http:\/\/127\.0\.0\.1/);
  assert.match(await swarm("restart"), /hub runs again/);
});

// Real keepers and an offline snapshot exercise the guide's whole-disk recovery path.
test("S46 a solo disk image refuses work, then returns through a verified offline backup", { timeout: 38_000 }, async t => {
  const board = await playground();
  t.after(() => board.stop());
  const { swarm, root, dir, env } = board;
  await swarm("zone", "open", "harbour");
  await swarm("down", "--agents");
  const image = join(dir, "image");
  cpSync(root, image, { recursive: true });
  env.SWARM_ROOT = image;
  try {
    const up = await swarm("up").then(stdout => ({ code: 0, stdout }), error => error);
    await assert.rejects(swarm("state", "--json"), error => {
      assert.equal(error.code, 5);
      assert.equal(JSON.parse(error.stderr).error, "state");
      return true;
    });
    assert.equal(up.code, 5);
    assert.match(up.stderr, /swarm server backup/);
    await assert.rejects(swarm("restart"), { code: 5, stderr: /swarm server restore/ });
    assert.match(await swarm("server", "show"), /swarm server restore/);
    await assert.rejects(swarm("agent", "list"), { code: 5, stderr: /swarm server restore/ });
  } finally {
    await swarm("down", "--agents");
  }
  const { file, tried } = JSON.parse(await swarm("server", "backup", "--json"));
  assert.equal(tried, true);
  env.SWARM_ROOT = join(dir, "fresh");
  assert.match(await swarm("server", "restore", file), /access-review --approve/);
  try {
    assert.match(await swarm("up"), /access-review --approve/);
    for (const args of [["state"], ["server", "show"]]) assert.match(await swarm(...args), /access-review --approve/);
    assert.match(await swarm("zone", "list"), /harbour/);
    await swarm("server", "access-review", "--approve");
    assert.doesNotMatch(await swarm("state"), /access-review/);
  } finally {
    await swarm("down", "--agents");
  }
});
