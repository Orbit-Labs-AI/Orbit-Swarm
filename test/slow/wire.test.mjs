import "../home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { reconcile } from "../../modules/dispatch/report.mjs";

import { pair } from "../pair.mjs";

test("M4 two full copies exchange local resources on first link, then update a loan across a rough line", { timeout: 30000 }, async t => {
  const board = await pair(0, { line: "rough" });
  t.after(board.close);
  const { a, b, laptop } = board;
  const machines = async client => (await client.read("resources")).rows.filter(r => r.kind === "machine").map(r => r.id);
  assert.ok((await machines(a.client)).includes("spare"));
  assert.ok((await machines(b.client)).includes("main"));
  assert.ok(!(await machines(laptop.client)).includes("spare"));
  const { seq } = await a.client.read("boot");
  await b.client.do("share.add", { id: "spare", whom: "core", most: "cores=1" });
  for await (const e of a.client.follow({ since: seq }, { signal: AbortSignal.timeout(6000) })) {
    if (e.kind === "share.added" && (await a.client.read("shares")).rows.some(r => r.resource === "spare")) break;
  }
  assert.ok((await machines(laptop.client)).includes("spare"));
});

// Two thousand event schedules with delayed reports, drops, duplicates, boot changes and succession.
function run(seed) {
  const draw = () => ((seed = Math.imul(1664525, seed) + 1013904223 | 0) >>> 0) / 2 ** 32, q = []; let now = 0, n = 0;
  const at = (t, f) => { q.push({ t, n: n++, f }); };
  const END = 4000, calm = () => now > 2600, faults = { lost: 0, dup: 0, cut: 0, boot: 0, heir: 0 };
  const M = ["laptop", "mini"].map(id => ({ id, have: 2, leases: new Map(), top: new Map(), out: new Map(), up: true, boot: 1, seen: {} }));
  const homes = { studio: { id: "studio", seq: 0, base: 0, leases: new Map(), live: true, line: {} }, office: { id: "office", seq: 0, base: 0, leases: new Map(), live: true, line: {} } };
  const pieces = Array.from({ length: 10 }, (_, i) => ({ id: "T" + i, home: i % 2 ? "office" : "studio", given: 0, state: "ready", counted: 0, late: 0, span: 30 + draw() * 300 }));
  const errors = []; let starts = 0; const send = (from, to, f) => { if (!calm()) { if (draw() < 0.12) { faults.lost++; return; } if (draw() < 0.06) { faults.dup++; at(now + draw() * 200, f); } } at(now + 0.1 + (calm() ? 0.1 : draw() < 0.1 ? draw() * 60 : draw()), f); };
  const link = (h, m) => h.live && m.up;
  const held = m => [...m.leases.values()].filter(l => l.state === "held").length;
  function lease(m, h, r) { if (!m.up) return; m.seen[h.id] = Math.max(m.seen[h.id] ?? 0, r.num); let l = m.leases.get(r.id);
    if (!l) { if ((m.top.get(r.piece) ?? 0) > r.epoch) return send(m, h, () => answer(h, m, r, { old: m.top.get(r.piece) }));
      if (held(m) >= m.have) return send(m, h, () => answer(h, m, r, { wait: true }));
      l = { ...r, state: "held", boot: m.boot }; m.leases.set(r.id, l); m.top.set(r.piece, r.epoch); starts++; if (held(m) > m.have) errors.push("too much on " + m.id);
      const p = pieces.find(p => p.id === r.piece), left = p.span * (0.8 + draw() * 0.4); at(now + left, () => finish(m, l)); }
    const s = l.state; send(m, h, () => answer(h, m, r, s === "held" ? { held: true } : { ended: l.why })); }
  function finish(m, l) { if (l.state !== "held" || l.boot !== m.boot) return; l.state = "ended"; l.why = "done"; l.result = true; m.out.set(l.id, l); push(m, l); }
  function push(m, l) { if (!m.out.has(l.id)) return; if (m.up) { const h = homeOf(l.piece); if (h) send(m, h, () => result(h, m, l)); } at(now + 20, () => push(m, l)); }
  function release(m, id, piece) { if (!m.up) return; const l = m.leases.get(id); if (!l) { m.leases.set(id, { id, piece, state: "ended", why: "withdrawn" }); return; } if (l.state === "held") { l.state = "ended"; l.why = "withdrawn"; } }
  function report(m) { if (m.up) for (const h of Object.values(homes)) if (h.live) { const list = [...m.leases.values()].filter(l => l.state === "held" || m.out.has(l.id)).map(l => ({ id: l.id, piece: l.piece, epoch: l.epoch, state: l.state })), seen = { ...m.seen }; send(m, h, () => heard(h, m, list, seen)); } }
  const homeOf = piece => { const p = pieces.find(p => p.id === piece); const h = homes[p.home]; return h.live ? h : null; };
  function give(h, p, m) { const num = ++h.seq, r = { id: h.id + ":" + num, num, piece: p.id, epoch: Math.max(p.given + 1, h.base) }; p.given = r.epoch; p.state = "doing"; p.lease = r.id; h.leases.set(r.id, { ...r, m: m.id, state: "asked", heard: now }); ask(h, m, r, 0); }
  function ask(h, m, r, tries) { const l = h.leases.get(r.id); if (!l || l.state !== "asked" || !h.live) return; send(h, m, () => lease(m, h, r)); if (tries < 3) at(now + 5, () => ask(h, m, r, tries + 1)); }
  const current = (h, l, p) => p.lease === l.id && p.state === "doing" && p.home === h.id;
  const drop = (h, m, id, piece) => send(h, m, () => release(m, id, piece));
  function free(h, l, why) { const p = pieces.find(p => p.id === l.piece); l.state = "ended"; l.why = why; if (p.lease === l.id && p.state === "doing") { p.state = "ready"; p.lease = null; } }
  function answer(h, m, r, a) { if (!h.live) return; const l = h.leases.get(r.id), p = pieces.find(p => p.id === r.piece); if (!l) return a.held && drop(h, m, r.id, r.piece);
    if (a.held) { if (current(h, l, p)) { l.state = "held"; l.heard = now; } else drop(h, m, l.id, l.piece); } else if ((a.wait || a.old || a.ended) && l.state === "asked") free(h, l, "refused"); }
  function result(h, m, l) { if (!h.live) return; const p = pieces.find(p => p.id === l.piece); if (p.home !== h.id) return;
    if (p.state !== "done" && (l.epoch === p.given)) { p.state = "done"; p.counted++; if (l.epoch !== p.given) errors.push("an old result counted"); } else if (!p.kept?.includes(l.id)) { (p.kept ??= []).push(l.id); p.late++; }
    const mine = h.leases.get(l.id); if (mine) mine.state = "ended"; send(h, m, () => { if (m.up) m.out.delete(l.id); }); }
  function heard(h, m, list, seen) { if (!h.live) return; h.line[m.id] = now;
    for (const x of list) { const p = pieces.find(p => p.id === x.piece); if (p.home !== h.id) continue; let l = h.leases.get(x.id);
      if (!l && x.state === "held" && p.state !== "done" && x.epoch >= p.given && !(p.lease && p.state === "doing" && h.leases.get(p.lease)?.state === "held")) { l = { ...x, m: m.id, state: "held", heard: now }; h.leases.set(x.id, l); p.given = x.epoch; p.lease = x.id; p.state = "doing"; }
      if (x.state !== "held") continue; if (l && current(h, l, p)) { l.state = "held"; l.heard = now; } else drop(h, m, x.id, x.piece); }
    const open = [...h.leases.values()].filter(l => l.m === m.id && l.state !== "ended");
    const pair = l => ({ ...l, epoch: [1, l.epoch] });
    const report = { full: true, n: 1, seen, leases: list.map(pair) };
    for (const id of reconcile(open.map(pair), report).again) {
      const l = h.leases.get(id);
      l.state = "asked";
      l.heard = now;
      ask(h, m, l, 3);
    }
  }
  function look(h) { if (h.live) { for (const l of h.leases.values()) if (["asked", "held", "silent"].includes(l.state) && now - Math.max(l.heard, h.line[l.m] ?? 0) > 90) l.state = "lapsed";
      for (const p of pieces) if (p.home === h.id) { const l = p.lease && h.leases.get(p.lease); if (p.state === "doing" && (!l || l.state === "ended" || l.state === "lapsed" && (now - Math.max(l.heard, h.line[l.m] ?? 0) > 90 + (p.id === "T1" ? 0 : 200)))) { if (l) free(h, l, "lapsed"); else { p.state = "ready"; p.lease = null; } } }
      for (const p of pieces) if (p.home === h.id && p.state === "ready") { const m = M[Math.floor(draw() * 2)]; if (now - (h.line[m.id] ?? -99) < 90) give(h, p, m); } } at(now + 10, () => look(h)); }
  for (const l of Object.values(homes)) at(draw() * 5, () => look(l));
  for (const m of M) { const tick = () => { report(m); at(now + 25, tick); }; at(draw() * 5, tick); }
  for (let i = 0; i < 5; i++) at(draw() * 2300, () => { const m = M[Math.floor(draw() * 2)]; if (!m.up) return; m.up = false; if (draw() < 0.4) { faults.boot++; m.boot++; for (const l of m.leases.values()) if (l.state === "held") { l.state = "ended"; l.why = "boot"; } } else faults.cut++; at(now + 20 + draw() * 500, () => { m.up = true; report(m); }); });
  if (draw() < 0.5) at(300 + draw() * 1500, () => { const old = homes.studio, lag = draw() < 0.5; faults.heir++; old.live = false;
    for (const p of pieces) if (p.home === "studio") { if (lag && p.state === "doing" && draw() < 0.4) { p.given = Math.max(0, p.given - 1); p.state = "ready"; p.lease = null; } p.home = "office"; if (p.state === "doing") p.adopt = now; }
    homes.office.base = 1e6; for (const m of M) report(m); });
  while (q.length && now < END) { let b = 0; for (let i = 1; i < q.length; i++) if (q[i].t < q[b].t || q[i].t === q[b].t && q[i].n < q[b].n) b = i; const e = q[b]; q[b] = q[q.length - 1]; q.pop(); now = e.t; e.f(); for (const m of M) if (held(m) > m.have) errors.push("too much on " + m.id); for (const p of pieces) if (p.counted > 1) errors.push("counted twice"); if (errors.length) break; }
  if (!errors.length) { for (const p of pieces) if (p.state !== "done") errors.push("not done: " + p.state); for (const m of M) for (const l of m.leases.values()) if (l.state === "held") errors.push("a place left taken"); }
  return { errors: [...new Set(errors)], late: pieces.reduce((s, p) => s + p.late, 0), faults, starts };
}

test("P46 the machine and home reconcile missing IDs in two thousand hostile schedules", t => {
  let started = 0, late = 0;
  for (let seed = 1; seed <= 2000; seed++) {
    const result = run(seed * 7919);
    assert.deepEqual(result.errors, [], "schedule " + seed + ": " + result.errors.join(", "));
    started += result.starts;
    late += result.late;
  }
  t.diagnostic(JSON.stringify({ started, late }));
});
