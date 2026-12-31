import { kernel } from "./kernel.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { AGENTS } from "../core/paths.mjs";
import { startAttempt } from "../modules/run/attempt.mjs";
import { environment } from "../modules/env/types.mjs";
import { make } from "../modules/env.mjs";
import { probeLinuxWall } from "../modules/env/walls.mjs";

const wallReady = process.platform === "darwin" ? true : process.platform === "linux" ? (await probeLinuxWall()).ok : false;
import { add, git } from "./repo-fixture.mjs";
import { openZone } from "../modules/zone.mjs";
import { build, get, registry } from "../modules/type/registry.mjs";

let nextRun = 19;
function attempt(t, options = {}) {
  const hub = kernel(t);
  const spec = { person: "user", zone: "core", needs: { cores: 1, memory: 1, disk: 1, minutes: 1 },
    run: nextRun++, lease: "here:17", epoch: [1, 3], ports: [42111], seed: 17, env: "folder" };
  const launch = startAttempt(hub, spec, options);
  t.after(() => launch.drop());
  return { hub, spec: { ...spec, launch } };
}

test("C10 a held interactive shift gets its own home, an explicit door and recoverable cleanup", { skip: !wallReady }, async t => {
  const hub = kernel(t);
  await hub.modules.resource.report(hub, { cores: 1, cpu: 0, memory: 8, free: 8, totalDisk: 100, disk: 90, has: [] }, []);
  const grant = await hub.modules.run.claim(hub, { person: "user", session: "worker", what: "run", epoch: [1, 1] });
  const cwd = await fs.mkdtemp(path.join(process.platform === "darwin" ? "/private/tmp" : os.tmpdir(), "shift-"));
  t.after(() => fs.rm(cwd, { force: true, recursive: true }));
  const door = cwd + "/door";
  const server = net.createServer(socket => socket.end()).listen(door);
  t.after(() => server.close());
  await once(server, "listening");
  const ref = { cwd, door, lease: grant.lease, session: { name: "worker", person: "user", trust: "look" },
    shift: { session: "worker", n: 1, epoch: [1, 1] } };
  const folder = path.join(AGENTS, "worker"), sibling = path.join(AGENTS, "other");
  await fs.mkdir(folder, { recursive: true });
  await fs.mkdir(sibling, { recursive: true });
  ref.session.dir = folder;
  const place = await hub.modules.env.make(hub, ref);
  t.after(() => place.drop());
  assert.equal(place.vars.SWARM_SHIFT, "worker/1");
  assert.equal(place.vars.SWARM_DOOR, door);
  assert.notEqual(place.vars.HOME, process.env.HOME);
  const [command, ...args] = place.wrap(["/bin/sh", "-c",
    'echo ready > "$1/report.md" && ! echo denied > "$2/report.md" && ! echo denied > "$3/made"', "agent", folder, sibling, cwd]);
  const runEnv = command === "systemd-run"
    ? { ...place.vars, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }
    : place.vars;
  await promisify(execFile)(command, args, { env: runEnv, cwd, timeout: 4000 });
  assert.equal(await fs.readFile(path.join(folder, "report.md"), "utf8"), "ready\n");
  await hub.modules.env.drop(hub, ref);
  await assert.rejects(fs.stat(place.vars.HOME), { code: "ENOENT" });
  await assert.rejects(hub.modules.env.make(hub, { ...ref, shift: { ...ref.shift, epoch: [1, 2] } }), /lease/);
  await grant.release({ clean: true });
});

test("C10 built-in registry access is only for clean setup and every check starts offline", async t => {
  const { hub, spec } = attempt(t);
  const clean = environment(hub, "clean");
  assert.equal(clean.net, "none");
  assert.ok(clean.sources.includes("registry.npmjs.org") && clean.sources.includes("files.pythonhosted.org"));
  assert.throws(() => environment(hub, { id: clean.id, digest: "changed" }), /unavailable/);
  await assert.rejects(make(hub, { ...spec, shared: true, env: "here" }), /owner/);
  await assert.rejects(make(hub, { ...spec, env: "container" }), /image/);
  await assert.rejects(make(hub, { ...spec, door: "/somewhere" }), /door/);
});

async function project(hub, spec, t) {
  const dir = path.join(path.dirname(spec.launch.folder), "project");
  await fs.mkdir(dir);
  openZone(hub, "core");
  git(dir, "init", "-qb", "main");
  add(dir, "other", "private");
  const commit = add(dir, "file", "tree");
  await hub.do("repo.set", { words: ["core"], options: { path: dir, base: "main" } });
  hub.modules.repo.start(hub);
  return commit;
}

