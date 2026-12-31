import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel, person, speaker } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { context } from "../modules/context.mjs";
import { paired } from "./paired.mjs";
import { addTask, move, sendBack } from "../modules/task.mjs";

const text = "# Work\n## core: Team\n### first: First\nwhy: baseline\nmakes: data\nsize: M\ndone: test1: It reads\n";
const part = "### second: Second\nwhy: report\nneeds: data\ndone: test2: It reports\n";
function setup(t) {
  const hub = kernel(t);
  const request = addTask(hub, { kind: "request", title: "Order", state: "doing", zone: "core" }, "user");
  const load = (stdin, base) => hub.do("plan.load", { args: { book: { name: "plan.md", text: stdin }, request: request.id, ...(base != null && { base }) } }, { ...local, json: true });
  const preview = book => hub.read("plan", { book, request: request.id });
  const row = id => hub.tables.task.get(id);
  return { hub, request, load, preview, row };
}

test("C1 approval starts only plan-held parts, leaving an independent pause intact", async t => {
  const { hub, request, load, row } = setup(t);
  hub.tables.task.set(request.id, { spec: { ...request.spec, look: true } });
  await load(text + part + "### third: Independent\ndone: ready\n");
  assert.equal(row("first").state, "held");
  await assert.rejects(hub.do("task.free", { args: { id: "first" } }, local), /plan/);
  await hub.do("task.hold", { args: { id: "third", why: "stop" } }, local);
  const release = () => hub.tx(() => hub.modules.task.approvePlan(hub, request.id, "user"));
  assert.deepEqual(release().sort(), ["first", "second"]);
  assert.equal(row(request.id).spec.look, false);
  assert.equal(row("first").state, "ready");
  assert.equal(row("second").state, "waiting");
  assert.equal(row("third").state, "held");
  assert.deepEqual(release(), []);
  await hub.do("task.free", { args: { id: "third" } }, local);
  assert.equal(row("third").state, "ready");
});

test("C5 a freed pack member can finish beside its landing dependency but outside work still waits", async t => {
  const hub = kernel(t);
  const common = { zone: "core", pack: "output", spec: { areas: ["src"] } };
  const first = addTask(hub, { ...common, title: "First", state: "doing" }, "user");
  const needs = [{ needs: first.id }];
  const other = addTask(hub, { ...common, title: "Second", state: "held", needs }, "user");
  const outside = addTask(hub, { title: "Other pack", zone: "core", needs }, "user");
  hub.tx(() => move(hub, first.id, "landing", "hub"));
  await hub.do("task.free", { args: { id: other.id } }, local);
  assert.equal(hub.tables.task.get(other.id).state, "ready");
  assert.equal(hub.tables.task.get(outside.id).state, "waiting");
  assert.deepEqual(hub.modules.task.startable(hub).map(t => t.members), [[other.id]]);
  const author = speaker(hub, person(hub, "author", { zone: "core" }));
  await hub.do("task.take", { args: { id: other.id } }, author);
  assert.equal(hub.tables.task.get(other.id).owner, author.name);
  assert.equal(hub.tables.task.get(first.id).state, "landing");
  assert.equal(hub.tables.task.get(first.id).owner, null);
  hub.tx(() => sendBack(hub, hub.tables.task.get(first.id), "hub", "merge conflict"));
  assert.equal(hub.tables.task.get(first.id).state, "ready");
  assert.equal(hub.tables.task.get(other.id).state, "waiting");
  assert.equal(hub.tables.task.get(other.id).owner, null);
  assert.deepEqual(hub.modules.task.startable(hub).map(t => t.members), [[first.id, other.id]]);
});

