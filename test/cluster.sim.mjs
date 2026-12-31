import test from "node:test";
import assert from "node:assert/strict";
import { durable, step } from "../core/helm.mjs";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { assign, finishMove, moveHome } from "../core/home.mjs";
import { changeVote } from "../core/group.mjs";
import { lead } from "../modules/lead.mjs";
import { peer } from "../modules/peer.mjs";
import { reviewEdges } from "../modules/task/graph.mjs";

const nodes = ["a", "b", "c"];
const group = { life: 1, incarnation: "inc", config: 0 };
const init = id => ({ ...group, id, voters: nodes, term: 0, last: [0, ""] });
const subsets = list => list.reduce((a, x) => [...a, ...a.map(s => [...s, x])], [[]]);
const others = id => nodes.filter(n => n !== id);
const apply = (s, op, more) => step(s, { op, ...more }).state;

function elect(world, id, votes) {
  const request = (v, probe) => {
    const { state, out } = step(world[v], { op: "vote", from: id, ...group, try: probe, term: world[id].term + (probe ? 1 : 0) });
    world[v] = state;
    return out;
  };
  world[id] = apply(world[id], "stand", { reports: votes.map(v => request(v, true)) });
  world[id] = apply(world[id], "recover", { reports: votes.map(v => request(v, false)) });
  const win = world[id];
  if (win.recovery) world[id] = apply(win, "resume", { last: win.recovery.last, ready: true });
  return world[id];
}

function propose(world, id, to, publish) {
  const s = world[id], n = s.last[0] + 1, line = id + n;
  const slot = { n, line, ballot: s.term, sum: line, prev: s.last[1] };
  world[id] = apply(s, "propose", { slot, ready: true });
  const reports = to.map(v => {
    const { state, out } = step(world[v], { op: "append", ...group, term: s.term, from: id, safe: s.last, slot, ready: true });
    world[v] = state;
    assert.deepEqual(out.ok, [n, line]);
    return out;
  });
  if (publish.includes(id)) {
    world[id] = apply(world[id], "decide", { reports });
    for (const v of publish.filter(v => v !== id)) world[v] = apply(world[v], "learn", { slot });
  }
  return slot;
}

// Enumerate the crash cut at every slot: who accepted, who learned, who
// campaigns next and which voters answered. A lost ACK is not a lost vote.
export function histories() {
  let count = 0;
  for (const first of nodes) for (const quorum of subsets(others(first)).filter(q => q.length)) {
    const base = Object.fromEntries(nodes.map(id => [id, init(id)]));
    assert.ok(elect(base, first, quorum).leader);
    for (let n = 1; n <= 3; ++n) {
      for (const accepts of subsets(others(first))) {
        const cuts = accepts.length ? [[], ...subsets(others(first)).map(rest => [first, ...rest])] : [[]];
        for (const learns of cuts) {
          const world = { ...base };
          const slot = propose(world, first, accepts, learns);
          for (const second of nodes) for (const voters of subsets(others(second)).filter(q => q.length)) {
            const restarted = Object.fromEntries(nodes.map(id => [id, durable(world[id])]));
            const candidate = elect(restarted, second, voters);
            assert.equal(candidate.term, 2);
            if (accepts.length) {
              if (candidate.slot) {
                assert.equal(candidate.slot.line, slot.line);
                assert.equal(candidate.slot.ballot, 2);
                assert.ok(!candidate.leader);
              } else assert.deepEqual(candidate.last, [n, slot.sum]);
            }
            count++;
          }
        }
      }
      propose(base, first, others(first), nodes);
    }
  }
  return count;
}

test("I8 all accept, publish and election cuts of three hubs, two terms and three slots", () => {
  assert.equal(histories(), 9 * 3 * (1 + 3 * 5) * 9);
});

function graph(seed, pick) {
  let tasks = Array.from({ length: 7 }, (_, n) => ({ id: "t" + n, home: nodes[pick(3)], needs: [] }));
  let changes = 0;
  for (let i = 0; i < 80; i++) {
    const copy = structuredClone(tasks), from = copy[pick(copy.length)], to = copy[pick(copy.length)];
    if (from === to) continue;
    if (!pick(4)) from.home = nodes[pick(3)];
    else if (from.needs.includes(to.id)) from.needs = from.needs.filter(n => n !== to.id);
    else from.needs.push(to.id);
    const verdict = reviewEdges(tasks, copy);
    const cycle = (item, path) => path.includes(item.id) || item.needs.some(id => cycle(copy.find(x => x.id === id), [...path, item.id]));
    assert.equal(!!verdict.circle, copy.some(x => cycle(x, [])), "cycle seed " + seed);
    if (verdict.circle) continue;
    const old = tasks.find(t => t.id === from.id);
    if (from.home !== to.home && from.needs.includes(to.id) && !old.needs.includes(to.id)) assert.ok(verdict.lead);
    tasks = copy;
    changes++;
  }
  return changes;
}