test("C10 full checkouts retain their read-only object store until the command exits", { skip: !wallReady }, async t => {
  const { hub, spec } = attempt(t);
  const commit = await project(hub, spec);
  try {
    const place = await make(hub, { ...spec, env: "clean", commit });
    const reply = await spec.launch.exec(place, ["git", "log", "-1", "--oneline"]);
    assert.equal(reply.code, 0);
    await place.drop();
  } finally {
    await hub.modules.repo.stop(hub);
  }
});

test("C10 use fixed NAME=VALUE variables, not ambient values of the host", { skip: !wallReady }, async t => {
  const { hub, spec } = attempt(t);
  environment(hub, "folder");
  const type = build(hub, { id: "fixed", board: "env", title: "Fixed", about: "Local", differs: "Fixed CI",
    rules: { vars: ["PATH", "LANG", "TZ", "CI=1"] } }, get(hub, "env", "folder"));
  registry(hub).boards.get("env").program.set("fixed", type);
  const place = await make(hub, { ...spec, env: "fixed" });
  assert.equal(place.vars.CI, "1");
});

test("C10 real setup gets declared inputs and proxy only; the isolated service has its own leased endpoint", { skip: process.platform !== "darwin", timeout: 25000 }, async t => {
  const { hub, spec } = attempt(t);
  environment(hub, "folder");
  const server = net.createServer(socket => socket.end());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  await once(server, "close");
  const reach = "node -e 'const s=require(\"net\").connect(+process.env.PORT,\"127.0.0.1\",()=>s.end()); s.on(\"error\",()=>process.exit(1))'";
  const type = build(hub, { id: "with-db", board: "env", title: "Database", about: "Service", differs: "Checks a local service",
    rules: { from: ["package.json"], keeps: ["deps"], sources: ["registry.npmjs.org"], net: "local",
      setup: ["test -n \"$HTTPS_PROXY\" && test -f package.json && test ! -f private && mkdir deps && echo ready >deps/state"],
      services: { db: { command: "node -e 'require(\"net\").createServer(s=>s.end()).listen(+process.env.PORT,\"127.0.0.1\")'", ready: reach } } }
  }, get(hub, "env", "folder"));
  registry(hub).boards.get("env").program.set("with-db", type);
  const cwd = path.dirname(spec.launch.folder);
  await fs.writeFile(cwd + "/package.json", "{}");
  await fs.writeFile(cwd + "/private", "test");
  const place = await make(hub, { ...spec, cwd, ports: [...Array.from({ length: 10 }, (_, i) => i + 40000), port],
    env: "with-db", files: ["package.json", "private"] });
  assert.equal(place.vars.HTTPS_PROXY, undefined);
  assert.equal(place.vars.SWARM_DB_PORT, String(port));
  const result = await spec.launch.exec(place, ["/bin/sh", "-c", 'test -f private && test -f deps/state && PORT="$SWARM_DB_PORT" ' + reach]);
  assert.equal(result.code, 0);
  await place.drop();
});

test("C10 a reads export gets no repository and a fresh writable home and work folder", { skip: !wallReady }, async t => {
  const { hub, spec } = attempt(t);
  const commit = await project(hub, spec);
  try {
    const place = await make(hub, { ...spec, env: "clean", reads: ["file"], commit });
    assert.equal(hub.tables.place.first().state, "removed");
    assert.equal(place.vars.SWARM_PORT, "42111");
    assert.equal(place.holds.net, "kept");
    assert.match(place.input, /^sha256:/);
    assert.equal((await spec.launch.exec(place, ["/bin/sh", "-c", 'test "$(cat file)" = tree && test ! -e other && ! git rev-parse HEAD && touch "$HOME/yes"'])).code, 0);
    assert.equal((await fs.stat(place.vars.HOME + "/yes")).size, 0);
    await place.drop();
  } finally {
    await hub.modules.repo.stop(hub);
  }
});

