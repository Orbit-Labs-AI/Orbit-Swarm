import { test } from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { ask, answer, expire, pending, permitted, drop, raisePermission } from "../modules/session/ask.mjs";
import { fact } from "../harness/shape.mjs";
import { listNotices, showNotice } from "../modules/human/notice.mjs";

const owner = { name: "user", person: "user", role: "user", proof: "terminal" };
const op = { executable: "/usr/bin/printf", argv: ["ok"], workspace: "/work", options: {}, shell: false };
const request = (id, operation = op) => ({ id, tool: "exec", what: "run private argument", detail: JSON.stringify(operation),
  choices: ["once", "no"] });
function holder(t) {
  const hub = kernel(t);
  const row = { name: "worker", shift: 7, since: 1, state: "blocked", role: "build", zone: "z", boundary: "z" };
  hub.tables.session.put(row);
  hub.store.run("INSERT INTO shift(session,n,kind,state,harness,writer,began) VALUES(?,7,'program','running','play','w',1)", row.name);
  return { hub, row };
}

test("J5 the notice never offers a standing grant outside a zone", t => {
  const { hub, row } = holder(t);
  const global = { ...row, zone: null };
  hub.tables.session.set(row.name, { zone: null });
  const prompt = ask(hub, global, request(0));
  let exact;
  t.mock.method(hub.modules.human, "raise", (_, { data }) => { exact = !!data.exact; });
  raisePermission(hub, global, prompt.id);
  assert.equal(exact, false);
});

test("J5 permission replies keep native ID types, reject stale answers and commit one control frame", t => {
  const { hub, row } = holder(t);
  const initial = ask(hub, row, request(0));
  assert.equal(initial.id, "7:1");
  assert.ok(!JSON.stringify(initial).includes("private argument"));
  const other = ask(hub, row, request("0"));
  const replacement = ask(hub, row, request(0, { ...op, argv: ["changed"] }));
  const replies = [];
  const reply = (id, choice = "once", who = owner) => answer(hub, row.name, id, choice, who, act => replies.push(act));
  assert.throws(() => reply(initial.id), /current/);
  assert.throws(() => reply(other.id, "no", { ...owner, role: "build" }), /owner/);
  assert.throws(() => reply(other.id, "no", { ...owner, outside: true }), /owner/);
  assert.throws(() => answer(hub, row.name, other.id, "no", owner, () => { throw Error("full disk"); }), /full disk/);
  assert.equal(pending(hub, row.name, 7).length, 2);
  reply(other.id, "no");
  assert.throws(() => reply(other.id), /current/);
  assert.equal(pending(hub, row.name, 7).length, 1);
  reply(replacement.id, "session");
  assert.deepEqual(replies.map(a => [a.id, a.choice]), [["0", "no"], [0, "once"]]);
  assert.equal(pending(hub, row.name, 7).length, 0);
  assert.equal(hub.store.value("SELECT count(*) FROM ask WHERE by='user'"), 2);
  const stale = ask(hub, row, request(42));
  expire(hub, row.name, 7);
  assert.throws(() => reply(stale.id), /current/);
});

test("J5 a request reaches the hub whether its program tells a line, the fields of a tool or nothing", t => {
  const { hub, row } = holder(t);
  for (const [i, [detail, kept]] of [["pwd", "pwd"], [{ file_path: "/work/a.md" }, '{"file_path":"/work/a.md"}'], [undefined, null]].entries()) {
    const { id, choices } = ask(hub, row, fact("asks", { id: i, what: "Write", tool: "Write", detail, choices: ["once", "session", "no"] }));
    assert.equal(hub.store.value("SELECT detail FROM ask WHERE id=?", id), kept);
    assert.deepEqual(choices, ["once", "no"]);
  }
});

test("S34 shell text never gets a standing grant; changed command, workspace, zone, expired or dropped permits never match", t => {
  const { hub, row } = holder(t);
  for (const detail of [{ command: "echo words" }, { ...op, shell: true }, { ...op, executable: "/bin/sh" }]) {
    const incomplete = ask(hub, row, request(2, detail));
    assert.deepEqual(incomplete.choices, ["once", "no"]);
    assert.throws(() => answer(hub, row.name, incomplete.id, "zone", owner, () => {}), /offered/);
  }
  const full = ask(hub, row, request(2));
  const result = answer(hub, row.name, full.id, "zone", owner, () => {});
  assert.equal(permitted(hub, row, request(11)), result.permit);
  for (const diff of [{ argv: ["changed"] }, { workspace: "/other" }, { options: { env: { F: "1" } } }, { shell: true }]) {
    assert.equal(permitted(hub, row, request(11, { ...op, ...diff })), null);
  }
  assert.equal(permitted(hub, { ...row, zone: "other" }, request(11)), null);
  assert.equal(permitted(hub, { ...row, boundary: "elsewhere" }, request(11)), null);
  hub.store.run("UPDATE permit SET until=1");
  assert.equal(permitted(hub, row, request(11)), null);
  hub.store.run("UPDATE permit SET until=NULL");
  drop(hub, result.permit, owner);
  assert.equal(permitted(hub, row, request(11)), null);
});

