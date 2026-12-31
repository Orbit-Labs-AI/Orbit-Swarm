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

function attempt(t) {
  const hub = kernel(t);
  const spec = { person: "user", zone: "core", needs: { cores: 1, memory: 1, disk: 1, minutes: 1 },
    run: 19, lease: "here:17", epoch: [1, 3], ports: [42111], seed: 17, env: "folder" };
  const launch = startAttempt(hub, spec);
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

async function project(hub, spec) {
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
  const place = await make(hub, { ...spec, env: "clean", commit });
  const reply = await spec.launch.exec(place, ["git", "log", "-1", "--oneline"]);
  assert.equal(reply.code, 0);
  await place.drop();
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
  const place = await make(hub, { ...spec, env: "clean", reads: ["file"], commit });
  assert.equal(hub.tables.place.first().state, "removed");
  assert.equal(place.vars.SWARM_PORT, "42111");
  assert.equal(place.holds.net, "kept");
  assert.match(place.input, /^sha256:/);
  assert.equal((await spec.launch.exec(place, ["/bin/sh", "-c", 'test "$(cat file)" = tree && test ! -e other && ! git rev-parse HEAD && touch "$HOME/yes"'])).code, 0);
  assert.equal((await fs.stat(place.vars.HOME + "/yes")).size, 0);
  await place.drop();
});

test("C10 check cannot read or tamper with place.json or sibling service data dirs (ways-11)", { skip: !wallReady, timeout: 25000 }, async t => {
  const { hub, spec } = attempt(t);
  const manifest = path.join(path.dirname(spec.launch.folder), "place.json");
  const before = await fs.readFile(manifest, "utf8");
  const serviceData = path.join(spec.launch.folder, "data-db");
  await fs.mkdir(serviceData);
  await fs.writeFile(path.join(serviceData, "secret.dat"), "db-only");
  const commit = await project(hub, spec);
  const place = await make(hub, { ...spec, env: "clean", commit });
  let out = "";
  const reply = await spec.launch.exec(place, [process.execPath, "-e", `
    const fs = require("fs");
    const blocked = fn => { try { fn(); return false; } catch (e) { return ["EPERM","EACCES","ENOENT"].includes(e.code); } };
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
