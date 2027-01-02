import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel } from "./kernel.mjs";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CODE } from "../core/paths.mjs";
import { errorBody, tokens } from "../core/answer.mjs";
import { declared } from "../core/frame.mjs";
import { MODULES } from "../core/modules.mjs";
import { lex, parse } from "../surface/line.mjs";
import { command } from "../surface/command.mjs";
import { move } from "../modules/task.mjs";
import { local } from "../core/rights.mjs";
import { skills, guide, skill, ROLES, roleGuide } from "../surface/guides.mjs";
import { examples, exercise, coverage, exampleSwarm } from "./example.mjs";

test("B4 skill trials are owner-only, waiting jobs and cannot silently spend or start a second job on retry", async t => {
  const hub = kernel(t);
  const jobs = [], report = { model: "play", with: { completed: 5 }, without: { completed: 5 } };
  hub.jobs.set("drill.skill", { ...hub.jobs.get("drill.skill"), run: async (_h, job) => {
    jobs.push(job.data);
    return report;
  } });
  await hub.start();
  const call = { key: "trial", args: { name: "swarm-message", model: "play" } };
  assert.deepEqual(await hub.do("drill.skill", call, local), report);
  assert.deepEqual(await hub.do("drill.skill", call, local), report);
  await assert.rejects(hub.do("drill.skill", { args: { name: "swarm-missing" } }, local), { error: "missing" });
  await assert.rejects(hub.do("drill.skill", { args: { ...call.args, model: "paid" } }, local), { error: "person" });
  assert.deepEqual(jobs, [call.args]);
});

test("B4 a fresh example runs the scripting page in order; another reader sees no side effects", async t => {
  const open = await exampleSwarm(t);
  const script = await open("user");
  move(script.hub, "T12", "done", "user");
  const count = await exercise("skills/swarm-script/SKILL.md", guide("swarm-script"), script.run);
  assert.equal(script.hub.tables.program.get("triage").person, "user");
  assert.ok(script.hub.tables.program.get("triage").dropped);
  assert.equal(script.hub.tables.task.get("T14").state, "ready");
  assert.equal(script.hub.tables.task.count("title='Read empty files'"), 1);
  assert.equal(script.events.length, 1);
  const agent = await open("cora");
  assert.equal(agent.hub.tables.program.get("triage"), undefined);
  assert.equal(agent.hub.tables.task.get("T12").state, "doing");
  assert.match(await agent.run({ command: "task show T12" }), /parser/i);
  assert.match(await agent.run({ command: "thread 58" }), /Which format/);
  assert.match(await agent.run({ command: "read A12@9" }), /parser format 9/);
  assert.match(await agent.run({ command: "read A31" }), /parser format 1/);
  await agent.run({ command: 'answer 58 "Version 2, see A12."' });
  assert.equal(agent.hub.tables.message.get(58).state, "done");
  await assert.rejects(agent.run({ command: "run -- npm test" }), /not approved/);
  await assert.rejects(exercise("copy.md", "~~~sh\nswarm task show T12 --bad\n~~~", agent.run), /copy.md:2.*--bad/);
  t.diagnostic(count + " commands executed on the example board");
});

// Only reversible, reviewed operations may run from prose. Never run a shell line or take a path from a page.
const previews = new Set(`file.follow task.set say ask send answer withdraw need notice.drop point.mark prefer.add
  share.add share.drop task.drop note task.add task.split task.take agent.join agent.move
  agent.leave zone.close trouble.join trouble.note trouble.fix trouble.add task.give
  task.reopen zone.set lead.show settle guard.check guard.list trouble.close bell.set
  away.on away.off agent.allow agent.find agent.hold agent.refuse agent.set alert.add
  alert.drop away.seen check.allow check.drop check.set condition.add condition.drop
  file.decline file.drop forward guard.fine guard.free guard.hold guard.miss kit.allow
  log.note member.request notice.back notice.follow notice.later notice.pass notice.seen
  notice.step notice.undo order permit.drop point.add point.drop point.set prefer.drop
  price.set resource.add resource.drop resource.set seen standing.drop stats.check stats.mark
  task.accept task.free task.hold vault.set zone.shape
  check.add guard.drop guard.pass guard.use halt leave member.deny member.grant
  notice.notyou point.reopen resource.off resource.on server.rest set stats.close
  telemetry.off telemetry.on trouble.part trouble.quiet trouble.retry`.split(/\s+/));

