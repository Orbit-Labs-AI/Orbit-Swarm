import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { enqueue, acknowledge, receive } from "../modules/session/report.mjs";
import { packet, advance, recover, flush } from "../modules/session/agent.mjs";
import { play } from "../harness/play.mjs";
import fs from "node:fs";
import path from "node:path";
import { root } from "./kernel.mjs";

test("J8 independent boards cannot take the same conversation, even through an alias or after a hub restart", async () => {
  const { claim, transfer, relinquish, writerKey } = await import("../host/writer.mjs");
  const home = path.join(root, "home"), alias = path.join(root, "alias");
  fs.mkdirSync(home);
  fs.symlinkSync(home, alias);
  const key = writerKey(home, "talk"), other = writerKey(alias, "talk");
  assert.equal(key, other);
  const first = { board: "one", session: "a", n: 1 }, next = { ...first, n: 2 }, rival = { ...first, board: "two" };
  assert.equal(claim(home, key, first), true);
  assert.equal(claim(home, key, rival), false);
  assert.equal(claim(home, key, first), true);
  assert.throws(() => relinquish(home, key, rival), /owner/);
  transfer(home, key, first, next);
  assert.equal(claim(home, key, rival), false);
  assert.throws(() => relinquish(home, key, first), /owner/);
  relinquish(home, key, next);
  assert.equal(claim(home, key, rival), true);
  relinquish(home, key, rival);
});

const original = () => ({ session: "test", n: 7, harness: "play", machine: "node", lease: "L",
  task: "T1", slot: "build", epoch: [1, 4], account: "a", model: "m", told: 40, read: 0 });
const sample = n => ({ at: n, states: [[n, "working"]], turns: 1, odd: 2, heard: [n],
  used: [{ id: String(n), at: n, input: n }], from: ["web:docs"], faults: [], limits: [{ window: "5h", used: n / 100 }] });
const assignment = { ...original(), shift: 7, reported: [7, 40], reportedFinal: false };

test("Survives: lost 41, combined 42 and 43, restart, gap, overlap and final before a shift change", () => {
  const shift = original();
  assert.equal(enqueue(shift, sample(41)), true);
  const first = shift.report.flight;
  const atHub = { ...assignment }, booked = [];
  const deliver = report => receive(atHub, report, "node", r => booked.push(...r.used.map(row => row.id)));
  assert.deepEqual(deliver(JSON.parse(first)), { ack: [7, 41] });
  assert.equal(enqueue(shift, { ...sample(42), ask: { what: "write" }, said: "two ", context: { used: 4 } }), true);
  assert.equal(enqueue(shift, { ...sample(43), ask: null, final: true, said: "parts", context: undefined }), true);
  const recovered = JSON.parse(JSON.stringify(shift));
  assert.equal(recovered.report.flight, first);
  const later = recovered.report.pending;
  assert.deepEqual([later.lo, later.n, later.turns, later.odd, later.ask], [42, 43, 2, 4, null]);
  assert.equal(later.said, "two parts");
  assert.deepEqual(later.context, { used: 4 });
  assert.deepEqual(later.states, [[42, "working"], [43, "working"]]);
  assert.deepEqual(later.heard, [42, 43]);
  assert.deepEqual(later.from, ["web:docs"]);
  assert.deepEqual(later.limits, sample(43).limits);
  assert.deepEqual(deliver(JSON.parse(first)), { ack: [7, 41] });
  assert.deepEqual(deliver({ ...later, lo: 41 }), { next: [7, 42] });
  assert.deepEqual(deliver({ ...later, lo: 43 }), { next: [7, 42] });
  const next = { ...later, shift: 8, lo: 1, n: 1, used: [], final: false };
  atHub.shift = 8;
  assert.deepEqual(deliver(next), { next: [7, 42] });
  assert.equal(acknowledge(recovered, [8, 41]), false);
  assert.equal(acknowledge(recovered, [7, 42]), false);
  assert.equal(acknowledge(recovered, [7, 41]), true);
  assert.deepEqual(deliver(JSON.parse(recovered.report.flight)), { ack: [7, 43] });
  assert.deepEqual(deliver(next), { ack: [8, 1] });
  assert.deepEqual(booked, ["41", "42", "43"]);
  assert.throws(() => receive(atHub, next, "other", () => {}), /machine/);
  assert.throws(() => deliver({ ...next, lease: "stale" }), /assignment/);
});

