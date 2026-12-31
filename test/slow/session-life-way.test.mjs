import "../home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cli, envOf, freePort, httpReq, makeTemp, parse, sleep, waitFor } from "../session-way-help.mjs";

test("J5.5 J8.1 J8.2: visit race 409, restart preserves visited, 5x SIGKILL surviving doors & rest close", async t => {
  const tmp = makeTemp(t, "sw-life-");
  const root = path.join(tmp, "h");
  const port = await freePort();
  const env = envOf(root, port);
  const door = path.join(root, "state", "door", "hub.sock");

  try {
    assert.equal(cli(env, ["up"]).code, 0);
    assert.equal(cli(env, ["set", "dispatch", "false"]).code, 0);
    assert.equal(cli(env, ["zone", "open", "core", "Core"]).code, 0);

    // J8.1 / J8.2: concurrent visit race returns 200 + 409, hub restart preserves visited, hold preserved
    assert.equal(cli(env, ["agent", "start", "Visit target", "--zone", "core", "--name", "vis1", "--harness", "play", "--json"]).code, 0);
    assert.ok(await waitFor(() => parse(cli(env, ["agent", "show", "vis1", "--json"]).stdout)?.state === "idle"));
    const [v1, v2] = await Promise.all([
      httpReq({ socketPath: door }, "POST", "/do/agent.visit", { key: "vr-1", args: { name: "vis1" } }),
      httpReq({ socketPath: door }, "POST", "/do/agent.visit", { key: "vr-2", args: { name: "vis1" } })
    ]);
    assert.deepEqual([v1.status, v2.status].sort((a, b) => a - b), [200, 409]);
    const won = v1.status === 200 ? v1.json : v2.json;
    assert.equal(cli(env, ["down"]).code, 0);
    assert.equal(cli(env, ["up"]).code, 0);
    assert.equal(parse(cli(env, ["agent", "show", "vis1", "--json"]).stdout).state, "visited");
    assert.equal(cli(env, ["agent", "back", "vis1", "--shift", String(won.shift), "--json"]).code, 0);
    assert.equal(parse(cli(env, ["agent", "show", "vis1", "--json"]).stdout).state, "idle");

    assert.equal(cli(env, ["agent", "hold", "vis1", "--why", "keep held", "--json"]).code, 0);
    const vHeld = await httpReq({ socketPath: door }, "POST", "/do/agent.visit", { key: "vh-1", args: { name: "vis1" } });
    assert.equal(vHeld.status, 200);
    assert.equal(cli(env, ["agent", "back", "vis1", "--shift", String(vHeld.json.shift), "--json"]).code, 0);
    assert.equal(parse(cli(env, ["agent", "show", "vis1", "--json"]).stdout).state, "held");
    assert.equal(cli(env, ["agent", "close", "vis1"]).code, 0);

    // J5.5: 5x SIGKILL (triggers keeper rest mode) keeps live shifts on shift 1, reopens surviving doors, and closes cleanly
    assert.equal(cli(env, ["agent", "start", "Surv 1", "--zone", "core", "--name", "sv1", "--harness", "play", "--json"]).code, 0);
    assert.ok(await waitFor(() => parse(cli(env, ["agent", "show", "sv1", "--json"]).stdout)?.state === "idle"));
    const envSv1 = envOf(root, port, { SWARM_DOOR: path.join(root, "agents", "sv1", ".door", "socket") });
    assert.equal(parse(cli(envSv1, ["me", "--json"]).stdout)?.name, "sv1");
    for (let k = 1; k <= 5; k++) {
      if (k === 1 || k === 3) cli(env, ["ask", "@sv1 Ping " + k, "--zone", "core"]);
      const pid = Number(fs.readFileSync(path.join(root, "state", "hub.pid"), "utf8").trim());
      if (pid > 1) { try { process.kill(pid, "SIGKILL"); } catch {} }
      await sleep(40);
      const up = cli(env, ["up"]);
      if (up.code === 5) assert.match(up.stderr, /resting|rest --off/i);
      else assert.equal(up.code, 0, up.stderr);
    }
    const meAfter = cli(envSv1, ["me", "--json"]);
    assert.equal(meAfter.code, 0, meAfter.stderr);
    assert.equal(parse(meAfter.stdout)?.name, "sv1");
    assert.equal(parse(cli(env, ["agent", "show", "sv1", "--json"]).stdout).shift, 1);
    assert.equal(cli(env, ["agent", "close", "sv1", "--json"], { timeout: 8000 }).code, 0);
  } finally {
    cli(env, ["down", "--agents"]);
  }
});
