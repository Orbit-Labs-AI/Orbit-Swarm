import { once } from "node:events";
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { kernel, person, root, stop } from "./kernel.mjs";
import { handler } from "../core/http.mjs";
import { start } from "../core/frame.mjs";
import { local, closeWindows } from "../core/rights.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";
import { post } from "../modules/message.mjs";
import { batchWrite, write } from "../modules/context/write.mjs";
import { initialize } from "../modules/guard/sets.mjs";
import { body as guardBody, digest as guardDigest } from "../modules/guard/common.mjs";
import { command } from "../surface/command.mjs";
import { connect } from "../surface/client.mjs";
import { lex, parse } from "../surface/line.mjs";

function shellLine(line) {
  let quote;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === "\\" && quote !== "'") {
      if (++i === line.length) return { continued: true };
    }
    else if (quote) { if (char === quote) quote = undefined; }
    else if (char === "'" || char === '"') quote = char;
    else if (char === "#" && /\s/.test(line[i - 1])) {
      return { command: line.slice(0, i).trim(), expected: /^# expect: ([a-z]+)\b/.exec(line.slice(i))?.[1] };
    }
  }
  return { command: line.trim(), quote };
}

function shortWait(line) {
  if (!/^(next|wait)\b/.test(line)) return line;
  if (/ --timeout[ =]/.test(line)) return line.replace(/ --timeout[ =]\d+/, " --timeout 1");
  return line + " --timeout 1";
}

export function examples(source) {
  const lines = source.split(/\r?\n/), steps = [];
  let block;
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s*(\x60{3,}|~{3,})(\w*)/.exec(lines[i]);
    if (fence) {
      block = block ? undefined : fence[2] || "other";
      continue;
    }
    const shell = ["sh", "shell", "bash", "zsh"].includes(block);
    const matches = shell ? [lines[i].trim()] : block ? [] : [...lines[i].matchAll(/\x60(swarm [^\x60]+)\x60/g)].map(m => m[1]);
    for (const raw of matches) {
      if (!raw.startsWith("swarm ")) continue;
      const line = i + 1;
      let source = raw.slice(6), parsed = shellLine(source), input;
      while ((parsed.quote || parsed.continued) && shell) {
        if (++i >= lines.length || /^\s*(?:\x60{3,}|~{3,})/.test(lines[i])) throw Error("line " + line + ": unterminated quote");
        source = (parsed.continued ? source.slice(0, -1) : source + "\n") + lines[i];
        parsed = shellLine(source);
      }
      let { command } = parsed;
      const end = /\s+<<['"]?(\w+)['"]?\s*$/.exec(command);
      if (end) {
        command = command.slice(0, end.index);
        const start = ++i;
        while (i < lines.length && lines[i] !== end[1]) i++;
        if (i === lines.length) throw Error("line " + line + ": unterminated input");
        input = lines.slice(start, i).join("\n") + "\n";
      }
      if (/\b(?:NAME|GROUP|COMMAND)\b|…/.test(command)) {
        if (shell) throw Error("line " + line + ": placeholder in command");
        continue;
      }
      const { expected } = parsed;
      steps.push({ command: shortWait(command), line, ...(input !== undefined && { input }), ...(expected && { expected }) });
    }
  }
  return steps;
}

export async function exercise(file, source, run) {
  let steps;
  try { steps = examples(source); }
  catch (cause) { throw Error(file + ":" + cause.message.replace(/^line /, ""), { cause }); }
  for (const step of steps) {
    try {
      const result = await run(step);
      if (result?.error !== step.expected) throw Error(result?.say ?? "expected refusal: " + step.expected);
    } catch (error) {
      if (!step.expected || error.error !== step.expected) throw Error(file + ":" + step.line + ": " + error.message, { cause: error });
    }
  }
  return steps.length;
}

export function coverage(functions, pages) {
  const known = new Set(pages.map(p => p.name));
  for (const fn of functions) {
    if (fn.quiet) continue;
    if (!known.has(fn.skill)) throw Error(fn.name + " needs " + (fn.skill ?? "a skill"));
  }
}

