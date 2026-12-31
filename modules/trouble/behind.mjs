/** Dependency hierarchy (stands), root-cause correlation, suspected causes, manual links and release. */

export const STANDS_RANK = Object.freeze({
  task: 0,
  check: 0,
  run: 1,
  session: 1,
  kit: 1,
  account: 2,
  env: 3,
  harness: 3,
  repo: 4,
  provider: 5,
  service: 5,
  front: 5,
  line: 5,
  net: 6,
  store: 7,
  site: 7,
  module: 7,
  expect: 7,
  machine: 8
});

export const LATE_ROOT_WINDOW_MS = 2 * 60_000;
export const REASSESS_DELAY_MS = 2 * 60_000;
export const MAX_STANDS_DEPTH = 6;

const NOT_NETWORK_CODES = new Set(["signed.out", "credit.empty", "empty", "forbidden", "declined", "denied"]);

export function kindOfThing(thing) {
  if (typeof thing !== "string" || !thing) return "";
  return thing.split("/", 1)[0];
}

export function rankOfKind(kind) {
  return Object.hasOwn(STANDS_RANK, kind) ? STANDS_RANK[kind] : STANDS_RANK.repo;
}

/** Validate a module's declared stands edges at startup so dependency chains can never form a circle. */
export function validateStands(fromKind, toKinds) {
  const fromRank = rankOfKind(fromKind);
  for (const target of toKinds) {
    const targetKind = kindOfThing(target) || target;
    const toRank = rankOfKind(targetKind);
    if (toRank <= fromRank) {
      throw new Error(`invalid stands: ${fromKind} (rank ${fromRank}) cannot stand on ${targetKind} (rank ${toRank})`);
    }
  }
}

export function sameBoundary(a, b) {
  if (!a || !b) return false;
  return a.hub === b.hub &&
    (a.zone ?? "") === (b.zone ?? "") &&
    (a.person ?? "") === (b.person ?? "") &&
    (a.scope ?? "zone") === (b.scope ?? "zone");
}

function isActive(row) {
  return row && row.solved == null && row.state !== "solved" && row.state !== "left";
}

function resolveRootId(startId, byId) {
  let cur = byId.get(startId);
  const seen = new Set();
  while (cur && cur.behind != null && !seen.has(cur.id)) {
    seen.add(cur.id);
    const parent = byId.get(cur.behind);
    if (!isActive(parent) || !sameBoundary(cur, parent)) break;
    cur = parent;
  }
  return cur?.id ?? startId;
}

/** Walk stands dependencies breadth-first (nearest first, depth <= 6) to find all dependency things. */
export function dependencyChain(thing, standsResolver) {
  const visited = new Set([thing]);
  const ordered = [];
  let frontier = [{ thing, depth: 0 }];
  while (frontier.length) {
    const next = [];
    for (const { thing: cur, depth } of frontier) {
      if (depth >= MAX_STANDS_DEPTH) continue;
      const curRank = rankOfKind(kindOfThing(cur));
      const deps = standsResolver?.(cur) ?? [];
      for (const dep of deps) {
        if (!dep || visited.has(dep)) continue;
        if (rankOfKind(kindOfThing(dep)) <= curRank) continue;
        visited.add(dep);
        ordered.push(dep);
        next.push({ thing: dep, depth: depth + 1 });
      }
    }
    frontier = next;
  }
  return ordered;
}

/**
 * Find the root active trouble explaining `trouble` within the same writer and visibility boundary.
 * Respects explicit `apart` veto.
 */
export function findBehind(trouble, openTroubles, standsResolver) {
  if (!trouble || trouble.apart) return null;
  const active = openTroubles.filter(isActive);
  const byId = new Map(active.map(r => [r.id, r]));
  const byThing = new Map();
  for (const row of active) {
    if (row.id === trouble.id || !sameBoundary(trouble, row)) continue;
    if (!byThing.has(row.thing)) byThing.set(row.thing, row);
  }
  const deps = dependencyChain(trouble.thing, standsResolver);
  for (const dep of deps) {
    const hit = byThing.get(dep);
    if (hit) return resolveRootId(hit.id, byId);
  }
  return null;
}

