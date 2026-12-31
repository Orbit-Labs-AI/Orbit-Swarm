import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { CODE } from "../../core/paths.mjs";

const runFile = promisify(execFile);
const BIN = path.join(CODE, "bin", "swarm");

function cleanEnv(extra) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:PI_|SWARM_|ORBIT_|REX_)/.test(key)) delete env[key];
  }
  return { ...env, SWARM_LANG: "en", ...extra };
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

  // Colleague starts bare board, stops it, and joins cleanly (S3-02)
  await cli(colEnv, ["up"]);
  await cli(colEnv, ["down"]);
  const joined = await cli(colEnv, ["join", inviteCode, "--name", "laptop", "--store", "file"]);
  assert.match(joined.stdout, /swarm member allow/);
  assert.match(joined.stdout, /swarm up/);
  const digits = /(\d{3} \d{3})/.exec(joined.stdout)?.[1];
  assert.ok(digits, "missing 6-digit code: " + joined.stdout);

  // Wrong code exits non-zero (4); pasted space-formatted digits succeed (S3-04)
  const wrong = digits === "000 000" ? "111 111" : "000 000";
  const badAllow = await cli(invEnv, ["member", "allow", "mara.laptop", wrong], { allowFail: true });
  assert.equal(badAllow.code, 4);
  await cli(invEnv, ["member", "allow", "mara.laptop", digits]);

  // 3. Colleague runs swarm up, lists zones and members (sees owner), and tries forbidden command (403, not typo)
  await cli(colEnv, ["up"]);
  let zonesOut = "";
  for (let i = 0; i < 30; i++) {
    const r = await cli(colEnv, ["zone", "list"], { allowFail: true });
    if (r.code === 0 && r.stdout.includes("harbour")) { zonesOut = r.stdout; break; }
    await new Promise(r => setTimeout(r, 150));
  }
  assert.match(zonesOut, /harbour/);

  const members = await cli(colEnv, ["member", "list"]);
  assert.match(members.stdout, /user/);
  assert.match(members.stdout, /mara/);

  // Forbidden command returns exit 4 (right), not exit 2 (unknown/typo guess) (S3-07)
  const denied = await cli(colEnv, ["set", "dayBudget", "$20"], { allowFail: true });
  assert.equal(denied.code, 4);
  assert.match(denied.stderr, /admin/i);

  // Colleague requests lead right (actionable allow notice) (S3-09)
  const reqRes = await cli(colEnv, ["member", "request", "lead", "--zone", "harbour", "--json"]);
  const reqNotice = JSON.parse(reqRes.stdout).notice;
  const noticeShow = await cli(invEnv, ["notice", "show", "N" + reqNotice, "--json"]);
  assert.equal(JSON.parse(noticeShow.stdout).form, "allow");

  // 4. Inviter grants lead, colleague can now run member who harbour (S3-05)
  await cli(invEnv, ["member", "grant", "mara", "lead", "--zone", "harbour"]);
  const whoOut = await cli(colEnv, ["member", "who", "harbour"]);
  assert.match(whoOut.stdout, /mara/);

  // 5. Inviter cuts mara with reason; mara sees reason, unlinks with server leave, and inviter closes public entrance (S3-08)
  await cli(invEnv, ["member", "cut", "mara", "The survey is over"]);
  let cutReply;
  for (let i = 0; i < 30; i++) {
    cutReply = await cli(colEnv, ["zone", "list"], { allowFail: true });
    if (cutReply.code === 4 && /The survey is over/.test(cutReply.stderr)) break;
    await new Promise(r => setTimeout(r, 150));
  }
  assert.equal(cutReply.code, 4);
  assert.match(cutReply.stderr, /The survey is over/);
  assert.match(cutReply.stderr, /swarm server leave/);

  await cli(colEnv, ["down"]);
  const left = await cli(colEnv, ["server", "leave"]);
  assert.match(left.stdout, /Disconnected mara\.laptop/);

  await cli(invEnv, ["public", "off"]);
});
