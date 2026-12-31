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
import { testOwnerEnv, trackFolder } from "../cleanup.mjs";

const runFile = promisify(execFile);
const BIN = path.join(CODE, "bin", "swarm");

function cleanEnv(extra) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:PI_|SWARM_|ORBIT_|REX_)/.test(key)) delete env[key];
  }
  return { ...env, ...testOwnerEnv(), SWARM_LANG: "en", ...extra };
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

test("guide/invite.md colleague journey runs word for word on fresh isolated boards", { timeout: 60000 }, async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-gcol-"));
  trackFolder(base, t);
  const invRoot = path.join(base, "inv"), colRoot = path.join(base, "col"), home = path.join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  const invPort = await freePort(), pubPort = await freePort(), colPort = await freePort();
  const invEnv = cleanEnv({ HOME: home, SWARM_HOME: home, SWARM_ROOT: invRoot, SWARM_PORT: String(invPort) });
  const colEnv = cleanEnv({ HOME: home, SWARM_HOME: home, SWARM_ROOT: colRoot, SWARM_PORT: String(colPort) });

  t.after(async () => {
    await cli(colEnv, ["down", "--agents"], { allowFail: true });
    await cli(invEnv, ["down", "--agents"], { allowFail: true });
    fs.rmSync(base, { recursive: true, force: true });
  });

  // 1. Inviter opens board, zone, and public entrance using tls://HOST:PORT (omitting --port)
  await cli(invEnv, ["up"]);
  await cli(invEnv, ["zone", "open", "harbour", "Harbour map"]);
  await cli(invEnv, ["public", "on", `tls://127.0.0.1:${pubPort}`, "--bind", "127.0.0.1"]);
  const pubShow = await cli(invEnv, ["public", "show", "--json"]);
  assert.equal(JSON.parse(pubShow.stdout).port, pubPort);

  // 2. Inviter invites mara with --confirm, colleague joins after bare start + swarm down
  const invRes = await cli(invEnv, ["member", "invite", "mara", "--zone", "harbour", "--right", "work", "--confirm", "--json"]);
  const inviteCode = JSON.parse(invRes.stdout).code;
  assert.match(inviteCode, /^swarm1-/);

  // Uppercase device name fails with clear lowercase-name guidance (S6-06)
  const badName = await cli(colEnv, ["join", inviteCode, "--name", "raceA", "--store", "file"], { allowFail: true });
  assert.equal(badName.code, 2);
  assert.match(badName.stderr, /lowercase letter/i);

  // Colleague starts bare board, stops it, and joins cleanly (S3-02)
  await cli(colEnv, ["up"]);
  await cli(colEnv, ["down"]);
  const joined = await cli(colEnv, ["join", inviteCode, "--name", "laptop", "--store", "file"]);
  assert.match(joined.stdout, /swarm member allow/);
  assert.match(joined.stdout, /swarm up/);
  const digits = /(\d{3} \d{3})/.exec(joined.stdout)?.[1];
  assert.ok(digits, "missing 6-digit code: " + joined.stdout);

  // Colleague boots while waiting: swarm me reports waiting state, not owner (S6-04)
  await cli(colEnv, ["up"]);
  const waitMe = await cli(colEnv, ["me"]);
  assert.match(waitMe.stdout, /Waiting for confirmation/i);

  // Wrong code exits non-zero (4); pasted space-formatted digits succeed (S3-04)
  const wrong = digits === "000 000" ? "111 111" : "000 000";
  const badAllow = await cli(invEnv, ["member", "allow", "mara.laptop", wrong], { allowFail: true });
  assert.equal(badAllow.code, 4);
  await cli(invEnv, ["member", "allow", "mara.laptop", digits]);

  // 3. Colleague connects, lists zones/members, checks help/server show/budget (S3-05, S6-01, S6-06)
  let zonesOut = "";
  for (let i = 0; i < 40; i++) {
    const r = await cli(colEnv, ["zone", "list"], { allowFail: true });
    if (r.code === 0 && r.stdout.includes("harbour")) { zonesOut = r.stdout; break; }
    await new Promise(r => setTimeout(r, 150));
  }
  assert.match(zonesOut, /harbour/);

  const members = await cli(colEnv, ["member", "list"]);
  assert.match(members.stdout, /user/);
  assert.match(members.stdout, /mara/);

  // help server leave, member server show, and help zone open right (S6-01, S6-06)
  assert.match((await cli(colEnv, ["help", "server", "leave"])).stdout, /Unlink this member device/i);
  assert.match((await cli(colEnv, ["server", "show"])).stdout, /mara\.laptop/);
  assert.match((await cli(colEnv, ["help", "zone", "open"])).stdout, /^Right: work$/m);

  // Forbidden set dayBudget returns exit 4 hinting swarm member budget; personal budget works (S3-07, S6-06)
  const denied = await cli(colEnv, ["set", "dayBudget", "$20"], { allowFail: true });
  assert.equal(denied.code, 4);
  assert.match(denied.stderr, /admin/i);
  assert.match(denied.stderr, /swarm member budget/i);
  assert.match((await cli(colEnv, ["member", "budget", "$20"])).stdout, /\$20/);
  assert.match((await cli(colEnv, ["member", "budget"])).stdout, /\$20/);
  assert.match((await cli(colEnv, ["member", "budget", "--off"])).stdout, /No personal daily budget/i);

  // Same-right request is refused (exit 5); lead request refused by inviter notifies requester privately under For you (S6-02)
  const sameReq = await cli(colEnv, ["member", "request", "work", "--zone", "harbour"], { allowFail: true });
  assert.equal(sameReq.code, 5);
  const reqRes = await cli(colEnv, ["member", "request", "lead", "--zone", "harbour", "--json"]);
  const reqNotice = JSON.parse(reqRes.stdout).notice;
  const noticeShow = await cli(invEnv, ["notice", "show", "N" + reqNotice, "--json"]);
  assert.equal(JSON.parse(noticeShow.stdout).form, "allow");
  // Inviter refuses N via authenticated browser session (same path as Web UI For you)
  const link = new URL(JSON.parse((await cli(invEnv, ["open", "--no-browser", "--json"])).stdout).url);
  const enter = await fetch(link.origin + "/enter", {
    method: "POST",
    headers: { origin: link.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ code: link.hash.slice(1) })
  });
  assert.equal(enter.status, 200);
  const cookie = enter.headers.get("set-cookie").split(";")[0];
  const boot = await fetch(link.origin + "/api/boot", { headers: { cookie } }).then(r => r.json());
  const settleRes = await fetch(link.origin + "/do/settle", {
    method: "POST",
    headers: { origin: link.origin, cookie, "x-swarm-token": boot.answerToken, "Content-Type": "application/json" },
    body: JSON.stringify({ key: "refuse-req", args: { id: "N" + reqNotice, answer: "refuse", rev: 1 } })
  });
  assert.equal(settleRes.status, 200, await settleRes.clone().text());
  let replyNotice;
  for (let i = 0; i < 60; i++) {
    const nl = JSON.parse((await cli(colEnv, ["notice", "list", "--json"])).stdout);
    replyNotice = nl.rows.find(n => n.type === "access-reply");
    if (replyNotice) break;
    await new Promise(r => setTimeout(r, 200));
  }
  assert.ok(replyNotice, "expected private access-reply notice in requester For you");
  assert.match(replyNotice.title, /refused/i);

  // 4. Inviter grants lead, colleague can now run member who harbour (S3-05)
  await cli(invEnv, ["member", "grant", "mara", "lead", "--zone", "harbour"]);
  const whoOut = await cli(colEnv, ["member", "who", "harbour"]);
  assert.match(whoOut.stdout, /mara/);

  // Colleague runs connect --no-try before cut (S6-01 regression trigger)
  await cli(colEnv, ["connect", "--no-try"], { allowFail: true });

  // 5. Inviter cuts mara with reason; swarm me & CLI show cut reason + down && server leave; leave -> rejoin same SWARM_ROOT succeeds (S3-08, S6-01, S6-04)
  await cli(invEnv, ["member", "cut", "mara", "The survey is over"]);
  let cutReply;
  for (let i = 0; i < 30; i++) {
    cutReply = await cli(colEnv, ["zone", "list"], { allowFail: true });
    if (cutReply.code === 4 && /The survey is over/.test(cutReply.stderr)) break;
    await new Promise(r => setTimeout(r, 150));
  }
  assert.equal(cutReply.code, 4);
  assert.match(cutReply.stderr, /The survey is over/);
  assert.match(cutReply.stderr, /swarm down && swarm server leave/);
  const cutMe = await cli(colEnv, ["me"]);
  assert.match(cutMe.stdout, /Cut off/i);
  assert.match(cutMe.stdout, /The survey is over/);
  assert.match(cutMe.stdout, /swarm down && swarm server leave/);

  await cli(colEnv, ["down", "--agents"]);
  const left = await cli(colEnv, ["server", "leave"]);
  assert.match(left.stdout, /Disconnected mara\.laptop/);

  // Rejoin in the exact same SWARM_ROOT after connect --no-try + server leave (S6-01)
  const reinv = JSON.parse((await cli(invEnv, ["member", "invite", "mara", "--zone", "harbour", "--right", "work", "--json"])).stdout).code;
  const rejoined = await cli(colEnv, ["join", reinv, "--name", "laptop2", "--store", "file"]);
  assert.match(rejoined.stdout, /Joined as mara\.laptop2/);

  await cli(invEnv, ["public", "off"]);
});