test("C10 check cannot read or tamper with place.json or sibling service data dirs (ways-11)", { skip: !wallReady, timeout: 25000 }, async t => {
  const customRoot = process.platform === "linux" ? await fs.mkdtemp(path.join("/var/tmp", ".swarm-env-")) : undefined;
  if (customRoot) t.after(() => fs.rm(customRoot, { recursive: true, force: true }));
  const { hub, spec } = attempt(t, customRoot ? { root: customRoot } : {});
  const manifest = path.join(path.dirname(spec.launch.folder), "place.json");
  const before = await fs.readFile(manifest, "utf8");
  const serviceData = path.join(spec.launch.folder, "data-db");
  await fs.mkdir(serviceData);
  await fs.writeFile(path.join(serviceData, "secret.dat"), "db-only");
  const commit = await project(hub, spec);
  try {
    const place = await make(hub, { ...spec, env: "clean", commit });
    let out = "";
    const reply = await spec.launch.exec(place, [process.execPath, "-e", `
      const fs = require("fs");
      const blocked = fn => { try { fn(); return false; } catch (e) { return ["EPERM","EACCES","ENOENT","EROFS"].includes(e.code); } };
      const [manifest, svcFile] = process.argv.slice(1);
      console.log(JSON.stringify({
        readManifest: blocked(() => fs.readFileSync(manifest, "utf8")),
        writeManifest: blocked(() => fs.writeFileSync(manifest, "hacked")),
        readSvc: blocked(() => fs.readFileSync(svcFile, "utf8")),
        writeSvc: blocked(() => fs.writeFileSync(svcFile, "hacked")),
        writeWork: (fs.writeFileSync("ok.txt", "1"), true),
        writeHome: (fs.writeFileSync(process.env.HOME + "/h.txt", "1"), true),
      }));
    `, manifest, path.join(serviceData, "secret.dat")], { output: (_, chunk) => { out += chunk.toString(); } });
    assert.equal(reply.code, 0, out);
    assert.deepEqual(JSON.parse(out.trim()), {
      readManifest: true, writeManifest: true, readSvc: true, writeSvc: true, writeWork: true, writeHome: true
    });
    assert.equal(await fs.readFile(manifest, "utf8"), before);
    assert.equal(await fs.readFile(path.join(serviceData, "secret.dat"), "utf8"), "db-only");
    await place.drop();
  } finally {
    await hub.modules.repo.stop(hub);
  }
});

test("C10 two boards and root resets on one machine never share a shift folder (#35954)", { skip: !wallReady }, async t => {
  const cwd = await fs.mkdtemp(path.join(process.platform === "darwin" ? "/private/tmp" : os.tmpdir(), "shift-iso-"));
  t.after(() => fs.rm(cwd, { force: true, recursive: true }));
  const door = path.join(cwd, "door");
  const server = net.createServer(socket => socket.end()).listen(door);
  t.after(() => server.close());
  await once(server, "listening");

  const boardRoot = await fs.mkdtemp(path.join(os.tmpdir(), "board-reset-"));
  const dbPath = path.join(boardRoot, "board.db");

  const setupBoard = async file => {
    const h = kernel(t, file);
    await h.modules.resource.report(h, { cores: 2, cpu: 0, memory: 8, free: 8, totalDisk: 100, disk: 90, has: [] }, []);
    const grant = await h.modules.run.claim(h, { person: "user", session: "core-t2-pi", what: "run", epoch: [1, 1] });
    const ref = { cwd, door, lease: grant.lease, session: { name: "core-t2-pi", person: "user", trust: "look" },
      shift: { session: "core-t2-pi", n: 1, key: "k1", began: 100, epoch: [1, 1] } };
    return { h, grant, ref };
  };

  // Two distinct boards running simultaneously with identical session/shift/lease never collide
  const a = await setupBoard(dbPath);
  const b = await setupBoard(":memory:");
  assert.equal(a.grant.lease, b.grant.lease);
  const placeA = await a.h.modules.env.make(a.h, a.ref);
  t.after(() => placeA.drop());
  const placeB = await b.h.modules.env.make(b.h, b.ref);
  t.after(() => placeB.drop());
  const dirA = path.dirname(placeA.vars.HOME), dirB = path.dirname(placeB.vars.HOME);
  assert.notEqual(dirA, dirB, "two boards must not share a shift folder");

  // Reopening the same board.db computes the same shift folder so drop() cleans up after restart
  await a.h.close();
  a.h.store.close();
  const restarted = kernel(t, dbPath);
  await restarted.modules.env.drop(restarted, a.ref);
  await assert.rejects(fs.stat(dirA), { code: "ENOENT" });
  assert.ok((await fs.stat(dirB)).isDirectory(), "dropping board A must not touch board B");

  // Root reset at the exact same dbPath while an old shift folder still exists (#35954)
  await restarted.close();
  restarted.store.close();
  const freshBefore = await setupBoard(dbPath);
  const stale = await freshBefore.h.modules.env.make(freshBefore.h, freshBefore.ref);
  const staleDir = path.dirname(stale.vars.HOME);
  t.after(() => fs.rm(staleDir, { force: true, recursive: true }));
  await freshBefore.h.close();
  freshBefore.h.store.close();
  for (const suffix of ["", "-wal", "-shm"]) await fs.rm(dbPath + suffix, { force: true });

  const afterReset = await setupBoard(dbPath);
  const resetPlace = await afterReset.h.modules.env.make(afterReset.h, afterReset.ref);
  assert.notEqual(path.dirname(resetPlace.vars.HOME), staleDir, "root reset must get a fresh shift folder");
  await resetPlace.drop();
  await afterReset.h.close();
  afterReset.h.store.close();
  await fs.rm(boardRoot, { force: true, recursive: true });
});

