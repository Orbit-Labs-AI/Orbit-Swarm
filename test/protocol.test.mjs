import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { kernel, root, postProjection as roles } from "./kernel.mjs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PassThrough } from "node:stream";
import fs from "node:fs";
import { connect } from "orbit-swarm/client";
import { tokens } from "../core/answer.mjs";
import { complete } from "../surface/help.mjs";
import { lex } from "../surface/line.mjs";
import { command, mcpClient } from "../surface/command.mjs";
import { bridge } from "../surface/mcp.mjs";
import { member } from "../modules/member.mjs";
import { read, write } from "../modules/context.mjs";
import { closeWindows, local } from "../core/rights.mjs";
import { commandServer, handler } from "../core/http.mjs";
import { delivery } from "../core/requests.mjs";
import { SOCKET } from "../core/paths.mjs";
import { add, git } from "./repo-fixture.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";
import { versionHeader } from "../core/wire.mjs";

async function endpoint(t, { installed = false } = {}) {
  let seen = 0, caller = local;
  const sample = { name: "testapi", settings: { dispatch: { value: false }, sampling: { value: false } },
    sql: "CREATE TABLE zone(id TEXT PRIMARY KEY, parent TEXT, isolated INTEGER DEFAULT 0);" +
      "CREATE TABLE session(name TEXT PRIMARY KEY, person TEXT, shift INTEGER, before TEXT, after TEXT, state TEXT, root TEXT, origin TEXT, since INTEGER, ended INTEGER);",
    tables: { zone: { sees: "id IN (SELECT zone FROM reach)" }, session: { key: "name" } },
    reads: {
      samples: {
        right: "see", command: "sample.list", say: "Visible samples", args: "--mine? --state, --limit:int",
        eg: ["swarm sample list --mine"], marks(_hub, rows) { seen += rows.length; },
        run(_view, args) { return { rows: [{ id: "T12", title: "Example" }], args }; },
        row: r => [r.id, r.title]
      },
      private: { right: "admin", command: "sample.private", say: "Only the owner", args: "", eg: ["swarm sample private"],
        run() { return { say: "private details" }; } }
    }
  };
  const hub = installed ? kernel(t) : kernel(t, ":memory:", [member, sample, roles]);
  t.after(() => closeWindows(hub));
  hub.tables.person.add({ id: "alice", at: 1, salt: "a" });
  if (installed) openZone(hub, "core");
  else hub.tables.zone.add({ id: "core" });
  hub.store.run("INSERT INTO granted(person,zone,level,by,at) VALUES('alice','core',1,'user',1)");
  const route = handler(hub), server = http.createServer((req, res) => route(req, res, caller));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const get = (path, headers, method = "GET", body) => fetch("http://127.0.0.1:" + server.address().port + path, {
    method, body, headers: { "Swarm-Version": versionHeader(), ...headers }, signal: AbortSignal.timeout(1500)
  });
  const post = (path, body) => get(path, { "Content-Type": "application/json" }, "POST", JSON.stringify(body));
  const door = join(root, "sample.sock");
  async function client() {
    const socket = http.createServer((req, res) => route(req, res, caller));
    socket.listen(door);
    await once(socket, "listening");
    t.after(() => { socket.closeAllConnections(); socket.close(); });
    const client = await connect({ door });
    t.after(() => client.close());
    return client;
  }
  return { hub, get, post, client, door, seen: () => seen, become(identity) { caller = identity; } };
}

test("J3 adding a scoped message type refreshes help, completion and MCP for its readers only", async t => {
  const server = await endpoint(t, { installed: true });
  const { hub } = server;
  await hub.start();
  const client = await server.client(), before = client.table.digest;
  const body = { board: "message", id: "standup", base: "question", title: "Standup", about: "Daily status", differs: "One answer" };
  const add = (zone, id) => hub.do("type.add", { args: { zone, file: { name: id + ".json", text: JSON.stringify({ ...body, id }) } } }, local);
  await add("core", body.id);
  const table = await client.refresh();
  assert.notEqual(table.digest, before);
  assert.match(await command(client, ["help", "send"]), /core:standup/);
  assert.ok(complete(table, ["send", ""]).includes("core:standup"));
  assert.deepEqual(complete(table, ["send", "core:sta"]), ["core:standup"]);
  openZone(hub, "quiet", { isolated: true }, "user");
  await add("quiet", "unshared");
  hub.store.run("UPDATE granted SET level=3 WHERE person='alice' AND zone='core'");
  server.become({ name: "alice", person: "alice", trust: "member" });
  const live = await client.refresh();
  assert.ok(complete(live, ["send", ""]).includes("core:standup"));
  assert.ok(!JSON.stringify(live).includes("unshared"));
  const replies = [], peer = bridge(mcpClient(client), frame => replies.push(frame));
  t.after(() => peer.close());
  await peer.receive({ jsonrpc: "2.0", method: "tools/list", id: 1, params: {
    _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} }
  } });
  const tools = replies.at(-1).result.tools;
  assert.match(JSON.stringify(tools.find(t => t.name === "swarm").inputSchema), /core:standup/);
  assert.doesNotMatch(JSON.stringify(tools), /unshared/);
  const size = tokens(JSON.stringify(tools));
  t.diagnostic(size + " tokens for live tools");
  assert.ok(size < 1300);
});

