import "./home.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { testHomeBase } from "./home.mjs";
import { kernel, person, stop } from "./kernel.mjs";
import { doVerb, read } from "../core/access.mjs";
import {
  errorBody, errors, exitCode, isProblem, problemOf, remoteProblem, rowLimit, statusCode, tokens
} from "../core/answer.mjs";
import { declared } from "../core/frame.mjs";
import { routes } from "../core/requests.mjs";
import { Hub } from "../core/hub.mjs";
import { MODULES } from "../core/modules.mjs";
import { local as OWNER } from "../core/rights.mjs";
import { Store } from "../core/store.mjs";
import { table as buildTable, validate as validateTable } from "../core/table.mjs";
import { argumentsOf, isDestination, partsOf } from "../core/usage.mjs";
import { command, mcpClient } from "../surface/command.mjs";
import { lex, matchCommand, parse } from "../surface/line.mjs";
import { bridge } from "../surface/mcp.mjs";

const CODE = path.resolve(import.meta.dirname, "..");
const BIN = path.join(CODE, "bin", "swarm");
const PKG = JSON.parse(fs.readFileSync(path.join(CODE, "package.json"), "utf8"));
const DOCS_ERRORS = fs.readFileSync(path.join(CODE, "docs", "errors.md"), "utf8");
const HEADERS = { "X-Content-Type-Options": "nosniff" };
const MCP_MODERN = "2026-07-28";
const MCP_NS = "io.modelcontextprotocol/";
const MCP_META = { [MCP_NS + "protocolVersion"]: MCP_MODERN, [MCP_NS + "clientCapabilities"]: {} };
const VALID_RIGHTS = new Set(["see", "say", "work", "lead", "admin", "own"]);
const ALLOWED_EMPTY_MODULES = new Set(["node", "env", "usage", "allowance", "machine", "learn"]);
const PORT_MIN = 5810;
const PORT_MAX = 5819;
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/;

function makeIso(t, name) {
  const dir = fs.mkdtempSync(path.join(testHomeBase, name + "-"));
  const home = path.join(dir, "h");
  const swarmHome = path.join(dir, "s");
  const root = path.join(dir, "r");
  const tmp = path.join(dir, "tmp");
  const pool = path.join(dir, "pool");
  for (const d of [home, swarmHome, root, tmp, pool]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, home, swarmHome, root, tmp, pool };
}

function cleanEnv(iso, port = PORT_MIN, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(?:ORBIT_|PI_|REX_|SWARM_|MCP_POOL_HOME$|DO_NOT_TRACK$)/.test(k)) continue;
    env[k] = v;
  }
  return {
    ...env,
    HOME: iso.home,
    SWARM_HOME: iso.swarmHome,
    SWARM_ROOT: iso.root,
    TMPDIR: iso.tmp,
    SWARM_PORT: String(port),
    SWARM_INBOXES: path.join(iso.dir, "inbox"),
    SWARM_PI_SESSIONS: path.join(iso.dir, "pi"),
    MCP_POOL_HOME: iso.pool,
    ...extra
  };
}

function runCli(args, { env, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(BIN, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    const out = [], err = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`CLI timed out after ${timeoutMs}ms: swarm ${args.join(" ")}`));
    }, timeoutMs);
    child.stdout.on("data", c => out.push(c));
    child.stderr.on("data", c => err.push(c));
    child.on("error", e => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code,
        signal,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8")
      });
    });
  });
}

async function listenInRange(server) {
  for (let port = PORT_MIN; port <= PORT_MAX; port++) {
    const ok = await new Promise(resolve => {
      const onErr = () => { server.removeListener("listening", onOk); resolve(false); };
      const onOk = () => { server.removeListener("error", onErr); resolve(true); };
      server.once("error", onErr);
      server.once("listening", onOk);
      server.listen(port, "127.0.0.1");
    });
    if (ok) return port;
  }
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.address().port;
}

function closeServer(server) {
  return new Promise(resolve => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

async function startRouteServer(t, hub, callerFor = () => OWNER) {
  const handle = routes(hub, HEADERS);
  const server = http.createServer((req, res) => handle(req, res, callerFor(req)));
  const port = await listenInRange(server);
  t.after(() => closeServer(server));
  const req = async (method, urlPath, body, headers = {}) => {
    const raw = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: {
        connection: "close",
        ...(raw !== undefined && !("content-type" in Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])))
          ? { "Content-Type": "application/json" } : {}),
        ...headers
      },
      body: raw,
      signal: AbortSignal.timeout(5000)
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    return { status: res.status, headers: res.headers, text, json };
  };
  return { port, server, req };
}

