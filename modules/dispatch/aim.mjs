import { behind, order } from "../task/graph.mjs";

export const HOUR = 3_600_000, typ = { S: .4, M: 1.4, L: 4 }, W = [8, 4, 2, 1];
const typical = size => typ[size] ?? typ.M;
export const weight = task => W[task.priority ?? 2];
// Two independent gamma draws give one Beta draw. Replaying a dispatch must not reroll it.
function chance(task, model, wins, n) {
  let seed = (task.number * 7919 + (task.round ?? 1)) | 0;
  const key = (task.epoch ? task.epoch.join(":") + "/" : "") + (task.number == null ? task.id + "/" : "") + model;
  for (const c of key) seed = Math.imul(31, seed) + c.charCodeAt(0) | 0;
  const draw = () => ((seed = Math.imul(seed, 1664525) + 1013904223 | 0) >>> 0) / 2 ** 32;
  function gamma(shape) {
    const d = shape - 1 / 3, c = 1 / Math.sqrt(9 * d);
    for (;;) {
      const x = Math.sqrt(-2 * Math.log(1 - draw())) * Math.cos(2 * Math.PI * draw()), v = (1 + c * x) ** 3;
      if (v > 0 && Math.log(1 - draw()) < x * x / 2 + d * (1 - v + Math.log(v))) return d * v;
    }
  }
  const yes = gamma(2 + wins);
  return yes / (yes + gamma(1 + n - wins));
}

function breaks(rows, alarms) {
  let start = 0, prior = 0, recent = 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].first) recent++;
    if (i < 8) continue;
    if (rows[i - 8].first) { recent--; prior++; }
    const n = i - 7 - start;
    if (n < 10) continue;
    const p = (2 + prior) / (3 + n);
    let sum = 0, term = (1 - p) ** 8;
    for (let k = 0; k <= recent; k++) {
      sum += term;
      term *= (8 - k) / (k + 1) * p / (1 - p);
    }
    if (sum < .003) {
      start = i - 7;
      prior = 0;
      alarms.push({ model: rows[i].model, now: recent, before: p, n: 8, at: rows[i].at });
    }
  }
  return start;
}

const key = r => (r.zone ?? "") + "/" + (r.size ?? "M");
export function learn(past) {
  const models = new Map(), sizes = new Map(), alarms = [];
  const valid = past.filter(r => r.hours > 0 && Number.isFinite(r.hours));
  for (const [model, rows] of Map.groupBy(valid, r => r.model)) {
    const start = breaks(rows, alarms);
    const m = { kinds: new Map(), w: 0, slow: 0, dollars: 0, priced: 0, prices: 0 };
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i], size = sizes.get(key(r)) ?? { hours: 4 * typical(r.size), count: 4 };
      size.hours += r.hours;
      size.count++;
      sizes.set(key(r), size);
      const w = .5 ** ((rows.length - 1 - i) / 30) * (i < start ? .1 : 1);
      const k = m.kinds.get(r.kind) ?? { wins: 0, total: 0, n: 0 };
      if (r.first) k.wins += w;
      k.total += w;
      k.n++;
      m.kinds.set(r.kind, k);
      m.slow += w * Math.log(r.hours / typical(r.size));
      m.w += w;
      if (Number.isFinite(r.cost ?? r.dollars)) {
        m.dollars += r.cost ?? r.dollars;
        m.priced += r.hours;
        m.prices++;
      }
    }
    models.set(model, m);
  }
  const duration = task => {
    const seen = sizes.get(key(task));
    return task.hours ?? (seen ? seen.hours / seen.count : typical(task.size));
  };
  function estimate(task, offer, median = 0) {
    const m = models.get(offer.model);
    const { wins = 0, total = 0, n = 0 } = m?.kinds.get(task.kind) ?? {};
    const pass = chance(task, offer.model, wins, total), speed = m ? Math.exp(m.slow / (m.w + 2)) : 1;
    const expected = duration(task) * speed * (1 + .6 * (1 - pass));
    const hours = offer.session ? Math.max(expected * .1, expected - .1) : expected;
    const observed = offer.hour ?? (m?.prices >= 5 ? m.dollars / m.priced : null);
    const price = observed ?? listPrice(offer);
    const cost = hours * (price ?? median) * (offer.scarcity ?? 1) * (1 + (offer.context ?? 0));
    return { offer, hours, cost, pass, n, estimated: observed == null, unpriced: price == null };
  }
  return { duration, estimate, alarms };
}

