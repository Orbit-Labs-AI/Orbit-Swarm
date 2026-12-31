import "../home.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createServer } from "node:net";
import { command } from "../../surface/command.mjs";
import { pair } from "../pair.mjs";

test("P9 a maintenance pause carries the same explanation to a paired member without a line fault", async t => {
  const peers = await pair();
  t.after(peers.close);
  const { a: { client: owner }, laptop: { client: member } } = peers;
  await owner.do("extension.off", { step: "price", why: "maintenance" });
  const faults = async () => (await owner.read("troubles")).rows.filter(row => row.class === "hub").map(row => row.what);
  const before = await faults();
  for (const client of [member, owner]) {
    await assert.rejects(client.read("prices"), {
      error: "state", status: 409, message: /price rests since .*\(maintenance\): swarm extension show price/,
      next: ["swarm extension show price"]
    });
  }
  assert.deepEqual(await faults(), before);
  await owner.do("set", { name: "userLanguage", value: "zh" });
  await assert.rejects(member.read("prices"), { status: 409, message: /已暂停.*maintenance.*swarm extension show price/ });
  await owner.do("extension.on", { step: "price" });
  assert.ok(Array.isArray((await member.read("prices")).rows));
});

test("S22 only a confirmed member device may run the reviewed kit digest", { timeout: 25000 }, async () => {
  const peers = await pair();
  const { a, laptop } = peers, options = { zone: "core", role: "build" };
  const part = "server/docs";
  const write = (arg, base) => a.client.do("write", { where: "swarm:/kit/server/docs.json", base,
    text: JSON.stringify({ name: "docs", command: "echo", args: [arg] }) });
  const waiting = async machine => (await machine.client.do("kit.show", options)).waits.some(w => w.name === part);
  const approve = async no => {
    const args = { ...options, part, no };
    const { ticket, confirmed } = await laptop.client.do("kit.allow", args);
    await laptop.client.do("kit.allow", { ...args, ticket, confirmed });
    return confirmed;
  };
  try {
    await write("first");
    assert.equal(await waiting(laptop), true);
    assert.equal(await waiting(a), false);
    using db = new DatabaseSync(join(laptop.root, "state", "board.db"), { readOnly: true });
    const consent = db.prepare("SELECT secrets FROM consent WHERE person='reader' AND digest=?");
    const digest = await approve(false);
    assert.equal(consent.get(digest)?.secrets, "[]");
    assert.equal(await waiting(laptop), false);
    await approve(true);
    assert.equal(consent.get(digest), undefined);
    assert.equal(await waiting(laptop), true);
    assert.equal(await waiting(a), false);
    await approve(false);
    const stale = await laptop.client.do("kit.allow", { ...options, part });
    await write("changed", [1]);
    await assert.rejects(laptop.client.do("kit.allow", { ...options, part, ticket: stale.ticket, confirmed: stale.confirmed }), /changed/);
    assert.equal(await waiting(laptop), true);
  } finally { await peers.close(); }
});

