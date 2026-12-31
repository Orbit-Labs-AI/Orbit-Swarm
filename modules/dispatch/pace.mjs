const minute = 60_000, hour = 60 * minute;
const clamp = value => Math.max(0, Math.min(1, value));

export function samples(records) {
  const values = records.slice(-500), n = values.length + 8;
  const pair = (key, mean) => {
    let sum = 8 * mean, squares = 8 * (1 + mean * mean);
    for (const row of values) { sum += row[key]; squares += row[key] ** 2; }
    return [sum / n, Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2))];
  };
  return { memory: pair("memory", 1), cores: pair("cores", .5), n };
}

function count(room, [mean, spread], factor) {
  if (!(room > 0) || !(mean > 0)) return 0;
  const b = spread * factor;
  return Math.floor((2 * room / (b + Math.sqrt(b * b + 4 * mean * room))) ** 2);
}

export function machine(resource, { running = 0, runs = {}, waiting = false } = {}) {
  const { load, have, most, free } = resource, k = load.there ? .1 : .05;
  const available = (key, factor) => Math.min(most?.[key] ?? Infinity,
    have[key] * (factor - k) - (load.others[key] ?? 0)) - (runs[key] ?? 0);
  const n = Math.min(count(available("memory", .94), load.each.memory, 2.3),
    count(available("cores", 1), load.each.cores, 1));
  const cap = load.hot ? Math.floor(n / 2) : n;
  if (load.battery < .2) return 0;
  return waiting || free.memory < .18 * have.memory || load.battery < .4 ? Math.min(cap, running) : cap;
}

export function width(old, now, { busy, empty, shut, recovering, probe, running = 0, clean, resets } = {}) {
  const w = { places: 4, ...old };
  if (empty) {
    w.pause = Math.min(5 * hour, (w.pause ?? 15 * minute) * 2);
    w.until = resets ?? now + w.pause;
  }
  if (shut && probe) return w;
  if (recovering && busy) {
    w.ceiling = Math.min(w.ceiling ?? Infinity, Math.max(1, running));
    w.clean = 0;
  } else if (busy && !probe) {
    if (w.refused == null || now - w.refused >= minute) {
      w.places = Math.max(1, Math.floor(w.places / 2));
      w.refused = now;
    }
    w.since = null;
  } else if (clean && w.ceiling != null && ++w.clean >= 2) {
    delete w.ceiling;
    delete w.clean;
  }
  if (busy || running < w.places || w.ceiling != null || empty) w.since = null;
  else if (w.since == null) w.since = now;
  else if (now - w.since >= 10 * minute) { w.places++; w.since = now; }
  return w;
}

export function account(resource, now, { priority, what, headStart = .2, keepBack = .05, waking = false } = {}) {
  const { windows, width: w, slice, most = {} } = resource, urgent = priority === 0 || what === "lead";
  const reserve = urgent ? 0 : keepBack;
  let until = 0, scarcity = 0;
  let places = Math.min(w?.places ?? 4, resource.have?.jobs ?? Infinity, w?.ceiling ?? Infinity, most?.jobs ?? Infinity);
  if (resource.same || slice) places = Math.min(places, slice?.until > now ? slice.jobs ?? 0 : 0);
  if (resource.gate || resource.state && resource.state !== "ready") places = 0;
  if (w?.until > now) until = Math.max(until, w.until);
  if (!waking && w?.next > now) until = Math.max(until, w.next);
  for (const { name, span, used, resets, estimated } of windows ?? []) {
    if (resets != null && resets <= now) continue;
    const cap = most?.[name] ?? (span === 168 ? most?.week : span === 24 ? most?.day : undefined);
    const long = span > 24 && resets != null;
    const elapsed = long ? clamp(1 - (resets - now) / (span * hour)) : 1;
    const paceLine = headStart + (1 - headStart) * elapsed;
    if (used >= 1 || used >= cap || used > 1 - reserve || (estimated && !urgent && used >= 1 - reserve)) {
      until = Math.max(until, resets ?? Infinity);
    } else if (long && !urgent && (estimated ? used >= paceLine : used > paceLine)) {
      const target = Math.max(now + 60_000, resets - span * hour * (1 - used) / (1 - headStart));
      until = Math.max(until, target);
    }
    if (long) scarcity = Math.max(scarcity, clamp((used - elapsed) / Math.max(.02, headStart * (1 - elapsed))));
  }
  return { places: until > now || !Number.isFinite(places) ? 0 : places, scarcity, until: until || undefined };
}
