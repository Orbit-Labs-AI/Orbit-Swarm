import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startAttempt, recover, owns, breached } from "../modules/run/attempt.mjs";
import { log } from "../modules/run/log.mjs";

const limits = { cores: 1, memory: 2, minutes: 5, disk: 1 };
const grant = { run: 17, lease: "local:12", epoch: [1, 2], ports: [41001], needs: limits };
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "attempt-")), timers = new Map();
  const hub = { now: () => 0, later(key, at, fn) { if (fn) timers.set(key, { at, fn }); else timers.delete(key); } };
  const launch = startAttempt(hub, grant, { root, signal: AbortSignal.timeout(15000) });
  t.after(async () => {
    await launch.drop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { launch, timers, root, manifest: path.join(root, "R17/1-2/place.json") };
}

test("C10 record ownership before the command and stop writers before releasing its place", async t => {
  const { launch, timers, manifest } = fixture(t);
  t.after(() => launch.drop());
  const place = { cwd: launch.folder, vars: {}, wrap: argv => argv };
  const result = await launch.exec(place, [process.execPath, "-e", `
    const row = JSON.parse(require("fs").readFileSync(process.argv[1]));
    if (!row.processes.some(p => p.pid === process.ppid && p.start)) process.exit(2);
    require("fs").writeFileSync("result", "test");
  `, manifest]);
  assert.equal(result.code, 0);
  assert.equal(fs.readFileSync(launch.folder + "/result", "utf8"), "test");
  await launch.drop();
  assert.equal(fs.existsSync(manifest), false);
  assert.equal(timers.size, 0);
});

test("C10 restart reconciles the lease and epoch; a reused pid never establishes ownership", async t => {
  const { launch, root, manifest } = fixture(t);
  const original = { pid: 9, start: "1", boot: "3", token: "this", uid: 5, group: 9 };
  assert.ok(owns(original, original));
  for (const key of Object.keys(original)) assert.equal(owns(original, { ...original, [key]: "changed" }), false);
  await assert.rejects(recover(root, { ...grant, lease: "local:13" }), /lease/);
  assert.ok(fs.existsSync(launch.folder));
  await recover(root, grant);
  await recover(root, grant);
  assert.equal(fs.existsSync(manifest), false);
});

test("C10 a launcher crash stops its recorded child without waiting on an orphaned output pipe", async t => {
  const { launch, manifest } = fixture(t);
  t.after(() => launch.drop());
  const place = { cwd: launch.folder, vars: {}, wrap: argv => argv };
  let pid;
  const cmd = [process.execPath, "-e", 'const w=require("fs").watch(".",()=>{}); console.log(process.pid);'];
  const ready = Promise.withResolvers();
  const pending = launch.exec(place, cmd, { output: (_, data) => {
    pid = Number(data.toString().trim());
    const [saved] = JSON.parse(fs.readFileSync(manifest)).processes;
    process.kill(saved.pid, "SIGKILL");
    ready.resolve(saved);
  } });
  const owner = await ready.promise;
  if (!owner.child) process.kill(pid, "SIGKILL");
  await assert.rejects(pending, /launcher lost/);
  assert.equal(owner.child?.pid, pid);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("C10 record container and private network intents outside the writable place before creating either", async t => {
  const { launch, manifest } = fixture(t);
  const net = launch.intent("network");
  const service = launch.intent("container");
  const record = JSON.parse(fs.readFileSync(manifest));
  assert.deepEqual(record.containers, [service]);
  assert.deepEqual(record.networks, [net]);
  const actions = [];
  await launch.drop(async (runtime, args) => {
    actions.push(args[0]);
    return { stdout: JSON.stringify([{ Id: "a".repeat(64), Config: { Labels: { "swarm.run": args.at(-1) } }, Labels: { "swarm.run": args.at(-1) } }]) };
  });
  assert.deepEqual(actions, ["inspect", "rm", "network", "network"]);
});

test("C10 five independent limits and a marked gap in a byte-bounded log", async t => {
  for (const [why, n] of Object.entries({ memory: 3, processes: 513, disk: 2 })) assert.equal(breached({ [why]: n }, limits), why);
  const { launch, timers } = fixture(t);
  t.after(() => launch.drop());
  const deadline = [...timers.values()].find(({ at }) => at === limits.minutes * 60000);
  deadline.fn();
  assert.equal(launch.signal.reason.why, "time");
  const output = log({ retain: 80, max: 110 });
  output.push(Buffer.from("a".repeat(48)));
  output.push(Buffer.from("b".repeat(54)));
  assert.equal(output.bytes, 102);
  assert.equal(output.cut, true);
  assert.ok(output.buffer().length <= 80);
  assert.match(output.buffer().toString(), /^a+\n.*cut.*\nb+$/);
  assert.throws(() => output.push(Buffer.alloc(9)), { why: "log" });
});
