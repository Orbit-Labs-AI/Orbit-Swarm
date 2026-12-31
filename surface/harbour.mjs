import { execFile } from "node:child_process";
import { createServer } from "node:net";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { CODE, pathsFor } from "../core/paths.mjs";
import { down, stopBoardSync } from "../core/keep.mjs";
import { identity } from "../host/identity.mjs";
import { connect } from "./client.mjs";
import { scale, story, unit } from "./atlas.mjs";

const run = promisify(execFile);

export async function page(swarm) {
  const { url } = JSON.parse(await swarm("open", "--no-browser", "--json"));
  const { origin, hash } = new URL(url);
  const headers = { origin, "Content-Type": "application/json" };
  async function call(path, data) {
    const res = await fetch(origin + path, { headers, signal: AbortSignal.timeout(3000),
      ...(data && { method: "POST", body: JSON.stringify(data) }) });
    const body = await res.text();
    if (!res.ok) throw Error(path + " (" + res.status + "): " + body);
    if (path === "/enter") headers.cookie = res.headers.get("set-cookie").split(";")[0];
    return JSON.parse(body);
  }
  await call("/enter", { code: hash.slice(1) });
  headers["X-Swarm-Token"] = (await call("/api/boot")).answerToken;
  return { call, origin };
}

const MAX_SOCKET_PATH = process.platform === "darwin" ? 104 : 108;

async function tempPrefix(preferred) {
  const candidate = preferred || process.env.TMPDIR || os.tmpdir();
  try {
    const base = await realpath(candidate);
    const near = join(base, "sw-way-XXXXXX", "data", "state", "door", "hub.sock");
    const agentDoor = join(base, "sw-way-XXXXXX", "data", "agents", "core-1234-play-2", ".door", "socket");
    if (Buffer.byteLength(near) < MAX_SOCKET_PATH && Buffer.byteLength(agentDoor) < MAX_SOCKET_PATH) {
      return join(base, "sw-way-");
    }
  } catch {}
  return "/tmp/sw-way-";
}

const activePlaygrounds = new Set();
let exitHookArmed = false;
let cachedOwner = null;

function playgroundTestOwner() {
  if (process.env.SWARM_TEST_OWNER) return process.env.SWARM_TEST_OWNER;
  if (!process.env.NODE_TEST_CONTEXT) return null;
  if (cachedOwner) return cachedOwner;
  try {
    const id = identity(process.pid);
    if (id?.born && id?.boot) return (cachedOwner = `${process.pid}:${id.born}:${id.boot}`);
  } catch {}
  return (cachedOwner = String(process.pid));
}

function registerPlaygroundCleanup(fn) {
  if (!exitHookArmed) {
    exitHookArmed = true;
    process.on("exit", () => {
      for (const cleanup of [...activePlaygrounds]) {
        activePlaygrounds.delete(cleanup);
        try { cleanup(); } catch {}
      }
    });
  }
  activePlaygrounds.add(fn);
  return () => activePlaygrounds.delete(fn);
}

// A normal shutdown deliberately detaches the host processes so that a restart can find them.
async function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(err => err ? reject(err) : resolve(port));
    });
  });
}

