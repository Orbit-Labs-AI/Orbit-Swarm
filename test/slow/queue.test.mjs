import "../home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { next, estimate } from "../../modules/dispatch/queue.mjs";

// Replays two simulated days per seed, both the ordinary and the memory-bound queue.
function play(seed, tight) {
  const draw = () => ((seed = Math.imul(1664525, seed) + 1013904223 | 0) >>> 0) / 2 ** 32, normal = () => Math.sqrt(-2 * Math.log(1 - draw())) * Math.cos(2 * Math.PI * draw());
  const C = 10, M = 32, jobs = []; let t = 0, id = 0;
  while (t < 2880) { t += -Math.log(1 - draw()) * 4.4; const big = draw() < 0.06, kind = Math.floor(draw() * 12), k = draw() < 0.15 ? "land" : draw() < 0.4 ? "check" : "run";
    const cores = big ? (tight ? 3 : 8) : tight ? 1 : 1 + Math.floor(draw() * 3), ask = big ? 24 : (tight ? [4, 8, 12] : [2, 4, 8])[Math.floor(draw() * 3)], factor = [0.2, 0.35, 0.5, 0.8][kind % 4], limit = big ? 60 : 10 + Math.floor(draw() * 4) * 10;
    jobs.push({ id: id++, at: t, big, kind: big ? "big" + kind % 3 : kind + "/" + ask, k, cores, ask, real: ask * factor * Math.exp(normal() * 0.08), limit, time: limit * (0.15 + 0.6 * draw()), order: t - (k === "land" ? 10 : k === "check" ? 5 : 0) }); }
  const capacity = { cores: C, memory: M }, wait = [], run = [], seen = new Map();
  let i = 0, now = 0, promises = 0, small = 0, large = 0, count = 0;
  while (i < jobs.length || wait.length || run.length) {
    for (let k = run.length - 1; k >= 0; k--) if (run[k].end <= now) {
      const [r] = run.splice(k, 1);
      const peaks = seen.get(r.kind) ?? [];
      seen.set(r.kind, [...peaks.slice(-19), r.real]);
    }
    while (i < jobs.length && jobs[i].at <= now) {
      const j = jobs[i++];
      wait.push({ ...j, request: { cores: j.cores, memory: j.ask }, ahead: j.order,
        predicted: tight ? estimate(j.ask, seen.get(j.kind) ?? []) : undefined });
    }
    while (wait.length) {
      const { head, grant, start } = next(wait, capacity, run, now);
      if (head.start == null && start != null) { head.start = start; promises++; }
      if (!grant) break;
      assert.ok(grant.start == null || grant.start >= now);
      if (grant.big) { large += now - grant.at; count++; }
      else small += now - grant.at;
      wait.splice(wait.indexOf(grant), 1);
      run.push({ ...grant, end: now + grant.time, latest: now + grant.limit });
    }
    now = Math.min(...run.map(r => r.end), jobs[i]?.at ?? Infinity);
    assert.ok(Number.isFinite(now) || !wait.length);
  }
  return { promises, small: small / (jobs.length - count), large: large / count };
}

test("C10 S102 two hundred unordered queues in each world never miss a promised start", t => {
  for (const tight of [false, true]) {
    const results = Array.from({ length: 200 }, (_, i) => play(i + 1, tight));
    const mean = key => results.reduce((sum, r) => sum + r[key], 0) / results.length;
    const promises = mean("promises") * results.length;
    assert.ok(promises > 30_000);
    t.diagnostic(JSON.stringify({ tight, promises, small: mean("small"), large: mean("large") }));
  }
});
