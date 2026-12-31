import { kernel, root, stop } from "./kernel.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { join } from "node:path";
import { handler } from "../core/http.mjs";
import { local } from "../core/rights.mjs";
import { versionHeader } from "../core/wire.mjs";
import { get as typeGet } from "../modules/type.mjs";

async function pair(t, prefix) {
  const start = async id => {
    const hub = kernel(t, join(root, prefix + "-" + id + ".db"));
    await hub.start();
    return hub;
  };
  const a = await start("main"), b = await start("mini");
  const code = (await a.do("link.init", { words: ["main"], options: { port: 0 } })).split(" ")[0];
  const spare = await b.do("link.init", { words: ["mini"], options: { lead: "main" } });
  await a.do("link.add", { words: [spare] });
  const at = "127.0.0.1:" + a.peer.listener.address().port;
  await b.do("link.add", { words: [code], options: { at } });
  await b.ledger.wait("main", 1);
  await a.live.helm.tick();
  await a.ledger.numbers.refill();
  await b.ledger.numbers.refill();
  await a.do("zone.open", { words: ["core"] });
  await b.ledger.reached(a.ledger.vector());
  const separate = () => {
    a.peer.link("mini").close();
    b.peer.links.get("main")?.close();
    b.later("link:main");
  };
  return { a, b, start, at, separate };
}

async function commands(t, hub) {
  const route = handler(hub), server = http.createServer((req, res) => route(req, res, local));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return async key => {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/do/task.add", {
      method: "POST", headers: { "Content-Type": "application/json", "Swarm-Version": versionHeader() },
      body: JSON.stringify({ key, args: { title: key, zone: "core" }, form: { as: "json" } }),
      signal: AbortSignal.timeout(4000)
    });
    return { status: response.status, body: await response.json() };
  };
}

test("S47 the server move command transfers the writer and lead over the paired line", { timeout: 12000 }, async t => {
  const { a, b } = await pair(t, "server-move");
  await a.do("lead.vote", { words: ["mini"] });
  await a.do("task.add", { words: ["Before migration"], options: { zone: "core" } });
  await b.ledger.reached(a.ledger.vector());
  const result = await a.do("server.move", { args: { hub: "mini" } }, local);
  assert.equal(result.demoted, true);
  assert.equal(b.live.helm.lead(), "mini");
  assert.equal(b.live.helm.writer("core"), "mini");
  await assert.rejects(a.do("task.add", { words: ["Blocked"], options: { zone: "core" } }), { code: "clash" });
  await b.do("task.add", { words: ["After migration"], options: { zone: "core" } });
  assert.equal(b.tables.task.count("zone='core'"), 2);
});

test("S85 a task at an offline home returns an actionable 503 and writes nothing", { timeout: 10000 }, async t => {
  const { a, b, separate } = await pair(t, "away");
  const add = await commands(t, b);
  separate();
  const { status, body } = await add("unreachable");
  assert.equal(status, 503);
  assert.equal(body.error, "away");
  assert.match(body.say, /main/);
  assert.match(JSON.stringify(body), /local zone|link show|restore/i);
  for (const h of [a,b]) assert.equal(h.tables.task.count("zone='core'"), 0);
});

test("S86 a local owner sees the exact committed position and the number of durable copies", { timeout: 10000 }, async t => {
  const { a, b, separate } = await pair(t, "receipts");
  const add = await commands(t, a);
  const online = (await add("online")).body;
  assert.equal(online.kept, 2);
  assert.equal(online.at[0], "main");
  assert.equal(b.ledger.sumAt(...online.at.slice(0, 2)), online.at[2]);
  separate();
  const offline = (await add("offline")).body;
  assert.equal(offline.kept, 1);
  assert.equal(offline.at[0], "main");
  assert.ok(offline.at[1] > online.at[1]);
  assert.equal(a.ledger.sumAt("main", offline.at[1]), offline.at[2]);
  const retry = await add("offline");
  assert.equal(retry.body.error, undefined, retry.body.say);
  assert.deepEqual(retry.body.at, offline.at);
  assert.equal(retry.body.again, true);
  assert.equal(a.tables.task.count("zone='core'"), 2);
});

