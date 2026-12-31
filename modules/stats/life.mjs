export const LIFE_PARTS = [
  { key: "held", title: "Held", zh: "搁置" },
  { key: "person", title: "Waiting for a person", zh: "等人" },
  { key: "plan", title: "Planning", zh: "规划" },
  { key: "need", title: "Waiting for a prerequisite", zh: "等前置" },
  { key: "model", title: "Waiting for a model", zh: "等模型" },
  { key: "place", title: "Waiting for a slot", zh: "排队等名额" },
  { key: "repair", title: "Repair", zh: "返修" },
  { key: "work", title: "Work", zh: "开发" },
  { key: "test", title: "Testing", zh: "测试" },
  { key: "land", title: "Landing", zh: "合入" }
];

export const PART_KEYS = LIFE_PARTS.map(p => p.key);

export function emptyParts() {
  return Object.fromEntries(PART_KEYS.map(k => [k, 0]));
}

export function initialLifeState(overrides = {}) {
  return {
    held: false,
    lacks: null,
    waitsKnown: false,
    personOpen: false,
    isComposite: false,
    hasParts: false,
    begun: false,
    unmetNeeds: 0,
    authorActive: false,
    testerActive: false,
    runActive: false,
    landingActive: false,
    agentWaitingProvider: false,
    inRepair: false,
    ...overrides
  };
}

/**
 * Classifies one instant of a task life into exactly one of the ten parts (§3.4).
 * First matching rule wins. Returns { part, unknown } where unknown flags unrecorded wait reasons.
 */
export function partOf(state) {
  const active = Boolean(state.authorActive || state.testerActive || state.runActive || state.landingActive);
  if (state.held || ["time", "budget", "day"].includes(state.lacks)) return { part: "held", unknown: false };
  if (state.personOpen || state.lacks === "person") return { part: "person", unknown: false };
  if (state.isComposite && !state.hasParts) return { part: "plan", unknown: false };
  if (!state.begun && state.unmetNeeds > 0) return { part: "need", unknown: false };
  if ((!active && state.lacks === "model") || state.agentWaitingProvider) return { part: "model", unknown: false };
  if (!active) return { part: "place", unknown: !state.waitsKnown && state.lacks !== "place" };
  if (state.authorActive && state.inRepair) return { part: "repair", unknown: false };
  if (state.authorActive) return { part: "work", unknown: false };
  if (state.testerActive || state.runActive) return { part: "test", unknown: false };
  if (state.landingActive) return { part: "land", unknown: false };
  return { part: "place", unknown: true };
}

/**
 * Pure life cutter (§4.7). Changes are sorted in stable causal order (at, order).
 * Returns { parts, segments, unknown, duration, clockError } where sum(parts) === max(0, to - from).
 */
export function cut(from, to, changes = [], seed = initialLifeState()) {
  const state = { ...seed };
  const parts = emptyParts();
  const segments = [];
  if (to < from) return { parts, segments, unknown: 0, duration: 0, clockError: true };
  if (to === from) return { parts, segments, unknown: 0, duration: 0, clockError: false };
  const ordered = changes
    .map((c, idx) => ({ ...c, _idx: idx }))
    .sort((a, b) => (a.at - b.at) || ((a.order ?? 0) - (b.order ?? 0)) || (a._idx - b._idx));
  let at = from, unknown = 0;
  for (const c of [...ordered, { at: to, set() {} }]) {
    if (c.at <= from) {
      c.set(state);
      continue;
    }
    const end = Math.min(Math.max(c.at, at), to);
    if (end > at) {
      const { part, unknown: isUnknown } = partOf(state);
      const dt = end - at;
      parts[part] += dt;
      if (isUnknown) unknown += dt;
      const prev = segments.at(-1);
      if (prev && prev.part === part && prev.unknown === isUnknown && prev.to === at) prev.to = end;
      else segments.push({ from: at, to: end, part, unknown: isUnknown });
      at = end;
    }
    c.set(state);
  }
  return { parts, segments, unknown, duration: to - from, clockError: false };
}

function segmentAt(segments, t) {
  let lo = 0, hi = segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = segments[mid];
    if (t < s.from) hi = mid - 1;
    else if (t >= s.to) lo = mid + 1;
    else return s;
  }
  return null;
}

const compareEnded = (a, b) => (b.ended - a.ended) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Deterministic elapsed-time attribution for a module or request over its child lives (§4.7).
 * Each moment belongs to the alive child that ends last, following active unsatisfied internal dependencies.
 */
export function cutComposite(from, to, children = [], internalEdges = []) {
  const parts = emptyParts();
  const segments = [];
  if (to < from) return { parts, segments, unknown: 0, duration: 0, clockError: true };
  if (to === from) return { parts, segments, unknown: 0, duration: 0, clockError: false };

  const byId = new Map();
  const edgeSet = new Set([from, to]);
  for (const child of children) {
    if (child.ended <= from || child.begun >= to) continue;
    byId.set(child.id, child);
    edgeSet.add(Math.max(from, child.begun));
    edgeSet.add(Math.min(to, child.ended));
    for (const seg of child.segments ?? []) {
      if (seg.to <= from || seg.from >= to) continue;
      edgeSet.add(Math.max(from, seg.from));
      edgeSet.add(Math.min(to, seg.to));
    }
  }
  const depsOf = new Map();
  for (const { task, needs } of internalEdges) {
    if (!byId.has(task) || !byId.has(needs)) continue;
    if (!depsOf.has(task)) depsOf.set(task, []);
    depsOf.get(task).push(needs);
  }
  const ticks = [...edgeSet].sort((a, b) => a - b);
  let unknown = 0;

  for (let i = 0; i < ticks.length - 1; i++) {
    const t0 = ticks[i], t1 = ticks[i + 1], dt = t1 - t0;
    if (dt <= 0) continue;
    const alive = [];
    for (const child of byId.values()) {
      if (child.begun <= t0 && t0 < child.ended) alive.push(child);
    }
    let part = "plan", isUnknown = false;
    if (alive.length) {
      alive.sort(compareEnded);
      let who = alive[0];
      const visited = new Set([who.id]);
      while (true) {
        const seg = segmentAt(who.segments ?? [], t0);
        if (seg?.part !== "need") break;
        const internalNeeds = (depsOf.get(who.id) ?? [])
          .map(id => byId.get(id))
          .filter(dep => dep && !visited.has(dep.id) && dep.begun <= t0 && t0 < dep.ended);
        if (!internalNeeds.length) break;
        internalNeeds.sort(compareEnded);
        who = internalNeeds[0];
        visited.add(who.id);
      }
      const chosenSeg = segmentAt(who.segments ?? [], t0);
      part = chosenSeg?.part ?? "place";
      isUnknown = Boolean(chosenSeg?.unknown);
    }
    parts[part] += dt;
    if (isUnknown) unknown += dt;
    const prev = segments.at(-1);
    if (prev && prev.part === part && prev.unknown === isUnknown && prev.to === t0) prev.to = t1;
    else segments.push({ from: t0, to: t1, part, unknown: isUnknown });
  }
  return { parts, segments, unknown, duration: to - from, clockError: false };
}