test("J4 one validated command can preview over HTTP without entering a synchronous batch", async t => {
  const { hub, post } = await endpoint(t);
  hub.use({ name: "planning", verbs: {
    "sample.plan": { right: "see", say: "check a plan", eg: ["swarm sample plan"],
      validate: async () => "checked",
      run(hub, _args, _caller, verified) {
        hub.tables.zone.add({ id: "preview" });
        return { say: verified };
      } }
  } });
  const response = await post("/do/sample.plan", { args: {}, dry: true, key: "no-write" });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).say, "would: checked");
  assert.equal(hub.tables.zone.get("preview"), undefined);
});

test("J4 a helper's creation does not revoke the authenticated parent response, but a real cut hides the reply", async t => {
  const { hub, become, post } = await endpoint(t);
  hub.use({ name: "children", verbs: {
    launch: { right: "see", place: "core", say: "Launch a child", eg: ["swarm launch"],
      run(hub) { hub.tables.session.add({ name: "child", person: "alice", state: "idle" }); return { id: "child" }; } },
    resign: { right: "see", place: "core", say: "Give up access", eg: ["swarm resign"],
      run(hub) { hub.store.run("DELETE FROM granted WHERE person='alice'"); return { say: "hidden answer" }; } }
  } });
  become({ name: "alice", person: "alice", trust: "member" });
  const launch = await post("/do/launch", { key: "one" });
  assert.equal(launch.status, 200);
  assert.equal((await launch.json()).id, "child");
  const cut = await post("/do/resign", { key: "two" });
  assert.equal(cut.status, 403);
  assert.doesNotMatch(await cut.text(), /hidden answer/);
});

test("J4 a cut read without native cursors resumes after the last displayed item with its original filters", async t => {
  const { hub, client, become } = await endpoint(t);
  const rows = Array.from({ length: 81 }, (_, i) => ({ id: "G" + i, title: "example" }));
  hub.use({ name: "guards", reads: { guards: { command: "guard.list", right: "see", args: "--state [words:text...]",
    say: "List guards", eg: ["swarm guard list"], run: () => ({ rows }) } } });
  const active = await client();
  const first = await command(active, ["guard", "list", "--state", "active", "two words"]);
  const next = lex(first.match(/go on: swarm (.+)/)[1]);
  assert.deepEqual(first.split("\n—")[0].match(/G\d+/g), rows.slice(0, 50).map(r => r.id));
  rows.unshift({ id: "before", title: "new" });
  const rest = await command(active, next);
  assert.deepEqual(rest.match(/G\d+/g), rows.slice(51).map(r => r.id));
  assert.doesNotMatch(rest, /go on:/);
  assert.ok(next.includes("two words"));
  await assert.rejects(command(active, next.map(x => x === "active" ? "held" : x)), { error: "usage" });
  become({ name: "alice", person: "alice", trust: "member" });
  await assert.rejects(command(active, next), { error: "usage" });
});

test("J4 JSON string-only answers stay parseable on every command client", async t => {
  const { hub, client } = await endpoint(t);
  hub.use({ name: "sentences", reads: { greeting: { command: "greet", right: "see", say: "A short greeting",
    eg: ["swarm greet"], run: () => "The task is ready" } } });
  const active = await client();
  const result = JSON.parse(await command(active, ["greet", "--json"]));
  assert.equal(result.say, "The task is ready");
  assert.equal(result.seq, hub.seq);
});

test("J4 unrelated revisions during compression allow the same owner but never a cut device", async t => {
  const { hub } = await endpoint(t);
  hub.tables.device.add({ id: "owner-page", kind: "page", person: "user", state: "open", at: 0, pin: "fixture" });
  const send = delivery(hub, { ...local, end: "owner-page", proof: "device" }, {});
  hub.tables.session.add({ name: "worker", state: "idle", person: "user" });
  assert.equal(send(() => "ok"), "ok");
  hub.tables.device.set("owner-page", { state: "cut", pin: null });
  assert.throws(() => send(() => "must not send"), { status: 403 });
});

test("J4 internal calls reach a command-backed read by its declared name, with the same checks", async t => {
  const { hub } = await endpoint(t);
  const reply = await hub.do("sample.list", { args: { limit: 3 } }, local);
  assert.equal(reply.args.limit, 3);
  await assert.rejects(hub.do("sample.list", { args: { other: true } }, local), { error: "usage" });
  await assert.rejects(hub.do("sample.private", { args: {} }, { person: "alice", name: "alice", trust: "member" }), { status: 404 });
});