test("C5 a returning author gets the landing retry without a competing author on the same pack", async t => {
  const hub = kernel(t);
  const common = { zone: "core", pack: "output", spec: { areas: ["src"] } };
  const owner = speaker(hub, person(hub, "writer", { zone: "core" }));
  const first = addTask(hub, { ...common, title: "First", state: "landing", owner: owner.name }, "user");
  const other = addTask(hub, { ...common, title: "Second", state: "held", needs: [{ needs: first.id }] }, "user");
  await hub.do("task.free", { args: { id: other.id } }, local);
  const second = speaker(hub, person(hub, "helper", { zone: "core" }));
  await hub.do("task.take", { args: { id: other.id } }, second);
  hub.tx(() => sendBack(hub, hub.tables.task.get(first.id), "hub", "merge conflict"));
  assert.equal(hub.tables.task.get(first.id).owner, owner.name);
  assert.equal(hub.tables.task.get(first.id).state, "doing");
  assert.equal(hub.tables.task.get(other.id).owner, null);
  assert.equal(hub.tables.task.get(other.id).state, "waiting");
});

test("C6 a previous author cannot use a book to expand a live task's file scope", async t => {
  const { hub, load, request, row } = setup(t);
  const source = text.replace("size: M", "areas: docs/\nsize: M");
  await load(source);
  const author = speaker(hub, person(hub, "author", { zone: "core", role: "plan" }));
  hub.tables.task.set(request.id, { spec: { ...row(request.id).spec, planner: author.name } });
  move(hub, "first", "doing", "user", { owner: author.name });
  await assert.rejects(hub.do("plan.load", { args: { request: request.id, base: 1,
    book: { name: "plan.md", text: source.replace("docs/", "src/") } } }, author), /independent|submitter/);
  assert.deepEqual(row("first").spec.areas, ["docs/"]);
});

test("C1 linked plans run at the request writer even when submitted from a peer", async t => {
  const { a, b, sync } = await paired(t);
  const request = b.tx(() => addTask(b, { kind: "request", title: "Remote", state: "doing", zone: "pzone" }, "user"));
  await sync(b, a);
  await a.do("plan.load", { args: { request: request.id, book: { name: "plan.md", text: text.replace("core:", "pzone:") } } });
  await sync(b, a);
  assert.equal(a.tables.task.get("first").parent, request.id);
  assert.equal(b.tables.task.get(request.id).spec.plan.version, 1);
});

test("C1 C3 apply only changed book fields, preserve board edits and identity across omission and return", async t => {
  const { hub, request, load, preview, row } = setup(t);
  await load(text + part);
  assert.equal(row(request.id).title, "Order");
  const n = row("second").number;
  const path = "core:/plans/T" + request.number + ".md";
  assert.equal(context.read(hub, path, local).text, text + part);
  hub.tables.task.set("first", { size: "L" });
  const edited = text.replace("First", "Renamed");
  const before = preview(edited);
  assert.deepEqual(before.diff.changed, ["first"]);
  assert.deepEqual(before.diff.dropped, ["second"]);
  const result = await load(edited, 1);
  assert.deepEqual(result.diff, before.diff);
  assert.equal(row("first").size, "L");
  assert.equal(row("first").title, "Renamed");
  assert.equal(row("second").state, "dropped");
  const seq = hub.seq;
  await load(edited, 2);
  assert.equal(hub.seq, seq);
  await load(edited + part, 2);
  assert.equal(row("second").number, n);
  assert.equal(row("second").state, "waiting");
  assert.equal(row(request.id).spec.plan.version, 3);
  assert.equal(context.read(hub, path, local).version, 3);
  await assert.rejects(load(text, 2), /base|newer/);
  assert.equal(row("first").title, "Renamed");
});

test("C1 removed live work stays, held work never escapes and manually dropped keys do not return", async t => {
  const { hub, load, row } = setup(t);
  await load(text + part);
  move(hub, "first", "doing", "user");
  move(hub, "first", "held", "user");
  await load(text.replace("First", "Renamed") + part, 1);
  assert.equal(row("first").state, "held");
  const result = await load(text.replace("first:", "other:") + part, 2);
  assert.deepEqual(result.diff.removed, ["first"]);
  assert.equal(row("first").state, "held");
  move(hub, "second", "dropped", "user");
  await assert.rejects(load(text + part, 3), /cancelled|manually|collision/);
  assert.equal(row("second").state, "dropped");
});

