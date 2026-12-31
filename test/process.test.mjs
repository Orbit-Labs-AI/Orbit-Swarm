import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { root, kernel } from "./kernel.mjs";
import { empty, fact } from "../harness/shape.mjs";
import { UncertainIdentity } from "../host/identity.mjs";
import { start, alive, send, read, stop } from "../host/process.mjs";
import { trackProcess } from "./cleanup.mjs";

test("S35 sweep refuses another lease, a previous boot or a changed process identity", { timeout: 6000 }, async t => {
  const { sweep } = await import("../host/process.mjs");
  const folder = path.join(root, "sweep");
  const claim = await start({ folder, cwd: root, register: () => true,
    argv: [process.execPath, "-e", "process.stdin.resume()"] });
  trackProcess(claim, t, { folder });
  const saved = { ...claim, lease: "L1" };
  const prior = { ...saved, boot: "00000000-0000-0000-0000-000000000000" };
  assert.deepEqual(await sweep({ shift: prior }), { gone: true, uncertain: [] });
  assert.equal(alive(claim), true);
  for (const other of [{ lease: "L2" }, { boot: "old" }, { born: saved.born + 1 }]) {
    assert.deepEqual(await sweep({ lease: "L1", claims: [{ ...saved, ...other }] }), { gone: false, uncertain: [claim.pid] });
    assert.equal(alive(claim), true);
  }
  assert.deepEqual(await sweep({ shift: saved }), { gone: true, uncertain: [] });
  assert.equal(alive(claim), false);
  assert.deepEqual(await sweep({ lease: "L1", claims: [saved] }), { gone: true, uncertain: [] });
});

test("S100 single-PID claims target only the escaped grandchild PID without signalling its process group", { timeout: 6000 }, async t => {
  const { spawn } = await import("node:child_process");
  const { identity, alive: isAlive, leaseGroups } = await import("../host/identity.mjs");
  const { sweep } = await import("../host/process.mjs");
  const lease = "L-single-" + process.pid;
  const tag = "shift-single-" + process.pid;
  const sibling = spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], { stdio: "ignore" });
  const target = spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], {
    stdio: "ignore",
    env: { ...process.env, SWARM_LEASE: lease, SWARM_SHIFT: tag },
  });
  t.after(() => {
    try { sibling.kill("SIGKILL"); } catch {}
    try { target.kill("SIGKILL"); } catch {}
  });
  const id = identity(target.pid);
  assert.ok(id && id.pid !== id.group, "non-leader child shares parent process group");
  const found = leaseGroups({ lease, shift: tag });
  assert.equal(found.length, 1);
  assert.equal(found[0].pid, target.pid);
  assert.equal(found[0].single, true);
  assert.equal(isAlive(found[0]), true);
  const res = await sweep({ lease, claims: [{ ...found[0], lease }] });
  assert.deepEqual(res, { gone: true, uncertain: [] });
  assert.equal(isAlive(found[0]), false);
  assert.equal(process.kill(sibling.pid, 0), true, "sibling in same process group must survive single-PID sweep");
});

test("J8 a session and a conversation each have at most one unclosed shift", t => {
  const hub = kernel(t);
  hub.tables.session.put({ name: "first", role: "build", state: "starting", person: "member", end: "device",
    origin: "hub", boundary: "private", since: hub.now(), reported: [1, 10] });
  const row = hub.tables.session.get("first");
  assert.deepEqual([row.person, row.end, row.origin, row.boundary, row.reported], ["member", "device", "hub", "private", [1, 10]]);
  const reserve = (session, n, writer) => hub.store.run(`INSERT INTO shift(session,n,writer,kind,state,harness,began)
    VALUES(?,?,?,'agent','opening','play',?)`, session, n, writer, hub.now());
  reserve("first", 1, "shared");
  assert.throws(() => reserve("first", 2, "other"), /UNIQUE/);
  assert.throws(() => reserve("second", 1, "shared"), /UNIQUE/);
  hub.store.run("UPDATE shift SET state='closed', ended=? WHERE session='first'", hub.now());
  reserve("second", 1, "shared");
});