function checkDefaultMatchesType(spec, value) {
  if (spec.anyOf) return spec.anyOf.some(branch => checkDefaultMatchesType(branch, value));
  if (spec.enum) return spec.enum.includes(value);
  if (spec.type === "integer") return Number.isInteger(value);
  if (spec.type === "number") return typeof value === "number" && Number.isFinite(value);
  if (spec.type === "boolean") return typeof value === "boolean";
  if (spec.type === "string") return typeof value === "string";
  if (spec.type === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
  if (spec.type === "array") return Array.isArray(value) && value.every(item => checkDefaultMatchesType(spec.items, item));
  return true;
}

async function seedMatrixHub(t) {
  const hub = kernel(t);
  const now = hub.now();
  await doVerb(hub, "zone.open", { args: { id: "core", title: "Core" } }, OWNER);
  await doVerb(hub, "zone.open", { args: { id: "secret-iso", title: "Isolated", isolated: true } }, OWNER);
  const coreTask = await doVerb(hub, "task.add", { args: { zone: "core", title: "Core task" } }, OWNER);
  const isoTask = await doVerb(hub, "task.add", { args: { zone: "secret-iso", title: "Secret task" } }, OWNER);
  const msg = await doVerb(hub, "say", { args: { text: "Welcome to core", to: ["core"], zone: "core" } }, OWNER);

  for (const [id, level, zone] of [
    ["alice", 1, "core"],
    ["bob", 3, "core"],
    ["carol", 5, "core"],
    ["global-admin", 5, "*"]
  ]) {
    hub.tables.person.add({ id, title: id, state: "open", by: "user", at: now, salt: "salt-" + id });
    hub.store.run("INSERT INTO granted(person, zone, level, by, at) VALUES (?, ?, ?, ?, ?)", id, zone, level, "user", now);
  }
  const reader = { name: "alice", person: "alice", role: "member", trust: "member", proof: "device" };
  const worker = { name: "bob", person: "bob", role: "member", trust: "member", proof: "device" };
  const zoneAdmin = { name: "carol", person: "carol", role: "member", trust: "member", proof: "device" };
  const globalAdmin = { name: "global-admin", person: "global-admin", role: "member", trust: "member", proof: "device" };
  const guest = { name: "guest", person: "guest", role: "guest", trust: "outside", proof: null };
  const agent = person(hub, "core-agent", { role: "build", zone: "core" });
  hub.tables.post.add({ session: agent.name, zone: "core", role: "build", state: "held", since: now });
  const agentCaller = { name: agent.name, person: "user", role: "build", zone: "core", session: agent.name, trust: "own", proof: null };
  return { hub, coreTask, isoTask, msg, reader, worker, zoneAdmin, globalAdmin, guest, agentCaller };
}

function mcpHarness(client) {
  const sent = [];
  const session = bridge(client, frame => sent.push(frame));
  let seq = 0;
  async function send(method, params = {}, extra = {}) {
    const id = ++seq;
    await session.receive({ jsonrpc: "2.0", id, method, params, ...extra });
    return sent.find(f => f.id === id);
  }
  return { session, sent, send };
}

test("all 36 registered modules declare valid, unique verbs and reads with matching schemas and examples", t => {
  assert.equal(MODULES.length, 36);
  const seenMod = new Set();
  for (const mod of MODULES) {
    assert.ok(mod?.name && typeof mod.name === "string");
    assert.equal(Object.hasOwn(Object.prototype, mod.name), false);
    assert.equal(seenMod.has(mod.name), false, `duplicate module ${mod.name}`);
    seenMod.add(mod.name);
    const hasOps = Object.keys(mod.verbs ?? {}).length > 0 || Object.keys(mod.reads ?? {}).length > 0;
    if (!hasOps) {
      assert.ok(ALLOWED_EMPTY_MODULES.has(mod.name), `unexpected zero-operation module: ${mod.name}`);
      const contributes = Object.keys(mod.tables ?? {}).length > 0 || Object.keys(mod.handles ?? {}).length > 0
        || Object.keys(mod.events ?? {}).length > 0 || typeof mod.make === "function";
      assert.ok(contributes, `empty module ${mod.name} contributes nothing`);
    }
  }

  const hub = kernel(t);
  assert.doesNotThrow(() => validateTable(hub, []));
  const full = declared(MODULES, { schema: true });
  const live = buildTable(hub, { visible: () => true, schema: true });
  assert.equal(full.functions.length, live.functions.length);
  assert.equal(full.digest, live.digest, "table digest must be deterministic across declared() and live buildTable()");
  assert.ok(full.functions.filter(f => f.kind === "verb").length >= 200);
  assert.ok(full.functions.filter(f => f.kind === "read").length >= 100);

  const names = new Set();
  for (const fn of full.functions) {
    assert.equal(names.has(fn.name), false, `duplicate command ${fn.name}`);
    names.add(fn.name);
    assert.ok(VALID_RIGHTS.has(fn.right), `${fn.name} has invalid right ${fn.right}`);
    assert.ok(typeof fn.say === "string" && fn.say.trim().length > 0 && fn.say.length <= 90 && !/[\r\n]/.test(fn.say), `bad say for ${fn.name}`);
    assert.ok(Array.isArray(fn.eg) && fn.eg.length > 0 && fn.eg.every(s => s.startsWith("swarm ")), `bad eg for ${fn.name}`);
    if (fn.kind === "read") assert.ok(typeof fn.read === "string" && fn.read.length > 0, `read ${fn.name} lacks read id`);
    if (fn.later) assert.ok(!fn.secret && !fn.issues && !fn.waits, `${fn.name} combines later with secret/issues/waits`);
    assert.equal(fn.schema?.type, "object", `${fn.name} schema must be object`);
    assert.equal(fn.schema?.additionalProperties, false, `${fn.name} schema must forbid unknown props`);
    const argNames = new Set();
    for (const arg of fn.args) {
      assert.equal(argNames.has(arg.name), false, `${fn.name} duplicates arg ${arg.name}`);
      argNames.add(arg.name);
      assert.ok(Object.hasOwn(fn.schema.properties, arg.name), `${fn.name} missing schema property ${arg.name}`);
    }
    for (const req of fn.schema.required ?? []) {
      assert.ok(Object.hasOwn(fn.schema.properties, req), `${fn.name} requires undeclared property ${req}`);
    }
    for (const [prop, spec] of Object.entries(fn.schema.properties)) {
      if (Object.hasOwn(spec, "default")) {
        assert.ok(checkDefaultMatchesType(spec, spec.default), `${fn.name}.${prop} default fails its schema`);
      }
    }
    const egArgv = lex(fn.eg[0].slice(6));
    const matched = matchCommand(full, egArgv);
    assert.equal(matched?.name, fn.name, `eg[0] '${fn.eg[0]}' resolved to ${matched?.name} instead of ${fn.name}`);
  }
});

test("parameter validation rejects missing required args, unknown options and bad types across all declared commands", async t => {
  const { hub } = await seedMatrixHub(t);
  const full = buildTable(hub, { visible: () => true, schema: true });
  let checkedRequired = 0;

  for (const fn of full.functions) {
    const parts = partsOf(fn);
    const mustNoAlt = parts.filter(p => p.must && (!p.instead || p.instead.length === 0));
    if (!mustNoAlt.length) continue;
    checkedRequired++;
    const descriptor = fn.kind === "read" ? hub.reads.get(fn.read) : hub.verbs.get(fn.name);
    const clientOnlyDest = mustNoAlt.every(p => isDestination(fn, p));
    if (clientOnlyDest) {
      assert.deepEqual(argumentsOf(descriptor, { args: {} }, hub.now(), { resolveRelative: false }), {});
      const destKey = mustNoAlt[0].word ?? mustNoAlt[0].option;
      assert.throws(
        () => argumentsOf(descriptor, { args: { [destKey]: "/tmp/dest" } }, hub.now(), { resolveRelative: false }),
        err => isProblem(err) && err.code === "usage" && err.status === 400 && exitCode(err) === 2,
        `argumentsOf must reject client-only destination ${destKey} for ${fn.name}`
      );
    } else {
      assert.throws(
        () => argumentsOf(descriptor, { args: {} }, hub.now(), { resolveRelative: false }),
        err => isProblem(err) && err.code === "usage" && err.status === 400 && exitCode(err) === 2,
        `argumentsOf should reject empty args for ${fn.name}`
      );
    }
    assert.throws(
      () => parse(full, fn.name.split(".")),
      err => isProblem(err) && err.code === "usage" && err.status === 400 && exitCode(err) === 2,
      `CLI parse should reject missing required args for ${fn.name}`
    );
  }
  assert.ok(checkedRequired >= 200, `expected >=200 required-arg commands, checked ${checkedRequired}`);

  assert.throws(() => parse(full, ["task", "list", "--no-such-flag"]), err => err.code === "usage" && err.option === "no-such-flag");
  assert.throws(() => parse(full, ["me", "extra-word"]), err => err.code === "usage");
  for (const bad of [0, -1, 501, 1.5, "", null, true]) {
    assert.throws(() => rowLimit(bad), err => err.code === "usage" && err.status === 400);
  }

  const { req } = await startRouteServer(t, hub);
  const badArg = await req("POST", "/do/task.add", { key: "k-val-1", args: { zone: "core", title: "x", bogus: true } });
  assert.equal(badArg.status, 400);
  assert.equal(badArg.json?.error, "usage");

  const missingKey = await req("POST", "/do/task.add", { args: { zone: "core", title: "x" } });
  assert.equal(missingKey.status, 400);
  assert.equal(missingKey.json?.error, "usage");

  const postRead = await req("POST", "/do/task.list", { key: "k-val-2", args: {} });
  assert.equal(postRead.status, 200);
  const getVerb = await req("GET", "/api/task.add");
  assert.equal(getVerb.status, 404);

  const badIntRead = await req("GET", "/api/task.list?limit=notanint");
  assert.equal(badIntRead.status, 400);
  assert.equal(badIntRead.json?.error, "usage");

  const badType = await req("POST", "/do/zone.open", { key: "k-val-3", args: { id: "z-bad", most: "abc" } });
  assert.equal(badType.status, 400);
  assert.equal(badType.json?.error, "usage");

  const badEnum = await req("POST", "/do/zone.open", { key: "k-val-4", args: { id: "z-bad", joins: "invalid" } });
  assert.equal(badEnum.status, 400);
  assert.equal(badEnum.json?.error, "usage");

  const badMime = await req("POST", "/do/say", '{"key":"k","args":{"text":"hi"}}', { "Content-Type": "text/plain" });
  assert.equal(badMime.status, 415);
  assert.equal(badMime.json?.error, "usage");

  const badEnv = await req("POST", "/do/say", { key: "k-env", args: { text: "hi" }, surprise: 1 });
  assert.equal(badEnv.status, 400);
  assert.equal(badEnv.json?.error, "usage");

  const tooBig = await req("POST", "/do/say", JSON.stringify({ key: "k-big", args: { text: "a".repeat(1024 * 1024 + 64) } }));
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.json?.error, "large");
});

