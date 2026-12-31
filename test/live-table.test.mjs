import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatReportTable, runLive, sanitizeLine, helperReply, classifyOutcome } from "./live.mjs";

test("J5 H11 the expected helper word must reach a completed parent, never a partial stream", () => {
  const expected = "HELPER-OK-30AF";
  const helper = { ready: true, ended: { how: "done" }, said: expected + "\n" };
  for (const said of ["another answer", expected + "1", "X" + expected, expected.toLowerCase()])
    assert.equal(helperReply({ ...helper, said }, expected), false);
  assert.equal(helperReply({ ...helper, timedOut: true }, expected), false);
  assert.equal(helperReply(helper, expected), true);
  const row = { installed: true, ready: true, heard1: true, sandboxSwarm: true, taskHanded: true,
    helper: { ok: true, word: expected }, parentSaid: "Got " + expected + ".", ended: { how: "done" } };
  assert.equal(classifyOutcome(row), "pass");
  for (const patch of [{ ended: null }, { ended: { how: "stopped" } }, { timedOut: true }, { parentSaid: "thanks" },
    { parentSaid: expected + "-EXTRA" }, { helper: { ok: true } }]) {
    assert.notEqual(classifyOutcome({ ...row, ...patch }), "pass");
  }
  assert.match(formatReportTable([{ harness: "codex", status: "pass", ready: true }]), /provisional/);
});

test("H11 formatReportTable reports pass, experimental, not signed in, limit reached, and incomplete prices", () => {
  const table = formatReportTable([
    {
      harness: "codex", version: "0.180.0", model: "gpt-5.6-luna", status: "pass", verified: true,
      ready: true, heard1: true, sandboxSwarm: true, taskHanded: true,
      helper: { ok: true, harness: "pi", usage: { cost: 0.0001 } },
      resumeChecked: true, resumeOk: true, asksCount: 1, askedCount: 1,
      usage: { input: 200, read: 1000, write: 0, output: 50, cost: null, incompleteCost: true, count: 1 },
      ended: { how: "done" }, notes: "3 steps, 0 odd"
    },
    {
      harness: "claude", version: "2.1.358", model: "claude-haiku-5-5", status: "limit reached",
      ready: true, heard1: true, sandboxSwarm: false, taskHanded: false,
      helper: null, resumeChecked: false, resumeOk: false, asksCount: 0, askedCount: 0,
      usage: null, notes: "allowance:usage_limit_reached"
    },
    {
      harness: "dsh", version: "0.0.1", model: "deepseek-v4-flash", status: "experimental", experimental: true,
      ready: true, heard1: false, sandboxSwarm: false, taskHanded: false,
      helper: null, resumeChecked: false, resumeOk: false, asksCount: 0, askedCount: 0,
      usage: null, notes: "handshake only"
    },
    {
      harness: "qwen", version: "0.35.1", model: null, status: "not signed in",
      ready: false, heard1: false, sandboxSwarm: false, taskHanded: false,
      helper: null, resumeChecked: false, resumeOk: false, asksCount: 0, askedCount: 0,
      usage: null, notes: "API key missing"
    }
  ]);

  assert.match(table, /\| codex \| 0\.180\.0 \| gpt-5\.6-luna \| pass \|/);
  assert.match(table, /\| claude \| 2\.1\.358 \| claude-haiku-5-5 \| limit reached \|/);
  assert.match(table, /\| dsh \| 0\.0\.1 \| deepseek-v4-flash \| experimental \|/);
  assert.match(table, /\| qwen \| 0\.35\.1 \| - \| not signed in \|/);
  assert.match(table, /incomplete — unknown price on: codex/);
  assert.match(table, /No account \/ not signed in here: qwen/);
  assert.match(table, /Account allowance reached here: claude/);
  assert.match(table, /Experimental \/ unverified conversation: dsh/);
});

test("H11 sanitizeLine strips home paths, hostnames, emails, account IDs and keys while preserving JSON protocol", () => {
  const sample = JSON.stringify({
    email: "alice@example.org",
    home: "/Users/secretuser/work/proj",
    host: "devbox.local",
    orgId: "6052a6ee-9faf-434f-a12f-dfcc584e380c",
    key: "sk-ant-1234567890abcdef1234567890",
    tokens: { input: 42, output: 11 }
  });
  const cleaned = sanitizeLine(sample, { tmpRoot: "/tmp/live-1", homeDir: "/Users/secretuser", hostname: "devbox.local" });
  const parsed = JSON.parse(cleaned);
  assert.equal(parsed.email, "user@example.com");
  assert.equal(parsed.home, "/Users/name/work/proj");
  assert.equal(parsed.host, "host.local");
  assert.equal(parsed.orgId, "acct-redacted");
  assert.equal(parsed.key, "REDACTED_KEY");
  assert.deepEqual(parsed.tokens, { input: 42, output: 11 });
});

test("J5 H11 offline play run verifies start, [#1] receipt, asks approval, sandbox swarm, task hand, helper, and resume", { timeout: 15000 }, async () => {
  const rows = [];
  const out = await runLive({ harnesses: ["play"], timeoutMs: 10_000, helperTimeoutMs: 10_000, checkResume: true,
    onResult: row => rows.push(row) });
  assert.equal(rows.length, 1);
  assert.equal(rows[0], out.table.split("\n")[2]);
  assert.equal(out.results.length, 1);
  const r = out.results[0];
  assert.equal(r.status, "pass", JSON.stringify(r));
  assert.equal(r.ready, true);
  assert.equal(r.heard1, true);
  assert.equal(r.sandboxSwarm, true);
  assert.equal(r.taskHanded, true);
  assert.equal(r.helper?.ok, true);
  assert.equal(r.resumeOk, true);
  assert.equal(r.asksCount, 1);
  assert.equal(r.askedCount, 1);
  assert.match(out.table, /\| play \| 1 \| play \| pass \| yes \| yes \| yes \| yes \| yes \(-> play\) \| yes \| 1\/1 \|/);
});