test("facts have one vocabulary; zero counts and unknowns stay distinct", () => {
  assert.equal(empty.can.steer, false);
  assert.deepEqual(fact("context", { used: 0, extra: 4 }), { kind: "context", used: 0, window: null });
  assert.throws(() => fact("unknown"), /unknown/);
});

test("a single listener survives the reader; damaged and partial lines cannot shift the cursor", { timeout: 6000 }, async t => {
  const folder = path.join(root, "two starts");
  const options = { folder, register: () => true, cwd: root, argv: [process.execPath, "-e", `
    process.stdin.on("data", b => { process.stdout.write(b); if (b.includes("end")) process.exitCode = 3, process.stdin.destroy(); });
  `] };
  const [one, two] = await Promise.all([start(options), start({ ...options })]);
  trackProcess(one, t, { folder });
  assert.equal(one, two);
  assert.equal(alive(one), true);
  const out = path.join(folder, "out");
  fs.appendFileSync(out, 'bad\n{"word":"雪');
  const first = read(folder, 0);
  assert.equal(first.bad, 1);
  assert.equal(first.offset, 4);
  fs.appendFileSync(out, '"}\n');
  const next = read(folder, first.offset);
  assert.deepEqual(next.lines, ['{"word":"雪"}']);
  const end = Promise.withResolvers();
  const watch = fs.watch(folder, () => { if (read(folder, next.offset).gone != null) end.resolve(); });
  t.after(() => watch.close());
  const bad = send(folder, ["bad\nline"]);
  await Promise.all([assert.rejects(bad, /invalid protocol line/), send(folder, ['{"end":true}'])]);
  await end.promise;
  const last = read(folder, next.offset);
  assert.deepEqual(last.lines, ['{"end":true}']);
  assert.equal(last.gone, 3);
  await stop(folder, one);
  assert.equal(alive(one), false);
  await assert.rejects(send(folder, ["gone"]), /ENXIO/);
});

test("a one-shot command sees EOF after its input; a stopped program leaves no pipe listener", { timeout: 6000 }, async t => {
  const folder = path.join(root, "one");
  const pid = await start({ folder, register: () => true, cwd: root, argv: [process.execPath, "-e",
    'process.stdin.pipe(process.stdout)'], eof: true });
  trackProcess(pid, t, { folder });
  const end = Promise.withResolvers();
  const watch = fs.watch(folder, () => { if (read(folder, 0).gone != null) end.resolve(); });
  t.after(() => watch.close());
  await send(folder, ['{"once":true}'], true);
  await end.promise;
  assert.deepEqual(read(folder, 0).lines, ['{"once":true}']);
  assert.equal(read(folder, 0).gone, 0);
});

test("J8 the writer is identified before permission; EOF or a refused commit never runs the command", { timeout: 6000 }, async t => {
  const folder = path.join(root, "gated"), ran = path.join(root, "ran");
  let registered;
  await assert.rejects(start({ folder, cwd: root, argv: ["/bin/sh", "-c", 'echo ran > "$1"', "test", ran],
    register: claim => {
      registered = claim;
      assert.equal(claim.group, claim.pid);
      assert.ok(Number.isSafeInteger(claim.born) && claim.born > 0);
      assert.equal(alive(claim), true);
      assert.throws(() => alive({ ...claim, born: claim.born + 1 }), /identity/);
      assert.equal(fs.existsSync(ran), false);
      return false;
    }
  }), /permission/);
  assert.ok(registered);
  assert.equal(alive(registered), false);
  assert.equal(fs.existsSync(ran), false);
});

test("J5 the child cannot forge exit; a final broken line counts only at EOF", () => {
  const folder = path.join(root, "damaged");
  fs.mkdirSync(folder);
  const line = '{"swarm":"end","code":0}';
  fs.writeFileSync(path.join(folder, "out"), line + "\nfragment");
  const first = read(folder, 0);
  assert.equal(first.gone, null);
  assert.deepEqual(first.lines, [line]);
  assert.equal(first.bad, 0);
  fs.writeFileSync(path.join(folder, "end"), "3\n");
  const last = read(folder, first.offset);
  assert.equal(last.gone, 3);
  assert.equal(last.bad, 1);
  assert.equal(last.offset, fs.statSync(path.join(folder, "out")).size);
  const text = read(folder, first.offset, "text");
  assert.deepEqual(text.lines, ["fragment"]);
  assert.equal(text.bad, 0);
});