async function world(seed) {
  let state = seed;
  const pick = n => ((state = Math.imul(state, 1664525) + 1013904223 >>> 0) >>> 8) % n;
  const hubs = new Map(), cut = new Set(), handlers = new Map();
  let time = 1000, total = 0;
  const messages = [];
  function send(h, zone) {
    h.tx(() => h.tables.issue.add({ id: "i" + total, zone, body: "value" + total }));
    total++;
    const { ledger } = h, line = ledger.follow(ledger.name, ledger.seq(ledger.name) - 1).next().value;
    for (const other of hubs.values()) if (other !== h) messages.push({ other, line });
  }
  function deliver() {
    const index = pick(messages.length), { other, line } = messages[index];
    const outcome = other.ledger.offer(line, { source: line.from });
    assert.ok(["done", "known", "wait", "gap"].includes(outcome), "seed " + seed + " " + outcome);
    if (outcome === "wait" || outcome === "gap") return;
    if (pick(2)) assert.equal(other.ledger.offer(line), "known");
    messages.splice(index, 1);
  }
  function heal() {
    for (let i = 0; messages.length && i < 2000; ++i) deliver();
    assert.equal(messages.length, 0, "never converged, seed " + seed);
    for (const h of hubs.values()) assert.equal(h.tables.issue.count(), total);
  }
  try {
    for (const id of nodes) {
      const h = new Hub(new Store(":memory:"), { now: () => time, steady: () => time }).use(peer, lead, {
        name: "issues", sql: "CREATE TABLE zone(id TEXT PRIMARY KEY); CREATE TABLE issue(id TEXT PRIMARY KEY,zone TEXT,body TEXT)",
        tables: { zone: {}, issue: { writer: "zone" } }
      });
      h.later = () => {};
      h.peer = {
        id, seed: "a", own: { generation: { board: "board", ...group } }, stop() {},
        voters: () => nodes, copies: () => nodes, ids: () => others(id).filter(x => !cut.has(x)),
        handle(op, run) { if (op === "helm") handlers.set(id, run); },
        async request(to, op, msg) {
          if (cut.has(id) || cut.has(to)) throw Error("cut");
          assert.equal(op, "helm");
          return handlers.get(to)(structuredClone(msg), id);
        }
      };
      h.join(id);
      h.store.run("INSERT INTO zone VALUES('north'),('south')");
      hubs.set(id, h);
    }
    let chief = hubs.get("a");
    for (const id of ["b", "c"]) hubs.get(id).ledger.apply(chief.ledger.snapshot());
    await chief.live.helm.tick();
    for (const [zone, owner] of [["north", "a"], ["south", "b"]])
      await chief.live.helm.propose(() => assign(chief, zone, owner));
    for (let i = 0; i < 3; ++i) {
      for (let j = 0; j < 9; ++j) {
        const zone = pick(2) ? "north" : "south";
        time++;
        send(hubs.get(chief.live.helm.writer(zone)), zone);
        if (pick(2)) deliver();
      }
      heal();
      const zone = pick(2) ? "north" : "south";
      const old = chief.live.helm.writer(zone), target = others(old)[pick(2)];
      const row = await moveHome(chief, zone, target, { lag: 0 });
      assert.throws(() => send(hubs.get(target), zone), /writer|home/);
      send(hubs.get(old), zone);
      const n = await finishMove(hubs.get(old), row);
      assert.throws(() => send(hubs.get(old), zone), /writer|home/);
      assert.throws(() => send(hubs.get(target), zone), /writer|home/);
      heal();
      const original = hubs.get(old).ledger.follow(old, n - 1).next().value;
      for (const [id, h] of hubs) if (id !== old) assert.equal(h.ledger.offer(original), "done");
      for (const h of hubs.values()) assert.equal(h.live.helm.writer(zone), target);
      const next = hubs.get(others(chief.ledger.name)[pick(2)]);
      await chief.live.helm.elect(next.ledger.name);
      chief = next;
      assert.equal(chief.live.helm.lead(), chief.ledger.name);
    }
    const out = others(chief.ledger.name)[0];
    await changeVote(chief, out, true);
    cut.add(out);
    await chief.live.helm.barrier();
    cut.clear();
    await changeVote(chief, out, false);
    const held = hubs.get(out), name = held.ledger.name;
    await chief.live.helm.propose(() => chief.store.run("INSERT INTO closing VALUES(?,?,?,?,?,?,?)",
      name, "close", "[]", JSON.stringify(others(out)), "gone", "owner", time));
    const [n, sum] = chief.ledger.last(name);
    await chief.live.helm.propose(() => {
      chief.store.run("INSERT INTO closed VALUES(?,?,?,?,?,?,?)", name, n, sum, chief.ledger.name, "gone", "owner", time);
      chief.store.run("DELETE FROM closing WHERE ledger=?", name);
    });
    for (const h of hubs.values()) {
      assert.equal(h.ledger.closedAt(name)?.last, n);
      assert.equal(h.ledger.offer({ v: 1, from: name, n: n + 1, prev: sum, at: time * 1000, seen: { [name]: n }, rows: [], events: [] }), "stray");
    }
    assert.ok(graph(seed, pick) > 5);
  } finally {
    for (const h of hubs.values()) { await h.close(); h.store.close(); }
  }
}

for (const seed of [173, 836, 854, 4000114, 21000507])
  test("I1 I3 I4 I8 I12 real offer, writer, elections, closing and dependency checks: seed " + seed, () => world(seed));
