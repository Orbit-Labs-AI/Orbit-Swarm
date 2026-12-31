import "../home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { next, typ, W, HOUR } from "../../modules/dispatch/aim.mjs";

// Three paired experiments of 400 worlds each exceed two seconds.
function play(seed, policy, w = {}) {
  const draw = () => ((seed = Math.imul(1664525, seed) + 1013904223 | 0) >>> 0) / 2 ** 32;
  const normal = () => Math.sqrt(-2 * Math.log(1 - draw())) * Math.cos(2 * Math.PI * draw());
  const n = w.n ?? 90, places = w.places ?? 8;
  const models = Array.from({ length: 5 }, (_, model) => ({ model: String(model), places: 1 + Math.floor(draw() * 4), speed: Math.exp(normal() * 0.35), price: 1 + draw() * 9,
    pass: Array.from({ length: 4 }, () => 0.35 + draw() * 0.6) }));
  if (w.kinds) for (const m of models) { const base = 0.35 + draw() * 0.6; m.pass = m.pass.map(p => Math.min(0.97, Math.max(0.1, base + (p - 0.65) * 0.4))); }
  const open = new Set(), running = new Map(), past = [], tasks = [], chain = [];
  for (let i = 0; i < n; i++) {
    const size = draw() < 0.45 ? "S" : draw() < 0.8 ? "M" : "L", needs = new Set();
    for (let k = 0; k < 2; k++) if (i > 3 && draw() < 0.55) needs.add(Math.floor(i - 1 - draw() * Math.min(i - 1, 14)));
    const t = { id: i, number: i, size, kind: Math.floor(draw() * 4), priority: [0, 1, 2, 2, 2, 3][Math.floor(draw() * 6)], needs: [...needs], zone: "abc"[draw() < 0.6 ? 0 : draw() < 0.75 ? 1 : 2],
      real: typ[size] * Math.exp(normal() * 0.4), created: draw() < 0.6 ? 0 : draw() * 12 * HOUR * n / 90, luck: Array.from({ length: 6 }, draw) };
    t.early = typ[size] * HOUR + Math.max(t.created, ...t.needs.map(x => tasks[x].early));
    if (w.due && draw() < 0.2) t.due = t.created + (t.early - t.created) * (1.5 + 2.5 * draw()) + HOUR;
    open.add(t); tasks.push(t);
  }
  for (const t of tasks.toReversed()) { chain[t.id] = (chain[t.id] ?? 0) + typ[t.size]; for (const id of t.needs) chain[id] = Math.max(chain[id] ?? 0, chain[t.id]); }
  let now = 0, loss = 0, late = 0, done = 0;
  let sick;
  while (open.size) {
    if (w.sick && !sick && done >= n / 2) { sick = models.toSorted((a, b) => b.pass.reduce((x, y) => x + y) * b.speed - a.pass.reduce((x, y) => x + y) * a.speed)[0]; sick.pass = sick.pass.map(() => 0.2); sick.speed *= 0.6; }
    const ready = [...open].filter(t => t.created <= now && !running.has(t) && t.needs.every(x => !open.has(tasks[x])));
    for (const t of ready) t.since ??= Math.max(t.created, ...t.needs.map(x => tasks[x].end));
    const free = models.filter(m => m.places);
    if (ready.length && free.length && running.size < places) {
      let task, offer;
      if (policy === "aim") {
        const held = {};
        for (const t of running.keys()) held[t.zone] = (held[t.zone] ?? 0) + 1;
        ({ task, offer } = next({ open: [...open], ready, offers: free, past, now, held, places }));
      } else {
        task = ready.sort((a, b) => a.priority - b.priority || (policy === "age" ? a.created - b.created : chain[b.id] - chain[a.id]))[0];
        const score = m => { const own = past.filter(p => p.kind === task.kind && p.model === m.model); return (1 + own.filter(p => p.first).length) / (2 + own.length) / Math.sqrt(1 + m.price); };
        offer = policy === "age" ? free[0] : free.sort((a, b) => score(b) - score(a))[0];
      }
      offer.places--;
      let hours = 0, tries = 0;
      do { hours += task.real / offer.speed * (tries ? 0.5 : 1); } while (task.luck[tries] >= Math.min(0.97, offer.pass[task.kind] + 0.15 * tries++) && tries < 6);
      running.set(task, { offer, hours, first: tries === 1, end: now + hours * HOUR }); continue;
    }
    now = Math.min(...[...running.values()].map(r => r.end), ...[...open].filter(t => t.created > now).map(t => t.created));
    for (const [t, r] of running) if (r.end <= now) { r.offer.places++; running.delete(t); open.delete(t); t.end = now; done++;
      past.push({ model: r.offer.model, size: t.size, kind: t.kind, first: r.first, hours: r.hours });
      loss += W[t.priority] * (now - t.created) / HOUR + 0.3 * r.hours * r.offer.price;
      if (t.due < now) { late++; loss += 7 * W[t.priority] * (now - t.due) / HOUR; }
    }
  }
  return { loss, late };
}

for (const [name, world] of Object.entries({ ordinary: {}, deadlines: { due: true }, breakdown: { sick: true, n: 240, kinds: true } })) {
  test("J2 paired worlds: " + name, t => {
    const totals = {};
    for (const policy of ["age", "chain", "aim"]) {
      const results = Array.from({ length: 400 }, (_, i) => play(i + 1, policy, world));
      totals[policy] = { loss: results.reduce((s, r) => s + r.loss, 0) / results.length,
        late: results.reduce((s, r) => s + r.late, 0) };
    }
    t.diagnostic(JSON.stringify(totals));
    for (const baseline of [totals.age, totals.chain]) {
      assert.ok(totals.aim.loss < .95 * baseline.loss);
      if (world.due) assert.ok(totals.aim.late < baseline.late);
    }
  });
}