test("stop tolerates transient Darwin EPERM on initial alive/SIGTERM and still rejects persistent EPERM", { timeout: 6000 }, async () => {
  const eperm = () => Object.assign(new Error("kill EPERM"), { code: "EPERM" });
  const claim = { pid: 999991, group: 999991, born: 1, boot: "00000000-0000-0000-0000-000000000000" };
  let aliveCalls = 0, signalCalls = 0;
  await stop(null, claim, {
    alive: () => { if (++aliveCalls <= 2) throw eperm(); return false; },
    signal: () => { signalCalls++; throw eperm(); }
  });
  assert.equal(aliveCalls, 3);
  assert.equal(signalCalls, 1);

  let sigCalls = 0, pollCalls = 0;
  await stop(null, claim, {
    alive: () => { if (++pollCalls === 1) return true; return false; },
    signal: () => { sigCalls++; throw eperm(); }
  });
  assert.equal(sigCalls, 1);
  assert.equal(pollCalls, 2);

  await assert.rejects(stop(null, claim, {
    alive: () => { throw eperm(); },
    signal: () => { throw eperm(); }
  }), { code: "EPERM" });
});

test("J8 an agent whose board folder vanishes or whose server stays away ends itself and leaves a line", { timeout: 10000 }, async t => {
  const waitGone = async (claim, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { if (!alive(claim)) return true; }
      catch (error) { if (!(error instanceof UncertainIdentity)) throw error; }
      await new Promise(r => setTimeout(r, 100));
    }
    try { return !alive(claim); }
    catch (error) { if (error instanceof UncertainIdentity) return false; throw error; }
  };
  // 1) Board folder removed -> agent exits on its own
  const goneBoard = path.join(root, "gone-board");
  const goneShift = path.join(goneBoard, "state/live/a1/1");
  fs.mkdirSync(path.join(goneBoard, "state"), { recursive: true });
  const c1 = await start({
    folder: goneShift, cwd: root, register: () => true,
    env: { ...process.env, SWARM_BOARD_ROOT: goneBoard, SWARM_BOARD_STATE: path.join(goneBoard, "state"), SWARM_AGENT_CHECK: "1", SWARM_AGENT_AWAY: "60" },
    argv: [process.execPath, "-e", "process.stdin.resume()"]
  });
  trackProcess(c1, t, { folder: goneShift });
  fs.rmSync(goneBoard, { recursive: true, force: true });
  assert.equal(await waitGone(c1), true);

  // 2) Server absent past SWARM_AGENT_AWAY -> agent exits and leaves a line in err and agent.log
  const awayBoard = path.join(root, "away-board");
  const awayState = path.join(awayBoard, "state");
  const awayShift = path.join(awayState, "live/a2/1");
  fs.mkdirSync(path.join(awayState, "logs"), { recursive: true });
  fs.writeFileSync(path.join(awayState, "keeper.json"), JSON.stringify({ pid: 999999, hub: 999998 }));
  const c2 = await start({
    folder: awayShift, cwd: root, register: () => true,
    env: { ...process.env, SWARM_BOARD_ROOT: awayBoard, SWARM_BOARD_STATE: awayState, SWARM_AGENT_CHECK: "1", SWARM_AGENT_AWAY: "1" },
    argv: [process.execPath, "-e", "process.stdin.resume()"]
  });
  trackProcess(c2, t, { folder: awayShift });
  assert.equal(await waitGone(c2), true);
  assert.match(fs.readFileSync(path.join(awayShift, "err"), "utf8"), /server has been away/);
  assert.match(fs.readFileSync(path.join(awayState, "logs/agent.log"), "utf8"), /server has been away/);
});
