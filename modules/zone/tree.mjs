/** Ancestor chain from top-level zone down to zone itself: chain("core.ui.forms") => ["core", "core.ui", "core.ui.forms"]. */
export function chain(zone) {
  if (!zone) return [];
  const path = [];
  for (let id = zone; id; id = id.slice(0, Math.max(0, id.lastIndexOf(".")))) path.unshift(id);
  return path;
}

/**
 * Bounded range SQL predicate for a zone and all its descendants.
 * Outer bound [z, z + "/") lets SQLite seek on a B-tree index; inner disjunction excludes
 * sibling prefixes such as core-x (ASCII 45 < '.' 46) while excluding core0/core_x/corea (> '/' 47).
 */
export const below = (column, zone) => ({
  sql: `(${column} >= ? AND ${column} < ? AND (${column} = ? OR ${column} >= ?))`,
  values: [zone, zone + "/", zone, zone + "."]
});

/** Nearest isolated ancestor (including zone itself), or null if non-isolated. */
export function boundaryOf(hubOrTree, zone) {
  if (!zone) return null;
  const get = hubOrTree instanceof Map ? id => hubOrTree.get(id) : id => hubOrTree.tables.zone.get(id);
  const path = chain(zone);
  for (let i = path.length - 1; i >= 0; i--) {
    if (get(path[i])?.isolated) return path[i];
  }
  return null;
}

/** Effective narrowed headcount cap and isolation state walking chain(zone). */
export function limits(hubOrTree, zone) {
  const get = hubOrTree instanceof Map ? id => hubOrTree.get(id) : id => hubOrTree.tables.zone.get(id);
  let limit = null, by = null, isolated = false, isolatedBy = null;
  for (const id of chain(zone)) {
    const row = get(id);
    if (!row) continue;
    if (row.most != null && (limit === null || row.most < limit)) {
      limit = row.most;
      by = id;
    }
    if (row.isolated && !isolated) {
      isolated = true;
      isolatedBy = id;
    }
  }
  return { limit, by, isolated, isolatedBy };
}

/** Effective zone goal walking from zone up to root; skips guard-held rows for non-owners. */
export function goalOf(hubOrTree, zone, { owner = true } = {}) {
  if (!zone) return undefined;
  const get = hubOrTree instanceof Map ? id => hubOrTree.get(id) : id => hubOrTree.tables.zone.get(id);
  const path = chain(zone);
  for (let i = path.length - 1; i >= 0; i--) {
    const row = get(path[i]);
    if (row && row.goal && (!row.held || owner)) return row.goal;
  }
  return undefined;
}
