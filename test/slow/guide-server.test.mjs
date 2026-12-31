import { playground } from "../../surface/harbour.mjs";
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
