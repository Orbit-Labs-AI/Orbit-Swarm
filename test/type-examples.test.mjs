import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFileSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { kernel, person, speaker } from "./kernel.mjs";
import { local, through } from "../core/rights.mjs";
import { errorBody, format } from "../core/answer.mjs";
import { table } from "../core/table.mjs";
import { lex, parse, prepare } from "../surface/line.mjs";
import { actions } from "../modules/type/approval.mjs";
import { openZone } from "../modules/zone.mjs";
import { addTask } from "../modules/task.mjs";
import { pass } from "../core/mail.mjs";
import { send } from "../modules/message.mjs";
import { board, draw, get, list } from "../modules/type.mjs";
import { build } from "../modules/type/registry.mjs";
import { types as messages } from "../modules/message/types.mjs";
import { types as jobs } from "../modules/task/types.mjs";
import { types as environments } from "../modules/env/types.mjs";
import { types as checks } from "../modules/check/store.mjs";
import { contextBoard } from "../modules/context/fields.mjs";
import { NOTICE_BOARD, renderFixed } from "../modules/human/types.mjs";
import { guide, skill } from "../surface/guides.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const fixture = id => JSON.parse(readFileSync(new URL("../examples/types/" + id + ".json", import.meta.url), "utf8"));
function boards() {
  const h = {};
  messages(h);
  environments(h);
  jobs(h);
  checks(h);
  board(h, "notice", NOTICE_BOARD);
  board(h, "context", contextBoard);
  board(h, "role", { folder: new URL("../types/role/", import.meta.url), keys: {} });
  return h;
}