test("#36715 shift folders record tamper-proof ownership, obey occupancy/board guards, sweep on restore, down --agents, and uninstall", async t => {
  const { spawn } = await import("node:child_process");
  const { existsSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } = await import("node:fs");
  const {
    inspectShiftFolders, readShiftOwner, shiftFolderPath, sweepShiftFolders, writeShiftOwner
  } = await import("../host/shift-folder.mjs");
  const { occupiedShiftFolders, bootID } = await import("../host/identity.mjs");
  const { stopAgents, cleanShiftFolders } = await import("../core/keep.mjs");
  const { uninstallSwarm } = await import("../surface/uninstall.mjs");
  const { processLock } = await import("../core/release.mjs");
  const { trackProcess } = await import("./cleanup.mjs");

  const base = await fs.realpath(await fs.mkdtemp(path.join(process.platform === "linux" ? "/var/tmp" : os.tmpdir(), "sw-shift-sweep-")));
  const boardRoot = path.join(base, "board");
  const stateDir = path.join(boardRoot, "state");
  const sharedTmp = path.join(base, "shared-tmp");
  const otherLiveRoot = path.join(base, "other-live");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  mkdirSync(path.join(boardRoot, "tmp"), { recursive: true, mode: 0o700 });
  mkdirSync(sharedTmp, { recursive: true, mode: 0o700 });
  mkdirSync(path.join(otherLiveRoot, "state"), { recursive: true, mode: 0o700 });

  const dbPath = path.join(stateDir, "board.db");
  const hub = kernel(t, dbPath);
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  hub.store.run("INSERT OR REPLACE INTO setting(name,value) VALUES('board.id', ?)", JSON.stringify("board-a"));

  const mkShiftDir = (parent, hex, owner) => {
    const dir = path.join(parent, "swarm-shift-" + hex);
    mkdirSync(path.join(dir, "home"), { recursive: true, mode: 0o700 });
    mkdirSync(path.join(dir, "tmp"), { recursive: true, mode: 0o700 });
    if (owner) writeShiftOwner(dir, owner);
    return dir;
  };

  // Insert one open shift (pid alive=self) and one ended shift
  hub.store.run(
    "INSERT INTO shift(session,n,kind,state,key,harness,writer,pid,lease,began,ended,released) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
    "open-agent", 1, "program", "running", "k-open", "play", "w1", null, "here:1", 1000, null, null
  );
  hub.store.run(
    "INSERT INTO shift(session,n,kind,state,key,harness,writer,pid,lease,began,ended,released) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
    "done-agent", 1, "program", "closed", "k-done", "play", "w2", null, "here:2", 1001, 2000, 2001
  );

  const openPath = shiftFolderPath("board-a", stateDir, { session: { name: "open-agent" }, shift: { session: "open-agent", n: 1, key: "k-open", began: 1000 }, lease: "here:1" });
  const donePath = shiftFolderPath("board-a", stateDir, { session: { name: "done-agent" }, shift: { session: "done-agent", n: 1, key: "k-done", began: 1001 }, lease: "here:2" });
  const openDir = mkShiftDir(path.join(boardRoot, "tmp"), path.basename(openPath).slice("swarm-shift-".length), {
    board: "board-a", root: boardRoot, state: stateDir, session: "open-agent", n: 1, lease: "here:1", boot: bootID()
  });
  const doneDir = mkShiftDir(path.join(boardRoot, "tmp"), path.basename(donePath).slice("swarm-shift-".length), {
    board: "board-a", root: boardRoot, state: stateDir, session: "done-agent", n: 1, lease: "here:2", boot: bootID()
  });
  const unknownLocalDir = mkShiftDir(path.join(boardRoot, "tmp"), "a".repeat(32), {
    board: "board-a", root: boardRoot, state: stateDir, session: "crashed", n: 1, pid: 999999, boot: "dead-boot"
  });
  const unknownStateDir = mkShiftDir(stateDir, "b".repeat(32));
  const sharedOwnedEnded = mkShiftDir(sharedTmp, "c".repeat(32), {
    board: "board-a", root: boardRoot, state: stateDir, session: "done-agent", n: 1, pid: 999999, boot: "dead-boot"
  });
  const sharedDeadForeign = mkShiftDir(sharedTmp, "d".repeat(32), {
    board: "board-dead", root: path.join(base, "deleted-board"), state: path.join(base, "deleted-board", "state"),
    session: "ghost", n: 1, pid: 999999, boot: "dead-boot"
  });
  const releaseOtherLock = processLock(path.join(otherLiveRoot, "state", "keeper.lock"));
  t.after(() => releaseOtherLock?.());
  const sharedLiveForeign = mkShiftDir(sharedTmp, "e".repeat(32), {
    board: "board-live", root: otherLiveRoot, state: path.join(otherLiveRoot, "state"),
    session: "peer", n: 1, pid: 999999, boot: "dead-boot"
  });
  const legacyOld = mkShiftDir(sharedTmp, "1".repeat(32));
  const oldTime = new Date(Date.now() - 120_000);
  utimesSync(legacyOld, oldTime, oldTime);
  const legacyRecent = mkShiftDir(sharedTmp, "2".repeat(32));

  // Symlink named swarm-shift-<hex> must never be deleted or followed
  const realTarget = path.join(base, "do-not-delete");
  mkdirSync(realTarget);
  writeFileSync(path.join(realTarget, "keep.txt"), "safe");
  const symShift = path.join(sharedTmp, "swarm-shift-" + "3".repeat(32));
  symlinkSync(realTarget, symShift);

  // Two real child processes occupying shift folders (one via HOME/TMPDIR, one via cwd)
  const occEnvDir = mkShiftDir(sharedTmp, "4".repeat(32));
  const occCwdDir = mkShiftDir(sharedTmp, "5".repeat(32));
  utimesSync(occEnvDir, oldTime, oldTime);
  utimesSync(occCwdDir, oldTime, oldTime);
  const childEnv = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    env: { PATH: process.env.PATH, HOME: path.join(occEnvDir, "home"), TMPDIR: path.join(occEnvDir, "tmp") },
    stdio: "ignore"
  });
  const childCwd = spawn("/bin/sh", ["-c", "exec sleep 30"], {
    cwd: path.join(occCwdDir, "tmp"),
    env: { PATH: process.env.PATH, HOME: base, TMPDIR: base },
    stdio: "ignore"
  });
  trackProcess(childEnv, t, { group: false });
  trackProcess(childCwd, t, { group: false });
  await new Promise(r => setTimeout(r, 80));

  const occupied = occupiedShiftFolders();
  assert.ok(occupied.has("swarm-shift-" + "4".repeat(32)), "occupiedShiftFolders must detect HOME/TMPDIR occupant");
  assert.ok(occupied.has("swarm-shift-" + "5".repeat(32)), "occupiedShiftFolders must detect cwd occupant");

  const inspected = await inspectShiftFolders({ root: boardRoot, stateDir, db: hub.store, sharedDirs: [sharedTmp], graceMs: 60_000 });
  const stalePaths = new Set(inspected.stale.map(s => s.path));
  assert.ok(stalePaths.has(doneDir), "ended local shift folder is stale");
  assert.ok(stalePaths.has(unknownLocalDir), "unknown local shift folder is stale");
  assert.ok(stalePaths.has(unknownStateDir), "unknown Linux state shift folder is stale");
  assert.ok(stalePaths.has(sharedOwnedEnded), "ended shared shift folder is stale");
  assert.ok(stalePaths.has(sharedDeadForeign), "dead deleted foreign board folder is stale");
  assert.ok(stalePaths.has(legacyOld), "old unoccupied legacy shared folder is stale");
  assert.ok(!stalePaths.has(openDir), "open shift folder must NOT be stale");
  assert.ok(!stalePaths.has(sharedLiveForeign), "live foreign board shift folder must NOT be stale");
  assert.ok(!stalePaths.has(legacyRecent), "recent legacy shared folder must NOT be stale");
  assert.ok(!stalePaths.has(occEnvDir), "env-occupied shift folder must NOT be stale");
  assert.ok(!stalePaths.has(occCwdDir), "cwd-occupied shift folder must NOT be stale");
  assert.ok(!stalePaths.has(symShift), "symlink must NOT be stale");

  const swept = await sweepShiftFolders({ root: boardRoot, stateDir, db: hub.store, sharedDirs: [sharedTmp], graceMs: 60_000 });
  assert.equal(swept.removed.length, 6);
  for (const gone of [doneDir, unknownLocalDir, unknownStateDir, sharedOwnedEnded, sharedDeadForeign, legacyOld]) {
    assert.equal(existsSync(gone), false, gone + " should be removed");
  }
  for (const kept of [openDir, sharedLiveForeign, legacyRecent, occEnvDir, occCwdDir, symShift, path.join(realTarget, "keep.txt")]) {
    assert.equal(existsSync(kept), true, kept + " must remain untouched");
  }

  // After the occupying processes exit, both previously occupied folders can be swept
  childEnv.kill("SIGKILL");
  childCwd.kill("SIGKILL");
  await Promise.all([once(childEnv, "exit"), once(childCwd, "exit")]);
  const sweptAfterExit = await sweepShiftFolders({ root: boardRoot, stateDir, db: hub.store, sharedDirs: [sharedTmp], graceMs: 60_000 });
  assert.equal(existsSync(occEnvDir), false);
  assert.equal(existsSync(occCwdDir), false);
  assert.ok(sweptAfterExit.removed.length >= 2);

  // Verify env.make writes .owner.json unreadable by the walled agent and restore() sweeps unspawned crash folders
  if (wallReady) {
    await hub.modules.resource.report(hub, { cores: 1, cpu: 0, memory: 8, free: 8, totalDisk: 100, disk: 90, has: [] }, []);
    const grant = await hub.modules.run.claim(hub, { person: "user", session: "walled-owner", what: "run", epoch: [1, 1] });
    const cwd = await fs.mkdtemp(path.join(process.platform === "darwin" ? "/private/tmp" : os.tmpdir(), "shift-own-"));
    t.after(() => fs.rm(cwd, { force: true, recursive: true }));
    const door = cwd + "/door";
    const srv = net.createServer(s => s.end()).listen(door);
    t.after(() => srv.close());
    await once(srv, "listening");
    const ref = { cwd, door, lease: grant.lease, session: { name: "walled-owner", person: "user", trust: "look" },
      shift: { session: "walled-owner", n: 1, key: "k-w", began: 3000, epoch: [1, 1] } };
    const place = await hub.modules.env.make(hub, ref);
    const shiftRoot = path.dirname(place.vars.HOME);
    t.after(() => fs.rm(shiftRoot, { recursive: true, force: true }));
    const meta = readShiftOwner(shiftRoot);
    assert.equal(meta?.session, "walled-owner");
    assert.equal(meta?.n, 1);
    assert.equal(meta?.board, "board-a");
    // Agent inside wall cannot read or write .owner.json
    const [cmd, ...args] = place.wrap(["/bin/sh", "-c", '! cat "$1/.owner.json" && ! echo x > "$1/.owner.json"', "a", shiftRoot]);
    const runEnv = cmd === "systemd-run"
      ? { ...place.vars, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }
      : place.vars;
    await promisify(execFile)(cmd, args, { env: runEnv, cwd, timeout: 4000 });
    await place.drop();
    assert.equal(existsSync(shiftRoot), false);
    await grant.release({ clean: true });
  }

  // Startup restore() sweeps stale local crash folders (including unspawned opening shift) while keeping live foreign ones
  const crashShiftDir = mkShiftDir(path.join(boardRoot, "tmp"), "f".repeat(32), {
    board: "board-a", root: boardRoot, state: stateDir, session: "unspawned", n: 1, pid: 999999, boot: "dead-boot"
  });
  hub.store.run(
    "INSERT INTO shift(session,n,kind,state,key,harness,writer,pid,lease,began,ended,released) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
    "unspawned", 1, "program", "opening", "k-un", "play", "w3", null, "here:3", 4000, null, null
  );
  await hub.modules.session.restore(hub);
  assert.equal(existsSync(crashShiftDir), false, "startup restore must sweep unspawned crashed shift folder");

  // stopAgents / cleanShiftFolders (swarm down --agents) removes remaining board-owned folders (including openDir once stopped)
  // Note: restore() ran with includeUnspawned=true so open-agent (pid=NULL) was swept if unspawned; re-seed a running-like openDir for down --agents proof
  mkdirSync(path.join(openDir, "home"), { recursive: true, mode: 0o700 });
  mkdirSync(path.join(openDir, "tmp"), { recursive: true, mode: 0o700 });
  writeShiftOwner(openDir, { board: "board-a", root: boardRoot, state: stateDir, session: "open-agent", n: 1, lease: "here:1", boot: bootID() });
  assert.equal(existsSync(openDir), true);
  await stopAgents(boardRoot);
  assert.equal(existsSync(openDir), false, "swarm down --agents must clean board-owned shift folders");
  assert.equal(existsSync(sharedLiveForeign), true, "swarm down --agents must not touch another live board");

  // uninstallSwarm leaves zero board-owned shift folders (including root/state and macOS /private/tmp long path)
  const uHome = path.join(base, "u-home");
  const uSwarm = path.join(uHome, ".orbit-swarm");
  const uRoot = path.join(uSwarm, "data");
  mkdirSync(path.join(uSwarm, "state"), { recursive: true, mode: 0o700 });
  mkdirSync(path.join(uRoot, "state"), { recursive: true, mode: 0o700 });
  mkdirSync(path.join(uRoot, "tmp"), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(uSwarm, "state", "install.json"), JSON.stringify({ roots: [{ id: "default", path: fs.realpathSync ? uRoot : uRoot }] }));
  const uTmpShift = mkShiftDir(path.join(uRoot, "tmp"), "6".repeat(32), { root: uRoot, state: path.join(uRoot, "state"), session: "u1", n: 1 });
  const uStateShift = mkShiftDir(path.join(uRoot, "state"), "7".repeat(32), { root: uRoot, state: path.join(uRoot, "state"), session: "u2", n: 1 });
  let uSharedShift = null;
  if (process.platform === "darwin") {
    uSharedShift = mkShiftDir("/private/tmp", "8".repeat(32), {
      root: uRoot, state: path.join(uRoot, "state"), session: "u3", n: 1, pid: 999999, boot: "dead-boot"
    });
    t.after(() => fs.rm(uSharedShift, { recursive: true, force: true }));
  }
  const uRes = await uninstallSwarm({ home: uSwarm, userHome: uHome, yes: true });
  assert.equal(uRes.ok, true, JSON.stringify(uRes));
  assert.equal(existsSync(uTmpShift), false, "uninstall removes root/tmp shift folders");
  assert.equal(existsSync(uStateShift), false, "uninstall removes root/state shift folders");
  if (uSharedShift) assert.equal(existsSync(uSharedShift), false, "uninstall removes macOS /private/tmp shift folders owned by this board");
  assert.equal(existsSync(sharedLiveForeign), true);
  cleanShiftFolders(boardRoot);
});