test("J4 table and schema validators depend on current rights, not unseen declarations", async t => {
  const { hub, get, become } = await endpoint(t);
  const owner = await get("/api/table?schema=1");
  assert.equal(owner.status, 200);
  const full = await owner.json();
  assert.ok(full.functions.every(f => f.schema));
  assert.equal(full.functions.filter(f => f.name.startsWith("sample.")).length, 2);
  const tag = owner.headers.get("etag");
  assert.equal((await get("/api/table?schema=1", { "If-None-Match": tag })).status, 304);
  assert.equal((await get("/api/table", { "If-None-Match": tag })).status, 200);
  become({ person: "alice", name: "alice", trust: "member" });
  const some = await get("/api/table?schema=1", { "If-None-Match": tag });
  assert.equal(some.status, 200);
  const allowed = await some.json();
  assert.deepEqual(allowed.functions.map(f => f.name).filter(name => name.startsWith("sample.")), ["sample.list"]);
  assert.doesNotMatch(JSON.stringify(allowed), /sample.private/);
  hub.reads.get("private").say = "changed elsewhere";
  assert.equal((await (await get("/api/table?schema=1")).json()).digest, allowed.digest);
  hub.store.run("DELETE FROM granted");
  assert.equal((await get("/api/table?schema=1", { "If-None-Match": some.headers.get("etag") })).status, 200);
  assert.equal((await get("/api/private")).status, 404);
});

test("E6 library page URLs bind the original id, revision and search phrase before typed validation", async t => {
  const { hub, get } = await endpoint(t, { installed: true });
  const path = "core:/plans/page.md";
  const { id } = await hub.modules.context.write(hub, { path, text: "First draft." }, local);
  await hub.modules.context.write(hub, { path, text: "Revised draft.", base: 1 }, local);
  for (const [suffix, expected] of [["", "Revised draft."], ["&version=1", "First draft."]]) {
    const reply = await get("/api/artifact?id=" + id + suffix);
    assert.equal(reply.status, 200);
    assert.equal((await reply.json()).text, expected);
  }
  assert.equal((await get("/api/search?q=draft&limit=1")).status, 200);
  assert.equal((await get("/api/artifact?id=" + id + "&other=1")).status, 400);
  assert.equal(hub.store.value("SELECT count(*) FROM reading"), 0);
});

test("J4 named query arguments bind positional slots for page reads and reject duplicates", async t => {
  const { hub, get } = await endpoint(t);
  hub.use({ name: "form", reads: Object.fromEntries(["points", "notice", "guard.case"].map((name, i) =>
    [name, { command: "form.show" + i, right: "see", say: "Look up a row", args: "<id> --wide?", about: { wide: "Include details" },
      eg: ["swarm form show" + i + " one"], run(_view, args) { return { args }; } }])) });
  for (const [name, id] of [["points", "T5"], ["notice", "N8"], ["guard.case", "G1"]]) {
    const reply = await get("/api/" + name + "?wide&id=" + id);
    assert.equal(reply.status, 200);
    assert.deepEqual((await reply.json()).args, { id, wide: true });
    assert.equal((await get("/api/" + name + "?id=one&id=two")).status, 400);
  }
});

test("U4 administrative --as previews intersect windows and never mark a returned message", async t => {
  const { client, hub, seen, become, post } = await endpoint(t);
  const active = await client();
  const preview = JSON.parse(await command(active, ["sample", "list", "--as", "alice", "--json"]));
  assert.equal(preview.rows[0].id, "T12");
  assert.equal(seen(), 0);
  assert.equal(typeof preview.seq, "string");
  await assert.rejects(command(active, ["sample", "private", "--as", "alice"]), { status: 404 });
  become({ name: "alice", person: "alice", trust: "member" });
  assert.equal((await post("/do/sample.list", { as: "user" })).status, 403);
});