test("C1 the active plan is not the latest file: a stored head still needs activation; invalid input rolls back", async t => {
  const { hub, request, load, row } = setup(t);
  await load(text);
  const path = row(request.id).spec.plan.path;
  await context.write(hub, { path, type: "plan", text: text + part, base: 1 }, local);
  assert.equal(row("second"), undefined);
  await load(text + part, 2);
  assert.equal(row(request.id).spec.plan.version, 2);
  assert.equal(row("second").state, "waiting");
  await assert.rejects(load(text.replace("makes:", "badline:"), 2), /badline/);
  assert.equal(context.read(hub, path, local).version, 2);
  assert.equal(row(request.id).spec.plan.version, 2);
});

test("C1 F3 a pending answer belongs to the submitter and blocks completion until that exact version is agreed", async t => {
  const { hub, request, load, row } = setup(t);
  const withPoints = text.replace("## core:", "## Points\n1. Read\n2. Translate (later: get an editor)\n## core:") + "covers: 1\n";
  await load(withPoints);
  move(hub, "first", "done", "user");
  const points = hub.modules.human.points(hub, request.id);
  assert.equal(points[1].mark, "later");
  assert.equal(row(request.id).state, "doing");
  hub.modules.human.pointAgree(hub, request.id, points, local);
  assert.equal(row(request.id).state, "done");
});

test("S10 an order budget caps its nested tasks, including when the book omits the budget", t => {
  const hub = kernel(t);
  const order = addTask(hub, { kind: "request", title: "Work", zone: "core", state: "doing", spec: { budget: "$5" } }, "user");
  const part = addTask(hub, { title: "Subtask", zone: "core", parent: order.id }, "user");
  assert.equal(hub.modules.task.budget(hub, part.id, { allot: { dollars: 6 } }).ok, false);
});

test("H1 a provider names its cross-repository consumer and keeps repository identity off the Git directives", async t => {
  const { hub, load, row } = setup(t);
  await load(text.replace("size: M", "repo: api\nwith: second") + part.replace("needs: data", "needs: data\nrepo: client"));
  assert.equal(row("first").spec.repo, "api");
  assert.equal(row("first").spec.git.with, row("second").id);
  assert.equal(row("second").spec.repo, "client");
  await hub.do("task.set", { words: ["first"], options: { line: ["with: T" + row("second").number] } });
  assert.equal(row("first").spec.git.with, row("second").id);
});

test("C5 after and needs remain distinct through a book edit, and a running task waits on a new gate", async t => {
  const { hub, load, row } = setup(t);
  const book = text + "### early: Schedule\ndone: Scheduled\n" + part + "after: early (release day)\n";
  await load(book);
  const edit = options => hub.do("task.set", { words: ["second"], options });
  await edit({ remove: ["after"] });
  assert.deepEqual(hub.read("task", { id: "second" }).needs, ["first"]);
  await load(book.replace("Schedule", "Plan the date"), 1);
  assert.deepEqual(hub.read("task", { id: "second" }).needs, ["first"]);
  move(hub, "first", "done", "user");
  move(hub, "second", "doing", "user", { owner: person(hub, "writer").name });
  await edit({ line: ["after: early"] });
  assert.equal(row("second").state, "waiting");
  assert.equal(row("second").owner, null);
  assert.deepEqual(row("second").given, {});
});

test("S2-05 plan.load retypes a pre-written doc, names non-plan types clearly, and plan.check sets exit 2 on errors", async t => {
  const { hub, request, load, preview, row } = setup(t);
  const path = "core:/plans/T" + request.number + ".md";
  // 1. Pre-writing a plain doc at the plan path no longer bricks plan.load (with or without --base)
  await context.write(hub, { path, type: "doc", text }, local);
  assert.equal(context.read(hub, path, local).type, "doc");
  await load(text);
  assert.equal(context.read(hub, path, local).type, "plan");
  assert.equal(row("first").state, "ready");
  // 2. Non-doc, non-plan file at the plan path fails with a clear file set hint, never a false --base error
  const req2 = addTask(hub, { kind: "request", title: "Order 2", state: "doing", zone: "core" }, "user");
  const path2 = "core:/plans/T" + req2.number + ".md";
  await context.write(hub, { path: path2, type: "report", text: "Notes" }, local);
  await assert.rejects(
    hub.do("plan.load", { args: { book: { name: "plan.md", text }, request: req2.id, base: 1 } }, { ...local, json: true }),
    err => {
      assert.match(err.message, /is a report, not a plan/);
      assert.ok(err.message.includes("swarm file set " + path2 + " --type plan"), err.message);
      return true;
    }
  );
  // 3. plan.check sets exit: 2 when the book has errors and omits exit when clean
  const bad = preview(text.replace("makes:", "badline:"));
  assert.ok(bad.errors.length > 0);
  assert.equal(bad.exit, 2);
  const good = preview(text);
  assert.equal(good.errors.length, 0);
  assert.equal(good.exit, undefined);
});

