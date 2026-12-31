// End-to-end tutorial & journey test for docs/guide/answer.{md,zh-CN.md} and S4-02, S5-02, S4-03, 26 S60.
import "../home.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { CODE } from "../../core/paths.mjs";
import { words as zhWords } from "../../surface/story.zh.mjs";

const runFile = promisify(execFile);
const BIN = path.join(CODE, "bin", "swarm");

function cleanEnv(extra) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:PI_|SWARM_|ORBIT_|REX_)/.test(key)) delete env[key];
  }
  return { ...env, SWARM_LANG: "en", SWARM_DEMO: "1", ...extra };
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function cli(env, args, { allowFail = false } = {}) {
  try {
    const res = await runFile(process.execPath, [BIN, ...args], { env, timeout: 25000 });
    return { code: 0, stdout: res.stdout, stderr: res.stderr };
  } catch (err) {
    if (allowFail) return { code: err.code ?? 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
    throw Object.assign(new Error(`swarm ${args.join(" ")} failed (${err.code}): ${err.stderr || err.stdout}`), { cause: err });
  }
}

async function waitFor(fn, { ms = 25000, step = 250 } = {}) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await new Promise(r => setTimeout(r, step));
  }
  return last;
}

async function enterPage(enterUrl) {
  const u = new URL(enterUrl);
  const origin = u.origin;
  const code = u.hash.slice(1);
  const enterRes = await fetch(origin + "/enter", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ code })
  });
  assert.equal(enterRes.status, 200, "POST /enter must succeed");
  const cookie = enterRes.headers.get("set-cookie").split(";")[0];
  const boot = await (await fetch(origin + "/api/boot", { headers: { cookie } })).json();
  const csrf = boot.answerToken;
  assert.ok(csrf, "boot must provide answerToken CSRF");
  return {
    origin,
    cookie,
    headers: { origin, cookie, "content-type": "application/json", "x-swarm-token": csrf }
  };
}

test("guide/answer.{md,zh-CN.md} & permission journey: fresh board CLI (S5-02, 26 S60, answer §§1/4/6/7)", { timeout: 60000 }, async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-gperm-"));
  const rootDir = path.join(base, "board"), home = path.join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  const port = await freePort();
  const env = cleanEnv({ HOME: home, SWARM_HOME: home, SWARM_ROOT: rootDir, SWARM_PORT: String(port) });

  t.after(async () => {
    await cli(env, ["down", "--agents"], { allowFail: true });
    fs.rmSync(base, { recursive: true, force: true });
  });

  await cli(env, ["up"]);
  await cli(env, ["zone", "open", "quay", "Harbour walk"]);

  // answer.md §6: halt zone & lift
  const halted = await cli(env, ["halt", "quay", "--why", "The ferry office changes its times"]);
  assert.match(halted.stdout, /halt #\d+ on zone\/quay/);
  const lifted = await cli(env, ["halt", "quay", "--off"]);
  assert.match(lifted.stdout, /lifted 1 halt/);

  // answer.md §7: bell set + bell show
  const bell = await cli(env, ["bell", "set", "--calls", "urgent", "--quiet", "22:30-08:00"]);
  assert.match(bell.stdout, /bell updated/i);
  const bellShow = await cli(env, ["bell", "show"]);
  assert.match(bellShow.stdout, /urgent/i);
  assert.match(bellShow.stdout, /22:30-08:00/);

  // S5-02: hub-only notice types refuse cleanly with valid alternatives (EN + ZH), never swarm need allow
  for (const type of ["permission", "spend", "send"]) {
    const bad = await cli(env, ["need", "decide", "Check", "--type", type, "--zone", "quay", "--why", "Need.", "--propose", "Allow."], { allowFail: true });
    assert.notEqual(bad.code, 0);
    assert.match(bad.stderr + bad.stdout, new RegExp(`only the hub may raise ${type} notices; use swarm need decide, act or read`));
    assert.doesNotMatch(bad.stderr + bad.stdout, /swarm need allow/);
  }
  const helpEn = await cli(env, ["help", "need"]);
  assert.match(helpEn.stdout, /--type\s+Agent-allowed notice type/);
  const helpZh = await cli({ ...env, SWARM_LANG: "zh" }, ["help", "need"]);
  assert.match(helpZh.stdout, /--type\s+允许手动发起的通知类型/);

  // 26 S60: CLI away seen BEFORE any prior browser visit or notice.seen still seeds bounds after +3h
  const away0 = JSON.parse((await cli(env, ["away", "--json"])).stdout);
  assert.ok(away0.watermark, "away must return a watermark");
  await cli(env, ["away", "seen", away0.watermark]);
  await cli(env, ["demo", "clock", "+3h"]);
  const bootAfter = JSON.parse((await cli(env, ["page", "boot", "--json"])).stdout);
  assert.ok(bootAfter.away && bootAfter.away.from === away0.to, "boot.away must be non-null after away seen + 3h with no prior visit: " + JSON.stringify(bootAfter.away));

  // answer.md §4: open a question notice, inspect with notice show, refuse non-TTY settle, settle via signed-in board page
  const raised = await cli(env, [
    "need", "decide", "Where should the walk start?",
    "--zone", "quay", "--why", "Two piers available.",
    "--option", "bay|Start at Bay|Level path beside blue rail",
    "--option", "cove|Start at Cove|Next to ticket office",
    "--recommend", "bay", "--because", "Level shore path."
  ]);
  const nid = /N(\d+)/.exec(raised.stdout)?.[1];
  assert.ok(nid, "need decide must open a notice: " + raised.stdout);
  const listed = await cli(env, ["notice", "list"]);
  assert.match(listed.stdout, /Where should the walk start/);
  const shown = await cli(env, ["notice", "show", "N" + nid]);
  assert.match(shown.stdout, /Where should the walk start/);

  // Non-interactive piped settle refuses (S132 human-proof boundary)
  const piped = await cli(env, ["settle", "N" + nid, "--yours", "--rev", "1"], { allowFail: true });
  assert.notEqual(piped.code, 0);
  assert.match(piped.stderr + piped.stdout, /local terminal or on the board/i);

  // Settle cleanly via signed-in local page (/enter#...) with 1s undo window
  await cli(env, ["set", "undoFor", "1"]);
  const opened = await cli(env, ["open", "--no-browser"]);
  const enterUrl = /http:\/\/(?:127\.0\.0\.1|localhost):\d+\/enter#\S+/.exec(opened.stdout)?.[0];
  assert.ok(enterUrl, "swarm open --no-browser must print /enter# URL: " + opened.stdout);
  const page = await enterPage(enterUrl);
  const res = await fetch(page.origin + "/do/settle", {
    method: "POST",
    headers: page.headers,
    body: JSON.stringify({ key: "yours-1", args: { id: "N" + nid, yours: true, rev: 1 } })
  });
  assert.equal(res.status, 200);
  const done = await waitFor(async () => {
    const n = await (await fetch(page.origin + "/api/notice?id=N" + nid, { headers: { cookie: page.cookie } })).json();
    return n.state === "settled" ? n : null;
  }, { ms: 8000, step: 250 });
  assert.ok(done, "notice must settle cleanly after undo window");
  assert.equal(done.how, "yours");
});