test("M2 QR byte-mode size boundary retains the matrices decoded by an independent reader", async () => {
  const { phoneCode } = await import("../surface/qr.mjs");
  const { hash } = await import("node:crypto");
  const head = "https://example.invalid/enter#";
  for (const [bytes, expected] of [
    [78, "8fddfce8456f2ab25029a6cdd9d79225458267e26ccae8c7b08b1b01405c2aff"],
    [79, "01829cb336c7dbc40a96f8f72459ac841fc9710118a805658e7f21e8c3ee82ce"]
  ]) {
    const qr = phoneCode(head.padEnd(bytes, "a")).replace(/\x1b\[[0-9;]*m/g, "");
    assert.equal(hash("sha256", qr, "hex"), expected);
  }
});

test("M2 phone login shows a locally encoded QR only on the terminal and keeps JSON usable", async () => {
  for (const host of ["board.example.org", "b".repeat(55) + ".example.org"]) {
    const url = "https://" + host + "/enter#example-authorization";
    const client = { table: { functions: [{ name: "open", kind: "verb", issues: true, usage: "--phone?" }] },
      async do(_name, _args, opts) { return opts.form.as === "json" ? { url } : { text: url }; } };
    const kit = { tty: true };
    const text = await command(client, ["open", "--phone"], kit);
    const [link, ...lines] = text.replace(/\x1b\[[0-9;]*m/g, "").split("\n");
    assert.equal(link, url);
    const width = host.length < 50 ? 41 : 69;
    assert.equal(lines.length, Math.ceil(width / 2));
    assert.ok(lines.every(line => line.length === width));
    assert.ok(lines[2].includes("█"));
    assert.equal(lines[0].trim(), "");
    const svgClient = { table: { functions: [{ name: "open", kind: "verb", issues: true, usage: "--phone? --svg?" }] },
      async do(_name, _args, opts) { return opts.form.as === "json" ? { url } : { text: url }; } };
    const svg = await command(svgClient, ["open", "--phone", "--svg"], { tty: false });
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(svg, new RegExp(`viewBox="0 0 ${width} ${width}"`));
    assert.match(svg, /<path fill="#000" d="M/);
    assert.equal(await command(client, ["open", "--phone"]), url);
    assert.equal(await command(client, ["open"], kit), url);
    assert.deepEqual(JSON.parse(await command(client, ["open", "--phone", "--json"], kit)), { url });
  }
});

test("M1 a terminal warns before starting a fully trusted agent, but not for a rejected preview", async () => {
  const history = [];
  const client = { table: { functions: [{ name: "agent.start", kind: "verb", waits: true, usage: "<text:text...> --trust" }] },
    async do() { history.push("started"); return { text: "ready" }; } };
  const options = { notice: message => history.push(message) };
  const argv = ["agent", "start", "read one file", "--trust", "all"];
  await assert.rejects(command(client, [...argv, "--dry"], options), { error: "usage" });
  assert.deepEqual(history, []);
  await command(client, argv, options);
  assert.match(history[0], /act as the person/);
  assert.equal(history[1], "started");
});

test("M1 person-only actions give an agent the same refusal before resolving any target, without advertising them", async t => {
  const { hub, post, client, become } = await endpoint(t, { installed: true });
  hub.tables.session.add({ name: "writer", person: "user", zone: "core", role: "build", since: 1, state: "idle" });
  hub.tables.post.add({ session: "writer", state: "held", zone: "core", role: "build", since: 1 });
  become({ name: "writer", person: "user", trust: "swarm" });
  const active = await client();
  assert.ok(!active.table.functions.some(f => f.name === "member.grant"));
  for (const id of ["alice", "absent"]) {
    const reply = await post("/do/member.grant", { args: { name: id }, key: "grant" + id });
    assert.equal(reply.status, 403);
    assert.match((await reply.json()).say, /only a person/);
    await assert.rejects(command(active, ["member", "grant", id, "work", "--zone", "core"]), { status: 403 });
  }
  for (const name of ["setting.list", "telemetry.show", "secret.list"]) {
    const reply = await post("/do/" + name, { key: "read-" + name, args: {} });
    assert.equal(reply.status, 403, name);
    assert.equal((await reply.json()).error, "person");
    await assert.rejects(command(active, name.split(".")), { status: 403, error: "person" });
  }
  assert.equal(hub.store.value("SELECT count(*) FROM miss"), 0);
});

test("B4 real guide reads split first-call success by skill version only after both groups reach thirty", async t => {
  const { hub, client, become } = await endpoint(t, { installed: true });
  const active = await client();
  for (const name of ["readit", "without"]) {
    hub.tables.session.add({ name, person: "user", zone: "core", role: "build", since: 1, state: "idle" });
    hub.tables.post.add({ session: name, state: "held", zone: "core", role: "build", since: 1 });
    become({ name, person: "user", trust: "swarm" });
    await active.refresh();
    if (name === "readit") assert.match(await command(active, ["guide", "swarm-task"]), /name: swarm-task/);
    for (let i = 0; i < 29; i++) await active.do("task.list", { zone: "core" });
    if (name === "readit") await active.do("task.list", { zone: "core" });
    else {
      const before = hub.read("misses", { skill: "swarm-task" }, local);
      assert.equal(before.rows[0].opened.value, null);
      assert.equal(before.rows[0].unopened.n, 29);
      await assert.rejects(command(active, ["task", "add", "private-title", "--mistyped"]), { error: "usage" });
      await assert.rejects(command(active, ["task", "add", "private-title", "--mistyped", "--dry"]), { error: "usage" });
    }
  }
  become(local);
  await active.refresh();
  const report = JSON.parse(await command(active, ["miss", "list", "--skill", "swarm-task", "--json"]));
  const [row] = report.rows;
  assert.match(await command(active, ["miss", "list", "--skill", "swarm-task"]), /95%/);
  assert.equal(row.opened.value, 1);
  assert.equal(row.unopened.value, 29 / 30);
  assert.ok(row.opened.low < 1 && row.unopened.low < row.unopened.value && row.unopened.high > row.unopened.value);
  assert.match(row.version, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(report), /readit|private-title|mistyped/);
  assert.throws(() => hub.read("misses", { skill: "swarm-task" }, { name: "alice", person: "alice", trust: "member" }));
});

test("S125 rejected syntax is observed without replaying a command or storing caller text", async t => {
  const { hub, client } = await endpoint(t, { installed: true });
  const active = await client();
  const before = hub.tables.task.count();
  await assert.rejects(command(active, ["task", "add", "private-payload", "--secretword"]), { error: "usage" });
  await assert.rejects(command(active, ["task", "notpublic", "private-payload"]), { error: "unknown" });
  await assert.rejects(command(active, ["task", "add", "--dry", "--secretword"]), { error: "usage" });
  assert.equal(hub.tables.task.count(), before);
  const guesses = hub.store.all("SELECT code,said,n FROM miss WHERE code!='total' ORDER BY code");
  assert.deepEqual(guesses.map(r => [r.code, r.said, r.n]), [["unknown", "other", 1], ["usage", "task add", 1]]);
  assert.doesNotMatch(JSON.stringify(guesses), /notpublic|private-payload|secretword/);
});

test("U4 authenticated commands retain typed 404 errors, batch position, and unknown guesses without arguments", async t => {
  const { hub, post } = await endpoint(t, { installed: true });
  const missing = await post("/do/state", { args: { zone: "nope" } });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, "missing");
  const batch = await post("/do", { key: "missing", calls: [{ do: "state" }, { do: "state", args: { zone: "nope" } }] });
  assert.equal(batch.status, 404);
  const result = await batch.json();
  assert.equal(result.error, "missing");
  assert.equal(result.line, 2);
  assert.equal(result.rows.length, 1);
  const unknown = await post("/do/task.lostword", { key: "unknown", args: { text: "unseen" } });
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).error, "unknown");
  const guesses = hub.read("misses", { code: "unknown" }, local);
  assert.equal(guesses.rows.length, 1);
  assert.doesNotMatch(JSON.stringify(guesses), /lostword|unseen/);
});