test("S2-05 truncated plan.load hints a real read command in EN/ZH and plan.check sets exit 2 via command surface", async t => {
  const { once } = await import("node:events");
  const { join } = await import("node:path");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const { commandServer } = await import("../core/http.mjs");
  const { connect } = await import("../surface/client.mjs");
  const { command } = await import("../surface/command.mjs");
  const hub = kernel(t);
  hub.live.diagnose = { task: () => ({ lasting: true, say: "No tried harness is available yet for this task.", for: "harness" }) };
  const req = addTask(hub, { kind: "request", title: "Big Plan", state: "doing", zone: "core" }, "user");
  const tmp = fs.mkdtempSync(join(os.tmpdir(), "swarm-s205-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const door = join(tmp, "door.sock");
  const srv = commandServer(hub);
  srv.listen(door);
  await once(srv, "listening");
  t.after(() => new Promise(r => srv.close(r)));
  const client = await connect({ door });
  t.after(() => client.close());

  const manyTasks = Array.from({ length: 18 }, (_, i) =>
    `### step-${i + 1}: Step ${i + 1} with a detailed deliverable and verification milestone\nwhy: cover milestone ${i + 1}\ndone: step ${i + 1} passes\n`
  ).join("\n");
  const bigBook = `# Big Plan\n## core: Core team\n${manyTasks}`;
  const bigPath = join(tmp, "big.md");
  fs.writeFileSync(bigPath, bigBook);

  // Truncated plan.load in EN emits a real task list hint naming T<n>, never --json
  const loadedEn = await command(client, ["plan", "load", bigPath, "--request", `T${req.number}`, "--room", "100"], { lang: "en" });
  assert.match(loadedEn, new RegExp(`— \\d+ lines left out; see: swarm task list --module T${req.number}$`));
  assert.doesNotMatch(loadedEn, /go on:.*--json/);

  // Executing the exact hinted command succeeds and lists the loaded tasks
  const listed = await command(client, ["task", "list", "--module", `T${req.number}`, "--json"], { lang: "en" });
  assert.equal(JSON.parse(listed).rows.length, 18);

  // Truncated plan.load in ZH emits localized hint with the same real command
  const bigBookV2 = bigBook.replace("Step 1 with", "Step 1 updated with");
  const bigPathV2 = join(tmp, "big-v2.md");
  fs.writeFileSync(bigPathV2, bigBookV2);
  const loadedZh = await command(client, ["plan", "load", bigPathV2, "--request", `T${req.number}`, "--base", "1", "--room", "100"], { lang: "zh" });
  assert.match(loadedZh, new RegExp(`— 已省略 \\d+ 行；查看：swarm task list --module T${req.number}$`));

  // plan.check with errors exits 2 in both plain text and --json
  const badPath = join(tmp, "bad.md");
  fs.writeFileSync(badPath, "# Bad\n## core: Core\n### broken: Broken\nbadline: oops\ndone: ok\n");
  let exitText = 0, exitJson = 0;
  await command(client, ["plan", "check", badPath, "--request", `T${req.number}`], { exit: c => { exitText = c; } });
  await command(client, ["plan", "check", badPath, "--request", `T${req.number}`, "--json"], { exit: c => { exitJson = c; } });
  assert.equal(exitText, 2);
  assert.equal(exitJson, 2);
});
