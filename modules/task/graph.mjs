/** Dependency order, critical paths and file conflicts determine which pieces can run in parallel. */
import { posix } from "node:path";

/** How long a task takes, in shares of an agent's hour; only the relations matter. */
export const WEIGHT = { S: 1, M: 2, L: 5 };
export const weightOf = task => WEIGHT[task.size] ?? 2;

const index = tasks => new Map(tasks.map(task => [task.id, task]));
const needsOf = (task, all) => task.needs.filter(id => all.has(id));

// Inherit external gates, never the implicit links from a module to its own parts.
export function lifted(tasks) {
  if (!tasks.some(t => t.parent != null)) return tasks;
  const all = index(tasks), parts = Map.groupBy(tasks, t => t.parent), gates = new Map();
  return tasks.map(t => {
    const path = new Set();
    let p = t;
    while (p && !gates.has(p) && !path.has(p)) {
      path.add(p);
      p = all.get(p.parent);
    }
    let inherited = gates.get(p) ?? [];
    for (const item of [...path].reverse()) {
      if (item.needs.length) inherited = [...new Set([...item.needs, ...inherited])];
      gates.set(item, inherited);
    }
    const children = parts.get(t.id) ?? [];
    return { ...t, needs: [...new Set([...gates.get(t), ...children.map(child => child.id)])] };
  });
}

export function order(tasks) {
  const all = index(lifted(tasks)), done = new Set(), sorted = [], way = new Map();
  for (const root of all.values()) {
    const stack = [[root, false]];
    while (stack.length) {
      const [task, finish] = stack.pop(), { id } = task;
      if (finish) {
        way.delete(id);
        done.add(id);
        sorted.push(all.get(id));
        continue;
      }
      if (done.has(id)) continue;
      if (way.has(id)) return { circle: [...way.keys()].slice(way.get(id)).concat(id) };
      way.set(id, way.size);
      stack.push([task, true]);
      for (let i = task.needs.length - 1; i >= 0; i--) {
        const dependency = all.get(task.needs[i]);
        if (dependency) stack.push([dependency, false]);
      }
    }
  }
  return { sorted };
}

export function depths(tasks) {
  const { sorted = [] } = order(tasks), depth = new Map();
  for (const t of sorted) depth.set(t.id, t.needs.reduce((d, id) => Math.max(d, (depth.get(id) ?? -1) + 1), 0));
  return depth;
}

function paths(sorted) {
  const all = index(sorted), reach = new Map(), next = new Map(), length = new Map(), prior = new Map();
  for (const t of sorted) {
    reach.set(t.id, weightOf(t));
    length.set(t.id, weightOf(t));
    for (const id of needsOf(t, all)) {
      const n = length.get(id) + weightOf(t);
      if (n > length.get(t.id)) {
        length.set(t.id, n);
        prior.set(t.id, id);
      }
    }
  }
  for (const t of sorted.toReversed()) {
    for (const id of needsOf(t, all)) {
      const n = weightOf(all.get(id)) + reach.get(t.id);
      if (n > reach.get(id)) {
        reach.set(id, n);
        next.set(id, t.id);
      }
    }
  }
  return { reach, next, prior };
}

export const reaches = tasks => paths(order(tasks).sorted ?? []).reach;

function follow(links, id) {
  const ids = [];
  while (links.has(id)) ids.push(id = links.get(id));
  return ids;
}

export function criticalPath(tasks) {
  const { sorted } = order(tasks);
  if (!sorted?.length) return [];
  const { reach, next } = paths(sorted);
  const { id } = tasks.reduce((a, b) => reach.get(a.id) < reach.get(b.id) ? b : a);
  return [id, ...follow(next, id)];
}

export function chain(tasks, id) {
  const { sorted } = order(tasks);
  if (!sorted?.some(t => t.id === id)) return;
  const up = new Set([id]), down = new Set([id]);
  for (const t of sorted.toReversed()) if (up.has(t.id)) for (const need of t.needs) up.add(need);
  for (const t of sorted) if (t.needs.some(need => down.has(need))) down.add(t.id);
  const ids = set => sorted.filter(t => t.id !== id && set.has(t.id)).map(t => t.id);
  const before = ids(up), after = ids(down), { prior, next } = paths(sorted);
  const longest = before.length || after.length ? [...follow(prior, id).reverse(), id, ...follow(next, id)] : [];
  return { before, after, longest };
}

// Merge the bitsets of waiting tasks backwards. A diamond contributes its far end just once.
export function behind(tasks, weight = weightOf) {
  const { sorted = [] } = order(tasks), position = new Map(sorted.map((t, i) => [t.id, i]));
  const width = Math.ceil(sorted.length / 32), bits = new Uint32Array(width * sorted.length);
  const weights = sorted.map(t => weight(t)), sum = new Float64Array(sorted.length);
  for (let i = sorted.length - 1; i >= 0; i--) {
    bits[i * width + (i >>> 5)] |= 1 << (i & 31);
    for (const need of sorted[i].needs) {
      const j = position.get(need);
      if (j == null) continue;
      for (let k = i >>> 5; k < width; k++) {
        let fresh = bits[i * width + k] & ~bits[j * width + k];
        bits[j * width + k] |= fresh;
        for (; fresh; fresh &= fresh - 1) sum[j] += weights[k * 32 + 31 - Math.clz32(fresh & -fresh)];
      }
    }
  }
  return new Map(sorted.map((t, i) => [t.id, sum[i]]));
}