test("all 19 error classes in docs/errors.md match core/answer.mjs and HTTP/CLI mapping exactly", async t => {
  const docEntries = [...DOCS_ERRORS.matchAll(/^`([a-z]+)` \| (\d+) \| (\d+) \| (.+)$/gm)]
    .map(m => ({ code: m[1], status: Number(m[2]), exit: Number(m[3]), meaning: m[4].trim() }));
  assert.equal(docEntries.length, 19);
  assert.deepEqual(docEntries.map(e => e.code).sort(), Object.keys(errors).sort());

  for (const entry of docEntries) {
    const spec = errors[entry.code];
    assert.equal(spec.status, entry.status, `status mismatch for ${entry.code}`);
    assert.equal(spec.exit, entry.exit, `exit mismatch for ${entry.code}`);
    assert.equal(typeof spec.say, "string");
    assert.ok(spec.say.length > 0);

    const err = problemOf(entry.code, "matrix {code}", { code: entry.code }, entry.code === "much" ? { wait: 2500 } : {});
    assert.equal(isProblem(err), true);
    const body = errorBody(err);
    assert.equal(body.error, entry.code);
    assert.equal(body.status, entry.status);
    assert.equal(statusCode(body), entry.status);
    assert.equal(exitCode(body), entry.exit);
    const zhBody = errorBody(err, "zh");
    assert.equal(zhBody.error, entry.code);
    assert.equal(zhBody.status, entry.status);
    const rebuilt = remoteProblem(body, entry.status);
    assert.equal(rebuilt?.code, entry.code);
    assert.equal(rebuilt?.status, entry.status);
  }

  assert.equal(statusCode({ held: true }), 202);
  assert.equal(statusCode({ kept: true }), 202);
  assert.equal(statusCode({ kept: 1, queued: 1 }), 202);
  assert.equal(statusCode({ ok: true }), 200);
  assert.equal(errorBody(Object.assign(new Error("disk"), { code: "ENOSPC" })).error, "full");
  assert.equal(errorBody(Object.assign(new Error("sqlite"), { errcode: 13 })).error, "full");
  assert.equal(errorBody(Object.assign(new Error("busy"), { errcode: 5 })).error, "clash");
  assert.equal(errorBody(Object.assign(new Error("locked"), { errcode: 6 })).error, "clash");
  assert.equal(errorBody(Object.assign(new Error("gone"), { code: "content.missing", digest: "abcdef123456" })).error, "missing");
  const leaked = errorBody(new Error("INTERNAL_STACK_SECRET_XYZ"));
  assert.equal(leaked.error, "broken");
  assert.equal(leaked.status, 500);
  assert.equal(exitCode(leaked), 9);
  assert.equal(leaked.say.includes("INTERNAL_STACK_SECRET_XYZ"), false);

  // Real HTTP responses for every reachable class on a live hub, plus synthetic module throw for remaining transport codes.
  const { hub, coreTask, reader, worker, agentCaller } = await seedMatrixHub(t);
  let activeCaller = OWNER;
  const { req } = await startRouteServer(t, hub, () => activeCaller);

  const health = await req("GET", "/healthz");
  assert.equal(health.status, 200);
  assert.equal(health.json?.ok, true);
  assert.equal((await req("POST", "/healthz")).status, 405);

  const observed = new Map();
  const record = (res, expectedCode) => {
    assert.equal(res.status, errors[expectedCode].status, `HTTP status for ${expectedCode}`);
    assert.equal(res.json?.error, expectedCode, `HTTP error code for ${expectedCode}: ${res.text}`);
    assert.equal(typeof res.json?.say, "string");
    observed.set(expectedCode, res);
  };

  record(await req("POST", "/do/task.add", { key: "e-usage", args: {} }), "usage");
  record(await req("POST", "/do/no.such.verb", { key: "e-unk", args: {} }), "unknown");
  record(await req("POST", "/do/task.show", { key: "e-mis" }, {}), "usage");
  record(await req("GET", "/api/task.show?id=T999999"), "missing");
  record(await req("POST", "/do/say", { key: "e-cnt", args: { text: "   ", zone: "core" } }), "content");
  record(await req("POST", "/do/say", JSON.stringify({ key: "e-lrg", args: { text: "z".repeat(1024 * 1024 + 10) } })), "large");
  record(await req("POST", "/do/say", { key: "e-old", args: { text: "hi" } }, { "Swarm-Version": '"0.1.0";protocol="9.0";min=0;max=0' }), "old");
  record(await req("POST", "/do/say", { key: "e-cwd", args: { text: "hi", zone: "core" }, cwd: "/tmp" }), "usage");

  // auth (401)
  activeCaller = null;
  record(await req("POST", "/do/say", { key: "e-auth", args: { text: "hi" } }), "auth");

  // person (403)
  activeCaller = agentCaller;
  record(await req("POST", "/do/member.grant", { key: "e-per", args: { person: "bob", right: "lead" } }), "person");

  // right (403)
  activeCaller = reader;
  record(await req("GET", "/api/me?as=bob"), "right");

  // again (409): reuse idempotency key with different payload
  activeCaller = OWNER;
  const firstSay = await req("POST", "/do/say", { key: "e-again-key", args: { text: "first", to: ["core"], zone: "core" } });
  assert.equal(firstSay.status, 200);
  record(await req("POST", "/do/say", { key: "e-again-key", args: { text: "second", to: ["core"], zone: "core" } }), "again");

  // state (409): write blocked in rest mode for non-admin worker
  await req("POST", "/do/server.rest", { key: "e-rest-on", args: { on: true } });
  activeCaller = worker;
  record(await req("POST", "/do/say", { key: "e-state", args: { text: "blocked", to: ["core"], zone: "core" } }), "state");
  activeCaller = OWNER;
  await req("POST", "/do/server.rest", { key: "e-rest-off", args: { off: true } });

  // much (429): exhaust per-door rate bucket for agentCaller (callRate=1 => burst 5)
  hub.setTo("callRate", 1);
  activeCaller = agentCaller;
  let gotMuch = null;
  for (let i = 0; i < 12; i++) {
    const r = await req("GET", "/api/task.list");
    if (r.status === 429) { gotMuch = r; break; }
  }
  assert.ok(gotMuch, "expected HTTP 429 rate limit for agentCaller");
  record(gotMuch, "much");

  // Isolated scratch hub with a probe verb to assert HTTP serialization of the remaining rare codes
  // (place, clash, maybe, full, away, time, broken) through the exact same core/requests.mjs route handler.
  const store2 = new Store(":memory:");
  const hub2 = new Hub(store2, { log: () => {} }).use(...MODULES, {
    name: "matrixprobe",
    verbs: {
      "matrixprobe.err": {
        right: "see",
        args: "<kind>",
        say: "Test-only error serialization probe",
        eg: ["swarm matrixprobe err broken"],
        run(_h, { kind }) {
          if (kind === "raw") throw new Error("TOP_SECRET_TRACE");
          if (kind === "much") throw problemOf("much", "slow down", {}, { wait: 3000 });
          throw problemOf(kind, "probe {kind}", { kind });
        }
      }
    }
  });
  t.after(async () => { await stop(hub2); });
  const srv2 = await startRouteServer(t, hub2, () => OWNER);
  for (const code of ["place", "clash", "maybe", "full", "away", "time", "broken"]) {
    const res = await srv2.req("POST", "/do/matrixprobe.err", { key: "mp-" + code, args: { kind: code === "broken" ? "raw" : code } });
    record(res, code);
    if (code === "broken") assert.equal(res.json.say.includes("TOP_SECRET_TRACE"), false);
  }
  const muchWait = await srv2.req("POST", "/do/matrixprobe.err", { key: "mp-much", args: { kind: "much" } });
  assert.equal(muchWait.status, 429);
  assert.equal(muchWait.headers.get("retry-after"), "3");

  assert.equal(observed.size, 19, `expected all 19 error codes verified over HTTP, got: ${[...observed.keys()].join(",")}`);
  assert.ok(coreTask);
});