function listPrice({ price }) {
  if (typeof price === "number") return price;
  if (price?.output == null) return null;
  return .06 * price.output + .3 * (price.input ?? 0) + 3 * (price.cache ?? 0);
}

export function priced(task, offers, estimate) {
  if (task.budget?.dollars == null && task.budget?.cost == null) return offers;
  return offers.filter(o => !estimate(task, o).unpriced);
}

export function medianPrice(offers) {
  const prices = offers.map(o => o.hour ?? listPrice(o)).filter(Number.isFinite).sort((a, b) => a - b);
  if (!prices.length) return 0;
  return (prices[(prices.length - 1) >> 1] + prices[prices.length >> 1]) / 2;
}

export function graph(open) {
  const { sorted, circle } = order(open);
  if (circle) throw Error("dependency cycle: " + circle.join(", "));
  const following = behind(open, weight);
  return { sorted, following };
}

// Walk upstream once per deadline; the maximum path to each deadline sets its own multiplier.
export function pulls({ sorted, following }, duration, now) {
  const urge = new Map();
  for (let j = 0; j < sorted.length; j++) {
    const end = sorted[j];
    if (end.due == null) continue;
    const span = (end.due - now) / HOUR, path = new Map([[end.id, 0]]);
    for (let i = j; i >= 0; i--) {
      const t = sorted[i], h = path.get(t.id);
      if (h == null) continue;
      const length = h + duration(t);
      urge.set(t.id, Math.max(urge.get(t.id) ?? 1, span <= 0 ? 8 : Math.min(8, 2 * length / span)));
      for (const id of t.needs) path.set(id, Math.max(path.get(id) ?? 0, length));
    }
  }
  return t => (weight(t) + .5 * (following.get(t.id) ?? 0)) * (urge.get(t.id) ?? 1);
}

function prefer(candidates, held, places, fraction, key) {
  const groups = new Set([...candidates.map(c => c.task[key]), ...Object.keys(held).filter(z => held[z])]);
  const floor = Math.floor(places * fraction / groups.size);
  const short = candidates.filter(c => (held[c.task[key]] ?? 0) < (floor || 1));
  if (!short.length) return candidates;
  if (floor) return short;
  const first = short.reduce((a, b) => b.since < a.since ? b : a);
  return short.filter(c => c.task[key] === first.task[key]);
}

export function next({ open, ready, offers, past = [], now, held = {}, places = 1, people, dollar = .3,
  zoneFloor = .5, waitMost = 72, history, dependencies }) {
  const candidates = [];
  const { duration, estimate } = history ?? learn(past);
  for (const task of ready) {
    const free = priced(task, typeof offers === "function" ? offers(task) : offers, estimate);
    if (free.length) candidates.push({ task, free, since: task.since ?? task.created ?? now });
  }
  if (!candidates.length) return;
  let list = candidates.filter(c => c.task.priority === 0);
  if (!list.length) list = candidates.filter(c => c.task.kind === "request" && (c.task.priority ?? 2) <= 1);
  if (!list.length) {
    const oldest = candidates.reduce((a, b) => b.since < a.since ? b : a);
    if (now - oldest.since >= waitMost * HOUR) list = [oldest];
    else {
      list = zoneFloor ? prefer(candidates, held, places, zoneFloor, "zone") : candidates;
      if (zoneFloor && people) list = prefer(list, people, places, zoneFloor, "person");
    }
  }
  const pull = pulls(dependencies ?? graph(open), duration, now);
  let best;
  for (const { task, free } of list) {
    const q = pull(task);
    const median = medianPrice(free);
    let choice, least = Infinity;
    for (const offer of free) {
      const g = estimate(task, offer, median);
      const loss = q * g.hours * (offer.penalty ?? 1) + dollar * g.cost;
      if (loss < least) { choice = g; least = loss; }
    }
    if (!choice) continue;
    const rate = q * (1 + Math.max(0, now - (task.created ?? now)) / HOUR / 24) / choice.hours;
    if (!best || rate > best.rate) best = { task, ...choice, rate };
  }
  return best;
}