test("#36715 shift folders disappear on session close, drop, handover, and SIGKILL", { skip: !wallReady, timeout: 25000 }, async t => {
  const { existsSync, mkdirSync } = await import("node:fs");
  const { shiftFolderPath } = await import("../host/shift-folder.mjs");
  const { local } = await import("../core/rights.mjs");
  const { open, close, succeed } = await import("../modules/session.mjs");
  const { runtime } = await import("../modules/session/runtime.mjs");

  const prevDemo = process.env.SWARM_DEMO;
  process.env.SWARM_DEMO = "1";
  const boardRoot = await fs.mkdtemp(path.join(os.tmpdir(), "sw-shift-life-"));
  const stateDir = path.join(boardRoot, "state");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const dbPath = path.join(stateDir, "board.db");
  const hub = kernel(t, dbPath);
  delete hub.hand;
  t.after(async () => {
    if (prevDemo === undefined) delete process.env.SWARM_DEMO;
    else process.env.SWARM_DEMO = prevDemo;
    await fs.rm(boardRoot, { recursive: true, force: true });
  });
  openZone(hub, "core");
  await hub.modules.resource.report(hub, { cores: 4, cpu: 0, memory: 16, free: 14, totalDisk: 100, disk: 90, has: ["git"] }, []);
  hub.tables.harness.put({
    id: "play", version: "1", state: "good", good: { version: "1" },
    accounts: ["play"], models: [{ id: "play", account: "play", family: "play" }]
  });
  await hub.start();

  const waitUntil = async (fn, label, limit = 8000) => {
    const end = Date.now() + limit;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await new Promise(r => setTimeout(r, 30));
    }
    throw new Error("timed out waiting for " + label);
  };
  const folderFor = row => {
    const bid = JSON.parse(hub.store.value("SELECT value FROM setting WHERE name='board.id'") ?? '"here"');
    return shiftFolderPath(bid, stateDir, { session: { name: row.session }, shift: row, lease: row.lease });
  };

  // 1. Closed session: shift folder is created on launch and removed on close
  const sClose = open(hub, { name: "life-close", zone: "core", harness: "play", model: "play", text: "Hello" }, "hub", local);
  await hub.hand(sClose, "Hello");
  const rowClose = await waitUntil(() => {
    const r = runtime(hub).get({ session: sClose.name, n: 1 });
    return r?.pid && r.lease && !r.lease.startsWith("play/") ? r : null;
  }, "life-close launch");
  const dirClose = folderFor(rowClose);
  assert.equal(existsSync(dirClose), true, "shift folder must exist while running");
  close(hub, sClose.name, "closed by test", "user");
  await waitUntil(() => runtime(hub).get({ session: sClose.name, n: 1 })?.released != null, "life-close release");
  assert.equal(existsSync(dirClose), false, "shift folder must disappear on session close");

  // 2. Handed over session: predecessor shift folder disappears after succeed(), successor folder disappears on close
  const sHand = open(hub, { name: "life-hand", zone: "core", harness: "play", model: "play", text: "Start work" }, "hub", local);
  await hub.hand(sHand, "Start work");
  const rowHand = await waitUntil(() => {
    const r = runtime(hub).get({ session: sHand.name, n: 1 });
    return r?.opened && r.lease && !r.lease.startsWith("play/") ? r : null;
  }, "life-hand open");
  const dirHand = folderFor(rowHand);
  assert.equal(existsSync(dirHand), true);
  const heir = succeed(hub, sHand.name, { name: "life-hand-2", text: "Continue work" });
  await waitUntil(() => runtime(hub).get({ session: sHand.name, n: 1 })?.released != null, "life-hand handover release");
  assert.equal(existsSync(dirHand), false, "predecessor shift folder must disappear on handover");
  const rowHeir = await waitUntil(() => {
    const r = runtime(hub).get({ session: heir.name, n: 1 });
    return r?.pid && r.lease && !r.lease.startsWith("play/") ? r : null;
  }, "life-hand-2 launch");
  const dirHeir = folderFor(rowHeir);
  close(hub, heir.name, "handover done", "user");
  await waitUntil(() => runtime(hub).get({ session: heir.name, n: 1 })?.released != null, "life-hand-2 release");
  assert.equal(existsSync(dirHeir), false, "successor shift folder must disappear on close");

  // 3. Killed session (SIGKILL): shift folder disappears after process death and close
  const sKill = open(hub, { name: "life-kill", zone: "core", harness: "play", model: "play", text: "Hold steady" }, "hub", local);
  await hub.hand(sKill, "Hold steady");
  const rowKill = await waitUntil(() => {
    const r = runtime(hub).get({ session: sKill.name, n: 1 });
    return r?.pid && r.lease && !r.lease.startsWith("play/") ? r : null;
  }, "life-kill launch");
  const dirKill = folderFor(rowKill);
  assert.equal(existsSync(dirKill), true);
  process.kill(-rowKill.group, "SIGKILL");
  await waitUntil(() => runtime(hub).get({ session: sKill.name, n: 1 })?.released != null, "life-kill release after SIGKILL");
  assert.equal(existsSync(dirKill), false, "shift folder must disappear after SIGKILL");
  close(hub, sKill.name, "dropped after kill", "user");

  // 4. Dropped task / session closed while idle (no active shift): dropSession leaves no leftover shift folder
  const task = await hub.do("task.add", { args: { title: "Drop me", zone: "core" } }, local);
  const sDrop = open(hub, { name: "life-drop", zone: "core", task: task.id, harness: "play", model: "play", text: "Work" }, "hub", local);
  await hub.hand(sDrop, "Work");
  const rowDrop = await waitUntil(() => {
    const r = runtime(hub).get({ session: sDrop.name, n: 1 });
    return r?.pid && r.lease && !r.lease.startsWith("play/") ? r : null;
  }, "life-drop launch");
  const dirDrop = folderFor(rowDrop);
  assert.equal(existsSync(dirDrop), true);
  await hub.do("task.drop", { args: { id: task.id, why: "not needed" } }, local);
  close(hub, sDrop.name, "task dropped", "user");
  await waitUntil(() => runtime(hub).get({ session: sDrop.name, n: 1 })?.released != null, "life-drop release");
  assert.equal(existsSync(dirDrop), false, "shift folder must disappear when task/session is dropped");
});