test("M7 S50 S87 a former sole voter learns the verified takeover and returns its suffix without executing it", { timeout: 15000 }, async t => {
  const { a, b, start, separate, at } = await pair(t, "return");
  const code = a.read("machines").code;
  await a.do("set", { args: { name: "dayBudget", value: "$4" } });
  await a.do("task.add", { words: ["shared"], options: { zone: "core" } });
  await b.ledger.reached(a.ledger.vector());
  separate();
  await a.do("task.add", { words: ["return for review"], options: { zone: "core" } });
  const oldTask = a.tables.task.first("WHERE title='return for review'");
  await stop(a);
  await b.do("lead.take", { options: { confirm: "main" } });
  await stop(b);
  const heir = await start("mini");
  assert.equal(heir.setting("dayBudget"), "$4");
  assert.equal(heir.store.value("SELECT count(*) FROM neighbor WHERE id='main'"), 1);
  await heir.do("task.add", { words: ["new branch"], options: { zone: "core" } });
  const returned = once(heir.peer, "recovered:main", { signal: AbortSignal.timeout(5500) });
  const old = await start("main");
  await returned;
  assert.equal(old.live.helm.lead(), undefined);
  await assert.rejects(old.live.helm.barrier(), /superseded|recovery|majority/);
  await assert.rejects(old.do("task.add", { words: ["must not write"], options: { zone: "core" } }), /superseded|recovery|takeover/);
  assert.equal(old.tables.task.count("title='must not write'"), 0);
  assert.equal(heir.tables.task.count("title='return for review'"), 0);
  assert.equal(heir.tables.task.count("title='new branch'"), 1);
  const list = heir.read("machines").returns;
  assert.ok(list.some(item => item.ledger === "main" && item.became === "listed" && item.ref === "task/" + oldTask.id));
  assert.equal(old.read("machines").successor, heir.peer.id);
  assert.equal(heir.peer.ids().includes("main"), false);
  assert.equal(heir.live.helm.copies().includes("main"), false);
  assert.ok(old.store.value("SELECT count(*) FROM stray WHERE name='main'") > 0);
  assert.match(heir.read("machines").rows.find(row => row.id === "main").title, /link show/);
  await heir.peer.dial(heir.store.get("SELECT * FROM neighbor WHERE id='main'"));
  assert.deepEqual(heir.read("machines").returns, list);
  // Older versions dropped the neighbour row on takeover. Explicitly
  // pairing the old pin again must restore only the return route.
  heir.store.tx(() => heir.store.run("DELETE FROM neighbor WHERE id='main'"));
  await heir.do("link.add", { words: [code], options: { at } });
  assert.deepEqual(heir.read("machines").returns, list);
  assert.ok(!heir.peer.links.has("main"));
  await stop(old);
  const again = await start("main");
  await assert.rejects(again.do("task.add", { words: ["still fenced"], options: { zone: "core" } }), /superseded|recovery|takeover/);
});

test("S50 S51 recover succeeds after heir trims old ledger lines past former heads", { timeout: 15000 }, async t => {
  const { a, b, start, separate } = await pair(t, "trim-recover");
  await b.do("say", { args: { text: "shared from mini", zone: "core", to: ["@user"] } }, local);
  await a.ledger.reached(b.ledger.vector());
  separate();
  await a.do("task.add", { words: ["partitioned work"], options: { zone: "core" } });
  await b.do("say", { args: { text: "newer on mini before takeover", zone: "core", to: ["@user"] } }, local);
  await stop(a);
  await b.do("lead.take", { options: { confirm: "main" } });
  await stop(b);
  const heir = await start("mini");
  heir.store.tx(() => {
    const row = heir.store.get("SELECT name, n, sum FROM head WHERE name='mini'");
    heir.store.run("UPDATE head SET base=?, baseSum=? WHERE name=?", row.n, row.sum, row.name);
    heir.store.run("DELETE FROM ledger WHERE name='mini' AND n<=?", row.n);
  });
  const old = await start("main");
  await heir.peer.dial(heir.store.get("SELECT * FROM neighbor WHERE id='main'"));
  assert.ok(heir.store.value("SELECT recovered FROM neighbor WHERE id='main'"));
  await stop(old);
});

