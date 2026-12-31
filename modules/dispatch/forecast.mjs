import { learn, weight, HOUR, priced, medianPrice } from "./aim.mjs";

export function forecast({ open, running = new Map(), offers, past = [], now, places, seed = 77, dollar = .3 }) {
  if (!Number.isSafeInteger(places) || places < 1) throw Error("forecast needs at least one place");
  const draw = () => ((seed = Math.imul(seed, 1664525) + 1013904223 | 0) >>> 0) / 2 ** 32;
  const normal = () => Math.sqrt(-2 * Math.log(1 - draw())) * Math.cos(2 * Math.PI * draw());
  const { estimate } = learn(past), ids = new Set(open.map(t => t.id));
  let variance = 1, n = 4;
  for (const r of past) if (r.hours > 0) {
    const g = estimate({ size: r.size, kind: r.kind, zone: r.zone, number: 0 }, { model: r.model });
    variance += Math.log(r.hours / g.hours) ** 2;
    n++;
  }
  const sd = Math.sqrt(variance / n), ends = [], costs = [], best = new Map();
  for (const t of open) if (!running.has(t)) {
    const free = priced(t, typeof offers === "function" ? offers(t) : offers, estimate);
    if (!free.length) throw Error("no offer with a usable price for " + t.id);
    const median = medianPrice(free);
    const loss = g => weight(t) * g.hours + dollar * g.cost;
    best.set(t, free.map(o => estimate(t, o, median)).sort((a, b) => loss(a) - loss(b)).slice(0, 2));
  }
  for (let f = 0; f < 200; f++) {
    const drift = Math.exp(.12 * normal()), done = new Set(), heap = [];
    let time = now, cost = 0;
    function start(t, g, at) {
      let hours, tries = 0;
      do hours = g.hours * drift * Math.exp(sd * normal());
      while (at + hours * HOUR < now && ++tries < 40);
      const end = Math.max(now, at + hours * HOUR);
      heap.push([end, t.id]);
      cost += (end - at) / HOUR * (g.cost / g.hours);
    }
    for (const [task, r] of running) start(task, estimate(task, r.offer), r.at);
    const wait = [...best.keys()];
    while (wait.length || heap.length) {
      while (heap.length < places) {
        const i = wait.findIndex(t => (t.created ?? now) <= time && t.needs.every(id => !ids.has(id) || done.has(id)));
        if (i < 0) break;
        const t = wait.splice(i, 1)[0], choices = best.get(t);
        start(t, choices[Math.floor(draw() * choices.length)], time);
      }
      heap.sort((a, b) => a[0] - b[0]);
      const arrival = heap.length < places ? Math.min(...wait.map(t => t.created).filter(at => at > time)) : Infinity;
      if (!heap.length && !Number.isFinite(arrival)) throw Error("dependency cycle in plan");
      if (!heap.length || arrival < heap[0][0]) time = arrival;
      else {
        const [at, id] = heap.shift();
        time = at;
        done.add(id);
      }
    }
    ends.push((time - now) / HOUR);
    costs.push(cost);
  }
  const known = n >= 14;
  function range(values) {
    values.sort((a, b) => a - b);
    return known ? [values[100], values[180]] : [values[100] / 2, values[100] * 2];
  }
  return { hours: range(ends), dollars: range(costs), known };
}
