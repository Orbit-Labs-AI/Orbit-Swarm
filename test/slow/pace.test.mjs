import "../home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { machine, account } from "../../modules/dispatch/pace.mjs";

const HOUR = 3_600_000;
// One hundred days for each machine, and six hundred two-week replays.
// A day of a machine with 10 cores and 32 GB, minute by minute; its person works there too, agents never run out of work.
function day(seed, C, G) {
  const draw = () => ((seed = Math.imul(1664525, seed) + 1013904223 | 0) >>> 0) / 2 ** 32, normal = () => Math.sqrt(-2 * Math.log(1 - draw())) * Math.cos(2 * Math.PI * draw());
  const agents = []; let id = 0, done = 0, over = 0, killed = 0, disturbed = 0, active = 0, pmem = G < 20 ? 4 : 6, pburst = 0, shed = 0; const M = [8, 8, 8 + 8 * 1.0], K = [8, 4, 2 + 8 * 1.0];   // eight samples taken for granted: mean 1 GB and half a core, spread 1
  for (let m = 0; m < 1440; m++) { const h = m / 60, there = (h >= 9 && h < 12) || (h >= 13 && h < 18) || (h >= 20 && h < 22);
    if (there) { pmem = Math.max(G < 20 ? 3 : 6, Math.min(G < 20 ? 8 : 15, pmem + normal() * 0.4 + 0.02 * ((G < 20 ? 5 : 10) - pmem))); if (pburst > 0) pburst--; else if (draw() < 1 / 60) pburst = 5 + Math.floor(draw() * 12); } else { pmem = Math.max(4, pmem - 0.05); pburst = 0; }
    const pcore = there ? (pburst ? 6 : 1.2) : 0.2;
    for (const a of agents) { if (a.burst > 0) a.burst--; else if (draw() < 1 / 40) { a.burst = 3 + Math.floor(draw() * 6); a.bm = 1.5 + 3.5 * draw(); a.bc = 2 + 2 * draw(); } }
    const mem = pmem + 3 + agents.reduce((s, a) => s + a.base + (a.burst ? a.bm : 0), 0), core = pcore + agents.reduce((s, a) => s + 0.15 + (a.burst ? a.bc : 0), 0), free = G - mem;
    const bad = mem > 0.94 * G, speed = Math.min(1, C / core) * (bad ? 0.3 : 1); if (bad) over++; if (there) { active++; if (mem > 0.92 * G || core > 0.9 * C) disturbed++; }
    if (mem > 1.06 * G && agents.length) { const a = agents.toSorted((x, y) => (y.base + (y.burst ? y.bm : 0)) - (x.base + (x.burst ? x.bm : 0)))[0]; agents.splice(agents.indexOf(a), 1); killed++; done -= Math.min(a.age, 30); }
    for (const a of [...agents]) { a.age++; done += speed; if ((a.left -= speed) <= 0) agents.splice(agents.indexOf(a), 1); }
    let n; for (const a of agents) { const g = a.base + (a.burst ? a.bm : 0), c = 0.15 + (a.burst ? a.bc : 0); if (m % 5 === 0) { M[0]++; M[1] += g; M[2] += g * g; K[0]++; K[1] += c; K[2] += c * c; } }
    const mu = M[1] / M[0], sd = Math.sqrt(Math.max(0, M[2] / M[0] - mu * mu)), cu = K[1] / K[0], cd = Math.sqrt(Math.max(0, K[2] / K[0] - cu * cu));
      const others = mem - agents.reduce((s, a) => s + a.base + (a.burst ? a.bm : 0), 0), mine = core - agents.reduce((s, a) => s + 0.15 + (a.burst ? a.bc : 0), 0);
    n = machine({ have: { cores: C, memory: G }, free: { memory: free }, load: {
      others: { memory: others, cores: mine }, each: { memory: [mu, sd], cores: [cu, cd] }, there
    } }, { running: agents.length });
    if (free < 0.08 * G && agents.length > 1) { const a = agents.toSorted((x, y) => x.age - y.age)[0]; agents.splice(agents.indexOf(a), 1); shed++; done -= 1; }
    if (agents.length < n) agents.push({ id: id++, base: Math.max(0.3, 0.6 + 0.15 * normal()), burst: 0, age: 0, left: 60 * Math.exp(normal() * 0.7) + 15 });
  }
  return { hours: done / 60, over, killed, shed, disturbed: 100 * disturbed / active };
}