test("guide/answer.zh-CN.md live quay crew with play: S4-02 8s local-page permission settle and S4-03 clean N2 answer + pilot Bay choice", { timeout: 60000 }, async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-gquay-"));
  const rootDir = path.join(base, "board"), home = path.join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  const port = await freePort();
  const env = cleanEnv({ HOME: home, SWARM_HOME: home, SWARM_ROOT: rootDir, SWARM_PORT: String(port), SWARM_LANG: "zh" });

  t.after(async () => {
    await cli(env, ["down", "--agents"], { allowFail: true });
    fs.rmSync(base, { recursive: true, force: true });
  });

  await cli(env, ["up"]);
  await cli(env, ["set", "userLanguage", "zh"]);
  await cli(env, ["zone", "open", "quay", "海港步行"]);
  await cli(env, ["harness", "try", "play", "--model", "Play"]);
  fs.mkdirSync(path.join(rootDir, "agents", "ada"), { recursive: true });
  fs.writeFileSync(path.join(rootDir, "agents", "atlas.json"), JSON.stringify({ pace: 0, language: "zh" }));
  fs.writeFileSync(path.join(rootDir, "agents", "ada", "story.json"), JSON.stringify([{ ask: zhWords.quay.may }]));

  // Launch only the 4 lightweight quay play agents (ada, ben, cora, pilot)
  const taskOut = JSON.parse((await cli(env, ["task", "add", zhWords.crew.ada, "--type", "research", "--zone", "quay", "--json"])).stdout);
  await cli(env, ["agent", "start", zhWords.crew.ada, "--name", "ada", "--zone", "quay", "--harness", "play", "--task", taskOut.id]);
  await cli(env, ["agent", "start", zhWords.crew.ben, "--name", "ben", "--zone", "quay", "--harness", "play"]);
  await cli(env, ["agent", "start", zhWords.crew.cora, "--name", "cora", "--zone", "quay", "--harness", "play"]);
  await cli(env, ["agent", "start", zhWords.crew.pilot, "--name", "pilot", "--zone", "quay", "--harness", "play"]);

  const opened = await cli(env, ["open", "--no-browser"]);
  const enterUrl = /http:\/\/(?:127\.0\.0\.1|localhost):\d+\/enter#\S+/.exec(opened.stdout)?.[0];
  assert.ok(enterUrl, "swarm open --no-browser must print /enter# URL: " + opened.stdout);
  const page = await enterPage(enterUrl);

  // Wait for both N1 (permission from ada) and N2 (question from pilot)
  const notices = await waitFor(async () => {
    const res = await (await fetch(page.origin + "/api/notices", { headers: { cookie: page.cookie } })).json();
    const rows = res.rows ?? [];
    const perm = rows.find(n => n.type === "permission");
    const walk = rows.find(n => n.type === "question" && /湾口/.test(n.title ?? ""));
    return perm && walk ? { perm, walk } : null;
  }, { ms: 25000, step: 300 });
  assert.ok(notices, "quay play crew must raise both permission N1 and pilot question N2");

  // answer.zh-CN.md §3: swarm agent asks lists ada's live permission request
  const asks = await cli(env, ["agent", "asks"]);
  assert.match(asks.stdout, /ada/);

  // S4-02: press 允许这一次 on local signed-in page -> queued -> settles after real 8s undo window with zero returned error
  const sPerm = await fetch(page.origin + "/do/settle", {
    method: "POST",
    headers: page.headers,
    body: JSON.stringify({ key: "perm-1", args: { id: "N" + notices.perm.id, answer: "once", rev: notices.perm.rev } })
  });
  const sPermBody = await sPerm.json();
  assert.equal(sPerm.status, 200);
  assert.equal(sPermBody.pending, true, "browser settle must enter 8s undo queue");

  // S4-03: choose 从湾口出发 (bay) on N2 -> queued -> settles after 8s with clean Chinese reply & pilot announces 湾口
  const sWalk = await fetch(page.origin + "/do/settle", {
    method: "POST",
    headers: page.headers,
    body: JSON.stringify({ key: "walk-1", args: { id: "N" + notices.walk.id, answer: "bay", rev: notices.walk.rev } })
  });
  const sWalkBody = await sWalk.json();
  assert.equal(sWalk.status, 200);
  assert.equal(sWalkBody.pending, true);

  // Wait for both to settle past the real 8s undo window
  const bothSettled = await waitFor(async () => {
    const [p, w] = await Promise.all([
      fetch(page.origin + "/api/notice?id=N" + notices.perm.id, { headers: { cookie: page.cookie } }).then(r => r.json()),
      fetch(page.origin + "/api/notice?id=N" + notices.walk.id, { headers: { cookie: page.cookie } }).then(r => r.json())
    ]);
    return p.state === "settled" && w.state === "settled" ? { p, w } : null;
  }, { ms: 16000, step: 400 });
  assert.ok(bothSettled, "both N1 and N2 must settle cleanly after the 8s undo window");
  assert.equal(bothSettled.p.returned, undefined);
  assert.equal(bothSettled.p.did?.action, "agent.allow");

  // Verify user's reply message in Messages is clean Chinese without protocol wrapper
  const replyId = bothSettled.w.did?.letter;
  assert.ok(replyId, "N2 settlement must post answer message");
  const msgs = await (await fetch(page.origin + "/api/messages?limit=50", { headers: { cookie: page.cookie } })).json();
  const reply = (msgs.rows ?? []).find(m => m.id === replyId);
  assert.ok(reply, "answer message must appear in /api/messages");
  assert.equal(reply.text, "从湾口出发");
  assert.doesNotMatch(reply.text, /from user, answer to N|Chosen:|of bay and cove/);

  // Wait for pilot to announce the walk starting at 湾口 (NOT 小港)
  const pilotWalk = await waitFor(async () => {
    const m = await (await fetch(page.origin + "/api/messages?limit=50", { headers: { cookie: page.cookie } })).json();
    return (m.rows ?? []).find(row => row.from === "pilot" && /下午的步行：在/.test(row.text ?? ""));
  }, { ms: 15000, step: 400 });
  assert.ok(pilotWalk, "pilot must announce the afternoon walk after receiving the answer");
  assert.match(pilotWalk.text, /在湾口集合/);
  assert.doesNotMatch(pilotWalk.text, /在小港集合/);

  // answer.zh-CN.md §5: swarm say to @quay/*
  const said = await cli(env, ["say", "@quay/* 步行改在周六。"]);
  assert.match(said.stdout, /#\d+ to @quay\/\*/);
});