test("S9 a verified takeover resumes votes, reminders and the next recurring round exactly once", { timeout: 10000 }, async t => {
  const { a, b, start, separate } = await pair(t, "mail-takeover");
  const post = (type, text, fields) => a.tx(() => a.modules.message.send(a,
    { type, from: local, to: ["@me"], zone: "core", text, ...fields }));
  const vote = post("vote", "Choose the first step", { data: { options: ["read", "write"] }, due: "5m" });
  const reminder = post("question", "What next?", { due: "2d" });
  const loop = post("question", "Check in", { at: "1m", every: "5m", most: 2 });
  await b.ledger.reached(a.ledger.vector());
  separate();
  await stop(a);
  await b.do("lead.take", { options: { confirm: "main" } });
  await stop(b);
  const heir = await start("mini");
  const mail = heir.tables.message;
  assert.equal(heir.ledger.writer("message", mail.get(vote.id)), heir.ledger.name);
  const advance = ms => { heir.clock.advance(ms); heir.reactions.settle(); };
  advance(65000);
  const first = mail.get(loop.id);
  assert.equal(first.round, 1);
  assert.equal(mail.get(first.plan.last).text, "Check in");
  assert.ok(mail.get(loop.id).at < heir.now());
  assert.ok(mail.get(first.plan.last).at <= heir.now());
  assert.equal(heir.tables.receipt.first("WHERE message=?", first.plan.last).sent, mail.get(first.plan.last).at);
  advance(5 * 60000);
  advance(6000);
  assert.equal(mail.get(vote.id).state, "done");
  assert.equal(mail.count("text='Check in' AND id<>?", loop.id), 1);
  const wake = mail.get(reminder.id).wake;
  if (wake > heir.now()) advance(wake - heir.now() + 1);
  assert.ok(mail.get(reminder.id).plan.reminded);
  heir.reactions.settle();
  assert.equal(heir.events.count("kind='advice.question' AND ref=?", "message/" + reminder.id), 1);
});

test("S51 recovery resends uncopied messages, places uncopied file versions beside head, and drops erased returns", { timeout: 15000 }, async t => {
  const { a, b, start, separate } = await pair(t, "policy-recover");
  await a.do("write", { args: { where: "core:/notes.md", text: "v1 shared", why: "init" } }, local);
  await a.do("write", { args: { where: "core:/secret.md", text: "v1 erase me", why: "init" } }, local);
  await b.ledger.reached(a.ledger.vector());
  const notes = a.tables.artifact.first("WHERE place='/notes.md'");
  const secret = a.tables.artifact.first("WHERE place='/secret.md'");
  separate();
  await a.do("say", { args: { text: "important offline note", zone: "core", to: ["@user"] } }, local);
  await a.do("write", { args: { where: "core:/notes.md", text: "v2 offline edit", base: [1], why: "offline" } }, local);
  await a.do("write", { args: { where: "core:/secret.md", text: "v2 erased edit", base: [1], why: "offline" } }, local);
  await stop(a);
  await b.do("lead.take", { options: { confirm: "main" } });
  await stop(b);
  const heir = await start("mini");
  heir.tx(() => heir.modules.context.erase(heir, secret.id));
  const done = once(heir.peer, "recovered:main", { signal: AbortSignal.timeout(5500) });
  const old = await start("main");
  await done;
  const rows = heir.read("machines").returns;
  const sent = rows.find(r => r.ledger === "main" && r.became === "sent");
  assert.ok(sent && /^message\/\d+$/.test(sent.ref));
  const resent = heir.tables.message.get(Number(sent.ref.slice(8)));
  assert.equal(resent.text, "important offline note");
  assert.equal(resent.at, resent.closed);
  assert.equal(resent.wakes, null);
  assert.equal(resent.state, "done");
  assert.equal(resent.returned.hub, "main");
  const beside = rows.find(r => r.ledger === "main" && r.became === "beside");
  assert.ok(beside && beside.ref.startsWith("artifact/" + notes.id + "@"));
  const v = heir.store.get("SELECT state, cause, digest FROM version WHERE entry=? AND state='beside'", notes.id);
  assert.equal(v.cause, "returned");
  assert.equal(heir.objects.inline(v.digest).toString(), "v2 offline edit");
  assert.equal(heir.store.value("SELECT count(*) FROM version WHERE entry=? AND state='beside'", secret.id), 0);
  await stop(old);
});

