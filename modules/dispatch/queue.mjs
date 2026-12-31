export function capacityOf(resource) {
  const most = {}, free = {};
  for (const [key, amount] of Object.entries(resource.have)) {
    const total = key === "ports" ? amount[1] - amount[0] + 1 : amount;
    most[key] = Math.min(total, resource.most?.[key] ?? total);
    // A new reservation cannot add capacity back to an earlier measurement.
    free[key] = Math.min(most[key], (resource.free?.[key] ?? total) + (resource.load?.measured?.[key] ?? 0));
  }
  return { most, free };
}

export function estimate(memory, peaks) {
  if (peaks.length < 5) return memory;
  const recent = peaks.slice(-20).sort((a, b) => a - b);
  return Math.min(memory, 1.2 * recent[Math.ceil(.95 * recent.length) - 1]);
}

export function fits(request, capacity) {
  for (const key in request) if (request[key] > (capacity[key] ?? 0)) return false;
  return true;
}

export function minus(capacity, request) {
  const left = { ...capacity };
  for (const key in request) left[key] = (left[key] ?? 0) - request[key];
  return left;
}

export function next(waits, capacity, runs, now) {
  const [head, ...rest] = waits.toSorted((a, b) => (b.start != null) - (a.start != null) || a.ahead - b.ahead);
  if (!head) return {};
  const live = at => runs.filter(r => r.latest == null || r.latest <= now || r.latest > at);
  function room(active) {
    const alone = active.some(r => r.alone);
    const left = active.reduce((free, r) => minus(free, r.request), capacity);
    return w => !alone && !(w.alone && active.length) && fits(w.request, left);
  }
  const fitsNow = room(runs);
  if (fitsNow(head)) return { grant: head, head, start: head.start };
  let start = head.start;
  if (start == null) {
    const ends = runs.map(r => r.latest).filter(at => Number.isFinite(at) && at > now).sort((a, b) => a - b);
    start = ends.find(at => room(live(at))(head));
  }
  const left = start == null ? null : live(start);
  if (start != null && (start <= now || !room(left)(head))) return { head, start, blocked: true };
  // Predictions fill or rank safe gaps only; head commitments always reserve original amounts.
  let grant, backfilled = false;
  for (const w of rest) {
    const fullFits = fitsNow(w);
    const key = w.memKey ?? "memory";
    const safeGap = start != null && w.limit != null && now + w.limit <= start;
    let predictedFits = false;
    if (!fullFits && safeGap && w.predicted != null && w.request[key] != null && w.predicted < w.request[key]) {
      predictedFits = fitsNow({ ...w, request: { ...w.request, [key]: w.predicted } });
    }
    if (!fullFits && !predictedFits) continue;
    if (start != null && !safeGap && !room([...left, w])(head)) continue;
    if (!grant || w.predicted != null && grant.predicted != null && w.predicted < grant.predicted) {
      grant = w;
      backfilled = !fullFits && predictedFits;
    }
  }
  return { grant, head, start, ...(backfilled && { backfilled: true }) };
}