// Two weeks of one subscription (weekly and five-hour window) beside a plain model paid by use.
const LAMBDA = 0.3, LIST = 12, PLAIN = 4, Wt = [8, 4, 2, 1], typ = { S: 0.4, M: 1.4, L: 4 };
function weeks(seed, policy, set = {}) {
  const draw = () => ((seed = Math.imul(1664525, seed) + 1013904223 | 0) >>> 0) / 2 ** 32, normal = () => Math.sqrt(-2 * Math.log(1 - draw())) * Math.cos(2 * Math.PI * draw());
  const cap = 150 + 250 * draw(), five = cap / 10, load = (set.load ?? 0.4 + 2.1 * draw()), places = 12, wide = 8, step = 0.1, horizon = 336;
  const tasks = []; let t = 0;
  while (t < horizon) { const hour = t % 24, busy = hour > 8 && hour < 23 ? 1.4 : 0.35; t += -Math.log(1 - draw()) * 1.55 * 168 / (cap * load * busy);
    const size = draw() < 0.5 ? "S" : draw() < 0.8 ? "M" : "L"; tasks.push({ created: t, size, p: [0, 1, 1, 2, 2, 2, 2, 3][Math.floor(draw() * 8)], real: typ[size] * Math.exp(normal() * 0.4), luck: [draw(), draw(), draw(), draw(), draw()] }); }
  const open = new Set(), run = new Set(); let i = 0, now = 0, u = 0, u5 = 0, loss = 0, dollars = 0, empty = 0, waste = 0, urgent = 0, urgentMissed = 0, hoursA = 0, strong = [0, 0, 0, 0], all = [0, 0, 0, 0], outs = 0, wasEmpty = false;
  while (now < horizon || open.size || run.size) {
    if (Math.floor(now / 168 + 1e-9) !== Math.floor((now - step) / 168 + 1e-9) && now > 0) { if (now <= horizon + 0.01) waste += Math.max(0, 1 - u) * Math.min(1, load); u = 0; }
    if (Math.floor(now / 5 + 1e-9) !== Math.floor((now - step) / 5 + 1e-9)) u5 = 0;
    while (i < tasks.length && tasks[i].created <= now) open.add(tasks[i++]);
    const e = (now % 168) / 168, dead = u >= 1 || u5 >= 1; if (dead && !wasEmpty) outs++; wasEmpty = dead; if (dead) empty += step;
    if (dead) for (const r of run) if (r.a) { r.a = false; r.left = r.left * 1.3 + 0.4; }                          // the rest goes on with the plain model
    const na = [...run].filter(r => r.a).length;
    const windows = [{ name: "week", span: 168, resets: (now + 168 * (1 - e)) * HOUR, used: u },
      { name: "5h", span: 5, resets: (now + 5) * HOUR, used: u5 }];
    const limit = account({ windows }, now * HOUR);
    const room = p => !dead && (policy === "greedy" || p === 0 || limit.places > 0);
    const sigma = policy === "greedy" ? 0 : limit.scarcity;
    let n = na;
    for (;;) { if (run.size >= places || !open.size) break; let best;
      for (const x of open) { const q = Wt[x.p] / 2; const ha = typ[x.size] / 1.3 * (1 + 0.6 * 0.15), hb = typ[x.size] * (1 + 0.6 * 0.4);
        const la = n < wide && room(x.p) ? (q + LAMBDA * LIST * sigma) * ha : Infinity, lb = (q + LAMBDA * PLAIN) * hb, a = la < lb, h = a ? ha : hb, rate = q * (1 + (now - x.created) / 24) / h;
        if (!best || rate > best.rate) best = { x, a, rate }; }
      const { x, a } = best; open.delete(x); let left = 0, k = 0; const pass = a ? 0.85 : 0.6, speed = a ? 1.3 : 1;
      do { left += x.real / speed * (k ? 0.5 : 1); } while (x.luck[k] >= Math.min(0.97, pass + 0.15 * k++) && k < 5);
      if (x.p === 0) { urgent++; if (!a) urgentMissed++; } all[x.p]++; if (a) { strong[x.p]++; n++; } run.add({ x, a, left }); }
    now += step;
    for (const r of run) { r.left -= step; if (r.a) { u += step / cap; u5 += step / five; hoursA += step; } else dollars += step * PLAIN; if (r.left <= 0) { run.delete(r); loss += Wt[r.x.p] * (now - r.x.created); } }
  }
  return { loss: loss + LAMBDA * dollars, dollars, empty, waste: 100 * waste / 2, missed: 100 * urgentMissed / Math.max(1, urgent), outs, strong: strong.map((s, p) => 100 * s / Math.max(1, all[p])) };
}
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;

test("P46 aim on three sizes of machine gives way to keyboard activity", t => {
  for (const [C, G, minimum] of [[8,16,50],[10,32,200],[16,64,415]]) {
    const rows = Array.from({ length: 100 }, (_, i) => day(i + 1, C, G));
    const hours = mean(rows.map(r => r.hours)), killed = mean(rows.map(r => r.killed));
    t.diagnostic(JSON.stringify({ C, G, hours, killed, disturbed: mean(rows.map(r => r.disturbed)) }));
    assert.ok(hours >= minimum && killed < 3);
  }
});

test("P46 pacing preserves urgent capacity at twice sustainable demand", t => {
  const replay = policy => Array.from({ length: 300 }, (_, i) => weeks(i + 1, policy, { load: 2 }));
  const greedy = replay("greedy"), paced = replay("paced");
  for (const key of ["empty", "missed", "loss"]) {
    const before = mean(greedy.map(r => r[key])), after = mean(paced.map(r => r[key]));
    t.diagnostic(JSON.stringify({ key, before, after }));
    assert.ok(after < before);
  }
});