test("U4 a page gets typed arguments, command-backed reads even under a shared name, and translations", async t => {
  const { hub, get, become } = await endpoint(t, { installed: true });
  await hub.do("trouble.add", { args: { zone: "core", what: "Worker crashed", class: "crash" } }, local);
  hub.store.run("INSERT OR REPLACE INTO translation(text, zh, en, at) VALUES (?, ?, ?, ?)",
    "Worker crashed", "工作进程崩溃", "Worker crashed", hub.now());
  assert.equal((await get("/api/inbox")).status, 200);
  become({ ...local, pageVersion: "test" });
  assert.equal((await get("/api/messages?limit=60")).status, 200);
  assert.equal((await get("/api/messages?limit=bad")).status, 400);
  assert.equal((await get("/api/artifact?id=notes")).status, 400, "a wrong id is the asker's mistake");
  const troubles = await (await get("/api/troubles")).json();
  assert.ok((troubles.rows ?? troubles)[0].translations.some(p => p.zh === "工作进程崩溃"));
});

test("J4 offline, local-only and fresh commands are refused before any batch line runs", async t => {
  const { post, become } = await endpoint(t, { installed: true });
  become({ ...local, proof: "device", surface: "web", csrf: "test" });
  for (const cmd of ["agent.back", "enter", "help", "guide", "batch"]) {
    const result = await post("/do", { key: "batch-" + cmd, calls: [{ do: cmd }] });
    assert.equal(result.status, 400, cmd);
    assert.deepEqual(await result.json().then(({ line, error }) => [line, error]), [1, "usage"]);
  }
});

test("S129 follow --until stops on a condition even with no matching events", async t => {
  const { hub, client } = await endpoint(t, { installed: true });
  await hub.start();
  const active = await client();
  const result = await command(active, ["follow", "--kind", "no.events", "--until", "true"],
    { write: assert.fail, signal: AbortSignal.timeout(1100) });
  assert.equal(result, "");
});

test("S129 follow resolves a time in the visible event window, and hello identifies the serving machine", async t => {
  const { hub, get, client } = await endpoint(t, { installed: true });
  const now = Date.now();
  hub.now = () => now - 120000;
  hub.emit("example.done", { zone: "core", text: "too early" });
  hub.now = () => now;
  const fresh = hub.emit("example.done", { zone: "core", text: "in time" });
  const response = await get("/api/stream?rows=0");
  const reader = response.body.getReader();
  const hello = new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  assert.match(hello, /"machine":"here"/);
  const result = [], active = await client();
  await command(active, ["follow", "--kind", "example.done", "--since", "1m", "--limit", "1", "--json"],
    { write: text => result.push(JSON.parse(text)), signal: AbortSignal.timeout(1500) });
  assert.deepEqual(result.map(e => e.seq), [fresh.seq]);
});

test("S126 a spelling resolved by the client still names the canonical command and observes option sunsets", async t => {
  const { hub, client, post } = await endpoint(t);
  hub.use({ name: "prior", reads: { last: { command: "last.show", right: "see", args: "--limit:int",
    was: [{ name: "--many", to: "--limit", at: "2020-01-01", since: "0.1", until: "99.0" }],
    say: "Last matches", eg: ["swarm last show"], run: (_view, args) => ({ say: "Limit: " + args.limit }) } } });
  const c = await client();
  assert.match(await command(c, ["list", "samples"]), /list samples is called sample list/);
  assert.match(await command(c, ["last", "show", "--many", "4"]), /--many is called --limit/);
  assert.match(await command(c, ["list", "samples"], { lang: "zh" }), /list samples 的正式命令为 sample list/);
  assert.match(await command(c, ["last", "show", "--many", "4"], { lang: "zh" }), /--many 的正式命令为 --limit/);
  const response = await post("/do/last.show", { args: { limit: 4 }, form: { old: ["--many"] } });
  assert.match(response.headers.get("Deprecation"), /^@\d+$/);
  assert.ok(Date.parse(response.headers.get("Sunset")));
});

