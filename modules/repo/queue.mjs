export function choose(queue, { repo, zone, trunk, batch = 8, protected: single, trunk_state = "green" }) {
  const groups = [], held = [], packs = new Map(), picked = new Set();
  const sorted = queue.toSorted((a, b) => a.priority - b.priority || a.at - b.at);
  for (const item of sorted) {
    if (item.zone !== zone || item.repo !== repo || item.trunk !== trunk) continue;
    const id = item.pack ?? Symbol();
    if (!packs.has(id)) packs.set(id, []);
    packs.get(id).push(item);
  }
  for (const [id, group] of packs) {
    if (group.length > batch || single && group.length > 1) {
      held.push({ group, why: group.length > batch ? "oversize" : "protected" });
      packs.delete(id);
    }
  }
  let room = single ? 1 : batch;
  while (room) {
    const next = [...packs].find(([, group]) => group.length <= room && group.every(item =>
      item.before === true && (!item.packSize || item.packSize === group.length) &&
      (trunk_state === "green" || trunk_state === "red" && item.repair) &&
      item.needs?.every(id => picked.has(id) || group.some(m => m.task === id)) !== false));
    if (!next) break;
    const [id, group] = next;
    packs.delete(id);
    groups.push(group);
    for (const item of group) picked.add(item.task);
    room -= group.length;
  }
  return { groups, held };
}

const hold = why => ({ action: "hold", why });
const prefix = n => Array.from({ length: n }, (_, i) => i);

// Replay the journal, not the checks. A key names one independent proof, even if two probes use the same tree.
function* search(n) {
  const full = yield { key: "full", indices: prefix(n) };
  if (full.result === "met") return { action: "move" };
  const only = full.failed;
  if (!only?.length) return hold("no failing condition");
  const probe = (key, indices) => ({ key, indices, only });
  const baseline = yield probe("baseline", []);
  if (baseline.result !== "met") return { action: "baseline" };
  if (only.some(id => !["real", "made shaky"].includes(full.causes?.[id]))) return hold("failure needs arbitration");

  // Keep a green left endpoint and a red right endpoint. Failures need not be monotone.
  let lo = 0, hi = n;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    const step = yield probe("prefix-" + mid, prefix(mid));
    if (step.result === "met") lo = mid;
    else hi = mid;
  }
  const culprit = hi - 1;
  const solo = yield probe("solo", [culprit]);
  if (solo.result === "unmet") return { action: "split", culprit };
  if (!lo) return hold("failure did not reproduce");
  hi = lo;
  lo = 0;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    const combo = yield probe("combo-" + mid, [...prefix(mid), culprit]);
    if (combo.result === "met") lo = mid;
    else hi = mid;
  }
  const partner = hi - 1;
  const other = yield probe("partner", [partner]);
  if (other.result !== "met") return hold("partner fails alone");
  const pair = yield probe("pair", [partner, culprit]);
  if (pair.result === "met") return { ...hold("only a larger combination failed"), combination: [...prefix(hi), culprit] };
  return { action: "split", culprit, partner };
}

export function decide(count, answers) {
  if (!count) return hold("nothing to check");
  const steps = search(count);
  let state = steps.next();
  while (!state.done) {
    const { key, only } = state.value, verdict = answers[key];
    if (!verdict) return { action: "check", ...state.value };
    if (!["met", "unmet"].includes(verdict.result) || verdict.result === "unmet" && only &&
      !verdict.failed?.some(id => only.includes(id))) return hold("inconclusive proof");
    state = steps.next(verdict);
  }
  return state.value;
}