// Only commands reviewed for the disposable fixture may cross its socket. Parsing
// an imported or edited page never gives it a shell, a harness or a network path.
const reviewed = new Set(["help", "guide", "me", "task.show", "task.list", "task.drop", "say", "send", "wait",
  "follow", "batch", "read", "answer", "program.add", "program.list", "program.drop", "inbox", "thread", "state", "zone.list"]);

function checked(table, argv) {
  const call = parse(table, argv);
  if (!reviewed.has(call.name) || call.args.token || call.args.file || call.args.to && call.name === "read")
    throw Error("not approved for example execution: " + call.name);
  return call;
}

export async function exampleSwarm(t) {
  const folder = mkdtempSync(join(root, "play-"));
  const file = join(folder, "example.db"), seed = kernel(t, file);
  let now = seed.now() - 5 * 60000;
  seed.now = () => now;
  for (const zone of ["core", "core.parser", "core.formats", "docs"]) openZone(seed, zone, {}, "user");
  openZone(seed, "core.archive", { kind: "vault", title: "Archive" }, "user");
  seed.setTo("userLanguage", "en");
  for (const id of ["alice", "bob"]) {
    seed.tables.person.add({ id, at: seed.now(), salt: "example" });
    seed.tables.granted.add({ person: id, zone: "core", level: 3, by: "user", at: seed.now() });
  }
  for (const name of ["ada", "ben", "cora", "writer", "alice/writer"]) {
    const extra = name === "ben"
      ? { origin: "hub", state: "blocked", shift: 7 }
      : name === "cora"
        ? { role: "coord" }
        : {};
    person(seed, name, { harness: "play", model: "play", person: name === "alice/writer" ? "alice" : "user", ...extra });
    seed.tables.post.add({ session: name, zone: "core", role: "build", state: "held", since: seed.now() });
  }
  seed.tables.post.add({ session: "ada", zone: "core", role: "coord", chiefRole: "coord", state: "held", since: seed.now() });
  seed.tables.post.add({ session: "cora", zone: "core", role: "lead", state: "held", since: seed.now() });
  seed.tables.post.add({ session: "cora", zone: "core.parser", role: "verify", state: "held", since: seed.now() });
  seed.tables.post.add({ session: "cora", zone: "core.formats", role: "coord", chiefRole: "coord", state: "held", since: seed.now() });
  seed.tables.zone.set("core", { chief: "ada" });
  seed.tables.zone.set("core.formats", { chief: "cora" });
  const benWire = JSON.stringify({ v: 1, phase: "prompt", talk: "ben-talk", asks: [{ id: "ask-1", choices: { once: "opt-once", no: "opt-no" } }] });
  seed.store.run(`INSERT INTO shift(session,n,kind,state,harness,writer,wire,outbox,by,began,started)
    VALUES('ben',7,'program','running','play','play-7',?,'[]','user',?,?)`, benWire, seed.now(), seed.now());
  seed.store.run(`INSERT INTO ask(session,shift,id,native,at,what,tool,detail,choices)
    VALUES('ben',7,'7:1',?,?, 'Run npm test','shell','npm test',?)`, JSON.stringify("ask-1"), seed.now(), JSON.stringify(["once", "allow", "no"]));
  seed.store.run(`INSERT INTO permit(id,zone,session,tool,pattern,by,at)
    VALUES(9,'core','ben','shell','npm test','user',?)`, seed.now());
  seed.tx(() => {
    for (let i = 1; i <= 14; i++) {
      const extra = i === 9 ? { state: "done" }
        : i === 11 ? { state: "held", back: "ready" }
        : i === 12 ? { owner: "cora", state: "doing", person: "alice", spec: { sheet: { conditions: [{ name: "clear", text: "Errors name the recovery command", must: true, weight: 1 }, { name: "tests", text: "Parser tests pass", must: true, weight: 1 }], pass: "must", wants: [] } } }
        : { state: "ready" };
      addTask(seed, {
        id: "T" + i, title: "Read parser input " + i, zone: "core", kind: i === 5 ? "request" : "build", ...extra
      }, i === 12 ? "alice" : "user");
    }
    for (let p = 1; p <= 3; p++) {
      seed.tables.point.add({ request: "T5", n: String(p), v: 1, words: "Parser requirement point " + p, by: "user", at: seed.now() });
    }
    const ada = seed.tables.session.get("ada"), cora = seed.tables.session.get("cora");
    for (let i = 1; i <= 62; i++) {
      now += 4000;
      const msg = i === 40 ? { from: cora, to: ["ada"], kind: "note", text: "The parser is in A12." }
        : i === 58 ? { from: ada, to: ["cora"], kind: "question", text: "Which format does the parser expect?" }
        : i === 59 ? { from: ada, to: ["cora"], kind: "vote", text: "Which parser should we keep?", data: { options: ["small", "fast"] } }
        : i === 60 ? { from: ada, to: ["cora"], kind: "dialogue", text: "How do we split the parser work?", data: { rounds: 4 } }
        : i === 61 ? { from: cora, to: ["ada"], kind: "question", text: "Should empty input warn or fail?" }
        : { from: ada, to: ["cora"], kind: "note", text: "Parser sample " + i };
      post(seed, { zone: "core", ...msg });
    }
    for (const id of [61, 62]) {
      seed.tables.guard_print.add({
        at: now, hub: "here", thing: "message:" + id, zone: "core", scope: "core", by: id === 61 ? "cora" : "ada",
        readers: JSON.stringify(["cora"]), print: "0000000000000000", size: 24, score: 0.1, action: "pass", ruleset: 1, trust: "swarm", copied: 0
      });
    }
    const heldMsg = post(seed, { from: seed.tables.session.get("writer"), to: ["cora"], zone: "core", kind: "note", text: "Held sample text" });
    seed.tables.message.set(heldMsg.id, { held: 1, state: "held" });
    const heldThing = "message:" + heldMsg.id;
    seed.tables.hold.add({
      id: 41, at: now, hub: "here", kind: "text", thing: heldThing, first: 41,
      by: "writer", person: "user", trust: "member", origin: 0, zone: "core", class: "review",
      score: 0.82, print: "0000000000000000", ruleset: 1, sources: ["writer"], incomplete: 0,
      digest: guardDigest(guardBody(seed, { kind: "text", thing: heldThing })),
      state: "held", asked: [], ends: now + 86_400_000, scope: "core", source: "writer", policy: "member",
      size: 24, say: "Held sample for review"
    });
    seed.store.run(`INSERT INTO quarantine(who,hub,at,zone,by,why,ends) VALUES('writer','here',?,'core','user','sample hold',?)`,
      now, now + 3_600_000);
    initialize(seed);
    const activeSet = seed.tables.ruleset.get(1);
    seed.tables.ruleset.add({
      id: 4, base: activeSet.base, body: activeSet.body, digest: activeSet.digest,
      by: "user", at: now
    });
    const activeUse = seed.store.get("SELECT n, ruleset FROM rule_use ORDER BY n DESC LIMIT 1");
    seed.store.run("INSERT OR REPLACE INTO guard_trial(candidate,scope,answer) VALUES(?,?,?)", 4, "*", JSON.stringify({
      candidate: 4, against: activeUse.ruleset, activation: activeUse.n, digest: activeSet.digest,
      base: guardDigest(activeSet.base), ready: true, why: [], examples: { passed: 1, failed: [] },
      attacks: { lost: [], won: [] }, harmless: { lost: [], won: [] },
      slowest: { ms: 0.2 }, checked: 2, unavailable: 0, changed: 0
    }));
    const noticeBase = {
      v: 1, data: {}, type: "question", form: "decide", hub: "here", zone: "core",
      to: ["user"], person: "user", by: "cora", about: ["T12"], count: 1,
      title: "Which parser should we keep?", why: "Blocks two tasks.",
      at: now, changed: now, answers: [], trail: []
    };
    seed.tables.notice.add({
      ...noticeBase, id: 9, rev: 1, state: "settled", cause: "example:N9",
      settled: now, how: "chosen",
      body: { options: [{ key: "small", text: "Small" }, { key: "fast", text: "Fast" }], steps: ["Review parser output"] },
      answers: [{ rev: 1, choice: "small", text: "Keep it simple", by: "user", end: "terminal", proof: "terminal", at: now, took: 1000 }]
    });
    seed.tables.notice.add({
      ...noticeBase, id: 12, rev: 2, state: "open", cause: "example:N12",
      body: { options: [{ key: "small", text: "Small" }, { key: "fast", text: "Fast" }], steps: ["Confirm release"] }
    });
    seed.tables.notice.add({
      ...noticeBase, id: 14, rev: 1, state: "below", lies: "ada", cause: "example:N14",
      body: { options: [{ key: "small", text: "Small" }, { key: "fast", text: "Fast" }], recommend: "small", because: "Simpler" }
    });
    seed.tables.notice.add({
      ...noticeBase, id: 15, rev: 1, state: "open", cause: "example:N15",
      queued: { rev: 1, choice: "small", text: "Queued choice", by: "user", end: "terminal", proof: "terminal", at: now, due: now + 600_000 },
      body: { options: [{ key: "small", text: "Small" }, { key: "fast", text: "Fast" }] }
    });
    seed.store.run(`INSERT INTO standing(id,hub,person,type,match,place,answer,at,why)
      VALUES(3,'here','user','question',?,'core','small',?,'sample rule')`, JSON.stringify({ mode: "exact" }), now);
    seed.tables.checks.add({
      id: 4, zone: "core", name: "parser_tests", version: 1, command: "node --test test/parser.test.mjs",
      read: "tests", env: "default", times: 1, needs: { cores: 1, memory: 1, minutes: 3, dollars: 0 },
      covers: ["src/parser.mjs"], code: ["test/parser.test.mjs"], turn: "land",
      digest: "check-c4", state: "steady", allowed: { by: "user", at: now, digest: "check-c4" },
      by: "cora", person: "user", runs: 5, flips: 0,
      faults: { found: 8, dead: 0, missed: [] }, created: now, changed: now
    });
    seed.tables.proof.add({
      id: 8, key: "proof-p8", at: now, zone: "core", person: "user", by: "cora",
      about: "task/T12", round: 1, kind: "real",
      subject: { kind: "entry", place: "task/T12", version: 1, digest: "proof-p8" },
      sheet: { conditions: [{ name: "clear", text: "Errors name the recovery command", must: true, weight: 1 }], pass: "must", wants: [] },
      state: "open", asked: [], met: null
    });
    for (const [id, state, code, passed, failed, at] of [
      [4, "running", null, 12, 0, now],
      [30, "failed", 1, 11, 1, now - 10_000],
      [31, "passed", 0, 12, 0, now]
    ]) {
      const log = seed.objects.now(state === "failed" ? "FAIL test/parser.test.mjs\n1 failed\n" : "PASS test/parser.test.mjs\n12 passed, 0 failed\n", { holder: "run/" + id });
      seed.tables.run.add({
        id, at, command: "node --test test/parser.test.mjs", label: "parser", machine: "here",
        task: "T12", zone: "core", session: "cora", state,
        code, seconds: code == null ? null : 1.2, passed, failed, skipped: 0,
        log, person: "user", proof: 8, check: 4, about: "task/T12"
      });
    }
    for (const id of [7, 8, 9]) {
      seed.tables.trouble.add({
        id, class: "program", state: "open", cause: "example:trouble:" + id,
        title: "Importer failure " + id, what: "Empty line stopped importer " + id,
        zone: "core", machine: "here", session: "cora", task: "T12",
        first: now, last: now, person: "user", scope: "zone",
        ...(id === 8 ? { behind: 7 } : {})
      });
    }
    seed.tables.alert.add({
      id: 3, zone: "core", rule: "cost.today > 200", tell: ["user"], act: "tell",
      state: "false", armed: 1, why: "sample budget watch", by: "user", at: now
    });
    for (const id of ["here", "studio"]) {
      seed.tables.resource.add({
        id, kind: "machine", person: "user", node: "here",
        have: { cores: 8, memory: 16 }, free: { cores: 8, memory: 16 },
        state: "ready", seen: now
      });
    }
    seed.tables.resource.add({
      id: "bench", kind: "thing", person: "user", node: "here",
      have: { jobs: 1 }, free: { jobs: 1 }, state: "ready", seen: now
    });
    seed.tables.share.add({
      resource: "here", whom: "core", most: { cores: 4, memory: 8 },
      available: { cores: 4, memory: 8 }, by: "user", at: now
    });
    seed.tables.prefer.add({
      id: 4, zone: "core", person: "user", when: "'bug' in tags",
      mode: "only", offer: "opus", why: "sample rule", by: "user", at: now
    });
    seed.tables.landing.add({
      id: 1, at: now, zone: "core", repo: "core/default", store_id: "store-1",
      trunk: "main", tip: "0000000000000000000000000000000000000001", state: "landed", ended: now
    });
  });
  const entries = Array.from({ length: 31 }, (_, i) => ({
    path: "core:/samples/" + (i + 1) + ".md", text: "The parser format 1 for report " + (i + 1)
  }));
  await batchWrite(seed, entries, local, "sample-reports");
  for (let version = 2; version <= 9; version++) {
    await write(seed, { path: "A12", text: "The parser format " + version, base: version - 1 }, local);
  }
  await write(seed, { path: "A13", text: "The parser format 2 proposal", base: 1, propose: true }, local);
  await write(seed, { path: "core:/plans/parser.md", text: "Parser plan draft 1." }, local);
  await write(seed, { path: "core:/plans/parser.md", text: "Parser plan draft 2.", base: 1 }, local);
  await write(seed, {
    path: "/kit/server/docs.json",
    text: JSON.stringify({ name: "docs", url: "https://docs.example.test/mcp" }),
    why: "sample executable kit part"
  }, local);
  writeFileSync(join(root, "report.md"), "Five kinds of parser input.\n");
  await stop(seed);
  let copy = 0;
  return async (name, page = t, socket = true) => {
    const db = join(folder, "page-" + ++copy + ".db"), door = join(root, "p" + copy);
    copyFileSync(file, db);
    const hub = kernel(page, db);
    hub.live.play = true;
    // Local examples need the installed modules, but no scheduler, transport or real worker.
    if (socket) await hub.start();
    else await start(hub);
    page.after(() => closeWindows(hub));
    const actor = hub.tables.session.get(name);
    const caller = name === "user" ? local : { name, person: "user", trust: "swarm", session: name, zone: actor.zone, role: actor.role };
    if (!socket) {
      if (name === "cora") {
        hub.tables.session.set("cora", { origin: "own" });
        hub.store.run("INSERT OR IGNORE INTO external(session,harness,talk,writer) VALUES('cora','play','cora-talk','cora-writer')");
      }
      return { hub, caller };
    }
    const route = handler(hub), server = createServer((req, res) => route(req, res, caller));
    server.listen(door);
    await once(server, "listening");
    page.after(() => { server.closeAllConnections(); server.close(); });
    const client = await connect({ door });
    page.after(() => client.close());
    const events = [];
    async function run({ command: line, input }) {
      const argv = lex(line);
      const { name } = checked(client.table, argv);
      if (name === "batch") {
        if (!input || !argv.includes("-")) throw Error("an example batch needs inline input");
        for (const text of input.split("\n")) {
          const { argv } = lex(text, { batch: true });
          if (!argv.length) continue;
          const call = parse(client.table, argv);
          if (!["task.add", "say"].includes(call.name) || call.args.file) throw Error("unapproved batch command");
        }
      }
      return command(client, argv, {
        input: () => Buffer.from(input ?? ""), write: text => events.push(text), signal: AbortSignal.timeout(1800),
        exit(code) { if (code) throw Error("exit " + code); }
      });
    }
    return { hub, run, events, client };
  };
}
