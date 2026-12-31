import "../home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { next, HOUR, W, typ } from "../../modules/dispatch/aim.mjs";
import { aside } from "../../modules/dispatch/care.mjs";

// Forty paired eleven-day floods exercise the real scheduler at every free place.
function play(seed, policy, days = 11) {
  const draw = () => ((seed = Math.imul(1664525, seed) + 1013904223 | 0) >>> 0) / 2 ** 32, normal = () => Math.sqrt(-2 * Math.log(1 - draw())) * Math.cos(2 * Math.PI * draw());
  const places = 8, models = Array.from({ length: 4 }, (_, m) => ({ model: String(m), places: 3, speed: Math.exp(normal() * 0.25), price: 1 + draw() * 9, pass: Array.from({ length: 4 }, () => 0.45 + draw() * 0.5) }));
  const tasks = [], load = 1.05 + 0.15 * draw();           // offered hours by available hours
  let t = 0, id = 0;
  while (t < days * 24) { const flood = t < days * 14.4 ? load : 0.55, mean = 1.45 * 1.25;
    t += -Math.log(1 - draw()) * mean / (places * flood); const u = draw(), zone = u < 0.8 ? "a" : u < 0.94 ? "b" : "c";
    const size = zone === "c" ? "L" : draw() < 0.55 ? "S" : draw() < 0.8 ? "M" : "L", priority = zone === "c" ? 3 : [0, 1, 1, 1, 2, 2, 2, 2][Math.floor(draw() * 8)];
    tasks.push({ id: id, number: id++, size, kind: Math.floor(draw() * 4), zone, priority, needs: [], created: t * HOUR, since: t * HOUR, real: typ[size] * Math.exp(normal() * 0.4), luck: Array.from({ length: 6 }, draw) }); }
  let now = 0, i = 0, loss = 0; const paused = []; let steps = 0; const open = new Set(), running = new Map(), past = [], waits = [[], [], [], []], zones = { a: [], b: [], c: [] };
  while (open.size || running.size || paused.length || i < tasks.length) {
    while (i < tasks.length && tasks[i].created <= now) open.add(tasks[i++]);
    if (policy.step && running.size >= places) {
      const urgent = [...open].find(x => x.priority === 0 && !x.via);
      if (urgent) {
        const choice = aside([...running].map(([task, r]) => ({ task, r, priority: task.priority, stepped: task.stopped,
          compatible: r.end - now > .3 * HOUR, pull: W[task.priority] })), urgent);
        if (choice) {
          const { task, r } = choice;
          task.stopped = true;
          running.delete(task);
          r.offer.places++;
          paused.push([task, r, r.end - now]);
          steps++;
          urgent.via = true;
        }
      }
    }
    if (policy.step && paused.length && running.size < places && ![...open].some(x => x.priority === 0)) { const i = paused.findIndex(([, r]) => r.offer.places); if (i >= 0) { const [x, r, left] = paused.splice(i, 1)[0]; r.offer.places--; r.end = now + left + 0.1 * HOUR; r.hours += 0.1; r.at = now; running.set(x, r); continue; } }
    const ready = [...open], free = models.filter(m => m.places);
    if (ready.length && free.length && running.size < places) {
      const held = {}; for (const r of running.keys()) held[r.zone] = (held[r.zone] ?? 0) + 1; let task, offer;
      ({ task, offer } = next({ open: ready, ready, offers: free, past: past.slice(-400), now, held, places }));
      open.delete(task); offer.places--; const w = (now - task.created) / HOUR; waits[task.priority].push(w); zones[task.zone].push(w);
      let hours = 0, tries = 0; do { hours += task.real / offer.speed * (tries ? 0.5 : 1); } while (task.luck[tries] >= Math.min(0.97, offer.pass[task.kind] + 0.15 * tries++) && tries < 6);
      running.set(task, { offer, hours, first: tries === 1, at: now, end: now + hours * HOUR }); continue; }
    now = Math.min(...[...running.values()].map(r => r.end), i < tasks.length ? tasks[i].created : Infinity);
    for (const [x, r] of running) if (r.end <= now) { r.offer.places++; running.delete(x); past.push({ model: r.offer.model, size: x.size, kind: x.kind, first: r.first, hours: r.hours }); loss += W[x.priority] * (now - x.created) / HOUR + 0.3 * r.hours * r.offer.price; }
  }
  return { loss, waits, zones, steps };
}

test("P2 urgent starts in three minutes improve by stepping aside, without a permanent empty slot", t => {
  const triples = [];
  const soon = r => r.waits[0].filter(h => h < .05).length / r.waits[0].length;
  for (let seed = 1; seed <= 40; seed++) {
    const base = play(seed, {}), stepped = play(seed, { step: true });
    triples.push([soon(base), soon(stepped), stepped.loss / base.loss]);
  }
  const means = [0,1,2].map(i => triples.reduce((s, r) => s + r[i], 0) / triples.length);
  t.diagnostic(JSON.stringify(means));
  assert.ok(means[1] > means[0] && means[1] > .9);
});