test("S85 paired non-voter copy reserves numbers automatically for its own home zone and returns 503 when exhausted offline", { timeout: 15000 }, async t => {
  const start = async id => {
    const hub = kernel(t, join(root, "nonvoter-num-" + id + ".db"));
    await hub.start();
    return hub;
  };
  const alpha = await start("alpha"), beta = await start("beta");
  const code = (await alpha.do("link.init", { words: ["alpha"], options: { port: 0 } })).split(" ")[0];
  const spare = await beta.do("link.init", { words: ["beta"], options: { lead: "alpha" } });
  await alpha.do("link.add", { words: [spare] });
  const at = "127.0.0.1:" + alpha.peer.listener.address().port;
  await beta.do("link.add", { words: [code], options: { at } });
  await beta.ledger.wait("alpha", 1);
  // Wait for automatic lead heartbeat to reach beta without manual refill()
  for (let i = 0; i < 40 && !beta.live.helm.lead(); i++) await new Promise(r => setTimeout(r, 50));
  assert.equal(beta.live.helm.lead(), "alpha");
  await alpha.do("zone.open", { words: ["edge"], options: { home: "beta" } });
  await beta.ledger.reached(alpha.ledger.vector());
  const reply = await beta.do("task.add", { words: ["work on edge"], options: { zone: "edge" } });
  assert.match(String(reply?.data?.say ?? reply?.say ?? reply?.data?.id ?? reply?.id ?? JSON.stringify(reply)), /edge-/);
  assert.equal(beta.tables.task.count("zone='edge'"), 1);
  // Exhausting blocks while connected recovers automatically instead of staying stuck at 503
  for (let i = 0; i < 40 && !beta.live.helm.filled; i++) await new Promise(r => setTimeout(r, 50));
  beta.ledger.numbers.burn("beta");
  await assert.rejects(
    beta.do("task.add", { words: ["triggers refill"], options: { zone: "edge" } }),
    err => err.code === "away" && err.status === 503
  );
  let recovered = false;
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 50));
    try {
      await beta.do("task.add", { words: ["after refill"], options: { zone: "edge" } });
      recovered = true;
      break;
    } catch (err) {
      if (err.code !== "away") throw err;
    }
  }
  assert.equal(recovered, true);
  // Exhausting all blocks while offline returns a 503 'away' error instead of 500
  alpha.peer.link("beta").close();
  beta.peer.links.get("alpha")?.close();
  beta.later("link:alpha");
  beta.ledger.numbers.burn("beta");
  await assert.rejects(
    beta.do("task.add", { words: ["no blocks"], options: { zone: "edge" } }),
    err => err.code === "away" && err.status === 503 && /No numbers left/.test(err.message)
  );
});

test("08 Exchange: two hubs that led apart reconcile conflicting scoped type versions and remap returning versions on recover", { timeout: 15000 }, async t => {
  const { a, b, start, separate } = await pair(t, "type-split");
  const typeDef = (about, extra) => JSON.stringify({
    board: "context", id: "brief-note", base: "doc", format: 1,
    title: "Brief Note", about, differs: "Different from doc",
    fields: { ...(extra ? { [extra]: { type: "text", about: "tag" } } : {}) }
  });
  // Shared pre-split v1 of core:brief-note and file using it, synced to both hubs.
  await a.do("type.add", { args: { file: { name: "brief-note.json", text: typeDef("Shared v1") }, zone: "core" } });
  await a.do("write", { args: { where: "core:/notes/split.md", type: "core:brief-note", title: "Split Note", text: "Base content" } });
  await b.ledger.reached(a.ledger.vector());
  const entryId = a.store.value("SELECT id FROM artifact WHERE zone='core' AND place='/notes/split.md'");
  assert.ok(entryId);

  separate();
  // Hub A (former leader) revises core:brief-note -> v2 (meaning A) and writes a version pinned to v2.
  await a.do("type.add", { args: { file: { name: "brief-note.json", text: typeDef("Definition from main", "origin_main") }, zone: "core", next: true } });
  const digestA = typeGet(a, "context", "core:brief-note", 2).digest;
  await a.do("write", { args: { where: "core:/notes/split.md", base: [1], text: "Updated on main under A@2", why: "main edit" } });
  await stop(a);

  // Hub B takes over as heir and revises core:brief-note -> v2 with DIFFERENT meaning B.
  await b.do("lead.take", { options: { confirm: "main" } });
  await stop(b);
  const heir = await start("mini");
  await heir.do("type.add", { args: { file: { name: "brief-note.json", text: typeDef("Definition from mini", "origin_mini") }, zone: "core", next: true } });
  const digestB = typeGet(heir, "context", "core:brief-note", 2).digest;
  assert.notEqual(digestA, digestB);

  // Hub A returns: heir reconciles Hub A's conflicting v2 -> fresh dropped v3 and remaps Hub A's beside version to v3.
  const returned = once(heir.peer, "recovered:main", { signal: AbortSignal.timeout(5500) });
  const old = await start("main");
  await returned;
  await stop(old);

  assert.equal(typeGet(heir, "context", "core:brief-note").v, 2);
  assert.equal(typeGet(heir, "context", "core:brief-note", 2).digest, digestB);
  assert.equal(typeGet(heir, "context", "core:brief-note", 3).digest, digestA);
  assert.equal(heir.store.value("SELECT state FROM type WHERE board='context' AND scope='core' AND id='brief-note' AND version=3"), "dropped");
  const beside = heir.store.get("SELECT kind, v, cause FROM version WHERE entry=? AND state='beside' AND cause='returned'", entryId);
  assert.deepEqual({ ...beside }, { kind: "core:brief-note", v: 3, cause: "returned" });
});
