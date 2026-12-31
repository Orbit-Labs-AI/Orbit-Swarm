import "../home.mjs";
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { cli, envOf, freePort, makeTemp, parse, sleep, waitFor } from "../session-way-help.mjs";

test("J5.5: cross-machine and same-hub handover preserve root and --once idempotency", async t => {
  const tmp = makeTemp(t, "sw-ho-");
  const rootA = path.join(tmp, "a"), rootB = path.join(tmp, "b");
  const [portA, portB] = await Promise.all([freePort(), freePort()]);
  const envA = envOf(rootA, portA), envB = envOf(rootB, portB);

  try {
    assert.equal(cli(envA, ["up"]).code, 0);
    assert.equal(cli(envB, ["up"]).code, 0);
    const initA = parse(cli(envA, ["link", "init", "main", "--lead", "main", "--port", "0", "--json"]).stdout);
    const initB = parse(cli(envB, ["link", "init", "spare", "--lead", "main", "--port", "0", "--json"]).stdout);
    const [hostA, atA] = initA.say.split(" ");
    const [hostB] = initB.say.split(" ");
    assert.equal(cli(envA, ["link", "add", hostB, "--json"]).code, 0);
    assert.equal(cli(envB, ["link", "add", hostA, "--at", atA, "--json"]).code, 0);
    await sleep(400);
    assert.equal(cli(envA, ["set", "dispatch", "false"]).code, 0);
    assert.equal(cli(envA, ["zone", "open", "core", "Core"]).code, 0);
    assert.equal(cli(envA, ["zone", "open", "ops", "Ops", "--home", "spare"]).code, 0);
    assert.ok(await waitFor(() => {
      const zs = parse(cli(envB, ["zone", "list", "--json"]).stdout);
      return (Array.isArray(zs) ? zs : zs?.rows ?? []).some(z => (z.id ?? z.name) === "ops");
    }));

    // Cross-machine handover: ada (main/core) -> ada-2 (spare/ops)
    assert.equal(cli(envA, ["agent", "start", "Work on core", "--zone", "core", "--name", "ada", "--harness", "play", "--json"]).code, 0);
    assert.ok(await waitFor(() => parse(cli(envA, ["agent", "show", "ada", "--json"]).stdout)?.state === "idle"));
    const ho1 = cli(envB, ["agent", "start", "Take over on ops", "--zone", "ops", "--after", "ada", "--harness", "play", "--once", "ho-key-1", "--json"]);
    assert.equal(ho1.code, 0, ho1.stderr);
    assert.equal(parse(ho1.stdout).name, "ada-2");
    const ho2 = cli(envB, ["agent", "start", "Take over on ops", "--zone", "ops", "--after", "ada", "--harness", "play", "--once", "ho-key-1", "--json"]);
    assert.equal(ho2.code, 0, ho2.stderr);
    assert.equal(parse(ho2.stdout).again, true);
    const hoChanged = cli(envB, ["agent", "start", "DIFFERENT", "--zone", "ops", "--after", "ada", "--harness", "play", "--once", "ho-key-1", "--json"]);
    assert.equal(hoChanged.code, 5);
    assert.equal(parse(hoChanged.stderr)?.error, "again");
    assert.ok(await waitFor(() => {
      const a1 = parse(cli(envA, ["agent", "show", "ada", "--json"]).stdout);
      const a2 = parse(cli(envA, ["agent", "show", "ada-2", "--json"]).stdout);
      return a1?.state === "closed" && a1?.after === "ada-2" && a2?.state === "idle" && a2?.root === "ada";
    }));

    // Same-hub handover on a fresh session: ben (main/core) -> ben-2 (main/core)
    assert.equal(cli(envA, ["agent", "start", "Same hub work", "--zone", "core", "--name", "ben", "--harness", "play", "--json"]).code, 0);
    assert.ok(await waitFor(() => parse(cli(envA, ["agent", "show", "ben", "--json"]).stdout)?.state === "idle"));
    const same1 = cli(envA, ["agent", "start", "Same hub heir", "--zone", "core", "--after", "ben", "--harness", "play", "--once", "ho-same-1", "--json"]);
    assert.equal(same1.code, 0, same1.stderr);
    assert.equal(parse(same1.stdout).name, "ben-2");
    assert.ok(await waitFor(() => {
      const b1 = parse(cli(envA, ["agent", "show", "ben", "--json"]).stdout);
      const b2 = parse(cli(envA, ["agent", "show", "ben-2", "--json"]).stdout);
      return b1?.state === "closed" && b1?.after === "ben-2" && b2?.state === "idle" && b2?.root === "ben";
    }));
  } finally {
    cli(envA, ["down", "--agents"]);
    cli(envB, ["down", "--agents"]);
  }
});
