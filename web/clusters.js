/** The zone that stands for all those at the top for which the picture has no cluster left. */
export const REST = "*";
/** The zone directly above ID among those that HAS knows: the names of zones say it themselves. */
export function above(id, has) {
  for (let at = id.lastIndexOf("."); at > 0; at = id.lastIndexOf(".", at - 1)) if (has(id.slice(0, at))) return id.slice(0, at);
  return undefined;
}
/** Which of the zones IDS have a cluster of their own when there is room for MOST: those in which, with all that lie in them, there is the most to see. WEIGHT says how much that is in one alone. */
export function clusters(ids, weight, most) {
  if (ids.length <= most) return ids;
  const known = new Set(ids), sums = new Map(ids.map((id) => [id, 0]));
  for (const id of ids) for (let one = id; one; one = above(one, (other) => known.has(other))) sums.set(one, sums.get(one) + weight(id));
  const kept = new Set([...ids].sort((a, b) => sums.get(b) - sums.get(a) || a.length - b.length || (a < b ? -1 : 1)).slice(0, most - 1));
  return [...ids.filter((id) => kept.has(id)), REST];
}
