import test from "node:test";
import assert from "node:assert/strict";
import { durable, step } from "../core/helm.mjs";
import { Hub } from "../core/hub.mjs";
import { Store } from "../core/store.mjs";
import { assign, finishMove, moveHome } from "../core/home.mjs";
import { changeVote } from "../core/group.mjs";
import { lead } from "../modules/lead.mjs";
import { peer } from "../modules/peer.mjs";
import { order, reviewEdges } from "../modules/task/graph.mjs";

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

/**
 * Cross-machine dependency simulation across 3 hubs, 6 zones and 12 tasks with leader changes,
 * zone moves, partitions and delayed replication, driven by real reviewEdges() and order().
 * Modes:
 * - "group": full design (group-ledger edge_ok, both sides mark before asking, zone move rescans/refreshes marks)
 * - "no-group-lead": negative control omitting group-ledger approval across leader changes
 * - "one-mark": negative control marking only the prerequisite side (omitting waiting home's asked mark)
 * - "move-no-rescan": negative control skipping mark refresh and cross-home rescan when a zone moves
 */
function crossMachineEdges(seed, mode = "group", steps = 260) {
  const H = 3, Z = 6, K = 4, N = H * K;
  const ids = Array.from({ length: N }, (_, i) => "t" + i);
  const zoneOf = t => Math.floor(t / 2);
  let s = seed >>> 0;
  const pick = n => ((s = Math.imul(s, 1664525) + 1013904223 >>> 0) >>> 8) % n;
  const zHome = Array.from({ length: Z }, (_, z) => Math.floor(z / 2));
  const homeOf = t => zHome[zoneOf(t)];
  const homes = Array.from({ length: H }, (_, i) => ({
    id: i, own: new Map(), asked: new Map(), marks: new Map(), log: [], up: true,
    seen: Array(H).fill(0), gSeen: 0, replicated: new Map()
  }));
  const groupLog = [];
  let lead = 0, nextId = 0;
  const wire = [], waiting = [];

  const toTasks = entries => {
    const map = new Map(ids.map((id, i) => [id, { id, home: "h" + homeOf(i), needs: [], parent: null }]));
    for (const e of entries) {
      const t = map.get(ids[e.u]);
      if (e.kind === "needs") { if (!t.needs.includes(ids[e.v])) t.needs.push(ids[e.v]); }
      else if (t.parent == null) t.parent = ids[e.v];
    }
    return [...map.values()];
  };
  const applyView = (h, [op, k, v]) => {
    if (op === "own") h.replicated.set(k, { ...v, valid: true });
    else if (op === "asked") { if (!h.replicated.get(k)?.valid) h.replicated.set(k, { ...v, valid: false }); }
    else if (op === "drop") h.replicated.delete(k);
  };
  const write = (hIdx, op, k, v) => {
    const x = homes[hIdx];
    if (op === "own") { x.asked.delete(k); x.own.set(k, v); x.replicated.set(k, { ...v, valid: true }); }
    else if (op === "asked") { x.asked.set(k, v); if (!x.replicated.get(k)?.valid) x.replicated.set(k, { ...v, valid: false }); }
    else if (op === "drop") { x.own.delete(k); x.asked.delete(k); x.replicated.delete(k); }
    else if (op === "mark") x.marks.set(k, v);
    else if (op === "unmark") x.marks.delete(k);
    x.log.push([op, k, v]);
    x.seen[hIdx] = x.log.length;
    return x.log.length;
  };
  const syncOne = (dstIdx, srcIdx) => {
    const dst = homes[dstIdx], src = homes[srcIdx];
    if (!dst.up || !src.up || dst.seen[srcIdx] >= src.log.length) return false;
    applyView(dst, src.log[dst.seen[srcIdx]++]);
    return true;
  };
  const syncGroup = hIdx => {
    const h = homes[hIdx];
    if (!h.up) return;
    while (h.gSeen < groupLog.length) {
      const g = groupLog[h.gSeen];
      for (let i = 0; i < H; i++) while (h.seen[i] < g.need[i] && h.seen[i] < homes[i].log.length) applyView(h, homes[i].log[h.seen[i]++]);
      h.gSeen++;
      if (g.kind === "edge_ok") h.replicated.set(g.k, { ...g.edge, valid: true });
    }
  };
  const markEnds = (edge, targetH) => {
    if (homeOf(edge.u) === homeOf(edge.v)) return { in: [], out: [] };
    if (edge.kind === "needs") return { in: homeOf(edge.v) === targetH ? [ids[edge.v]] : [], out: homeOf(edge.u) === targetH ? [ids[edge.u]] : [] };
    return { in: homeOf(edge.u) === targetH ? [ids[edge.u]] : [ids[edge.v]], out: homeOf(edge.u) === targetH ? [ids[edge.u]] : [ids[edge.v]] };
  };
  const checkLocal = (hIdx, edge) => {
    const x = homes[hIdx];
    const baseEntries = [...x.own.values(), ...(mode !== "one-mark" ? x.asked.values() : [])];
    for (const v of x.replicated.values()) {
      const localEnd = homeOf(v.u) === hIdx && homeOf(v.v) === hIdx;
      if (localEnd || mode !== "move-no-rescan") baseEntries.push(v);
    }
    const before = toTasks(baseEntries), after = toTasks([...baseEntries, edge]);
    const incoming = [...x.marks.values()].flatMap(m => m.in);
    if (mode !== "one-mark") {
      for (const m of x.marks.values()) for (const outId of m.out) {
        const t = before.find(r => r.id === outId), ta = after.find(r => r.id === outId);
        if (t && !t.needs.includes("ext")) t.needs.push("ext");
        if (ta && !ta.needs.includes("ext")) ta.needs.push("ext");
      }
    }
    return reviewEdges(before, after, incoming);
  };
  const ask = (hIdx, edge) => {
    const k = "e" + ++nextId, need = new Map();
    if (mode !== "one-mark") need.set(hIdx, write(hIdx, "asked", k, edge));
    const others = [...new Set([homeOf(edge.u), homeOf(edge.v)])];
    waiting.push({ k, edge, need, others, done: false });
    for (const o of others) wire.push([o, { do: "mark", k, edge }]);
  };
  const edit = edge => {
    if (edge.u === edge.v) return;
    const hIdx = homeOf(edge.u);
    if (edge.kind === "part" && [...homes[hIdx].own.values(), ...homes[hIdx].asked.values()].some(e => e.kind === "part" && e.u === edge.u)) return;
    if (!homes[hIdx].up && homeOf(edge.v) !== hIdx) return;
    const verdict = checkLocal(hIdx, edge);
    if (verdict.circle) return;
    if (homeOf(edge.v) !== hIdx || verdict.lead) {
      if (homes[hIdx].up && homes[lead].up) ask(hIdx, edge);
      return;
    }
    write(hIdx, "own", "e" + ++nextId, edge);
  };
  const moveZone = (z, newH) => {
    const oldH = zHome[z];
    if (oldH === newH || !homes[oldH].up || !homes[newH].up || !homes[lead].up) return;
    if (mode !== "no-group-lead") { syncGroup(oldH); syncGroup(newH); syncGroup(lead); }
    while (homes[newH].seen[oldH] < homes[oldH].log.length) syncOne(newH, oldH);
    while (homes[oldH].seen[newH] < homes[newH].log.length) syncOne(oldH, newH);
    for (const [k, v] of [...homes[oldH].own.entries()]) if (zoneOf(v.u) === z) { homes[oldH].own.delete(k); homes[newH].own.set(k, v); }
    for (const [k, v] of [...homes[oldH].asked.entries()]) if (zoneOf(v.u) === z) { homes[oldH].asked.delete(k); homes[newH].asked.set(k, v); }
    zHome[z] = newH;
    if (mode !== "move-no-rescan") {
      for (const h of homes) for (const [k, v] of [...h.own.entries(), ...h.asked.entries()]) {
        if (homeOf(v.u) === homeOf(v.v)) continue;
        for (const targetH of [oldH, newH]) {
          const ends = markEnds(v, targetH);
          if (ends.in.length + ends.out.length) write(targetH, "mark", k, ends);
        }
      }
      for (const w of waiting) {
        if (!w.done && (zoneOf(w.edge.u) === z || zoneOf(w.edge.v) === z)) {
          w.others = [...new Set([homeOf(w.edge.u), homeOf(w.edge.v)])];
          for (const o of w.others) if (!w.need.has(o)) wire.push([o, { do: "mark", k: w.k, edge: w.edge }]);
        }
      }
    }
    groupLog.push({ kind: "move", z, from: oldH, to: newH, need: homes.map(h => h.log.length) });
    if (mode !== "no-group-lead") { syncGroup(oldH); syncGroup(newH); syncGroup(lead); }
  };
  const decide = () => {
    const L = homes[lead];
    if (!L.up) return;
    if (mode !== "no-group-lead") syncGroup(lead);
    for (const w of waiting) {
      if (w.done) continue;
      const curOthers = [...new Set([homeOf(w.edge.u), homeOf(w.edge.v)])];
      if (mode !== "move-no-rescan" && curOthers.some(o => !w.need.has(o))) continue;
      if (!curOthers.every(o => w.need.has(o) && L.seen[o] >= w.need.get(o))) continue;
      w.done = true;
      const known = [...L.replicated.values()];
      const pending = mode === "no-group-lead"
        ? waiting.filter(z => z.yes && z.decidedBy === lead && !L.replicated.has(z.k)).map(z => z.edge)
        : waiting.filter(z => z.yes && !L.replicated.has(z.k)).map(z => z.edge);
      const ok = !order(toTasks([...known, ...pending, w.edge])).circle;
      w.yes = ok; w.decidedBy = lead;
      if (mode !== "no-group-lead") {
        const needVec = Array.from({ length: H }, (_, i) => Math.max(L.seen[i], w.need.get(i) ?? 0));
        groupLog.push({ kind: ok ? "edge_ok" : "edge_no", k: w.k, edge: w.edge, need: needVec });
        syncGroup(lead);
      }
      wire.push([homeOf(w.edge.u), { do: ok ? "yes" : "no", k: w.k, edge: w.edge }]);
    }
  };
  const truthCircle = () => order(toTasks(homes.flatMap(h => [...h.own.values()]))).circle;

  if (seed === 0) {
    const deliverKind = kind => {
      for (let i = 0; i < wire.length; ) {
        const [to, y] = wire[i];
        if (y.do !== kind) { i++; continue; }
        wire.splice(i, 1);
        const dstIdx = (y.do === "yes" || y.do === "no") ? homeOf(y.edge.u) : to;
        if (y.do === "mark") {
          const ends = markEnds(y.edge, dstIdx);
          const seq = ends.in.length + ends.out.length ? write(dstIdx, "mark", y.k, ends) : homes[dstIdx].log.length;
          wire.push([lead, { do: "marked", k: y.k, from: dstIdx, n: seq }]);
        } else if (y.do === "marked") {
          const w = waiting.find(w => w.k === y.k);
          if (w) w.need.set(y.from, Math.max(w.need.get(y.from) ?? 0, y.n));
        } else if (y.do === "yes") write(dstIdx, "own", y.k, y.edge);
        else if (y.do === "no" && mode !== "one-mark") write(dstIdx, "drop", y.k);
      }
    };
    const proposeOn = (newLead, edge) => {
      lead = newLead;
      if (mode !== "no-group-lead") syncGroup(lead);
      edit(edge);
      deliverKind("mark");
      deliverKind("marked");
      for (const o of [homeOf(edge.u), homeOf(edge.v)]) while (syncOne(lead, o));
      decide();
    };
    proposeOn(0, { kind: "needs", u: 0, v: K });
    proposeOn(1, { kind: "needs", u: K, v: 2 * K });
    proposeOn(2, { kind: "needs", u: 2 * K, v: 0 });
    deliverKind("yes");
    deliverKind("no");
    return { circle: truthCircle() };
  }

  if (seed % 3 === 0) { edit({ kind: "needs", u: 0, v: K }); edit({ kind: "needs", u: K, v: 2 * K }); edit({ kind: "needs", u: 2 * K, v: 0 }); }
  else if (seed % 5 === 0) { edit({ kind: "needs", u: 0, v: K }); edit({ kind: "needs", u: K + 1, v: 1 }); }

  for (let i = 0; i < steps; i++) {
    const x = pick(100);
    if (x < 22) edit({ kind: pick(4) ? "needs" : "part", u: pick(N), v: pick(N) });
    else if (x < 26) {
      const h = pick(H), keys = [...homes[h].own.keys()];
      if (keys.length) { const k = keys[pick(keys.length)]; write(h, "drop", k); wire.push([h, { do: "gone", k }]); }
    } else if (x < 31) { const h = pick(H); homes[h].up = !homes[h].up; }
    else if (x < 40) { const nextLead = pick(H); if (nextLead !== lead && homes[nextLead].up) { lead = nextLead; if (mode !== "no-group-lead") syncGroup(lead); } }
    else if (x < 46) moveZone(pick(Z), pick(H));
    else if (x < 68) { const dst = pick(H), src = pick(H); if (dst !== src) syncOne(dst, src); }
    else if (wire.length) {
      const j = pick(wire.length), [to, y] = wire[j];
      const dstIdx = (y.do === "yes" || y.do === "no") ? homeOf(y.edge.u) : to;
      const h = homes[dstIdx];
      if (!h.up || !homes[lead].up) continue;
      wire.splice(j, 1);
      if (y.do === "mark") {
        const ends = markEnds(y.edge, dstIdx);
        const seq = ends.in.length + ends.out.length ? write(dstIdx, "mark", y.k, ends) : h.log.length;
        wire.push([lead, { do: "marked", k: y.k, from: dstIdx, n: seq }]);
      } else if (y.do === "marked") {
        const w = waiting.find(w => w.k === y.k);
        if (w) w.need.set(y.from, Math.max(w.need.get(y.from) ?? 0, y.n));
      } else if (y.do === "yes") write(dstIdx, "own", y.k, y.edge);
      else if (y.do === "no") {
        if (mode !== "one-mark") write(dstIdx, "drop", y.k);
        for (let o = 0; o < H; o++) if (homes[o].marks.has(y.k)) write(o, "unmark", y.k);
      } else if (y.do === "gone") {
        for (let o = 0; o < H; o++) if (homes[o].marks.has(y.k) && homes.every(x => !x.own.has(y.k))) write(o, "unmark", y.k);
      }
    }
    decide();
    const c = truthCircle();
    if (c) return { circle: c, step: i };
  }
  return {};
}

test("cross-machine dependency prevents cycles across leader changes and zone moves, and all three negative controls reproduce cycles", () => {
  for (let seed = 0; seed <= 250; seed++) {
    assert.equal(crossMachineEdges(seed, "group").circle, undefined, "group mode formed a cycle on seed " + seed);
  }
  const controls = [
    ["no-group-lead", 0, "omitting group-ledger approval"],
    ["one-mark", 22, "marking only one side"],
    ["move-no-rescan", 209, "skipping rescan on zone move"]
  ];
  for (const [mode, seed, label] of controls) {
    const failed = crossMachineEdges(seed, mode);
    assert.ok(failed.circle?.length >= 2, label + " must reproduce a cycle on seed " + seed);
    assert.equal(crossMachineEdges(seed, "group").circle, undefined, "group mode must prevent the " + label + " cycle on seed " + seed);
  }
});
