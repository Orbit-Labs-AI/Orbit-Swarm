import "../home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cli, cliAsync, envOf, freePort, httpReq, makeTemp, parse, waitFor } from "../session-way-help.mjs";

test("J5.4 J5.6 J5.7 A6.1 S30 J6.1-J6.2: enter auto-detect, asks answered+permit, reset resume, said cursor/redaction, ceiling, key/pi codes", async t => {
  const tmp = makeTemp(t, "sw-ops-");
  const root = path.join(tmp, "h");
  const port = await freePort();
  const env = envOf(root, port);
  const door = path.join(root, "state", "door", "hub.sock");

  try {
    assert.equal(cli(env, ["up"]).code, 0);
    assert.equal(cli(env, ["set", "dispatch", "false"]).code, 0);
    assert.equal(cli(env, ["zone", "open", "core", "Core"]).code, 0);

    // J5.4: native launcher help & CODEX_THREAD_ID auto-detect
    const codexHelp = cli(env, ["codex", "--help"]);
    assert.equal(codexHelp.code, 0);
    assert.match(codexHelp.stdout, /Start a new managed conversation in codex's native/);
    const codexDir = path.join(root, ".codex", "sessions", "2026", "12", "31");
    fs.mkdirSync(codexDir, { recursive: true });
    const talkId = "019c0000-0000-7000-8000-000000000042";
    fs.writeFileSync(path.join(codexDir, `rollout-2026-12-31T10-00-00-${talkId}.jsonl`), JSON.stringify({ type: "session_meta", payload: { id: talkId, cwd: root } }) + "\n");
    const enterRes = cli(envOf(root, port, { CODEX_THREAD_ID: talkId }), ["enter", "--zone", "core", "--name", "own1", "--json"]);
    assert.equal(enterRes.code, 0, enterRes.stderr);
    const taskId = parse(cli(env, ["task", "add", "Own work", "--zone", "core", "--json"]).stdout).id;
    const envOwn = envOf(root, port, { SWARM_DOOR: parse(enterRes.stdout).door, CODEX_THREAD_ID: talkId });
    assert.equal(cli(envOwn, ["task", "take", taskId, "--json"]).code, 0);
    assert.equal(cli(envOwn, ["leave", "done", "--json"]).code, 0);
    assert.equal(parse(cli(env, ["task", "show", taskId, "--json"]).stdout).state, "ready");

    // J5.6: structured ask grants --for zone + records answered timestamp; plain string stays ["once","no"]
    const askDir = path.join(root, "agents", "ask1");
    fs.mkdirSync(askDir, { recursive: true });
    const ws = path.join(root, "tmp", "ask1");
    fs.writeFileSync(path.join(askDir, "story.json"), JSON.stringify([
      { ask: { what: "Run structured printf", tool: "exec", detail: { executable: "/usr/bin/printf", workspace: ws, argv: ["ok"], options: {}, shell: false } }, say: "ok-struct" },
      { ask: "Run raw shell", say: "ok-shell" }
    ]));
    assert.equal(cli(env, ["agent", "start", "Ask test", "--zone", "core", "--name", "ask1", "--harness", "play", "--json"]).code, 0);
    const firstAsk = await waitFor(() => parse(cli(env, ["agent", "asks", "--json"]).stdout)?.find(a => a.session === "ask1"));
    assert.deepEqual(firstAsk.choices, ["once", "session", "zone", "no"]);
    const granted = cli(env, ["agent", "allow", "ask1", "--ask", firstAsk.id, "--for", "zone", "--json"]);
    assert.equal(granted.code, 0, granted.stderr);
    assert.ok(parse(granted.stdout).permit >= 1);
    const answeredRow = parse(cli(env, ["agent", "asks", "--all", "--json"]).stdout).find(a => a.session === "ask1" && a.id === firstAsk.id);
    assert.ok(Number.isFinite(answeredRow?.answered) && answeredRow.answered >= answeredRow.at);
    assert.equal(cli(env, ["ask", "@ask1 Trigger shell ask", "--zone", "core"]).code, 0);
    const secondAsk = await waitFor(() => parse(cli(env, ["agent", "asks", "--json"]).stdout)?.find(a => a.session === "ask1" && a.id !== firstAsk.id));
    assert.deepEqual(secondAsk.choices, ["once", "no"]);
    assert.equal(cli(env, ["agent", "allow", "ask1", "--ask", secondAsk.id, "--for", "once", "--json"]).code, 0);
    assert.equal(cli(env, ["agent", "close", "ask1"]).code, 0);

    // J5.7: allowance fault without alternate account resumes after reset without spurious session.progress
    const resetIso = new Date(Date.now() + 5 * 60_000).toISOString();
    const aDir = path.join(root, "agents", "j57r");
    fs.mkdirSync(aDir, { recursive: true });
    fs.writeFileSync(path.join(aDir, "story.json"), JSON.stringify([
      { fail: "usage_limit_reached: quota exhausted, resets at " + resetIso },
      { say: "resumed-after-reset" }
    ]));
    assert.equal(cli(env, ["agent", "start", "Allowance reset", "--zone", "core", "--name", "j57r", "--harness", "play", "--json"]).code, 0);
    const waiting = await waitFor(() => {
      const s = parse(cli(env, ["agent", "show", "j57r", "--json"]).stdout);
      return s?.state === "waiting" && s?.why === "allowance" ? s : null;
    });
    assert.ok(waiting);
    assert.equal(waiting.history.some(e => e.kind === "session.progress"), false);
    assert.equal(cli(env, ["demo", "clock", "+20m", "--json"]).code, 0);
    const resumed = await waitFor(() => {
      const s = parse(cli(env, ["agent", "show", "j57r", "--json"]).stdout);
      return s?.state === "idle" && s?.turns >= 2 ? s : null;
    });
    assert.ok(resumed);
    assert.equal(resumed.why, undefined);

    // A6.1: live /api/said unwithheld text, opaque signed next cursor, non-owner path redaction
    const pWork = parse(cli(env, ["program", "add", "pwork", "--zone", "core", "--right", "work", "--json"]).stdout);
    assert.equal(cli(env, ["agent", "start", "Said check", "--zone", "core", "--name", "a6a", "--harness", "play", "--json"]).code, 0);
    assert.ok(await waitFor(() => parse(cli(env, ["agent", "show", "a6a", "--json"]).stdout)?.state === "idle"));
    const said0 = (await httpReq({ socketPath: door }, "GET", "/api/said?id=a6a")).json;
    assert.ok(typeof said0.next === "string" && said0.next.includes("."));
    assert.equal((await httpReq({ socketPath: door }, "POST", "/do/ask", { key: "a6-1", args: { text: "@a6a Live probe!", zone: "core" } })).status, 200);
    const saidNext = await waitFor(async () => {
      const r = (await httpReq({ socketPath: door }, "GET", "/api/said?id=a6a&page=" + encodeURIComponent(said0.next))).json;
      return r?.facts?.length > 0 ? r : null;
    });
    assert.ok(saidNext.facts.some(f => f.kind === "said" && f.text.includes("Live probe!")));
    assert.equal(saidNext.facts.some(f => f.text.includes("Message withheld")), false);
    const workSaid = (await httpReq({ socketPath: pWork.door }, "GET", "/api/said?id=a6a")).json;
    assert.equal(workSaid.facts.some(f => f.text.includes(root)), false);
    assert.equal(workSaid.facts.some(f => f.text.includes("<local-path>")), true);
    assert.equal((await httpReq({ socketPath: door }, "GET", "/api/said?id=a6a&page=tampered.sig")).status, 400);

    // S30: live ceiling pauses to held on turn 2, refuses go without --more, resumes with --more 2
    assert.equal(cli(env, ["set", "ceiling", JSON.stringify({ cost: 20, turns: 2, hours: 8 })]).code, 0);
    assert.equal(cli(env, ["agent", "start", "Ceiling check", "--zone", "core", "--name", "c2", "--harness", "play", "--json"]).code, 0);
    assert.ok(await waitFor(() => parse(cli(env, ["agent", "show", "c2", "--json"]).stdout)?.state === "idle"));
    assert.equal(cli(env, ["ask", "@c2 Turn 2", "--zone", "core"]).code, 0);
    assert.ok(await waitFor(() => parse(cli(env, ["agent", "show", "c2", "--json"]).stdout)?.state === "held"));
    assert.equal(parse(cli(env, ["agent", "go", "c2", "--json"]).stderr)?.status, 409);
    assert.equal(cli(env, ["agent", "go", "c2", "--more", "2", "--json"]).code, 0);
    assert.ok(await waitFor(() => {
      const s = parse(cli(env, ["agent", "show", "c2", "--json"]).stdout);
      return s?.state === "idle" && s?.turns >= 3;
    }));

    // J6.1 / J6.2: clean typed Problem JSON (no 500 broken, no internal fields)
    const kEmpty = await cliAsync(env, ["key", "add", "custom", "--name", "ke", "--url", "http://127.0.0.1:9/ok", "--store", "file", "--unchecked", "--json"], { input: "\n" });
    assert.equal(kEmpty.code, 2);
    const kEmptyJson = parse(kEmpty.stderr);
    assert.ok([400, 422].includes(kEmptyJson.status) && !("pattern" in kEmptyJson));

    const piDrop = cli(env, ["pi", "drop", "--json"]);
    assert.equal(piDrop.code, 3);
    assert.deepEqual(Object.keys(parse(piDrop.stderr)).sort(), ["error", "say", "status"]);
    assert.equal(parse(piDrop.stderr).status, 404);

    const piBad = cli(env, ["pi", "install", "--from", path.join(tmp, "no-such-mirror"), "--json"]);
    assert.equal(piBad.code, 3);
    assert.equal(parse(piBad.stderr)?.status, 404);
  } finally {
    cli(env, ["down", "--agents"]);
  }
});