// Pages written for a person/owner run as user; agent-only commands run as cora.
const personPages = new Set(["swarm-git", "swarm-resource", "swarm-script", "guide/lead.md"]);
const livePages = new Set(["swarm-resource"]);
const agentCommands = new Set(["task.take", "agent.join", "leave", "inbox", "next"]);

test("B4 run bundled examples through the play board and check every installed command", async t => {
  const table = declared(MODULES), pages = skills(), open = await exampleSwarm(t);
  const commands = new Map(table.functions.map(fn => [fn.name, fn]));
  const counts = { read: 0, preview: 0, local: 0, expected: 0, grammar: 0 };
  assert.ok(tokens(pages.map(p => p.description).join("\n")) < 900);
  async function page(path, steps, who) {
    if (!steps.length) return;
    await t.test(path, async sub => {
      const { hub, caller } = await open(who, sub, false);
      if (path === "docs/shared-history.md" || path === "docs/shared-history.zh-CN.md") {
        await hub.start();
        await hub.do("history.enable", {}, local);
        assert.equal(hub.read("history.status").active, true);
      }
      const actors = new Map([[who, caller]]);
      const actorFor = name => {
        if (actors.has(name)) return actors.get(name);
        if (name === "cora") {
          hub.tables.session.set("cora", { origin: "own" });
          hub.store.run("INSERT OR IGNORE INTO external(session,harness,talk,writer) VALUES(?,?,?,?)", "cora", "play", "cora-talk", "cora-writer");
        }
        const s = hub.tables.session.get(name);
        const c = name === "user" ? local : { name, person: "user", trust: "swarm", session: name, zone: s.zone, role: s.role };
        actors.set(name, c);
        return c;
      };
      for (const step of steps) {
        const at = path + ":" + step.line;
        let call;
        try {
          const argv = lex(step.command);
          call = parse(table, argv);
          const fn = commands.get(call.name);
          if (call.name === "batch" && step.input) for (const line of step.input.split("\n")) {
            const { argv } = lex(line, { batch: true });
            if (argv.length) parse(table, argv);
          }
          if (["guide", "help"].includes(call.name)) {
            await command({ table }, argv);
            counts.local++;
          } else if (!fn.waits && !fn.issues && !fn.secret && !fn.offline &&
              (fn.kind === "read" && !fn.name.startsWith("talk.") || fn.preview && previews.has(fn.name)) &&
              !fn.args.some(p => p.kind === "local" && call.args[p.name] != null)) {
            const dry = fn.kind === "verb" && !livePages.has(path);
            const runAs = path === "commands" && agentCommands.has(fn.name) ? actorFor("cora") : caller;
            const args = fn.name === "away.seen"
              ? { ...call.args, to: (await hub.do("away.show", { args: {} }, runAs)).watermark }
              : call.args;
            await hub.do(fn.name, { args, dry, signal: AbortSignal.timeout(1800) }, runAs);
            counts[dry ? "preview" : "read"]++;
          } else {
            counts.grammar++;
            continue;
          }
          if (step.expected) assert.fail(at + ": expected refusal: " + step.expected);
        } catch (error) {
          const failure = errorBody(error);
          if (!call || call.name === "batch" || !step.expected || failure.error !== step.expected) {
            throw Error(at + ": " + error.message, { cause: error });
          }
          counts.expected++;
        }
      }
    });
  }
  for (const p of pages) await page(p.name, examples(guide(p.name)), personPages.has(p.name) ? "user" : "cora");
  for (const folder of ["guide", "docs"]) for (const file of readdirSync(join(CODE, folder))) { // docs.test.mjs runs the tutorials and the wiki
    if (!file.endsWith(".md")) continue;
    const path = join(folder, file);
    await page(path, examples(readFileSync(join(CODE, path), "utf8")), folder === "docs" || personPages.has(path) ? "user" : "cora");
  }
  const lines = [];
  for (const fn of table.functions) for (const [i, line] of (fn.eg ?? []).entries()) {
    assert.match(line, /^swarm /, fn.name);
    lines.push({
      command: line.slice(6),
      line: fn.name + ".eg:" + (i + 1),
      ...(["lead.show", "member.request", "history.changes", "history.context", "history.get", "history.list",
        "history.receipt", "history.slice", "history.snapshot"].includes(fn.name) && { expected: "state" })
    });
  }
  await page("commands", lines, "user");
  t.diagnostic(JSON.stringify(counts));
});