/**
 * When an upstream root opens up to two minutes after symptoms, collect matching active symptoms
 * and repoint their descendants within the same boundary.
 */
export function collectLateSymptoms(root, openTroubles, standsResolver, { windowMs = LATE_ROOT_WINDOW_MS } = {}) {
  if (!isActive(root)) return [];
  const active = openTroubles.filter(isActive);
  const collected = new Set();
  for (const row of active) {
    if (row.id === root.id || row.apart || !sameBoundary(root, row)) continue;
    if (row.first < root.first - windowMs) continue;
    const deps = dependencyChain(row.thing, standsResolver);
    if (deps.includes(root.thing)) collected.add(row.id);
  }
  // Also repoint any descendants currently behind one of the collected symptoms.
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of active) {
      if (row.id === root.id || row.apart || collected.has(row.id) || !sameBoundary(root, row)) continue;
      if (row.behind != null && collected.has(row.behind)) {
        collected.add(row.id);
        grew = true;
      }
    }
  }
  return [...collected];
}

/**
 * Validate manual `trouble join <child> <parent>`:
 * both active, same home and visibility boundary, no self-link, no cycle through descendants.
 */
export function planManualJoin(childId, parentId, openTroubles) {
  const byId = new Map(openTroubles.map(r => [r.id, r]));
  const child = byId.get(childId), parent = byId.get(parentId);
  if (!child || !parent) return { ok: false, code: "missing", error: "trouble not found" };
  if (!isActive(child) || !isActive(parent)) return { ok: false, code: "state", error: "both troubles must be active" };
  if (!sameBoundary(child, parent)) return { ok: false, code: "right", error: "troubles belong to different visibility domains or homes" };
  if (child.id === parent.id) {
    return { ok: false, code: "clash", error: `${child.id} can't stand behind ${parent.id}: ${parent.id} stands behind ${child.id}` };
  }
  // Walk up from parent to detect cycles (if parent already stands behind child)
  let cur = parent;
  const seen = new Set();
  while (cur && cur.behind != null && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.behind === child.id) {
      return { ok: false, code: "clash", error: `${child.id} can't stand behind ${parent.id}: ${parent.id} stands behind ${child.id}` };
    }
    cur = byId.get(cur.behind);
  }
  const rootId = resolveRootId(parent.id, byId);
  const repointIds = [];
  for (const row of openTroubles) {
    if (isActive(row) && row.behind === child.id && row.id !== rootId && sameBoundary(row, parent)) {
      repointIds.push(row.id);
    }
  }
  return { ok: true, rootId, repointIds };
}

/** Plan release of all symptoms waiting behind a recovered or put-aside root. */
export function planRelease(rootId, openTroubles, now) {
  const released = [];
  for (const row of openTroubles) {
    if (row.solved == null && row.behind === rootId) {
      released.push({
        id: row.id,
        reassessAt: now + REASSESS_DELAY_MS
      });
    }
  }
  return released;
}

/**
 * Detect suspected upstream causes (suggestion only; never suppresses automatically):
 * - Two unreachable providers/hosts on one machine within 30 s -> suspected net/MACHINE
 * - Three distinct dependents of the same class within 60 s sharing a stands dependency -> suspected common root
 * Authentication, billing and policy failures are excluded from network suspicion.
 */