test("J4 GET and HEAD leave mail alone; only a delivered command marks complete rows", async t => {
  const { get, post, seen } = await endpoint(t);
  const params = "?mine&state=a,b&state=c&limit=4";
  for (const name of ["samples", "sample.list"]) {
    const response = await get("/api/" + name + params);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual((await response.json()).args, { mine: true, state: ["a", "b", "c"], limit: 4 });
    assert.equal((await get("/api/" + name, {}, "HEAD")).status, 200);
  }
  assert.equal(seen(), 0);
  const reply = await post("/do/sample.list", { args: {}, form: { as: "words" } });
  assert.match((await reply.json()).text, /T12  Example/);
  assert.equal(seen(), 1);
  const invalid = await post("/do/sample.list", { args: { unknown: "anything" } });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, "usage");
});

test("J4 HTTP, CLI and generic MCP deliver the same JSON, words and refusals", async t => {
  const server = await endpoint(t);
  const client = await server.client(), sent = [];
  const peer = bridge(mcpClient(client), frame => sent.push(frame));
  t.after(() => peer.close());
  let id = 0;
  async function tool(line, extra = {}) {
    await peer.receive({ jsonrpc: "2.0", id: id++, method: "tools/call", params: {
      name: "swarm", arguments: { line, ...extra },
      _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} }
    } });
    return sent.at(-1).result;
  }
  const expected = await (await server.get("/api/samples?limit=4")).json();
  const line = ["sample", "list", "--limit", "4"];
  assert.deepEqual(JSON.parse(await command(client, [...line, "--json"])), expected);
  assert.deepEqual(JSON.parse((await tool("sample list --limit 4 --json")).content[0].text), expected);
  assert.equal((await tool(line.join(" "))).content[0].text, await command(client, line));
  assert.equal((await tool("sample list --unknown")).isError, true);
  assert.equal((await tool("sample list", { input: "unclaimed" })).isError, true);
  assert.match((await tool("help sample list")).content[0].text, /Visible samples/);
  assert.match((await tool("guide swarm-start")).content[0].text, /several agents/);
  server.become({ person: "alice", name: "alice", trust: "member" });
  assert.equal((await tool("sample private")).isError, true);
});

test("S127 a CLI with an assigned door never starts or falls back to the installation", async t => {
  const server = await endpoint(t);
  await server.client();
  const env = { ...process.env, SWARM_DOOR: server.door, SWARM_ROOT: join(root, "assigned"), SWARM_SESSION: "cora" };
  const cli = (...args) => promisify(execFile)(process.execPath, ["bin/swarm", ...args], { env, timeout: 1500 });
  assert.equal((await cli("sample", "list")).stdout.trim(), "T12  Example");
  assert.deepEqual(JSON.parse((await cli("sample", "list", "--json")).stdout).rows.map(r => r.id), ["T12"]);
  assert.equal((await cli("--complete", "sample", "l")).stdout.trim(), "list");
  await assert.rejects(cli("up"), e => e.code === 4);
  env.SWARM_DOOR = join(root, "lost");
  await assert.rejects(cli("sample", "list"), e => e.code === 7);
  assert.ok(!fs.existsSync(env.SWARM_ROOT));
});

test("J4 a batch and its dry run use the same activated hub and never replay a write", async t => {
  const { client, hub } = await endpoint(t);
  hub.use({
    name: "orders", sql: "CREATE TABLE orders(id TEXT PRIMARY KEY, count INTEGER NOT NULL)",
    verbs: { increase: { right: "work", say: "Raise the counter", args: "<id>", eg: ["swarm increase a"],
      run(hub, { id }) {
        if (id === "stop") throw Object.assign(Error("refused"), { code: "state" });
        hub.store.run("INSERT INTO orders VALUES(?,1) ON CONFLICT DO UPDATE SET count=count+1", id);
        return { id, say: "Raised " + id };
      }
    } }
  });
  const active = await client(), key = "order-1";
  const first = { do: "increase", as: "one", args: { id: "example" } };
  const second = { do: "increase", args: { id: "$one" } };
  const refusal = { do: "increase", args: { id: "stop" } };
  await active.do("increase", { id: "example" }, { dry: true });
  assert.equal(hub.store.value("SELECT COUNT(*) FROM orders"), 0);
  await assert.rejects(active.batch([first, refusal], { together: true, key }), { line: 2 });
  assert.equal(hub.store.value("SELECT COUNT(*) FROM orders"), 0);
  await active.batch([first, second], { together: true, key });
  await active.batch([first, second], { together: true, key });
  assert.equal(hub.store.value("SELECT count FROM orders"), 2);
  await assert.rejects(active.batch([first, refusal], { together: true, key }), { error: "again" });
  const given = { key: "order-2" };
  await assert.rejects(active.batch([first, refusal], given), e => e.line === 2 && e.rows[0].id === "example");
  await assert.rejects(active.batch([first, second], given), { error: "again" });
  assert.equal(hub.store.value("SELECT count FROM orders"), 3);
});