test("C2 every bundled skill and role guide meets format, line, token and command limits", t => {
  const pages = skills();
  assert.ok(pages.length >= 13, "expected all bundled skills");
  assert.ok(tokens(pages.map(p => p.description).join("\n")) < 900);
  let count = 0;
  for (const page of pages) {
    const source = guide(page.name);
    skill(page.name, source);
    const commands = examples(source);
    assert.ok(commands.length > 0, page.name + " should contain command examples");
    count += commands.length;
  }
  for (const name of [...ROLES, "common"]) {
    const source = readFileSync(join(CODE, "guide", name + ".md"), "utf8");
    roleGuide(name, source);
  }
  assert.throws(() => guide("../core"), /guide/);
  assert.throws(() => guide("swarm-missing"), { error: "missing" });
  t.diagnostic(count + " commands extracted across " + pages.length + " skills and " + (ROLES.length + 1) + " role guides");
});

test("C2 invalid skills and role guides fail with their source", () => {
  const header = "---\nname: swarm-message\ndescription: Answer questions. Use when a message arrives.\n---\n";
  const check = body => skill("swarm-message", body);
  assert.equal(check(header + "ok").name, "swarm-message");
  assert.throws(() => check(header + "line\n".repeat(87)), /swarm-message.*90/);
  assert.throws(() => check(header.replace("Use when", "On")), /Use when/);
  assert.throws(() => check(header.replace("name:", "flags: all\nname:")), /swarm-message/);
  assert.throws(() => check(header + "文".repeat(1600)), /1200/);
  assert.equal(roleGuide("build", "You implement one task.\n").name, "build");
  assert.throws(() => roleGuide("build", "Role: build\n"), /build.*You/);
  assert.throws(() => roleGuide("build", "You build.\n" + "line\n".repeat(25)), /build.*25/);
  assert.throws(() => roleGuide("build", "You " + "文".repeat(600)), /build.*400/);
});

test("B4 every installed command points to a bundled guide for its group", () => {
  const table = declared(MODULES), pages = skills();
  coverage(table.functions, pages);
  const referenced = new Set(table.functions.map(command => command.skill));
  assert.deepEqual(pages.filter(page => !referenced.has(page.name)).map(page => page.name), []);
});

test("B4 comments, quoted hashes and heredocs stay data; failures identify the exact page and line", async () => {
  const wrapped = examples(["```sh", "swarm need decide 'Choice?' \\", "  --option A \\", "  --option B", "```"].join("\n"));
  assert.deepEqual(lex(wrapped[0].command), ["need", "decide", "Choice?", "--option", "A", "--option", "B"]);
  const source = ["Use " + String.fromCharCode(96) + "swarm help task" + String.fromCharCode(96) + ".",
    "~~~sh", "swarm say '#58 is $5' # no shell", "swarm batch - <<'EOF'", 'say "hello"', "EOF",
    "swarm next", "swarm wait --timeout 9", "swarm say --wrong", "~~~"].join("\n");
  const seen = [];
  await assert.rejects(exercise("swarm-message/SKILL.md", source, step => {
    if (step.line === 9) throw Error("unknown option --wrong");
    seen.push(step);
  }), /swarm-message\/SKILL.md:9.*--wrong/);
  assert.equal(seen[0].command, "help task");
  assert.equal(seen[1].command, "say '#58 is $5'");
  assert.equal(seen[2].input, 'say "hello"\n');
  assert.equal(seen[3].command, "next --timeout 1");
  assert.equal(seen[4].command, "wait --timeout 1");
  assert.throws(() => examples("~~~sh\nswarm say NAME\n~~~"), /placeholder/);
  assert.equal(examples("~~~sh\nswarm say '# expect: usage'\n~~~")[0].expected, undefined);
  assert.equal(examples("~~~sh\nswarm say 'quoted'  # expect: usage\n~~~")[0].expected, "usage");
  assert.equal(examples("~~~sh\nswarm say 'first\nsecond'\n~~~")[0].command, "say 'first\nsecond'");
  assert.throws(() => coverage([{ name: "task.take", skill: "swarm-task" }], []), /swarm-task/);
  assert.throws(() => coverage([{ name: "unknown" }], []), /unknown/);
});