export function reviewEdges(previous, proposed, incoming = []) {
  const { circle, sorted } = order(proposed);
  if (circle) return { circle };
  const all = index(sorted), was = index(lifted(previous));
  const entry = new Set(incoming), exit = new Set(), additions = [];
  for (const t of sorted) {
    const old = was.get(t.id);
    if (t.parent != null && all.get(t.parent)?.home !== t.home) {
      entry.add(t.id).add(t.parent);
      exit.add(t.id).add(t.parent);
      if (old?.parent !== t.parent) return { lead: true };
    }
    for (const id of t.needs) {
      if (!all.has(id) && /^N\d+$/.test(id)) continue;
      const cross = !all.has(id) || all.get(id).home !== t.home;
      if (cross) {
        exit.add(t.id);
        entry.add(id);
      }
      if (!old?.needs.includes(id) || old.home !== t.home || was.get(id)?.home !== all.get(id)?.home) {
        if (cross) return { lead: true };
        additions.push([t.id, id]);
      }
    }
  }
  for (const t of sorted) if (t.needs.some(id => exit.has(id))) exit.add(t.id);
  for (const t of sorted.toReversed()) if (entry.has(t.id)) for (const id of t.needs) entry.add(id);
  return { lead: additions.some(([u, v]) => entry.has(u) && exit.has(v)) };
}

/** For each task everything that has to come before it, near and far. */
function before(tasks) {
  const { sorted = [] } = order(tasks), all = index(tasks), ahead = new Map();
  for (const task of sorted) {
    const own = new Set();
    for (const id of needsOf(task, all)) {
      own.add(id);
      for (const far of ahead.get(id)) own.add(far);
    }
    ahead.set(task.id, own);
  }
  return ahead;
}

export function withinArea(root, area) {
  const clean = path => !posix.isAbsolute(path) && !path.includes("\\") && !path.split("/").includes("..")
    && posix.normalize(path).replace(/\/$/, "");
  const base = clean(root), part = clean(area);
  return base && part && (base === "." || part === base || part.startsWith(base + "/"));
}

const fixed = area => posix.normalize(area).replace(/^\.\/?$/, "").split(/[*?[{]/)[0];
export function overlap(a, b) {
  const [p, q] = [fixed(a), fixed(b)].sort((x, y) => x.length - y.length);
  return q === p || (q.startsWith(p) && (p === "" || p.endsWith("/") || q[p.length] === "/" || /[*?[{]/.test(p === fixed(a) ? a : b)));
}
export const meets = (one, other) => one.areas?.find(a => other.areas?.some(b => overlap(a, b)));

export function clashes(tasks) {
  const ahead = before(tasks), found = [];
  tasks.forEach((a, i) => tasks.slice(i + 1).forEach(b => {
    if (a.pack && a.pack === b.pack || ahead.get(a.id)?.has(b.id) || ahead.get(b.id)?.has(a.id)) return;
    const area = meets(a, b);
    if (area) found.push({ a: a.id, b: b.id, area });
  }));
  return found;
}

/**
 * Small tasks that belong together make one pack, which one agent does in one go: those of a zone that change the same files or need each other.
 * A pack stays below MOST, so that nobody runs out of room, and never closes a circle through a task outside.
 */
export function bundle(tasks, most = 5) {
  const group = new Map(tasks.filter(t => t.size === "S" && !t.pack).map(t => [t.id, [t]]));
  const all = index(tasks), ahead = before(tasks);
  const isWhole = members => {
    const inside = new Set(members.map(t => t.id));
    return members.every(t => [...ahead.get(t.id)].every(id => inside.has(id) || ![...ahead.get(id)].some(far => inside.has(far))));
  };
  const join = (a, b) => {
    const [one, other] = [group.get(a), group.get(b)];
    if (!one || !other || one === other || one[0].zone !== other[0].zone) return;
    if (new Set([...one, ...other].map(t => t.model).filter(Boolean)).size > 1) return;
    const both = [...one, ...other];
    if (both.reduce((sum, t) => sum + weightOf(t), 0) > most || !isWhole(both)) return;
    for (const t of both) group.set(t.id, both);
  };
  for (const task of tasks) for (const id of needsOf(task, all)) join(task.id, id);
  const small = [...group.keys()].map(id => all.get(id));
  small.forEach((a, i) => small.slice(i + 1).forEach(b => meets(a, b) && join(a.id, b.id)));
  const packs = new Map();
  for (const members of new Set(group.values())) if (members.length > 1) for (const t of members) packs.set(t.id, members[0].id);
  return packs;
}

export function rank(ready, tasks) {
  if (!tasks.some(t => t.parent != null || t.needs?.length > 0)) {
    return [...ready].sort((a, b) => (a.priority ?? 2) - (b.priority ?? 2) || weightOf(b) - weightOf(a) || (a.created ?? 0) - (b.created ?? 0));
  }
  const reach = reaches(tasks), waiting = new Map();
  for (const task of tasks) for (const id of task.needs) waiting.set(id, (waiting.get(id) ?? 0) + 1);
  const key = t => [t.priority ?? 2, -(reach.get(t.id) ?? 0), -(waiting.get(t.id) ?? 0), t.created ?? 0];
  return ready.map(task => ({ task, key: key(task) }))
    .sort((a, b) => a.key.reduce((sum, value, i) => sum || value - b.key[i], 0)).map(({ task }) => task);
}
