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
  return { ...env, ...testOwnerEnv(), SWARM_LANG: "en", SWARM_DEMO: "1", ...extra };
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

async function waitFor(fn, { ms = 12000, step = 250 } = {}) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await new Promise(r => setTimeout(r, step));
  }
  return last;
}

test("guide/connect.md §2 & §5 and wiki/06 limits walk cleanly on a fresh board with play", { timeout: 60000 }, async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-gbud-"));
  trackFolder(base, t);
  const rootDir = path.join(base, "board"), home = path.join(base, "home");
  fs.mkdirSync(home, { recursive: true });
  const port = await freePort();
  const env = cleanEnv({ HOME: home, SWARM_HOME: home, SWARM_ROOT: rootDir, SWARM_PORT: String(port) });

  t.after(async () => {
    await cli(env, ["down", "--agents"], { allowFail: true });
    fs.rmSync(base, { recursive: true, force: true });
  });

  await cli(env, ["up"]);
  await cli(env, ["zone", "open", "ledger", "Ledger kit"]);

  // 1. Trial with capitalized Play (connect.md §2 / S5-01)
  const tried = await cli(env, ["harness", "try", "play", "--model", "Play", "--spend"]);
  assert.match(tried.stdout, /good|passed/i);

  // 2. Day budget $0 blocks cleanly with ONE For you notice (never silent)
  await cli(env, ["set", "dayBudget", "$0"]);
  await cli(env, ["order", "Add a budget check helper", "--zone", "ledger"]);
  const shownZero = await cli(env, ["dispatch", "show", "T1"]);
  assert.match(shownZero.stdout, /\$0|day's budget/i);
  const zeroNotice = await waitFor(async () => {
    const out = await cli(env, ["notice", "list", "--state", "open", "--json"]);
    const rows = JSON.parse(out.stdout).rows ?? [];
    return rows.find(n => String(n.source ?? n.cause ?? "").startsWith("dispatch:day"));
  });
  assert.ok(zeroNotice, "expected one For you notice for $0 dayBudget");

  // 3. Raising dayBudget to $20 reveals unpriced Play usage with ONE For you notice
  await cli(env, ["set", "dayBudget", "$20"]);
  const priceNotice = await waitFor(async () => {
    const out = await cli(env, ["notice", "list", "--state", "open", "--json"]);
    const rows = JSON.parse(out.stdout).rows ?? [];
    return rows.find(n => String(n.source ?? n.cause ?? "").startsWith("dispatch:price"));
  });
  assert.ok(priceNotice, "expected one For you notice for unpriced Play usage");
  assert.match(priceNotice.why ?? priceNotice.title ?? "", /price set/i);

  // 4. Setting price with lowercase 'play' rebooks capitalized 'Play' turns and settles the notice
  const priced = await cli(env, ["price", "set", "play", "--input", "1", "--read", "0.1", "--write", "1", "--output", "2", "--since", "2026-01-01", "--json"]);
  assert.ok(JSON.parse(priced.stdout).turns >= 1, "lowercase play must rebook Play turns");
  const cleared = await waitFor(async () => {
    const out = await cli(env, ["notice", "list", "--state", "open", "--json"]);
    const rows = JSON.parse(out.stdout).rows ?? [];
    return !rows.some(n => String(n.source ?? n.cause ?? "").startsWith("dispatch:price"));
  });
  assert.equal(cleared, true, "dispatch:price notice must settle once price is set");

  // 5. connect.md §5: harness set --most 2 lowers account width immediately
  await cli(env, ["harness", "set", "play", "--most", "2"]);
  const acct = JSON.parse((await cli(env, ["resource", "show", "here/play", "--json"])).stdout);
  assert.equal(acct.have.jobs, 2);
  assert.equal(acct.width.places, 2);

  // 6. wiki/06: ceiling setting is visible in setting list and help price set describes --read accurately
  const settings = await cli(env, ["setting", "list", "ceiling"]);
  assert.match(settings.stdout, /ceiling/);
  const helpPrice = await cli(env, ["help", "price", "set"]);
  assert.match(helpPrice.stdout, /cache/i);
});