test("J4 declared secrets are read once on a direct call and never via MCP, aliases, batch or retry", async () => {
  const table = { functions: [{ name: "key.add", kind: "verb", secret: true, usage: "<provider>", aka: ["issue"] }] };
  const calls = [];
  const client = { table, do(name, args, options) { calls.push({ name, args, options }); return { text: "ok" }; } };
  let reads = 0;
  const secret = () => { reads++; return "synthetic"; };
  await assert.rejects(command(client, ["issue", "example"], { confined: true, secret }), { error: "right" });
  await assert.rejects(command(client, ["key", "add", "example", "--once", "test"], { secret }), { error: "usage" });
  assert.equal(reads, 0);
  assert.equal(await command(client, ["key", "add", "example"], { secret }), "ok");
  assert.equal(reads, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, { provider: "example" });
  assert.equal(calls[0].options.secret, "synthetic");
  assert.equal(calls[0].options.retryFor, 0);
});

test("S129 a false rule at its deadline exits one in both CLI presentations", async t => {
  const hub = kernel(t);
  const route = handler(hub), door = join(root, "rule.sock");
  const socket = http.createServer((req, res) => route(req, res, local));
  socket.listen(door);
  await once(socket, "listening");
  t.after(() => { socket.closeAllConnections(); socket.close(); });
  using active = await connect({ door });
  for (const flags of [[], ["--json"]]) {
    let code;
    const output = await command(active, ["wait", "--for", "1 == 2", "--timeout", "0", ...flags], { exit: value => { code = value; } });
    assert.match(output, /time is up/);
    assert.equal(code, 1);
  }
});

test("H2 repo.set registers the actual local Git checkout without uploading its files", async t => {
  const hub = kernel(t), socket = commandServer(hub);
  openZone(hub, "core");
  const dir = fs.mkdtempSync(join(root, "personal-"));
  git(dir, "init", "-qb", "main");
  const tip = add(dir, "file", "example");
  socket.listen(SOCKET);
  await once(socket, "listening");
  t.after(() => { socket.closeAllConnections(); socket.close(); });
  const args = ["repo", "set", "core", "--path", dir, "--base", "main"];
  using client = await connect({ door: SOCKET });
  await assert.rejects(command(client, args, { confined: true }), { error: "right" });
  await promisify(execFile)(process.execPath, ["bin/swarm", ...args], { timeout: 3000 });
  const [repo] = hub.read("repos", { zone: "core" });
  assert.equal(repo.trunk_tip, tip);
  assert.equal(repo.user_path, fs.realpathSync(dir));
  assert.equal(hub.store.value("SELECT count(*) FROM brought"), 0);
  const task = addTask(hub, { zone: "core", branch: "topic", title: "work" }, "user");
  const folder = join(root, "local-copy");
  await command(client, ["repo", "get", task.id, folder]);
  assert.equal(git(folder, "rev-parse", "HEAD"), tip);
  await assert.rejects(command(client, ["repo", "get", task.id, folder]), /already exists/);
  await assert.rejects(client.batch([{ do: "repo.set", args: { zone: "core", path: dir } }]), { error: "usage" });
});

test("S29 the CLI exports the visible versions to a new directory and imports through staged grants", async t => {
  const hub = kernel(t);
  for (const id of ["core", "archive"]) hub.tables.zone.add({ id, title: id, opened: 1 });
  await write(hub, { path: "core:/note.md", text: "first" }, local);
  await write(hub, { path: "core:/note.md", text: "second", base: 1 }, local);
  const route = handler(hub), door = join(root, "vault.sock"), folder = join(root, "copy");
  const socket = http.createServer((req, res) => route(req, res, local));
  socket.listen(door);
  await once(socket, "listening");
  t.after(() => { socket.closeAllConnections(); socket.close(); });
  using client = await connect({ door });
  await command(client, ["vault", "export", "core", folder]);
  assert.equal(fs.readdirSync(join(folder, "objects")).length, 2);
  assert.equal(JSON.parse(fs.readFileSync(join(folder, "manifest.json"))).entries.length, 1);
  await assert.rejects(command(client, ["vault", "export", "core", folder]), /already exists/);
  await command(client, ["vault", "import", folder, "--zone", "archive", "--json"]);
  assert.equal(read(hub, "archive:/note.md", local).text, "second");
  assert.equal(read(hub, "archive:/note.md@1", local).text, "first");
});

test("S54 named MCP bridges are bound to the door's current shift", async t => {
  const server = await endpoint(t);
  server.hub.tables.session.add({ name: "cora", person: "user", shift: 3 });
  server.hub.tables.post.add({ session: "cora", state: "held", since: 1, zone: "core", role: "build" });
  const names = [];
  server.hub.live.serverHost = {
    get(session, shift, name) {
      names.push([session, shift, name]);
      return {
        bridge(input, output) {
          input.pipe(output);
          return { close() { input.unpipe(output); }, done: once(input, "end") };
        }
      };
    }
  };
  server.become({ ...local, name: "cora", session: "cora", proof: null });
  const client = await server.client(), input = new PassThrough(), output = new PassThrough();
  input.end('{"jsonrpc":"2.0","id":0,"method":"ping"}\n');
  await assert.rejects(client.bridge("extra", "cora/2", input, output), { status: 404 });
  await client.bridge("extra", "cora/3", input, output);
  assert.deepEqual(names, [["cora", 3, "extra"]]);
  assert.equal(JSON.parse(output.read().toString()).id, 0);
});

