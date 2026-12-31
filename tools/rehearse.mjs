#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { down, lives } from "../core/keep.mjs";
import { CODE, pathsFor } from "../core/paths.mjs";
import { generateKeyPair, readJsonSafe } from "../core/release.mjs";
import { connect } from "../surface/client.mjs";
import { packCore } from "./pack.mjs";
import { signRelease } from "./sign.mjs";

const execute = promisify(execFile);
const before = "0.1.0", after = "0.1.1";

function until(file, matches, ms = 20000) {
  return new Promise((resolve, reject) => {
    const watcher = fs.watch(dirname(file), inspect);
    let last;
    const timer = setTimeout(() => finish(Error("Timed out waiting for " + file + "; last state: " + JSON.stringify(last))), ms);
    function finish(error, value) {
      clearTimeout(timer);
      watcher.close();
      if (error) reject(error);
      else resolve(value);
    }
    function inspect() {
      try {
        const record = readJsonSafe(file);
        if (record) {
          const { state, version, mode, hub, ready, recovery } = record;
          last = { state, version, mode, hub, ready, recovery };
          if (matches(record)) finish(null, record);
        }
      } catch (error) { finish(error); }
    }
    watcher.once("error", finish);
    inspect();
  });
}

function sign(base) {
  const mirror = join(base, "mirror"), key = generateKeyPair();
  // A package-manager Node executable can depend on sibling libraries. This offline run uses its installed runtime.
  let nodeBin = process.execPath;
  if (String(process.config.variables.node_shared) === "true") {
    console.log("The host uses shared Node libraries. Rehearsing with its local runtime, not a portable Node build.");
    nodeBin = join(base, "node");
    fs.writeFileSync(nodeBin, "#!/bin/sh\nexec '" + process.execPath.replaceAll("'", "'\\''") + "' \"$@\"\n", { mode: 0o755 });
  }
  let previousIndex;
  for (const version of [before, after]) {
    const release = packCore({ version, outDir: join(base, "stage"), nodeBin, official: true, archives: false });
    assert.equal(readJsonSafe(join(release.treeDir, "app", "package.json"))?.makers, "https://swarm-team.fhxgs.cc");
    previousIndex = signRelease({ coreTrees: [release.treeDir], outDir: mirror, version, xz: false, previousIndex,
      privateKeyPem: key.private_pem, installShPath: join(CODE, "install.sh"), allowPartial: true }).index;
  }
  return { mirror, pin: key.pubkey_b64 };
}

function agents(board) {
  using db = new DatabaseSync(board.boardDb, { readOnly: true });
  const rows = db.prepare(`SELECT s.name, x.pid, x.born, x.n FROM session s JOIN shift x ON x.session=s.name AND s.shift=x.n
    WHERE s.harness='play' AND s.ended IS NULL AND x.ended IS NULL ORDER BY s.name`).all();
  for (const { name, pid } of rows) assert.ok(lives(pid), name + " has no live host");
  return rows;
}