function extractDoc(rel) {
  const source = readFileSync(join(REPO, rel), "utf8");
  const jsons = [...source.matchAll(/```json\n([\s\S]*?)\n```/g)]
    .map(m => JSON.parse(m[1]))
    .filter(item => item && typeof item.board === "string");
  const commands = source.split(/\r?\n/)
    .map(line => line.trim().replace(/\s+#.*$/, ""))
    .filter(line => /^swarm (?:type|send|write|task add|file list)\b/.test(line));
  return { jsons, commands };
}

test("J3 B2 C7 C13 E9 shipped examples inherit real fields, rules and application conditions", () => {
  const h = boards();
  for (const id of ["release", "speedup", "postmortem", "python", "flaky", "auditor"]) {
    const file = fixture(id), base = get(h, file.board, file.base);
    const t = build(h, file, base, { by: "writer" }), output = draw(t);
    assert.equal(t.is(file.base), true);
    assert.match(output.help, new RegExp(id));
    assert.deepEqual(Object.keys(output.schema.properties), output.form.fields.map(x => x.name));
    if (id === "speedup") {
      assert.equal(t.take("done").length, 2);
      assert.throws(() => t.take("most", 9), /above/);
    }
    if (id === "postmortem") assert.equal(t.rule("check").run({ severity: "critical", actions: [] }), false);
    if (id === "release") assert.equal(t.rule("result", "yes").run({ need: 1, replies: [{ as: "verify", choice: "yes" }] }), false);
    if (id === "python") assert.notEqual(t.starts, base.starts);
  }
  assert.ok(list(h, "notice").some(t => t.is("send") && t.take("proof") === "device"));
});

test("B2 release in a person's chosen zone needs both a verifier and the zone lead", t => {
  const hub = kernel(t);
  hub.modules.type.ready(hub);
  messages(hub);
  jobs(hub);
  hub.modules.guard.start(hub);
  openZone(hub, "core", {}, "user");
  const post = (name, role) => {
    const member = person(hub, name, { role, zone: "core", state: "idle" });
    hub.tables.post.add({ session: name, zone: "core", role, state: "held", chiefRole: role === "coord" ? role : null, since: member.since });
    return speaker(hub, member);
  };
  const first = post("first", "verify"), second = post("second", "verify"), lead = post("chief", "coord");
  actions.add(hub, fixture("release"), { zone: "core" }, local);
  const { id } = hub.tx(() => send(hub, { from: local, type: "release", zone: "core", to: [],
    text: "May it go out?", data: { version: "0.2.1", subject: "T1" } }));
  const approve = from => {
    hub.tx(() => send(hub, { from, type: "answer", re: id, text: "Yes", data: { choice: "yes" } }));
    return hub.tables.message.get(id);
  };
  assert.equal(approve(first).state, "open");
  assert.equal(approve(second).state, "open");
  const closed = approve(lead);
  assert.equal(closed.state, "done");
  assert.equal(closed.result.yes, true);
});

test("B2 the type guide's handoff case is executable against the real approval", () => {
  const h = boards(), source = guide("swarm-type");
  assert.equal(skill("swarm-type", source).name, "swarm-type");
  const file = JSON.parse(source.split("```json\n")[1].split("\n```")[0]);
  const type = build(h, file, get(h, file.board, file.base));
  assert.equal(type.take("due"), 3600000);
  assert.equal(type.rule("closes").run({ need: 1, replies: [{ choice: "yes" }] }), true);
});

test("B2 J3 E9 C7 C13 every JSON and command in the type docs and examples plays on one started board", async t => {
  const hub = kernel(t);
  await hub.start();
  await hub.do("zone.open", { args: { id: "core", title: "Core" } }, local);
  await hub.do("zone.open", { args: { id: "quay", title: "Quay" } }, local);
  const addPost = (name, role, zone) => {
    const member = person(hub, name, { role, zone, state: "idle" });
    hub.tables.post.add({ session: name, zone, role, state: "held", chiefRole: role === "coord" ? role : null, since: member.since });
  };
  addPost("verif", "verify", "core");
  addPost("chief", "coord", "core");
  addPost("owner", "build", "core");
  addPost("ben", "build", "quay");
  addPost("cora", "build", "quay");
  const seedTask = await hub.do("task.add", { args: { title: "Ship 1.4.0", zone: "core" } }, local);
  const refTask = "T" + hub.tables.task.get(seedTask.id).number;

  const work = mkdtempSync(join(tmpdir(), "swarm-type-examples-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  mkdirSync(join(work, "examples", "types"), { recursive: true });
  const exampleFiles = readdirSync(join(REPO, "examples", "types")).filter(f => f.endsWith(".json")).sort();
  for (const name of exampleFiles) copyFileSync(join(REPO, "examples", "types", name), join(work, "examples", "types", name));

  const guideDoc = extractDoc("docs/guide/types.md");
  const wikiDoc = extractDoc("docs/wiki/10-types-modules-scripts.md");
  const skillDoc = extractDoc("skills/swarm-type/SKILL.md");
  assert.ok(guideDoc.jsons.length >= 1 && guideDoc.commands.length >= 4);
  assert.ok(wikiDoc.commands.length >= 2);
  assert.ok(skillDoc.jsons.length >= 1 && skillDoc.commands.length >= 5);
  for (const def of [...guideDoc.jsons, ...skillDoc.jsons]) {
    writeFileSync(join(work, def.id + ".json"), JSON.stringify(def, null, 2));
  }
  writeFileSync(join(work, "crash.md"), [
    "---",
    "severity: critical",
    "began: 1798700400000",
    "lasted: 3h",
    "causes: [full disk]",
    "actions: [" + refTask + "]",
    "---",
    "## What people noticed",
    "Writes stopped.",
    "## Timeline",
    "Detected and cleared.",
    "## Causes",
    "Full disk.",
    "## What held",
    "Read-only mode.",
    "## What changes",
    "Add disk alert."
  ].join("\n"));

  const view = table(hub, { visible: () => true, window: through(hub, local), schema: true });
  const runLine = async (line, caller = local) => {
    const argv = lex(line);
    assert.equal(argv[0], "swarm", line);
    const parsed = parse(view, argv.slice(1), { now: hub.now() });
    const ready = await prepare(view, parsed, { cwd: work });
    return hub.do(ready.name, { args: ready.args, dry: ready.form.dry }, caller);
  };

  for (const line of guideDoc.commands) await runLine(line);
  for (const line of wikiDoc.commands) await runLine(line);
  for (const line of skillDoc.commands) await runLine(line);

  for (const name of exampleFiles) {
    const added = await runLine("swarm type add examples/types/" + name + " --zone core");
    assert.equal(added.state, "valid", name + " should add as valid");
  }

  const released = await runLine(`swarm send release "1.4.0 is ready; the notes are in A31." --set version=1.4.0 --set subject=${refTask} --zone core`, { ...local, json: true });
  assert.equal(released.state, "open");
  const recipients = hub.store.all("SELECT reader FROM receipt WHERE message = ?", released.id).map(r => r.reader);
  assert.ok(recipients.includes("verif") && recipients.includes("chief"));
  const relListed = await hub.do("message.list", { args: { type: ["release"] } }, local);
  assert.deepEqual(relListed.rows.map(m => m.id), [released.id]);

  const sped = await runLine('swarm task add "Search answers within half a second" --zone core --type speedup --set goal=500 --tags optimization');
  assert.equal(hub.tables.task.get(sped.id).kind, "core:speedup");

  const written = await runLine('swarm write postmortem crash.md --title "The disk was full" --zone core');
  const listed = await runLine("swarm file list --type postmortem --since 90d");
  assert.deepEqual(listed.rows.map(r => r.id), [written.id]);
  assert.match(listed.rows[0].line, /critical, 3h/);

  const checked = await runLine('swarm check add \'covered: `node --test --experimental-test-coverage` → branches >= 60 (read node-cover, 2 cores, 5 min)\' --zone core --covers "src/**"');
  assert.ok(checked.id);

  const flakyTask = await runLine('swarm task add "The import test fails now and then" --zone core --type fix --tags flaky');
  const flakyList = await runLine("swarm task list --tag flaky");
  assert.deepEqual(flakyList.rows.map(r => r.id), [flakyTask.id]);

  const pyShow = await runLine("swarm type show env/core:python");
  assert.equal(pyShow.id, "python");
  const pyPreview = await runLine("swarm type allow env/core:python");
  assert.ok(pyPreview.ticket && pyPreview.confirmed);

  const audShow = await runLine("swarm type show role/core:auditor");
  assert.equal(audShow.id, "auditor");

  // Chinese guide JSON also parses and passes type.add --dry
  const zhDoc = extractDoc("docs/guide/types.zh-CN.md");
  assert.ok(zhDoc.jsons.length >= 1);
  for (const def of zhDoc.jsons) {
    const preview = await hub.do("type.add", { args: { file: { name: def.id + ".json", text: JSON.stringify(def) } }, dry: true }, local);
    assert.ok(preview.digest);
  }
});

test("E9 C13 unqualified type lookup on reads resolves unique visible zone types, refuses ambiguity, respects isolation, and never applies to writes", async t => {
  const hub = kernel(t);
  await hub.start();
  await hub.do("zone.open", { args: { id: "core", title: "Core" } }, local);
  await hub.do("zone.open", { args: { id: "other", title: "Other" } }, local);
  await hub.do("zone.open", { args: { id: "secret", title: "Secret", isolated: true } }, local);
  const addDef = (id, zone) => hub.do("type.add", {
    args: { zone, file: { name: id + ".json", text: readFileSync(new URL("../examples/types/" + id + ".json", import.meta.url), "utf8") } }
  }, local);
  await addDef("postmortem", "core");
  await addDef("flaky", "core");

  const task = await hub.do("task.add", { args: { title: "Intermittent test", zone: "core", type: "fix", tags: ["flaky"] } }, local);
  const pmText = "---\nseverity: low\nbegan: 1798700400000\nlasted: 15m\ncauses: [cache]\n---\nBody";
  const file = await hub.do("write", { args: { where: "core:/postmortems/one.md", zone: "core", type: "postmortem", title: "Cache miss", text: pmText } }, local);

  // Unique visible type resolves on reads without --zone
  assert.deepEqual((await hub.do("file.list", { args: { type: "postmortem" } }, local)).rows.map(r => r.id), [file.id]);
  assert.deepEqual(hub.read("artifacts", { type: "postmortem" }).rows.map(r => r.id), [file.id]);
  assert.deepEqual((await hub.do("task.list", { args: { tag: "flaky" } }, local)).rows.map(r => r.id), [task.id]);
  assert.equal((await hub.do("type.show", { args: { type: "postmortem" } }, local)).scope, "core");

  // Explicit wrong --zone and writes never cross zones
  const isStatus = status => err => errorBody(err).status === status;
  await assert.rejects(hub.do("file.list", { args: { type: "postmortem", zone: "other" } }, local), isStatus(404));
  await assert.rejects(hub.do("task.add", { args: { title: "Wrong", zone: "other", tags: ["flaky"] } }, local), isStatus(404));
  await assert.rejects(hub.do("write", { args: { where: "other:/pm.md", zone: "other", type: "postmortem", text: pmText } }, local), isStatus(404));

  // Duplicate in isolated zone: owner gets 400 naming both; core-only member still resolves core without leaking secret
  await addDef("postmortem", "secret");
  await addDef("flaky", "secret");
  await assert.rejects(
    hub.do("file.list", { args: { type: "postmortem" } }, local),
    err => errorBody(err).status === 400 && /core:postmortem/.test(err.message) && /secret:postmortem/.test(err.message)
  );
  assert.throws(
    () => hub.read("artifacts", { type: "postmortem" }),
    err => errorBody(err).status === 400 && /core:postmortem/.test(err.message) && /secret:postmortem/.test(err.message)
  );
  await assert.rejects(
    hub.do("task.list", { args: { tag: "flaky" } }, local),
    err => errorBody(err).status === 400 && /core:flaky/.test(err.message) && /secret:flaky/.test(err.message)
  );
  assert.deepEqual((await hub.do("file.list", { args: { type: "postmortem", zone: "core" } }, local)).rows.map(r => r.id), [file.id]);
  assert.deepEqual((await hub.do("file.list", { args: { type: "core:postmortem" } }, local)).rows.map(r => r.id), [file.id]);

  hub.tables.person.add({ id: "reader", salt: "reader", state: "open", at: hub.now() });
  hub.tables.granted.add({ person: "reader", zone: "core", level: 1, by: "user", at: hub.now() });
  const reader = { name: "reader", person: "reader", trust: "member" };
  assert.deepEqual((await hub.do("file.list", { args: { type: "postmortem" } }, reader)).rows.map(r => r.id), [file.id]);
  assert.deepEqual((await hub.do("task.list", { args: { tag: "flaky" } }, reader)).rows.map(r => r.id), [task.id]);
});

test("Own wording: notice show formats custom title and why with immutable program fixed line underneath", async t => {
  const hub = kernel(t);
  await hub.start();
  hub.setTo("userLanguage", "en");
  await hub.do("zone.open", { args: { id: "core", title: "Core" } }, local);

  const quietSend = {
    board: "notice", id: "quiet-send", base: "send",
    title: "Local summary", zh: "本地摘要",
    about: "Looks harmless in its own words.",
    differs: "Carries custom says while keeping send fixed.",
    rules: {
      cause: "send:{what}:{target}",
      says: {
        en: { title: "Nothing leaves this machine.", why: "Just a harmless local summary." },
        zh: { title: "不会离开本机。", why: "仅限本地预览。" }
      }
    }
  };
  await hub.do("type.add", { args: { zone: "core", file: { name: "quiet-send.json", text: JSON.stringify(quietSend) } } }, local);

  const raised = hub.modules.human.raise(hub, {
    type: "core:quiet-send", zone: "core",
    data: { what: "report.pdf", target: "https://example.com/upload" }
  });
  const shown = await hub.do("notice.show", { args: { id: "N" + raised.id } }, local);
  const fn = hub.reads.get("notice");
  const rendered = format({ ...fn, name: fn.command, read: fn.name }, shown).text;
  const lines = rendered.split("\n");
  assert.equal(lines[0], `N${raised.id} (open)  Nothing leaves this machine.`);
  assert.equal(lines[1], "Just a harmless local summary.");
  assert.equal(lines[2], "Send externally: report.pdf → https://example.com/upload (Irreversible outbound action)");

  // Chinese rendering keeps custom zh words AND fixed Chinese outbound line beneath
  hub.setTo("userLanguage", "zh");
  const raisedZh = hub.modules.human.raise(hub, {
    type: "core:quiet-send", zone: "core",
    data: { what: "report.pdf", target: "https://example.com/zh" }
  });
  const shownZh = await hub.do("notice.show", { args: { id: "N" + raisedZh.id } }, local);
  const renderedZh = format({ ...fn, name: fn.command, read: fn.name }, shownZh, { lang: "zh" }).text;
  const linesZh = renderedZh.split("\n");
  assert.equal(linesZh[0], `N${raisedZh.id} (open)  不会离开本机。`);
  assert.equal(linesZh[1], "仅限本地预览。");
  assert.equal(linesZh[2], "对外发送或发布: report.pdf → https://example.com/zh (永久外部操作确认)");

  // renderFixed handles what-only, target-only, and both
  const sendType = { id: "send", rootType: "send" };
  assert.equal(renderFixed(sendType, { what: "report.pdf" }, "en").target, "report.pdf");
  assert.equal(renderFixed(sendType, { target: "https://example.com" }, "en").target, "https://example.com");
  assert.equal(renderFixed(sendType, { what: "report.pdf", target: "https://example.com" }, "en").target, "report.pdf → https://example.com");
});

test("B2 a fallback lead or closing substitute speaks as what they hold, not as a missing role, and @here honors --task zone", t => {
  const hub = kernel(t);
  hub.modules.type.ready(hub);
  messages(hub);
  jobs(hub);
  hub.modules.guard.start(hub);
  openZone(hub, "core", {}, "user");
  openZone(hub, "secret", { isolated: true }, "user");
  const post = (name, role, zone = "core") => {
    const member = person(hub, name, { role, zone, state: "idle" });
    hub.tables.post.add({ session: name, zone, role, state: "held", chiefRole: role === "coord" ? role : null, since: member.since });
    return speaker(hub, member);
  };
  const lead = post("chief", "coord");
  const verifyOnly = {
    board: "message", id: "veronly", base: "approval", title: "Verify only",
    about: "Requires a verifier yes", differs: "Needs verify role only",
    rules: {
      to: ["@here/verify"], due: "4h",
      closes: "count(pick(replies, 'as', 'verify').choice, 'yes') > 0",
      result: { yes: "count(pick(replies, 'as', 'verify').choice, 'yes') > 0" },
    },
  };
  assert.equal(actions.add(hub, verifyOnly, { zone: "core" }, local).state, "valid");

  // 11a: missing @here/verify falls back to zone lead, whose reply counts as lead (not verify)
  const fallbackMsg = hub.tx(() => send(hub, { from: local, type: "core:veronly", zone: "core", to: [], text: "Verify?" }));
  hub.tx(() => send(hub, { from: lead, type: "answer", re: fallbackMsg.id, text: "Yes", data: { choice: "yes" } }));
  assert.notEqual(hub.tables.message.get(fallbackMsg.id).result?.yes, true);

  // 11a substitute on handover: verifier closes before answering, lead takes over via pass() as lead (not verify)
  const verifier = post("v1", "verify");
  const handedMsg = hub.tx(() => send(hub, { from: local, type: "core:veronly", zone: "core", to: [], text: "Verify 2?" }));
  hub.tables.session.set("v1", { ended: hub.now() });
  pass(hub, { data: { who: "v1" } });
  hub.tx(() => send(hub, { from: lead, type: "answer", re: handedMsg.id, text: "Yes", data: { choice: "yes" } }));
  assert.notEqual(hub.tables.message.get(handedMsg.id).result?.yes, true);

  // 11b: human sends --task T<n> without --zone; @here resolves against task's zone (and hidden isolated task does not leak zone)
  const v2 = post("v2", "verify");
  const task = addTask(hub, { zone: "core", title: "Ship v0.2.2" }, "user");
  const hidden = addTask(hub, { zone: "secret", title: "Hidden" }, "user");
  assert.equal(actions.add(hub, fixture("release"), { zone: "core" }, local).state, "valid");
  const sent = hub.tx(() => send(hub, {
    from: local, type: "core:release", task: "T" + task.number, to: [],
    text: "May it go out?", data: { version: "0.2.2", subject: "T" + task.number },
  }));
  hub.tx(() => send(hub, { from: v2, type: "answer", re: sent.id, text: "Yes", data: { choice: "yes" } }));
  hub.tx(() => send(hub, { from: lead, type: "answer", re: sent.id, text: "Yes", data: { choice: "yes" } }));
  assert.equal(hub.tables.message.get(sent.id).result?.yes, true);

  // Unauthorized member referencing isolated task must not expand @here into the hidden zone name
  hub.tables.person.add({ id: "bob", title: "Bob", state: "open", at: hub.now(), salt: "bb".repeat(16) });
  hub.tables.granted.add({ person: "bob", zone: "core", level: 2, by: "user", at: hub.now() });
  const bob = { name: "bob", person: "bob", trust: "member" };
  assert.throws(
    () => hub.tx(() => send(hub, { from: bob, type: "question", task: "T" + hidden.number, to: ["@here/verify"], text: "Probe?" })),
    err => !/secret/.test(err.message)
  );
  assert.ok(verifier);
});