test("MCP tool surface parity and strict permission boundaries across owner, read-only, worker, admin, agent and isolated zones", async t => {
  const { hub, coreTask, isoTask, reader, worker, zoneAdmin, globalAdmin, guest, agentCaller } = await seedMatrixHub(t);

  const clientFor = (caller, { confinedWorkspace = null } = {}) => {
    const scope = () => {
      const tNow = buildTable(hub, {
        visible: fn => {
          if (caller.trust === "outside" && ["member.invite", "member.allow", "secret.allow", "public.on", "program.add", "program.set"].includes(fn.name)) return false;
          if (fn.secret && caller !== OWNER) return false;
          if (caller !== OWNER && fn.right === "own") return false;
          if (caller.session && (fn.final || fn.right === "admin")) return false;
          if (caller === reader && !["see"].includes(fn.right)) return false;
          if (caller === guest && fn.right !== "see") return false;
          return true;
        },
        schema: true
      });
      return tNow;
    };
    const base = {
      version: PKG.version,
      task: coreTask.id,
      workspace: confinedWorkspace,
      refresh: async () => scope(),
      get table() { return scope(); },
      get window() { return "win-" + caller.name; },
      async read(name, args) { return read(hub, name, args, caller); },
      async do(name, args, opts = {}) {
        const res = await doVerb(hub, name, { args, key: opts.key, dry: opts.dry }, caller);
        if (opts.form?.as === "words") return { text: typeof res === "string" ? res : JSON.stringify(res) };
        return res;
      },
      async put() { return { digest: "sha256:0" }; },
      follow: async function* () {},
      close() {}
    };
    return mcpClient(base);
  };

  // Modern 2026-07-28 discovery + owner tool budget & parity.
  const ownerMcp = mcpHarness(clientFor(OWNER));
  t.after(() => ownerMcp.session.close());
  const disc = await ownerMcp.send("server/discover", { _meta: MCP_META });
  assert.equal(disc.result?.resultType, "complete");
  assert.ok(disc.result.supportedVersions.includes(MCP_MODERN));

  const ownerList = await ownerMcp.send("tools/list", { _meta: MCP_META });
  const ownerTools = ownerList.result.tools;
  assert.equal(ownerTools.length, 10);
  assert.ok(tokens(JSON.stringify(ownerTools)) < 1300, `owner MCP tool list exceeded 1300 tokens`);
  assert.deepEqual(
    ownerTools.map(x => x.name),
    ["say", "ask", "answer", "inbox", "next", "task_show", "task_hand", "find", "read", "swarm"]
  );

  const ownerTable = buildTable(hub, { visible: () => true, schema: true });
  for (const tool of ownerTools) {
    if (tool.name === "swarm") continue;
    const fnName = tool.name.replace("_", ".");
    const fn = ownerTable.functions.find(f => f.name === fnName);
    assert.ok(fn, `MCP tool ${tool.name} has no matching CLI/HTTP function ${fnName}`);
    assert.ok(!fn.secret && !fn.issues && !fn.final && !fn.offline, `forbidden function exposed as MCP tool: ${fnName}`);
    assert.equal(tool.inputSchema.additionalProperties, false);
    if (fn.kind === "read") assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} should declare readOnlyHint`);
    else assert.equal(tool.annotations?.readOnlyHint, undefined, `mutating tool ${tool.name} must not declare readOnlyHint`);
    assert.deepEqual(tool.inputSchema.required ?? [], fn.schema.required ?? [], `required parity mismatch on ${tool.name}`);
  }
  const readTool = ownerTools.find(x => x.name === "read");
  assert.equal(Object.hasOwn(readTool.inputSchema.properties, "to"), false, "MCP read tool must strip local --to destination");

  // Legacy 2025-11-25 handshake parity + basic call & validation refusal.
  const legacyMcp = mcpHarness(clientFor(OWNER));
  t.after(() => legacyMcp.session.close());
  const init = await legacyMcp.send("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.result?.protocolVersion, "2025-11-25");
  await legacyMcp.session.receive({ jsonrpc: "2.0", method: "notifications/initialized" });
  const badMcpArgs = await legacyMcp.send("tools/call", { name: "task_show", arguments: { id: coreTask.id, unexpected: true } });
  assert.equal(badMcpArgs.result?.isError, true);
  const okMcpTask = await legacyMcp.send("tools/call", { name: "task_show", arguments: { id: coreTask.id } });
  assert.equal(okMcpTask.result?.isError, undefined);
  assert.match(okMcpTask.result.content[0].text, new RegExp(coreTask.id));

  // Read-only member (see in core): mutating tools hidden, writes rejected with zero DB mutation.
  const readerMcp = mcpHarness(clientFor(reader));
  t.after(() => readerMcp.session.close());
  const readerTools = (await readerMcp.send("tools/list", { _meta: MCP_META })).result.tools.map(x => x.name);
  assert.deepEqual(readerTools, ["answer", "inbox", "task_show", "find", "read", "swarm"]);
  const msgCountBefore = hub.store.value("SELECT count(*) FROM message");
  const deniedSay = await readerMcp.send("tools/call", { _meta: MCP_META, name: "swarm", arguments: { line: 'say "nope" --to core --zone core --json' } });
  assert.equal(deniedSay.result?.isError, true);
  assert.ok(["unknown", "right"].includes(JSON.parse(deniedSay.result.content[0].text).error));
  assert.equal(hub.store.value("SELECT count(*) FROM message"), msgCountBefore);
  const deniedSecret = await readerMcp.send("tools/call", { _meta: MCP_META, name: "swarm", arguments: { line: "key add openai --name k1 --json" } });
  assert.equal(deniedSecret.result?.isError, true);
  const deniedOffline = await readerMcp.send("tools/call", { _meta: MCP_META, name: "swarm", arguments: { line: "doctor --json" } });
  assert.equal(deniedOffline.result?.isError, true);

  // Worker in core: can read coreTask, cannot read or mutate isolated zone (masked as missing, no existence leak).
  const workerClient = clientFor(worker);
  const workerMcp = mcpHarness(workerClient);
  t.after(() => workerMcp.session.close());
  const coreOk = await workerMcp.send("tools/call", { _meta: MCP_META, name: "task_show", arguments: { id: coreTask.id } });
  assert.equal(coreOk.result?.isError, undefined);
  const isoBlocked = await workerMcp.send("tools/call", { _meta: MCP_META, name: "swarm", arguments: { line: `task show ${isoTask.id} --json` } });
  assert.equal(isoBlocked.result?.isError, true);
  assert.equal(JSON.parse(isoBlocked.result.content[0].text).error, "missing");

  // Isolated zone boundary strictly blocks even a non-owner with global '*' admin grant!
  assert.throws(
    () => read(hub, "task", { id: isoTask.id }, globalAdmin),
    err => err.code === "missing" && err.status === 404
  );
  await assert.rejects(
    async () => doVerb(hub, "task.add", { args: { zone: "secret-iso", title: "intrude" } }, globalAdmin),
    err => err.code === "missing" && err.status === 404
  );
  await assert.rejects(
    async () => doVerb(hub, "member.cut", { args: { who: "alice" } }, zoneAdmin),
    err => err.code === "right" || err.code === "person" || err.code === "unknown"
  );
  // Note: core/access.mjs personOnly() currently maps 403 through rights.mjs fail(403) -> "right" (vs HTTP route "person").
  await assert.rejects(
    async () => doVerb(hub, "member.grant", { args: { person: "alice", right: "lead" } }, agentCaller),
    err => err.status === 403 && err.message === "only a person does this" && ["person", "right"].includes(err.code)
  );
  // Owner can read the isolated zone task, and confined MCP blocks secret/offline/traversal calls.
  assert.equal(read(hub, "task", { id: isoTask.id }, OWNER).id, isoTask.id);
  const confinedClient = {
    version: PKG.version,
    workspace: testHomeBase,
    table: ownerTable,
    refresh: async () => ownerTable,
    do: async () => { throw new Error("must not execute"); },
    read: async () => { throw new Error("must not execute"); },
    put: async () => { throw new Error("must not execute"); },
    follow: async function* () {},
    close() {}
  };
  for (const args of [["doctor"], ["update"], ["uninstall"], ["completion", "bash"], ["key", "add", "openai", "--name", "x"]]) {
    await assert.rejects(() => command(confinedClient, args, { confined: true }), err => ["right", "unknown", "usage"].includes(err.error));
  }
  await assert.rejects(
    () => command(confinedClient, ["read", "A1", "--to", "../../etc/passwd"], { confined: true }),
    err => ["right", "usage"].includes(err.error)
  );
  await assert.rejects(
    () => command(confinedClient, ["write", "docs:/x.md", "/etc/passwd"], { confined: true }),
    err => err.error === "right"
  );
});

test("swarm doctor exit codes (fresh, corrupt DB, corrupt keeper, busy port) stay read-only and leave zero stray files", async t => {
  // 1. Fresh empty install: doctor -> 1 (folder look), doctor --install -> 1 (manifest/path)
  const fresh = makeIso(t, "doc-fresh");
  const freshEnv = cleanEnv(fresh, PORT_MIN + 1);
  const docFresh = await runCli(["doctor", "--json"], { env: freshEnv });
  assert.equal(docFresh.code, 1, `expected exit 1 on fresh install, stderr=${docFresh.stderr}`);
  assert.equal(docFresh.stderr, "", "bin/swarm doctor --json should have clean stderr");
  const freshJson = JSON.parse(docFresh.stdout);
  assert.equal(freshJson.ok, false);
  assert.equal(freshJson.exitCode, 1);
  assert.equal(freshJson.cause, "folder");
  assert.equal(freshJson.answers.length, 18);
  assert.equal(fs.existsSync(path.join(fresh.root, "state", "board.db")), false, "doctor must not create board.db");

  const docInst = await runCli(["doctor", "--install", "--json"], { env: freshEnv });
  assert.equal(docInst.code, 1);
  assert.equal(docInst.stderr, "");
  const instJson = JSON.parse(docInst.stdout);
  assert.equal(instJson.ok, false);
  assert.equal(instJson.checks.find(c => c.id === "install.manifest")?.ok, false);
  assert.equal(instJson.checks.find(c => c.id === "install.path")?.ok, false);

  // 2. Corrupt board.db: doctor -> 2 (cause board) and never mutates the file.
  const corruptDb = makeIso(t, "doc-corrupt-db");
  const stateDir = path.join(corruptDb.root, "state");
  fs.mkdirSync(path.join(stateDir, "door"), { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  const dbPath = path.join(stateDir, "board.db");
  const poison = Buffer.from("not a valid sqlite database");
  fs.writeFileSync(dbPath, poison);
  const dbRes = await runCli(["doctor", "--json"], { env: cleanEnv(corruptDb, PORT_MIN + 2) });
  assert.equal(dbRes.code, 2, `expected exit 2 on corrupt board.db, got ${dbRes.code}`);
  const dbJson = JSON.parse(dbRes.stdout);
  assert.equal(dbJson.ok, false);
  assert.equal(dbJson.exitCode, 2);
  assert.equal(dbJson.cause, "board");
  assert.ok(dbJson.next.includes("swarm server restore <backup>"));
  assert.deepEqual(fs.readFileSync(dbPath), poison, "doctor must not modify corrupt board.db");

  // 3. Corrupt keeper.json: doctor -> 2 (cause service).
  const keeperPath = path.join(stateDir, "keeper.json");
  fs.writeFileSync(keeperPath, "{not-valid-json");
  const kpRes = await runCli(["doctor", "--json"], { env: cleanEnv(corruptDb, PORT_MIN + 2) });
  assert.equal(kpRes.code, 2);
  assert.equal(JSON.parse(kpRes.stdout).cause, "service");

  // 4. Busy port within 5810-5819: doctor -> 2 (port broken).
  const healthy = makeIso(t, "doc-busy-port");
  const hState = path.join(healthy.root, "state");
  fs.mkdirSync(path.join(hState, "door"), { recursive: true, mode: 0o700 });
  fs.chmodSync(hState, 0o700);
  const dummy = net.createServer();
  const busyPort = await listenInRange(dummy);
  t.after(() => closeServer(dummy));
  const db = new DatabaseSync(path.join(hState, "board.db"));
  db.exec("CREATE TABLE event (seq INTEGER PRIMARY KEY); INSERT INTO event VALUES (1);");
  db.close();
  const busyRes = await runCli(["doctor", "--json"], { env: cleanEnv(healthy, busyPort) });
  assert.equal(busyRes.code, 2);
  const busyJson = JSON.parse(busyRes.stdout);
  assert.equal(busyJson.answers.find(a => a.id === "port")?.state, "broken");
});

test("CLI version, --version, --help, error exit codes and completion are clean and leave zero stray handles or daemons", async t => {
  const iso = makeIso(t, "cli-clean");
  const env = cleanEnv(iso, PORT_MIN + 3);

  const ver = await runCli(["version"], { env });
  assert.equal(ver.code, 0);
  assert.equal(ver.stderr, "");
  assert.equal(ANSI_RE.test(ver.stdout), false);
  assert.match(ver.stdout.trim(), new RegExp(`^orbit-swarm ${PKG.version.replaceAll(".", "\\.")} \\(node v`));

  const verJson = await runCli(["version", "--json"], { env });
  assert.equal(verJson.code, 0);
  assert.equal(verJson.stderr, "");
  const vj = JSON.parse(verJson.stdout);
  assert.equal(vj.version, PKG.version);
  assert.equal(vj.package, PKG.version);
  assert.ok(Array.isArray(vj.protocol) && vj.protocol.length === 3);

  // --version is rejected cleanly as an unknown option (usage, exit 2).
  const dashVer = await runCli(["--version", "--json"], { env });
  assert.equal(dashVer.code, 2);
  assert.equal(dashVer.stderr.includes("no option --version") || JSON.parse(dashVer.stderr).error === "usage", true);
  assert.equal(JSON.parse(dashVer.stderr).option, "version");

  const helpEn = await runCli(["--help"], { env });
  assert.equal(helpEn.code, 0);
  assert.equal(helpEn.stderr, "");
  assert.equal(ANSI_RE.test(helpEn.stdout), false);
  assert.match(helpEn.stdout, /^swarm COMMAND \[--json\]/m);

  const helpZh = await runCli(["--help"], { env: { ...env, SWARM_LANG: "zh" } });
  assert.equal(helpZh.code, 0);
  assert.equal(helpZh.stderr, "");
  assert.equal(ANSI_RE.test(helpZh.stdout), false);
  assert.match(helpZh.stdout, /swarm/);

  const helpJson = await runCli(["help", "--json"], { env });
  assert.equal(helpJson.code, 0);
  assert.equal(helpJson.stderr, "");
  const hj = JSON.parse(helpJson.stdout);
  assert.equal(hj.version, PKG.version);
  assert.deepEqual(hj.functions.map(f => f.name).sort(), declared(MODULES).functions.map(f => f.name).sort());

  const unk = await runCli(["definitely-unknown-command", "--json"], { env });
  assert.equal(unk.code, 2);
  assert.equal(JSON.parse(unk.stderr).error, "unknown");

  const missingArg = await runCli(["task", "show", "--json"], { env });
  assert.equal(missingArg.code, 2);
  assert.equal(JSON.parse(missingArg.stderr).error, "usage");

  const noDoor = await runCli(["me", "--json"], { env: { ...env, SWARM_SESSION: "ghost-session" } });
  assert.equal(noDoor.code, 4);
  assert.equal(JSON.parse(noDoor.stderr).error, "auth");

  const comp = await runCli(["completion", "bash"], { env });
  assert.equal(comp.code, 0);
  assert.equal(comp.stderr, "");
  assert.ok(comp.stdout.includes("swarm"));

  // None of these read-only/offline/validation subcommands may spawn a hub or leave lock/db files behind.
  assert.equal(fs.existsSync(path.join(iso.root, "state", "keeper.json")), false);
  assert.equal(fs.existsSync(path.join(iso.root, "state", "board.db")), false);
  assert.equal(fs.existsSync(path.join(iso.root, "state", "door", "hub.sock")), false);
});