test("J4 raw notifications require the module's proof on the same bytes before any parsing", async t => {
  const { hub, get, become } = await endpoint(t);
  const body = Buffer.from([255, 123, 125, 10]), calls = [];
  let accepted;
  hub.modules.testapi.routes = { "POST /hook/test": {
    raw: true,
    async proof(headers, bytes) {
      await Promise.resolve();
      if (headers["x-proof"] !== "sample" || !body.equals(bytes)) return false;
      accepted = bytes;
      return true;
    },
    run(_hub, headers, bytes) {
      assert.equal(bytes, accepted);
      calls.push(bytes);
      return { status: 202, body: { ok: true } };
    }
  } };
  become(null);
  const denied = await get("/hook/test", {}, "POST", body);
  assert.equal(denied.status, 404);
  assert.equal(await denied.text(), "nothing here");
  assert.equal(calls.length, 0);
  const ok = await get("/hook/test", { "X-Proof": "sample" }, "POST", body);
  assert.equal(ok.status, 202);
  assert.deepEqual(calls, [body]);
});

test("S36 version, bounded JSON, method and caller checks precede dispatch", async t => {
  const { get, post, seen } = await endpoint(t);
  const health = await get("/healthz");
  assert.deepEqual(Object.keys(await health.json()).sort(), ["ok", "protocol", "version"]);
  assert.equal((await get("/api/table", { "Swarm-Version": '"0.2.0";protocol="5.1"' })).status, 426);
  assert.equal((await get("/do/sample.list", {}, "POST", "{}")).status, 415);
  assert.equal((await post("/do/sample.list", { args: {}, proof: "terminal" })).status, 400);
  assert.equal((await post("/do/sample.list", { args: {}, name: "user" })).status, 400);
  assert.equal((await post("/do/sample.list", { args: { bad: "a".repeat(1024 * 1024) } })).status, 413);
  assert.equal(await (await get("/not-here")).text(), "nothing here");
  assert.equal(seen(), 0);
});

test("same look four times within ten minutes ends with the matching wait command and clock", async t => {
  const { hub, post } = await endpoint(t, { installed: true });
  let at = Date.UTC(2026, 11, 31, 14, 2, 0);
  hub.now = () => at;
  const task = addTask(hub, { zone: "core", title: "Work", state: "doing" }, "user");
  const ask = (lang = "en") => post("/do/task.show", { args: { id: task.id }, form: { as: "words", lang } });
  for (let i = 0; i < 3; i++) {
    const r = await (await ask()).json();
    assert.doesNotMatch(r.text, /unchanged since/);
    at += 60_000;
  }
  hub.setTo("userLanguage", "en");
  const fourth = await (await ask()).json();
  assert.match(fourth.text, new RegExp(`— unchanged since \\d\\d:\\d\\d; swarm wait --for '${task.id}\\.state != "doing"' tells you when something needs you`));
  const fifthZh = await (await ask("zh")).json();
  assert.match(fifthZh.text, new RegExp(`— 自 \\d\\d:\\d\\d 起无变化；改用 swarm wait --for '${task.id}\\.state != "doing"' 等待新情况`));
  at += 601_000;
  const later = await (await ask()).json();
  assert.doesNotMatch(later.text, /unchanged since/);
});

test("new mail remark fires once per arrival over HTTP and MCP even after reading earlier mail via inbox", async t => {
  const server = await endpoint(t, { installed: true });
  const { hub, post, become } = server;
  hub.setTo("userLanguage", "en");
  const now = hub.now();
  hub.tables.session.add({ name: "ada", person: "user", role: "build", zone: "core", state: "idle", since: now });
  hub.tables.post.add({ session: "ada", zone: "core", role: "build", state: "held", since: now });
  const task = addTask(hub, { zone: "core", title: "Parse", state: "ready" }, "user");
  const ada = { name: "ada", person: "user", session: "ada", role: "build", zone: "core", trust: "own" };
  await hub.do("say", { args: { text: "First note", to: ["@ada"] } }, local);
  become(ada);
  const look = () => post("/do/task.show", { args: { id: task.id }, form: { as: "words" } }).then(r => r.json());
  assert.match((await look()).text, /— 1 message waits: swarm inbox/);
  assert.doesNotMatch((await look()).text, /swarm inbox/);
  await post("/do/inbox", { args: {}, form: { as: "words" } });
  await hub.do("say", { args: { text: "Second note", to: ["@ada"] } }, local);
  await hub.do("say", { args: { text: "Third note", to: ["@ada"] } }, local);
  // End-to-end through MCP bridge + mcpClient
  const client = await server.client(), sent = [];
  const peer = bridge(mcpClient(client), frame => sent.push(frame));
  t.after(() => peer.close());
  await peer.receive({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
    name: "task_show", arguments: { id: task.id },
    _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} }
  } });
  assert.match(sent.at(-1).result.content[0].text, /— 2 messages wait: swarm inbox/);
  await peer.receive({ jsonrpc: "2.0", id: 2, method: "tools/call", params: {
    name: "task_show", arguments: { id: task.id },
    _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} }
  } });
  assert.doesNotMatch(sent.at(-1).result.content[0].text, /swarm inbox/);
});