export async function playground({ port = 0, keep = false, crew = false, search = process.env.PATH, tmpDir } = {}) {
  const chosenPort = port === null ? "0" : String(port === 0 ? await freePort() : port);
  const dir = await realpath(await mkdtemp(await tempPrefix(tmpDir)));
  const repo = join(dir, "project"), root = join(dir, "data"), agents = join(root, "agents");
  const env = { HOME: dir, PATH: search, SWARM_HOME: join(dir, "home"), SWARM_ROOT: root,
    SWARM_PORT: chosenPort, SWARM_DEMO: "1", DO_NOT_TRACK: "1", GIT_CONFIG_NOSYSTEM: "1", MCP_POOL_HOME: join(dir, "pool") };
  for (const key of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) if (process.env[key]) env[key] = process.env[key];
  const testOwner = playgroundTestOwner();
  if (testOwner) env.SWARM_TEST_OWNER = testOwner;
  if (crew) env.SWARM_DEMO_CREW = "1";
  const exec = async (file, ...args) => (await run(file, args, { cwd: dir, env, timeout: 8000 })).stdout.trim();
  const swarm = (...args) => exec(process.execPath, join(CODE, "bin/swarm"), ...args);
  const git = (...args) => exec("git", "-C", repo, ...args);
  const { socket } = pathsFor({ home: env.SWARM_HOME, root });
  let client, stopping;
  const fallback = () => {
    stopBoardSync(root);
    if (!keep) try { rmSync(dir, { recursive: true, force: true }); } catch {}
  };
  const disarm = registerPlaygroundCleanup(fallback);
  async function dispose() {
    try {
      client?.close();
      await down({ root, agents: true });
      if (!keep) await rm(dir, { recursive: true, force: true });
    } finally {
      disarm();
    }
  }
  const stop = () => stopping ??= dispose();
  try {
    await swarm("up");
    client = await connect({ door: socket });
    return { swarm, git, repo, agents, root, dir, env, client, socket, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** The board on which the story is played, with the zones of the map and those named in ZONES. CAST says what an agent does beside his part. */
export async function harbour({ port = 0, keep = false, search, crew, pace = 0, cast = {}, zones = [], language = "en", testProgram, tmpDir } = {}) {
  const words = await story(language), world = await playground({ port, keep, search, crew, tmpDir });
  const { swarm, git, repo, agents, client, stop } = world;
  try {
    const prepare = async () => {
      await mkdir(repo);
      await git("init", "-q");
      await git("symbolic-ref", "HEAD", "refs/heads/main");
      await git("config", "user.name", "Station");
      await git("config", "user.email", "station@example.invalid");
      await writeFile(join(repo, "map.mjs"), scale(words, 1, "distance * units"));
      await writeFile(join(repo, "unit.mjs"), testProgram ?? unit(words));
      await git("add", ".");
      await git("commit", "-qm", words.repo.first);
      for (const id of ["core", "atlas", ...zones]) await client.do("zone.open", { id, title: words.zones[id] });
      await client.do("set", { name: "startGap", value: "0" });
      await swarm("repo", "set", "core", "--path", repo, "--base", "main");
      await client.do("repo.hold", { zone: "core", why: words.repo.pair });
      const check = await client.do("check.add", { condition: "unit: `node unit.mjs`", zone: "core" });
      await client.do("check.allow", { id: ["C" + check.id] });
      return check;
    };
    const provision = await Promise.allSettled([
      prepare(), swarm("harness", "try", "play", "--model", "play", "--spend"), page(swarm)
    ]);
    for (const result of provision) if (result.status === "rejected") throw result.reason;
    const check = provision[0].value, board = provision[2].value;
    await writeFile(join(agents, "atlas.json"), JSON.stringify({ pace, language }));
    for (const [name, script] of Object.entries(cast)) {
      if (!/^[a-z0-9_-]+$/i.test(name)) throw Error("Invalid actor name");
      const folder = join(agents, name);
      await mkdir(folder, { mode: 0o700 });
      await writeFile(join(folder, "story.json"), JSON.stringify(script), { flag: "wx" });
    }
    async function begin(timeout = 10000) {
      let request;
      for await (const e of client.follow({ since: 0 }, { signal: AbortSignal.timeout(timeout) })) {
        if (e.kind === "check.steady" && e.ref === "check/" + check.id) {
          request = await board.call("/do/order", { key: "map", args: { text: words.order, zone: "core" } });
        }
        if (request && e.kind === "session.opened" && e.zone === "core") {
          await board.call("/do/agent.join", { key: "atlas-plan", args: { agent: e.ref.slice(8), post: "atlas/plan" } });
          return request;
        }
        if (["hub.fault", "run.failed", "run.unknown", "proof.failed", "session.failed", "task.held"].includes(e.kind))
          throw Error(e.kind + " " + e.ref + ": " + (e.data?.why || e.text));
      }
      throw Error("The map test has not passed on the initial checkout.");
    }
    return { ...world, ...board, begin };
  } catch (error) {
    await stop();
    throw Object.assign(error, { dir: world.dir });
  }
}