async function rehearse() {
  using folder = fs.mkdtempDisposableSync(join(tmpdir(), "rs-"));
  const base = fs.realpathSync(folder.path), home = join(base, "h");
  if (Buffer.byteLength(home + "/doors/" + "a".repeat(24) + "/socket") >= (process.platform === "darwin" ? 104 : 108))
    throw Error("Choose a shorter TMPDIR for the rehearsal's local sockets.");
  const { mirror, pin } = sign(base);
  const env = { HOME: base, PATH: process.env.PATH, TMPDIR: base, SWARM_DEMO: "1", SWARM_PORT: "0",
    DO_NOT_TRACK: "1", GIT_CONFIG_NOSYSTEM: "1", MCP_POOL_HOME: join(base, "pool") };
  for (const key of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) if (process.env[key]) env[key] = process.env[key];
  async function run(file, args, extra = {}, timeout = 15000) {
    try { return await execute(file, args, { env: { ...env, ...extra }, cwd: base, timeout }); }
    catch (error) { throw Error(args[0] + ": " + (error.stderr || error.signal || error.code).toString().slice(0, 420)); }
  }
  await run("sh", [join(CODE, "install.sh"), "--from", mirror, "--home", home, "--no-link", "--pubkey", pin, "--version", before]);
  const current = join(home, "current/bin/swarm");
  const board = (id, version) => {
    const root = join(base, id), install = version ? join(base, id + "-home") : home;
    const paths = pathsFor({ root, home: install, userHome: base });
    const executable = version ? join(home, "versions", version, "bin/swarm") : current;
    const cli = (args, timeout) => run(executable, args, { SWARM_HOME: install, SWARM_ROOT: root }, timeout);
    return { ...paths, cli, open: () => connect({ door: paths.socket, timeout: 5000 }) };
  };
  const ready = (b, version, last) => until(b.keeperFile, s => s.ready && s.version === version && s.hub !== last && lives(s.hub));
  const boards = [board("one"), board("two")];
  console.log("✔ Installed the first signed version from a local mirror.");
  {
    await using cleanup = new AsyncDisposableStack();
    const initial = [];
    for (const [i, b] of boards.entries()) {
      cleanup.defer(() => down({ root: b.root, agents: true }));
      await b.cli(["up"]);
      await ready(b, before);
      await b.cli(["set", "dispatch", "false"]);
      await b.cli(["harness", "try", "play", "--model", "play", "--spend"]);
      using client = await b.open();
      await client.do("zone.open", { id: "test", title: "Rehearsal" });
      for (let n = 0; n < 3 - i; n++) {
        try { await client.do("agent.start", { name: "worker-" + n, harness: "play", model: "play", zone: "test", text: "Stand by", wait: true }); }
        catch (error) {
          using db = new DatabaseSync(b.boardDb, { readOnly: true });
          const latest = db.prepare("SELECT state, why, step FROM session ORDER BY since DESC LIMIT 1").get();
          throw Error("On board " + (i + 1) + " agent " + (n + 1) + ": " + JSON.stringify(latest), { cause: error });
        }
      }
      initial.push(agents(b));
      assert.equal(initial[i].length, 3 - i);
    }
    console.log("✔ Five play agents are running on two boards.");
    const [first] = boards;
    await first.cli(["update", "--all", "--to", after, "--from", mirror], 40000);
    const watching = await until(first.updateFile, s => s.state === "watching" && s.writes_open);
    assert.equal(watching.boards.filter(b => b.run && b.ready && b.backup_path).length, 2);
    for (const [i, b] of boards.entries()) {
      await ready(b, after);
      assert.deepEqual(agents(b), initial[i]);
      using client = await b.open();
      await client.do("task.add", { title: "After upgrade", zone: "test" });
    }
    console.log("✔ Upgraded both boards without replacing a host and wrote new work.");
    let failed;
    for (let count = 0; count < 3; count++) {
      const state = await ready(first, after, failed);
      failed = state.hub;
      process.kill(failed, "SIGKILL");
    }
    const rollback = await until(first.updateFile, s => s.state === "rolled_back");
    assert.equal(rollback.bad.filter(row => row.version === after).length, 1);
    assert.equal(fs.readlinkSync(join(home, "current")), "versions/" + before);
    for (const [i, b] of boards.entries()) {
      await ready(b, before);
      assert.deepEqual(agents(b), initial[i]);
      using client = await b.open();
      assert.ok((await client.read("tasks", { zone: "test" })).rows.some(row => row.title === "After upgrade"));
    }
    console.log("✔ Three candidate crashes rolled back the group once; both tasks and all five hosts survived.");
  }
  {
    await using cleanup = new AsyncDisposableStack();
    const old = board("old", before), next = board("new", after);
    for (const b of [old, next]) {
      cleanup.defer(() => down({ root: b.root, agents: true }));
      await b.cli(["up"]);
    }
    using a = await old.open(), b = await next.open();
    assert.notEqual(a.table.version, b.table.version);
    const [host, at] = (await a.do("link.init", { name: "old", lead: "old", port: 0 })).say.split(" ");
    const [peer] = (await b.do("link.init", { name: "new", lead: "old", port: 0 })).say.split(" ");
    await a.do("link.add", { host: peer });
    await b.do("link.add", { host, at });
    assert.ok((await a.read("machines")).rows.some(row => row.id === "new" && row.online));
    assert.ok((await b.read("machines")).rows.some(row => row.id === "old" && row.online));
    console.log("✔ Old and new versions connected as distinct peers over TLS.");
  }
}

await rehearse();