test("Survives: a full pending range stops the cursor without changing either range", () => {
  const shift = original();
  enqueue(shift, sample(41));
  enqueue(shift, { ...sample(42), states: Array(200).fill([42, "working"]) });
  const before = structuredClone(shift);
  assert.equal(enqueue(shift, sample(43)), false);
  assert.deepEqual(shift, before);
  acknowledge(shift, [7, 41]);
  assert.equal(enqueue(shift, sample(43)), true);
  assert.equal(enqueue(shift, { ...sample(44), said: "大".repeat(30000) }), false);
  assert.equal(shift.report.pending.n, 43);
});

test("Survives: pending body references never disappear behind new text, even when the acknowledgement is lost", () => {
  for (const [first, second] of [[{ ref: 7 }, "more"], ["before", { ref: 8 }], [{ ref: 9 }, { ref: 10 }]]) {
    const shift = original();
    enqueue(shift, sample(41));
    enqueue(shift, { ...sample(42), said: first });
    const before = structuredClone(shift);
    assert.equal(enqueue(shift, { ...sample(43), said: second }), false);
    assert.deepEqual(shift, before);
    assert.ok(acknowledge(shift, [7, 41]));
    assert.deepEqual(JSON.parse(shift.report.flight).said, first);
    assert.ok(enqueue(shift, { ...sample(43), said: second }));
    assert.deepEqual(shift.report.pending.said, second);
  }
});

test("Survives: no byte before the begun marker is durable; recovery keeps only numbered unheard mail", async () => {
  const shift = original(), log = [];
  shift.outbox = [packet(["first"], { do: "say", text: "[#8] [#9]", ids: [8, 9] }),
    packet(["approval"], { do: "answer", choice: "once" }), packet(["cancel"], { do: "stop" })];
  const hub = { tx: f => f(), flushed: async () => log.push("durable") };
  const commit = row => { if (row) log.push(row.outbox[0].begun); return shift; };
  await assert.rejects(flush(hub, commit, async () => { log.push("write"); throw Error("crash"); }), /crash/);
  assert.deepEqual(log, [true, "durable", "write"]);
  const again = recover(shift, [8]);
  assert.deepEqual(again, { close: true, resend: [9] });
  assert.deepEqual(recover(shift, [8, 9]), { close: false, resend: [] });
  await assert.rejects(flush(hub, commit, async () => log.push("repeated")), /unconfirmed/);
  assert.ok(!log.includes("repeated"));
});

test("B4 a completed skill read survives a split tool report, a refused or unrelated read does not", () => {
  const reader = { read: f => ({ facts: [f] }) };
  const step = (id, text) => ({ kind: "step", id, tool: "read", text });
  const a = advance({ session: "ada", n: 1 }, reader, { lines: [
    step(1, "/session/kit/skills/swarm-task/SKILL.md"), step(2, "/session/kit/skills/swarm-team/SKILL.md"),
    step(3, "/session/private/swarm-start/SKILL.md")
  ] }, 0);
  const b = advance(a, reader, { lines: [1, 2, 3].map(id => ({ kind: "stepped", id, ok: id !== 2 })) }, 1);
  assert.deepEqual(b.report.pending.openedSkills, ["swarm-task"]);
});

test("A6: preserve incomplete accounting, step sources and ordered transitions; only the host emits gone", () => {
  const shift = { ...original(), outbox: [], wire: { v: 1 } };
  const adapter = { ...play, read: line => ({ facts: JSON.parse(line) }) };
  const line = JSON.stringify([{ kind: "began" }, { kind: "heard", ids: [12] }, { kind: "step", id: "a", from: "web:docs",
    tool: "read", text: "docs" }, { kind: "used", id: "a1", model: "m", output: null, cost: null },
    { kind: "ended", how: "done" }]);
  const batch = { lines: [line], offset: Buffer.byteLength(line) + 1, bad: 1, gone: 0 };
  const next = advance(shift, adapter, batch, 70);
  const report = JSON.parse(next.report.flight);
  assert.deepEqual(report.states, [[70, "working"], [70, "idle"]]);
  assert.deepEqual([report.final, report.odd, report.turns, report.used[0].at, report.used[0].output, report.used[0].source],
    [true, 1, 1, 70, null, "none"]);
  assert.deepEqual([report.heard, report.from, report.epoch], [[12], ["web:docs"], [1, 4]]);
  assert.equal(next.read, batch.offset);
  const large = advance(shift, adapter, { ...batch, lines: [line, JSON.stringify([{ kind: "said", text: "a".repeat(70000) }])] },
    70, { reference: text => "body/" + text.length });
  const small = JSON.parse(large.report.flight);
  assert.deepEqual([small.heard, small.used, small.from, small.said], [report.heard, report.used, report.from, { ref: "body/70000" }]);
  assert.equal(shift.read, 0);
  assert.throws(() => advance(next, adapter, batch, 80), /ended/);
});