test("J6.2 key commands take the secret only from the authenticated local entrance", async t => {
  const hub = kernel(t), local = { ...owner, trust: "own", secret: "synthetic-trial-secret" };
  const args = { name: "check-only", provider: "custom", url: "https://service.invalid", unchecked: true, store: "file" };
  const add = hub.verbs.get("key.add");
  assert.equal(add.secret, true);
  await assert.rejects(add.run(hub, { ...args, secret: local.secret }, { ...owner, trust: "own" }), /secret/);
  await assert.rejects(add.run(hub, args, { ...local, proof: "device" }), /terminal/);
  const result = await add.run(hub, args, local);
  assert.equal(result.verified, false);
  const rows = hub.read("keys", {}, { owner: true });
  assert.equal(rows[0].name, args.name);
  assert.ok(!JSON.stringify([rows, result]).includes(local.secret));
  assert.throws(() => hub.read("keys", {}, { owner: false }), /owner/);
  assert.equal((await hub.verbs.get("key.drop").run(hub, { name: args.name }, local)).removed, true);
  assert.deepEqual(hub.read("keys", {}, { owner: true }), []);
});

test("expire() settles pending permission notices as cancelled rather than settled itself", t => {
  const { hub, row } = holder(t);
  const prompt = ask(hub, row, request(9));
  raisePermission(hub, row, prompt.id, () => {});
  const notice = hub.tables.notice.first("WHERE type='permission'");
  assert.ok(notice);
  expire(hub, row.name, row.shift);
  const after = hub.tables.notice.get(notice.id);
  assert.equal(after.state, "gone");
  assert.equal(after.did?.gone, "permission timed out; command did not run");
});
test("S2-08 agent asks shows agent, exact command, folder and actions; permission notice enriches only for local owner", t => {
  const { hub, row } = holder(t);
  hub.tables.session.set(row.name, { cwd: "/work/units" });
  const asksRead = hub.reads.get("asks");
  assert.match(asksRead.words([], "en"), /No permission requests/);
  assert.match(asksRead.words([], "zh"), /没有等待处理的权限请求/);

  hub.setTo("userLanguage", "en");
  const acpAsk = ask(hub, row, { id: "perm-1", tool: "exec", what: "Run npm audit", detail: JSON.stringify("npm audit"), choices: ["once", "no"] });
  raisePermission(hub, row, acpAsk.id);

  // Raw notice row in DB must never store private ask command or action
  const rawNotice = hub.tables.notice.first("WHERE type='permission'");
  assert.ok(rawNotice);
  assert.ok(!JSON.stringify(rawNotice).includes("npm audit"));
  assert.ok(!JSON.stringify(rawNotice).includes("/work/units"));

  // agent asks returns cwd and renders agent name, id, command, folder and allow/refuse commands
  const rows = hub.read("asks", {}, { owner: true });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cwd, "/work/units");
  const en = asksRead.words(rows, "en");
  assert.ok(en.includes("worker  7:1"));
  assert.match(en, /Run npm audit/);
  assert.match(en, /command: npm audit/);
  assert.ok(en.includes("folder: /work/units"));
  assert.ok(en.includes("swarm agent allow worker --ask 7:1"));
  assert.ok(en.includes("swarm agent refuse worker --ask 7:1"));
  const zh = asksRead.words(rows, "zh");
  assert.ok(zh.includes("命令: npm audit"));
  assert.ok(zh.includes("目录: /work/units"));

  // Local owner sees action title in notice list and command+folder in notice show (both languages)
  hub.setTo("userLanguage", "en");
  const ownerList = listNotices(hub, {}, { owner: true });
  const permItem = ownerList.rows.find(n => n.id === rawNotice.id);
  assert.equal(permItem.title, "worker requests permission: Run npm audit");
  const ownerFull = showNotice(hub, rawNotice.id, { owner: true });
  assert.ok(ownerFull.detail.includes("command: npm audit"));
  assert.ok(ownerFull.detail.includes("folder: /work/units"));

  hub.setTo("userLanguage", "zh");
  const ownerZh = showNotice(hub, rawNotice.id, { owner: true });
  assert.equal(ownerZh.title, "worker 请求许可：Run npm audit");
  assert.ok(ownerZh.detail.includes("命令: npm audit"));
  assert.ok(ownerZh.detail.includes("目录: /work/units"));

  // Non-owner / outside caller must never see local ask action or command
  hub.setTo("userLanguage", "en");
  const remoteView = { owner: false, person: "alice", name: "alice" };
  const outsideView = { owner: true, caller: { outside: true } };
  const nonOwner = showNotice(hub, rawNotice.id, outsideView);
  assert.equal(nonOwner.title, "worker requests permission");
  assert.ok(!String(nonOwner.detail ?? "").includes("npm audit"));
  assert.equal(showNotice(hub, rawNotice.id, remoteView), null);

  // Answering and listing with --all renders answered result without allow/refuse prompt
  answer(hub, row.name, acpAsk.id, "once", owner, () => {});
  const history = hub.read("asks", { all: true }, { owner: true });
  const histText = asksRead.words(history, "en");
  assert.ok(histText.includes("answer: once (user)"));
  assert.doesNotMatch(histText, /swarm agent allow/);

});
