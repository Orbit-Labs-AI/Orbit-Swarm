import "../home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cli, envOf, freePort, makeTemp, parse, waitFor, writeMockAcp } from "../session-way-help.mjs";

test("J5.2 J5.3 J5.7 J5.8 J5.9 E2-E4 K1.1: ACP add/try/cross-harness, sync limits, helper floor, wakeup re-trial, allowance handover", async t => {
  const tmp = makeTemp(t, "sw-acp-");
  const root = path.join(tmp, "deep-home-dir-for-socket-fallback", "h");
  const binDir = path.join(tmp, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const mockPath = path.join(binDir, "mock-acp");
  writeMockAcp(mockPath, "1.0.0");
  const port = await freePort();
  const env = envOf(root, port, { PATH_EXTRA: binDir });

  try {
    assert.equal(cli(env, ["up"]).code, 0);
    assert.equal(cli(env, ["set", "dispatch", "false"]).code, 0);
    assert.equal(cli(env, ["zone", "open", "core", "Core"]).code, 0);
    assert.equal(cli(env, ["zone", "open", "core.secret", "Secret", "--isolated"]).code, 0);
    assert.equal(cli(env, ["zone", "open", "denyz", "Deny"]).code, 0);

    // J5.2: missing ACP field names exact field; add auto-runs check + free trial on bare program
    const badFile = path.join(tmp, "bad.json");
    fs.writeFileSync(badFile, JSON.stringify({ v: 1, id: "badacp", name: "Bad", speaks: "acp", start: ["acp"] }));
    const badRes = cli(env, ["harness", "add", badFile, "--json"]);
    assert.equal(badRes.code, 2);
    assert.match(badRes.stderr, /invalid or missing ACP field: program/);

    const acpFile = path.join(tmp, "myacp.json");
    fs.writeFileSync(acpFile, JSON.stringify({
      v: 1, id: "myacp", name: "My Mock ACP", about: "Local test ACP.",
      program: "mock-acp", version: ["--version"], speaks: "acp", start: ["acp"],
      usage: "turn", keeps: ["asks"], home: "https://example.org", install: "echo ok"
    }));
    const addRes = cli(env, ["harness", "add", acpFile, "--json"]);
    assert.equal(addRes.code, 0, addRes.stderr);
    assert.equal(parse(addRes.stdout).steps?.every(s => s.ok), true);

    const spendRes = cli(env, ["harness", "try", "myacp", "--model", "mock-m1", "--spend", "--json"]);
    assert.equal(spendRes.code, 0, spendRes.stderr);
    const spent = parse(spendRes.stdout);
    assert.equal(spent.state, "good");
    assert.equal(spent.steps.length, 7);
    assert.equal(spent.steps.every(s => s.ok), true);

    // J5.3 & E2-E4 & J5.8: synchronous 409 refusal for unenforceable mandatory tools.deny & isolation
    assert.equal(cli(env, ["write", "denyz:/kit/tools/noedit.json", "--text", JSON.stringify({ name: "noedit", must: true, deny: ["edit"] })]).code, 0);
    assert.equal(parse(cli(env, ["agent", "start", "Denied", "--zone", "denyz", "--name", "dp1", "--harness", "play", "--json"]).stderr)?.status, 409);
    assert.equal(cli(env, ["agent", "show", "dp1", "--json"]).code, 3);
    assert.equal(parse(cli(env, ["agent", "start", "Isolated", "--zone", "core.secret", "--name", "ip1", "--harness", "play", "--json"]).stderr)?.status, 409);
    assert.equal(cli(env, ["agent", "show", "ip1", "--json"]).code, 3);

    // J5.3: cross-harness play parent -> myacp helper delivers result once; 8 concurrent helpers succeed & 9th returns 429 (zero 500)
    assert.equal(cli(env, ["agent", "start", "Parent", "--zone", "core", "--name", "par1", "--harness", "play", "--json"]).code, 0);
    assert.ok(await waitFor(() => parse(cli(env, ["agent", "show", "par1", "--json"]).stdout)?.state === "idle"));
    const envPar = envOf(root, port, { PATH_EXTRA: binDir, SWARM_DOOR: path.join(root, "agents", "par1", ".door", "socket") });
    assert.equal(cli(envPar, ["agent", "start", "Cross helper", "--zone", "core", "--name", "hlp1", "--harness", "myacp", "--json"]).code, 0);
    const inboxHit = await waitFor(() => {
      const msgs = parse(cli(envPar, ["inbox", "--json"]).stdout);
      return (Array.isArray(msgs) ? msgs : msgs?.rows ?? []).find(m => m.from === "hlp1" && m.type === "result");
    });
    assert.ok(inboxHit?.text.includes("Hello from MockACP!"));

    // K1.1 & J5.8: unpriced session reports cost: null (never 0), hit, lacks, waits
    const hlpShow = parse(cli(env, ["agent", "show", "hlp1", "--json"]).stdout);
    assert.equal(hlpShow.cost, null);
    assert.ok(hlpShow.unpriced >= 1 && Array.isArray(hlpShow.lacks) && Array.isArray(hlpShow.waits) && "hit" in hlpShow);

    // Open 7 more helpers on par1 (total 8 active) and confirm 9th hits 429 without 500
    const codes = [];
    let ninthErr = null;
    for (let i = 2; i <= 9; i++) {
      const r = cli(envPar, ["agent", "start", "H" + i, "--zone", "core", "--name", "ph" + i, "--harness", "play", "--json"]);
      codes.push(r.code);
      if (i === 9) ninthErr = parse(r.stderr);
    }
    assert.deepEqual(codes, [0, 0, 0, 0, 0, 0, 0, 6]);
    assert.equal(ninthErr?.status, 429);
    assert.equal(cli(env, ["agent", "close", "ph2", "ph3", "ph4", "ph5", "ph6", "ph7", "ph8"]).code, 0);

    // J5.9: sleep (asleep: true), upgrade binary version & mtime, wakeup re-trials automatically
    assert.equal(cli(env, ["set", "sleepAfter", "0.01"]).code, 0);
    assert.equal(cli(env, ["agent", "start", "Sleep upgrade", "--zone", "core", "--name", "slp1", "--harness", "myacp", "--json"]).code, 0);
    assert.ok(await waitFor(() => parse(cli(env, ["agent", "show", "slp1", "--json"]).stdout)?.asleep === true, 15000, 120));
    writeMockAcp(mockPath, "2.0.0");
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(mockPath, future, future);
    assert.equal(cli(env, ["ask", "@slp1 Wake after upgrade", "--zone", "core"]).code, 0);
    assert.ok(await waitFor(() => {
      const s = parse(cli(env, ["agent", "show", "slp1", "--json"]).stdout);
      return s?.shift >= 2 && s?.turns >= 2;
    }));
    const hRow = parse(cli(env, ["harness", "list", "--all", "--json"]).stdout).find(h => h.id === "myacp");
    assert.equal(hRow?.version, "2.0.0");
    assert.equal(hRow?.state, "good");

    // J5.7: allowance fault with alternate good account hands over automatically
    const hDir = path.join(root, "agents", "j57ho");
    fs.mkdirSync(hDir, { recursive: true });
    fs.writeFileSync(path.join(hDir, "story.json"), JSON.stringify([
      { fail: "usage_limit_reached: quota exhausted, resets at " + new Date(Date.now() + 600_000).toISOString() }
    ]));
    assert.equal(cli(env, ["set", "sleepAfter", "10"]).code, 0);
    assert.equal(cli(env, ["agent", "start", "Allowance handover", "--zone", "core", "--name", "j57ho", "--harness", "play", "--json"]).code, 0);
    const handed = await waitFor(() => {
      const old = parse(cli(env, ["agent", "show", "j57ho", "--json"]).stdout);
      const next = parse(cli(env, ["agent", "show", "j57ho-2", "--json"]).stdout);
      return old?.state === "closed" && old?.after === "j57ho-2" && next?.harness === "myacp" && next?.state === "idle" ? next : null;
    });
    assert.equal(handed?.root, "j57ho");

    const troubles = parse(cli(env, ["trouble", "list", "--json"]).stdout);
    const tRows = Array.isArray(troubles) ? troubles : troubles?.rows ?? [];
    assert.equal(tRows.filter(r => r.class === "hub").length, 0);
  } finally {
    cli(env, ["down", "--agents"]);
  }
});