export function detectSuspectedCause(recentFaults, standsResolver, now) {
  const suggestions = [];
  // 1. Two unreachable hosts on one machine within 30 s
  const byMachine = new Map();
  for (const f of recentFaults) {
    if (now - f.at > 30_000) continue;
    if (NOT_NETWORK_CODES.has(f.code)) continue;
    if (!["network", "provider"].includes(f.class)) continue;
    const machine = f.machine ?? "here";
    if (!byMachine.has(machine)) byMachine.set(machine, new Set());
    byMachine.get(machine).add(f.thing);
  }
  for (const [machine, hosts] of byMachine) {
    if (hosts.size >= 2) {
      suggestions.push({ kind: "net.away", thing: `net/${machine}`, dependents: [...hosts] });
    }
  }
  // 2. Three distinct dependents with the same class in 60 s sharing a stands parent
  const byClassParent = new Map();
  for (const f of recentFaults) {
    if (now - f.at > 60_000) continue;
    if (NOT_NETWORK_CODES.has(f.code)) continue;
    const deps = standsResolver?.(f.thing) ?? [];
    for (const parent of deps) {
      const key = `${f.class}|${parent}`;
      if (!byClassParent.has(key)) byClassParent.set(key, { class: f.class, thing: parent, dependents: new Set() });
      byClassParent.get(key).dependents.add(f.thing);
    }
  }
  for (const entry of byClassParent.values()) {
    if (entry.dependents.size >= 3) {
      suggestions.push({ kind: "common.dependency", class: entry.class, thing: entry.thing, dependents: [...entry.dependents] });
    }
  }
  return suggestions;
}

export const active = "solved IS NULL AND era IS NULL";

export const find = (hub, cause) => hub.tables.trouble.first(`WHERE ${active} AND hub=? AND cause=?`, hub.ledger?.id ?? "here", cause);

export const nameOf = (ref, type) => ref?.startsWith(type + "/") ? ref.slice(type.length + 1) : undefined;

export function standsResolver(hub) {
  return thing => {
    const slash = String(thing ?? "").indexOf("/");
    const kind = slash > 0 ? thing.slice(0, slash) : thing;
    const id = slash > 0 ? thing.slice(slash + 1) : "";
    const deps = [];
    for (const mod of Object.values(hub.modules)) {
      const fn = mod.stands?.[kind];
      if (typeof fn === "function") {
        for (const d of fn(hub, id) ?? []) if (d && !deps.includes(d)) deps.push(d);
      }
    }
    if (kind === "provider" || kind === "service") {
      const at = id.indexOf("@");
      const machine = at > 0 ? id.slice(at + 1) : "here";
      if (!deps.includes("net/" + machine)) deps.push("net/" + machine);
    }
    if (kind === "net") {
      const machine = id || "here";
      if (!deps.includes("machine/" + machine)) deps.push("machine/" + machine);
    }
    return deps;
  };
}

export function upstream(hub, row) {
  if (row.apart) return null;
  const stands = standsResolver(hub), chain = dependencyChain(row.thing, stands);
  if (!chain.length) return null;
  const rows = hub.tables.trouble.all(`WHERE ${active} AND thing IN (SELECT value FROM json_each(?))
    AND hub=? AND zone IS ? AND person IS ? AND scope=?`, JSON.stringify(chain), row.hub, row.zone, row.person, row.scope);
  for (const id of new Set(rows.map(t => t.behind))) {
    if (id != null) rows.push(hub.tables.trouble.get(id));
  }
  return findBehind(row, rows, stands);
}

export function symptoms(hub, row) {
  if (!rankOfKind(kindOfThing(row.thing))) return [];
  const recent = hub.tables.trouble.all(`WHERE ${active} AND hub=? AND zone IS ? AND person IS ? AND scope=?
    AND first BETWEEN ? AND ?`, row.hub, row.zone, row.person, row.scope, row.first - LATE_ROOT_WINDOW_MS, row.first);
  const ids = collectLateSymptoms(row, recent, standsResolver(hub));
  if (!ids.length) return ids;
  const earlier = hub.store.all(`SELECT id FROM trouble WHERE ${active} AND behind IN (SELECT value FROM json_each(?))
    AND apart=0 AND first<?`, JSON.stringify(ids), row.first - LATE_ROOT_WINDOW_MS);
  return ids.concat(earlier.map(child => child.id));
}

export function onThing(hub, thing) {
  const owner = hub.ledger?.id ?? "here";
  const direct = hub.tables.trouble.first(`WHERE ${active} AND thing=? AND hub=?`, thing, owner);
  if (direct) return direct;
  const id = upstream(hub, { id: -1, thing, hub: owner, zone: null, person: "user", scope: "zone" });
  return id == null ? null : hub.tables.trouble.get(id);
}
