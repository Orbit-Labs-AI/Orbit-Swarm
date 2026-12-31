import "./home.mjs";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathsFor } from "../core/paths.mjs";
import { dispatchProgram } from "../surface/program.mjs";
import {
  applyPatch, applySnapshot, createTopModel, handleTopKey, renderTopFrame, runTop, sanitizeTerminalText
} from "../surface/top.mjs";

function sampleSnapshot() {
  return {
    seq: 10,
    version: "0.1.2",
    machines: [{ name: "here" }, { name: "mini" }],
    sessions: [
      { name: "ada", state: "working", zone: "core", harness: "claude", context: 50, cost: 0.12, steps: ["Read PLAN.md", "Edit core/hub.mjs"] },
      { name: "ben", state: "held", zone: "ui", harness: "codex", ask: { id: "7:1", what: "Allow running unit tests?" }, steps: ["Waiting for approval"] }
    ],
    tasks: [
      { id: "T5", state: "done", zone: "core", owner: "ada", title: "Pagination" },
      { id: "T12", state: "doing", zone: "ui", owner: "ben", title: "Fix board" }
    ],
    messages: [
      { id: 1, type: "note", zone: "core", from: "ada", text: "Ready to test" }
    ]
  };
}

const plain = s => s.replace(/\x1b\[[\d;]*[mHJ]/g, "");

test("J8.3 top gives the board the first line, reserves actions for the selection and adapts the number of columns", () => {
  for (const cols of [64, 80, 120, 200]) {
    const rows = cols === 64 ? 18 : 24;
    const model = createTopModel({ cols, rows, noColor: true });
    const frame = renderTopFrame(applySnapshot(model, { ...sampleSnapshot(), boardTitle: "Harbour map", todayCost: 4.8 }));
    const lines = plain(frame).split("\r\n");
    assert.equal(lines.length, rows);
    assert.ok(lines.every(line => line.length <= cols));
    assert.doesNotMatch(frame, /\x1b\[[0-9;]*m|needs-you|\[working\]|\|/);
    assert.match(lines[0], /Harbour map/);
    assert.match(lines.join("\n"), /Agents 2.*Tasks 2.*Messages 1/);
    assert.doesNotMatch(lines.at(-1), /allow/);
    if (cols < 80) {
      assert.doesNotMatch(frame, /context/);
      continue;
    }
    assert.match(lines[0], /1 .*you.*1 at work.*1 open.*\$4.80 today/);
    assert.match(frame, /50% of its context/);
    const row = lines.find(l => l.includes("ada"));
    assert.equal(row.includes("$0.12"), cols >= 120);
    assert.match(frame, /Edit core\/hub.mjs/);
    assert.match(lines.at(-1), /Enter.*m .*p .*\/ .*\?.*q /);
  }
  // Untrusted escape sequences in task titles / messages are stripped strictly to plain text
  const poisoned = "bad \x1b[31mred\x1b[0m \x1b]52;c;ZXZpbA==\x07 title\r\ninjected";
  assert.equal(sanitizeTerminalText(poisoned), "bad red title injected");
});

test("J8.3 swarm top handles Tab, filter, hold/resume, compose, and strict ask-ID binding when ask changes before keypress", () => {
  const m = createTopModel({ cols: 100, rows: 30, noColor: true });
  applySnapshot(m, sampleSnapshot());
  renderTopFrame(m);
  assert.equal(handleTopKey(m, "a").type, "noop");
  handleTopKey(m, "j");
  assert.match(renderTopFrame(m), /7:1/);

  // Allow once binds to displayed ask 7:1
  const allow = handleTopKey(m, "a");
  assert.equal(allow.type, "command");
  assert.equal(allow.verb, "agent.allow");
  assert.deepEqual(allow.input, { name: "ben", ask: "7:1", for: "once" });

  // Replace the live ask with 7:2 BEFORE re-rendering -> keypress MUST refresh without acting!
  applyPatch(m, { seq: 11, rows: { "session/ben": { ...sampleSnapshot().sessions[1], ask: { id: "7:2", what: "Delete database?" } } } });
  const stale = handleTopKey(m, "a");
  assert.equal(stale.type, "redraw");
  assert.match(m.statusNote, /refreshed without acting/);

  // After re-render, displayedAsk binds to 7:2 and 'n' refuses 7:2
  renderTopFrame(m);
  const refuse = handleTopKey(m, "n");
  assert.equal(refuse.verb, "agent.refuse");
  assert.deepEqual(refuse.input, { name: "ben", ask: "7:2" });

  handleTopKey(m, "k");
  renderTopFrame(m);
  const hold = handleTopKey(m, "p");
  assert.equal(hold.verb, "agent.hold");
  assert.deepEqual(hold.input, { names: ["ada"] });
  handleTopKey(m, "j");
  renderTopFrame(m);
  const resume = handleTopKey(m, "p");
  assert.equal(resume.verb, "agent.go");
  assert.deepEqual(resume.input, { names: ["ben"] });

  // Tab switching and filtering
  handleTopKey(m, "\t");
  assert.equal(m.tab, "tasks");
  handleTopKey(m, "/");
  for (const ch of "T12\r") handleTopKey(m, ch);
  assert.equal(m.filter, "T12");
  const f = renderTopFrame(m);
  assert.match(f, /T12/);
  assert.doesNotMatch(f, /T5/);
});

test("J8.3 Chinese and emoji keep model names aligned, with a soft highlight at all three color depths", () => {
  const snap = sampleSnapshot();
  snap.sessions[0].title = "船期👩‍💻🇨🇳é".repeat(12);
  snap.sessions[0].model = snap.sessions[1].model = "opus";
  const width = s => Array.from(new Intl.Segmenter().segment(s), ({ segment: g }) =>
    /[\p{Script=Han}\p{Emoji_Presentation}]/u.test(g) ? 2 : 1).reduce((a, b) => a + b, 0);
  for (const [depth, sgr] of [[24, /48;2;/], [8, /48;5;/], [4, /\x1b\[(?:[0-9;]+;)?(?:4[0-7]|10[0-7])m/]]) {
    const m = applySnapshot(createTopModel({ cols: 120, rows: 32, lang: "zh", depth }), snap);
    const frame = renderTopFrame(m), lines = plain(frame).split("\r\n");
    assert.match(frame, sgr);
    assert.doesNotMatch(frame, /\x1b\[7m|�|‍…/);
    assert.match(plain(frame), /任务 2.*消息 1/);
    const names = lines.filter(l => l.includes("Opus 5.6")).slice(0, 2);
    assert.equal(names.length, 2);
    assert.equal(width(names[0].split("Opus")[0]), width(names[1].split("Opus")[0]));
    assert.ok(lines.every(l => width(l) <= 120));
  }
});

test("J8.3 a local request shows the command and offers only the choices belonging to its shift", () => {
  const m = createTopModel({ cols: 80, rows: 24, noColor: true });
  const session = { name: "speed-t86-codex", shift: 2, state: "blocked", role: "fix", title: "Measure search speed" };
  const ask = { session: session.name, shift: 2, id: "2:1", what: "permission", choices: ["once", "no"],
    detail: JSON.stringify({ executable: "/usr/bin/npm", argv: ["install", "pmtiles@4"] }) };
  applySnapshot(m, { sessions: [session], asks: [ask] });
  const shown = renderTopFrame(m);
  assert.match(shown, /npm install pmtiles@4/);
  assert.match(shown, /a allow/);
  assert.doesNotMatch(shown, /s session|\bfalse\b|\bundefined\b|\[object Object\]/);
  assert.equal(handleTopKey(m, "s").type, "noop");
  assert.equal(handleTopKey(m, "a").input.ask, "2:1");
  applyPatch(m, { rows: { ["session/" + session.name]: { ...session, shift: 3 } } });
  assert.notEqual(handleTopKey(m, "n").type, "command");
  assert.doesNotMatch(renderTopFrame(m), /pmtiles/);
});

test("J8.3 tasks show conditions, messages wrap and neither offers agent keys", () => {
  const m = applySnapshot(createTopModel({ cols: 80, rows: 24, tab: "tasks", noColor: true }), sampleSnapshot());
  m.tasks.get("T5").spec = { done: ["All routes are reachable."], sheet: { conditions: [{ name: "time", rule: "p95 < 200ms" }] } };
  assert.match(renderTopFrame(m), /All routes are reachable/);
  assert.match(renderTopFrame(m), /p95 < 200ms/);
  handleTopKey(m, "3");
  m.mail.get("1").text = "Map ".repeat(30) + "Last stop.";
  const frame = renderTopFrame(m);
  assert.match(frame, /Last stop/);
  assert.doesNotMatch(frame, /allow|pause|sit in/);
  handleTopKey(m, "?");
  assert.match(renderTopFrame(m), /j\/k/);
});

test("J8.3 the visible row stays selected on a long board; a changed session never gets an unsent reply", () => {
  const model = createTopModel({ cols: 72, rows: 12, noColor: true });
  const sessions = Array.from({ length: 40 }, (_, i) => ({ name: "writer-" + i, shift: 1 }));
  applySnapshot(model, { sessions, seq: "view-token" });
  for (let i = 0; i < 25; i++) handleTopKey(model, "j");
  assert.match(renderTopFrame(model), /›.*writer-25 /);
  assert.equal(model.seq, "view-token");
  handleTopKey(model, "r");
  handleTopKey(model, "draft");
  applyPatch(model, { rows: { "session/writer-25": null } });
  assert.notEqual(handleTopKey(model, "\r").type, "command");
});

test("J8.3 a visible notice stays on top without granting permission keys", () => {
  const model = createTopModel({ cols: 140, rows: 40, noColor: true });
  applySnapshot(model, { ...sampleSnapshot(), sessions: [], notices: [{ id: 12, title: "Choose release", state: "open" }] });
  assert.match(renderTopFrame(model), /1 waits for you[\s\S]*N12.*Choose release/);
  assert.equal(handleTopKey(model, "a").type, "noop");
  applyPatch(model, { rows: { "notice/12": { id: 12, state: "settled" } } });
  assert.doesNotMatch(renderTopFrame(model), /waits for you|Choose release/);
});

test("J8.3 permission keys leave the command status alone when no request is displayed or pending", () => {
  const model = createTopModel();
  model.statusNote = "ran agent.hold";
  renderTopFrame(model);
  for (const key of ["a", "s", "n"]) assert.equal(handleTopKey(model, key).type, "noop");
  assert.equal(model.statusNote, "ran agent.hold");
});

test("J8.3 a held key never switches the replacement session, and the window stays bounded", () => {
  const model = createTopModel();
  applySnapshot(model, sampleSnapshot());
  renderTopFrame(model);
  applyPatch(model, { rows: { "session/ada": null } });
  for (const key of ["p", "r", "\r"]) assert.equal(handleTopKey(model, key).type, "redraw");
  const rows = {};
  for (let i = 0; i < 1500; i++) {
    rows["session/new-" + i] = { name: "new-" + i, zone: "core" };
    rows["task/T" + i] = { id: "T" + i };
    rows["message/" + i] = { id: i };
  }
  applyPatch(model, { rows });
  assert.deepEqual([model.agents.size, model.tasks.size, model.mail.size], [400, 1000, 30]);
});

test("J8.3 session rows bind permission IDs and names and replace them with the displayed shift", () => {
  const model = createTopModel();
  const session = { name: "lee", shift: 9, ask: { id: "9:4", what: "permission" }, context: 50, limit: 80, cost: 0.5 };
  applySnapshot(model, { sessions: [session], seq: 1 });
  const frame = renderTopFrame(model);
  assert.match(frame, /9:4/);
  assert.match(frame, /50%/);
  assert.deepEqual(handleTopKey(model, "a").input, { name: "lee", ask: "9:4", for: "once" });
  applyPatch(model, { seq: 2, rows: { "session/lee": { ...session, ask: null } } });
  assert.notEqual(handleTopKey(model, "s").type, "command");
});

test("J8.3 runTop drives event-driven stream, suspends/resumes around Enter-attach, restores terminal on quit, and does zero idle polling", async t => {
  const stdin = Object.assign(new EventEmitter(), { isTTY: true, raw: false, paused: false, setRawMode(v) { this.raw = v; }, resume() { this.paused = false; }, pause() { this.paused = true; } });
  const writes = [];
  const stdout = Object.assign(new EventEmitter(), { columns: 100, rows: 30, write(s) { writes.push(s); return true; } });

  const patch = Promise.withResolvers(), beat = Promise.withResolvers(), end = Promise.withResolvers();
  const commands = [], attached = [];
  const client = {
    read: async () => sampleSnapshot(),
    async *follow() { yield await beat.promise; yield await patch.promise; await end.promise; },
    do: async (verb, input) => { commands.push({ verb, input }); },
    close: end.resolve
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const top = await runTop({
    stdin, stdout, client, env: { NO_COLOR: "1" }, frameMs: 20,
    runAttach: async (connection, { name }) => {
      assert.equal(connection === client, true);
      assert.equal(stdin.raw, false);
      assert.ok(writes.join("").includes("\x1b[?1049l"));
      attached.push(name);
    }
  });
  t.after(top.close);
  const countAfterInit = writes.length;
  beat.resolve({ seq: 11, events: [], rows: {} });
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(80);
  assert.equal(writes.length, countAfterInit);
  patch.resolve({ seq: 12, rows: { "session/ada": { name: "ada", state: "working", steps: ["Patched step"] } } });
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(40);
  assert.ok(writes.length > countAfterInit);
  assert.match(writes.at(-1), /Patched step/);
  stdin.emit("data", "\r");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(attached, ["ada"]);
  assert.equal(stdin.raw, true);
  stdin.emit("data", "j");
  t.mock.timers.tick(40);
  stdin.emit("data", "a");
  assert.deepEqual(commands, [{ verb: "agent.allow", input: { name: "ben", ask: "7:1", for: "once" } }]);
  stdin.emit("data", "q");
  await top.done;
  assert.equal(stdin.raw, false);
  assert.ok(writes.at(-1).includes("\x1b[?1049l"));
});

test("J8.3 an authorized live board supplies the title, language, cost and selected work", { timeout: 6000 }, async t => {
  const { kernel, root } = await import("./kernel.mjs");
  const { commandServer } = await import("../core/http.mjs");
  const h = kernel(t), socket = path.join(root, "live-top.sock");
  h.setTo("userLanguage", "zh");
  h.setTo("boardTitle", "海港地图");
  h.tables.zone.add({ id: "port", title: "码头", opened: 1 });
  h.tables.session.add({ name: "ada", role: "build", state: "working", zone: "port", since: h.now(), title: "画出新航线", context: 42 });
  const { book } = await import("../modules/usage.mjs");
  book(h, "ada", [{ at: h.now(), model: "play", account: "play", input: 1, output: 1, cost: 4.8 }]);
  const server = commandServer(h);
  server.listen(socket); await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const stdin = Object.assign(new EventEmitter(), { isTTY: false, resume() {}, pause() {} });
  const shown = [], stdout = Object.assign(new EventEmitter(), { columns: 120, rows: 32, write: s => shown.push(plain(s)) });
  const top = await runTop({ socket, env: { NO_COLOR: "1" }, stdin, stdout });
  t.after(top.close);
  const frame = shown.at(-1);
  assert.match(frame, /海港地图/);
  assert.match(frame, /工作中/);
  assert.match(frame, /今日 \$4.80/);
  assert.match(frame, /画出新航线/);
  assert.match(frame, /42% 上下文占用/);
  stdin.emit("data", "\x03");
  await top.done;
  assert.ok(shown.at(-1).includes("\x1b[?1049l"));
});

test("J8.3 runTop subscribes over a real Unix socket SSE stream by default (no injected callbacks) and sends commands (#33806)", { timeout: 3500 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-top-"));
  const sock = pathsFor({ root: dir, home: dir }).socket;
  fs.mkdirSync(path.dirname(sock), { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const streams = new Set();
  const connected = Promise.withResolvers(), painted = Promise.withResolvers(), sent = Promise.withResolvers();
  const receivedCmds = [];
  const srv = http.createServer(async (req, res) => {
    if (req.url.startsWith("/api/table?")) return res.end(JSON.stringify({ functions: [] }));
    if (req.url.startsWith("/api/boot")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(sampleSnapshot()));
    }
    if (req.url.startsWith("/api/stream")) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.write('event: hello\ndata: {"seq":10}\n\n');
      streams.add(res);
      connected.resolve(req.url);
      res.once("close", () => streams.delete(res));
      return;
    }
    if (req.url.startsWith("/do/")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      receivedCmds.push({ url: req.url, body: JSON.parse(body || "{}") });
      sent.resolve();
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true }));
    }
    res.writeHead(404).end();
  });
  srv.listen(sock);
  await once(srv, "listening");
  t.after(() => { for (const s of streams) s.end(); srv.closeAllConnections(); srv.close(); });

  const stdin = Object.assign(new EventEmitter(), { isTTY: true, raw: false, setRawMode(v) { this.raw = v; }, resume() {}, pause() {} });
  const writes = [];
  const stdout = Object.assign(new EventEmitter(), {
    columns: 100, rows: 30,
    write(text) { writes.push(text); if (text.includes("Live Unix SSE step")) painted.resolve(); }
  });
  const done = dispatchProgram(["top"], { root: dir, home: dir, stdin, stdout, env: { NO_COLOR: "1" } });
  t.after(() => stdin.emit("data", "q"));
  assert.match(await Promise.race([connected.promise, done]), /rows=1/);
  assert.match(writes.join(""), /ada/);
  assert.equal(streams.size, 1);
  for (const s of streams) {
    s.write('data: {"seq":15,"rows":{"session/ada":{"name":"ada","state":"working","zone":"core","harness":"claude","steps":["Live Unix SSE step"]}}}\n\n');
  }
  await painted.promise;
  assert.match(writes.at(-1), /Live Unix SSE step/);
  stdin.emit("data", "p");
  await sent.promise;
  assert.equal(receivedCmds.length, 1);
  assert.equal(receivedCmds[0].url, "/do/agent.hold");
  assert.deepEqual(receivedCmds[0].body.args, { names: ["ada"] });
  assert.ok(receivedCmds[0].body.key);

  stdin.emit("data", "q");
  assert.equal((await done).exitCode, 0);
});

test("S1-04 top localizes Test of titles and hub activity lines in zh and honors SWARM_LANG", async t => {
  const m = createTopModel({ cols: 120, rows: 28, lang: "zh", noColor: true });
  applySnapshot(m, {
    ...sampleSnapshot(),
    sessions: [{
      name: "ada", state: "working", zone: "core", harness: "play", title: "Test of Scale map",
      steps: ["Play joined to work on “Test of Scale map”.", "Play is working on “Test of Scale map”.", "Round 1 of “Test of Scale map” ended."]
    }],
    tasks: [{ id: "T1", state: "doing", zone: "core", owner: "ada", title: "Test of Scale map" }]
  });
  const frame = plain(renderTopFrame(m));
  assert.match(frame, /测试：Scale map/);
  assert.match(frame, /Play 开始参与“测试：Scale map”。/);
  assert.match(frame, /Play 正在处理“测试：Scale map”。/);
  assert.doesNotMatch(frame, /joined to work on|is working on|Test of /);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-top-lang-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sock = pathsFor({ root: dir, home: dir }).socket;
  fs.mkdirSync(path.dirname(sock), { recursive: true });
  const srv = http.createServer((req, res) => {
    if (req.url.startsWith("/api/table?")) return res.end(JSON.stringify({ functions: [] }));
    if (req.url.startsWith("/api/boot")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(sampleSnapshot()));
    }
    if (req.url.startsWith("/api/stream")) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('event: hello\ndata: {"seq":10}\n\n');
      return;
    }
    res.writeHead(404).end();
  });
  srv.listen(sock);
  await once(srv, "listening");
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const stdin = Object.assign(new EventEmitter(), { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
  const writes = [], painted = Promise.withResolvers();
  const stdout = Object.assign(new EventEmitter(), {
    columns: 100, rows: 24,
    write(chunk) { writes.push(chunk); if (chunk.includes("任务")) painted.resolve(); }
  });
  const done = dispatchProgram(["top"], { root: dir, home: dir, stdin, stdout, env: { NO_COLOR: "1", LANG: "C", SWARM_LANG: "zh-CN" } });
  t.after(() => stdin.emit("data", "q"));
  await Promise.race([painted.promise, done]);
  assert.match(plain(writes.join("")), /任务.*消息/);
  stdin.emit("data", "q");
  assert.equal((await done).exitCode, 0);
});

test("#36952 G6 top displays proper names for all built-in and ACP harnesses", async () => {
  const { default: acp } = await import("../harness/acp.json", { with: { type: "json" } });
  const expected = [
    ["claude", "Claude Code"], ["codex", "Codex"], ["pi", "Pi"], ["play", "Play"],
    ...acp.map(({ id, name }) => [id, name])
  ];
  assert.ok(acp.length >= 6, "covers all supported ACP harnesses");
  for (const [id, name] of expected) {
    const m = createTopModel({ cols: 120, rows: 24, noColor: true });
    applySnapshot(m, {
      seq: 1,
      sessions: [{ name: "agent-" + id, state: "working", zone: "core", harness: id }],
      tasks: [], messages: []
    });
    const frame = plain(renderTopFrame(m));
    assert.ok(frame.includes(name), `expected top frame for harness ${id} to include ${JSON.stringify(name)}`);
  }
});