test("E8 a member reaches both TLS peers over a rough line without seeing private work", { timeout: 30000 }, async () => {
  const peers = await pair(0, { line: "rough" });
  const { a, b, laptop } = peers;
  try {
    assert.deepEqual((await b.client.do("lead.show")).voters, ["main"]);
    await a.client.do("zone.open", { id: "private", title: "Private" });
    await b.visible("private");
    const zones = async machine => (await machine.client.do("zone.list")).map(row => row.id).sort();
    assert.deepEqual(await zones(a), ["core", "private"]);
    assert.deepEqual(await zones(b), ["core", "private"]);
    assert.deepEqual(await zones(laptop), ["core"]);
    const zoneTime = async machine => (await machine.client.read("settings", { words: "tz" })).rows.find(r => r.name === "tz").value;
    assert.equal(await zoneTime(a), await zoneTime(b));
    assert.notEqual(await zoneTime(b), "UTC");
    const since = (await laptop.client.read("boot")).seq;
    const result = await a.client.do("task.add", { title: "Fragments", zone: "core" });
    const signal = AbortSignal.timeout(8000);
    for await (const e of laptop.client.follow({ since }, { signal })) {
      if (e.kind === "task.added" && e.ref === "task/" + result.id) break;
    }
    const text = "分段。".repeat(4000);
    await a.client.do("write", { where: "core:/parts.md", text });
    const { rows: [file] } = await laptop.client.read("artifacts", { zone: "core" });
    const id = String(file.id).replace(/^A/, "");
    assert.equal((await laptop.client.file("A" + id)).equals(Buffer.from(text)), true);
    const bytes = Buffer.alloc(1300000, 0xa3);
    const digest = await laptop.client.put(bytes);
    const saved = await laptop.client.do("write", { where: "core:/data.bin", source: { digest, name: "data.bin", bytes: bytes.length } });
    assert.equal((await laptop.client.file("A" + saved.id)).equals(bytes), true);

    const until = async (check, ms = 6000) => {
      const stop = Date.now() + ms;
      while (Date.now() < stop) {
        const value = await check();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return check();
    };

    // 41a: zone.list and /api/boot report the current home after zone move on both hubs and the member laptop.
    await a.client.do("zone.move", { zone: "core", home: "spare" });
    for (const machine of [a, b, laptop]) {
      const moved = await until(async () => {
        const list = await machine.client.do("zone.list");
        const boot = await machine.client.read("boot");
        return list.find(z => z.id === "core")?.home === "spare" &&
          boot.zones.find(z => z.id === "core")?.home === "spare" ? true : null;
      }, 6000);
      assert.equal(moved, true);
    }

    // 41b: public.on uses the tls: URL port when --port is omitted.
    const probe = createServer();
    await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
    const tlsPort = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    await b.client.do("public.on", { url: "tls://127.0.0.1:" + tlsPort, bind: "127.0.0.1" });
    assert.equal((await b.client.read("public")).port, tlsPort);
    await b.client.do("public.off", {});

    // 41c: after member deny, the member CLI reports no remaining rights (exit 4) rather than unknown command.
    await a.client.do("member.deny", { person: "reader", zone: ["core"] });
    const denied = await until(async () => {
      await laptop.client.refresh();
      try { await command(laptop.client, ["zone", "list"]); return null; }
      catch (error) { return error.error === "right" ? error : null; }
    }, 6000);
    assert.equal(denied.status, 403);
    assert.match(denied.say, /You have no right on this board any more. Ask its owner./);
  } finally {
    await peers.close();
  }
  for (const machine of [a, b, laptop]) assert.equal(existsSync(machine.root), false);
});

test("E8 reverse-started peers exchange every write from both sides over a rough line including check allow and run", { timeout: 45000 }, async () => {
  const peers = await pair(0, { line: "rough", reverse: true });
  const { a, b } = peers;
  const idOf = res => res?.id ?? res?.data?.id;
  try {
    await a.client.do("zone.open", { id: "alpha", title: "Alpha" });
    await b.visible("alpha");
    await b.client.do("zone.open", { id: "beta", title: "Beta" });
    await a.visible("beta");
    await a.client.do("zone.move", { zone: "beta", home: "spare" });
    await b.client.do("zone.move", { zone: "alpha", home: "spare" });
    await b.client.do("zone.move", { zone: "alpha", home: "main" });
    await a.client.do("write", { where: "alpha:/a1.md", text: "from A to alpha" });
    await a.client.do("write", { where: "beta:/a2.md", text: "from A to beta" });
    await b.client.do("write", { where: "alpha:/b1.md", text: "from B to alpha" });
    await b.client.do("write", { where: "beta:/b2.md", text: "from B to beta" });
    await a.client.do("say", { text: "A to alpha", to: ["@alpha"], zone: "alpha" });
    await a.client.do("say", { text: "A to beta", to: ["@beta"], zone: "beta" });
    await b.client.do("say", { text: "B to alpha", to: ["@alpha"], zone: "alpha" });
    await b.client.do("say", { text: "B to beta", to: ["@beta"], zone: "beta" });
    const ta = await a.client.do("task.add", { title: "A in alpha", zone: "alpha" });
    const tb = await b.client.do("task.add", { title: "B in beta", zone: "beta" });
    await b.client.do("task.set", { id: idOf(ta), line: ["priority: 1"] });
    await a.client.do("task.set", { id: idOf(tb), line: ["priority: 1"] });
    await a.client.do("order", { text: "1. Build pier\n2. Check times", zone: "beta" });
    await b.client.do("order", { text: "1. Check alpha\n2. Finish", zone: "alpha" });
    const ca = await a.client.do("check.add", { condition: "cbeta: `echo ok` (valid 1h)", zone: "beta", every: 3600000 });
    const cb = await b.client.do("check.add", { condition: "calpha: `echo ok` (valid 1h)", zone: "alpha", every: 3600000 });
    const cidA = "C" + idOf(ca), cidB = "C" + idOf(cb);
    await a.client.do("check.allow", { id: [cidA] });
    await b.client.do("check.allow", { id: [cidB] });
    await a.client.do("check.run", { what: [cidA] });
    await b.client.do("check.run", { what: [cidB] });
    await a.client.do("check.set", { id: cidA, when: "ask" });
    await b.client.do("check.drop", { id: cidB, why: "retire after test" });
    await a.client.do("set", { name: "dispatch", value: "false" });
    await b.client.do("set", { name: "dispatch", value: "true" });
    await a.client.do("share.add", { id: "main", whom: "alpha", most: "cores=1" });
    await b.client.do("share.add", { id: "spare", whom: "beta", most: "cores=1" });
    await a.client.do("share.drop", { id: "main", whom: "alpha" });
    await b.client.do("share.drop", { id: "spare", whom: "beta" });
    await a.client.do("member.invite", { name: "alice", zone: ["alpha"], right: "work" });
    await b.client.do("member.invite", { name: "bob", zone: ["beta"], right: "work" });
    await b.client.do("member.grant", { person: "reader", right: "work", zone: ["alpha"] });
    await a.client.do("member.deny", { person: "reader", zone: ["alpha"] });
    await b.client.do("member.cut", { who: "reader" });
    const chkA = await a.client.do("link.check");
    const chkB = await b.client.do("link.check");
    assert.equal(chkA.rows.find(r => r.id === "spare").compared.equal, true);
    assert.equal(chkB.rows.find(r => r.id === "main").compared.equal, true);
    assert.equal((await a.client.read("troubles")).rows.length, 0);
    assert.equal((await b.client.read("troubles")).rows.length, 0);
  } finally {
    await peers.close();
  }
});

test("E8 member laptop runs dispatched task and agent.start on member machine over a rough line", { timeout: 60000 }, async () => {
  const peers = await pair(0, { line: "rough", demo: true });
  const { a, b, laptop } = peers;
  const wait = async (fn, label = "condition", ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const val = await fn();
      if (val) return val;
      await new Promise(r => setTimeout(r, 150));
    }
    const boot = await a.client.read("boot");
    throw Error("timed out waiting for " + label + ": " + JSON.stringify({
      tasks: boot.tasks.map(t => ({ id: t.id, state: t.state, owner: t.owner, verifier: t.verifier, waits: t.waits })),
      sessions: boot.sessions.map(s => ({ name: s.name, machine: s.machine, state: s.state, shift: s.shift, why: s.why })),
      queue: boot.queue,
      troubles: boot.troubles
    }));
  };
  try {
    const task = await laptop.client.do("task.add", { title: "Member laptop work", zone: "core" });
    const autoName = `core-t${task.n}-play`, verifyName = `core-t${task.n}-play-2`;
    mkdirSync(join(laptop.root, "agents", autoName), { recursive: true });
    writeFileSync(join(laptop.root, "agents", autoName, "story.json"), JSON.stringify([
      { say: "completed on member laptop", commands: [["task", "hand", "T" + task.n, "finished on reader laptop"]] }
    ]));
    mkdirSync(join(laptop.root, "agents", verifyName), { recursive: true });
    writeFileSync(join(laptop.root, "agents", verifyName, "story.json"), JSON.stringify([
      { say: "verified on member laptop", commands: [["task", "pass", "T" + task.n, "verified on reader laptop"]] }
    ]));
    await laptop.client.do("harness.check", { id: "play" });
    const tried = await laptop.client.do("harness.try", { id: "play", model: "play", spend: true });
    assert.equal(tried.state, "good");
    assert.equal(tried.steps.length, 7);
    assert.ok(tried.steps.every(s => s.ok));

    const finished = await wait(async () => {
      const row = await a.client.read("task", { id: task.id });
      if (row?.state !== "done") return null;
      const boot = await a.client.read("boot");
      return {
        task: row,
        author: boot.sessions.find(s => s.name === autoName),
        verifier: boot.sessions.find(s => s.name === verifyName)
      };
    }, "task done");
    assert.equal(finished.author.machine, "reader.laptop");
    assert.ok(finished.author.shift >= 1);
    assert.equal(finished.verifier.machine, "reader.laptop");
    assert.ok(finished.verifier.shift >= 1);
    assert.equal(existsSync(join(a.root, "agents", autoName)), false);
    assert.equal(existsSync(join(b.root, "agents", autoName)), false);
    assert.equal(existsSync(join(a.root, "agents", verifyName)), false);
    assert.equal(existsSync(join(b.root, "agents", verifyName)), false);

    mkdirSync(join(laptop.root, "agents", "mwork"), { recursive: true });
    writeFileSync(join(laptop.root, "agents", "mwork", "story.json"), JSON.stringify([
      { say: "reporting from laptop", commands: [["say", "hello from reader laptop", "--to", "@core", "--zone", "core"]] },
      { say: "follow-up on laptop" }
    ]));
    const started = await laptop.client.do("agent.start", {
      name: "mwork", zone: "core", harness: "play", model: "play", text: "Post a hello message from member laptop"
    });
    assert.equal(started.name, "mwork");
    const msg = await wait(async () => {
      const boot = await b.client.read("boot");
      return boot.messages.find(m => m.text === "hello from reader laptop");
    }, "mwork message");
    assert.equal(msg.from ?? msg.sender, "mwork");
    const member = () => a.client.read("session", { id: "mwork" });
    const mwork = await wait(async () => {
      const row = await member();
      return row.state === "idle" && row.input + row.output > 0 && row;
    }, "member turn and usage at home", 3000);
    assert.equal(mwork.machine, "reader.laptop");
    assert.ok(mwork.shift >= 1);
    assert.equal(existsSync(join(a.root, "agents", "mwork")), false);
    assert.equal(existsSync(join(b.root, "agents", "mwork")), false);

    const words = () => a.client.read("said", { id: "mwork" });
    const first = await words();
    assert.ok(first.facts.some(r => r.text === "reporting from laptop"));
    const onSpare = await b.client.read("said", { id: "mwork" });
    assert.ok(onSpare.facts.some(r => r.text === "reporting from laptop"));
    const note = text => a.client.do("send", { type: "note", zone: "core", text, to: ["@mwork"], urgent: true });
    const sent = await note("One more turn");
    const second = await wait(async () => {
      const row = await member();
      return row.state === "idle" && row.turns > mwork.turns && row;
    }, "member follow-up");
    const next = await a.client.read("said", { id: "mwork", page: first.next });
    assert.ok(next.facts.some(r => r.text === "follow-up on laptop"));
    assert.ok(second.input > mwork.input);
    using board = new DatabaseSync(join(a.root, "state", "board.db"), { readOnly: true });
    assert.equal(board.prepare("SELECT count(*) AS n FROM spoken WHERE session='mwork'").get().n, 0);
    const handed = id => board.prepare("SELECT handed FROM seen WHERE reader='mwork' AND message=?").get(id)?.handed;
    assert.ok(handed(sent.id));
    await a.client.do("agent.hold", { names: ["mwork"] });
    using device = new DatabaseSync(join(laptop.root, "state", "board.db"), { readOnly: true });
    const local = () => device.prepare("SELECT state,turns FROM session WHERE name='mwork'").get();
    await wait(() => local().state === "held", "hold on member laptop");
    const queued = await note("After the pause");
    assert.notEqual(queued.id, sent.id);
    assert.equal(local().turns, second.turns);
    assert.ok(!handed(queued.id));
    await a.client.do("member.grant", { person: "reader", right: "lead", zone: ["core"] });
    await laptop.client.do("agent.go", { names: ["mwork"] });
    await wait(async () => {
      const row = await member();
      return row.shift > mwork.shift && row.state === "idle" && handed(queued.id);
    }, "resumed member takes pending mail");
    await a.client.do("agent.close", { names: ["mwork"] });
    await wait(async () => (await a.client.read("session", { id: "mwork" }))?.ended != null, "mwork closed");
    assert.equal((await a.client.read("troubles")).rows.length, 0);
    assert.equal((await b.client.read("troubles")).rows.length, 0);
  } finally {
    await peers.close();
  }
});
