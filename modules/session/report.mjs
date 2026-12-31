const pair = (a, b) => a[0] - b[0] || a[1] - b[1];
const limit = 64 * 1024;

function combine(first, more) {
  const result = { ...first, ...Object.fromEntries(Object.entries(more).filter(([, v]) => v !== undefined)), lo: first.lo };
  if (typeof first.said === "string" && typeof more.said === "string") result.said = first.said + more.said;
  for (const key of ["turns", "odd"]) result[key] = (first[key] ?? 0) + (more[key] ?? 0);
  for (const key of ["used", "states", "faults"]) result[key] = [...first[key] ?? [], ...more[key] ?? []];
  for (const key of ["from", "heard", "openedSkills"]) result[key] = [...new Set([...first[key] ?? [], ...more[key] ?? []])];
  const windows = new Map();
  for (const row of [...first.limits ?? [], ...more.limits ?? []]) windows.set(row.window, row);
  result.limits = [...windows.values()];
  return result;
}

function fits(row, cap) {
  return !(row.states?.length > 200 || row.faults?.length > 32 || Buffer.byteLength(JSON.stringify(row)) > Math.min(cap, limit));
}

// The flight is frozen bytes, even if a reconnect has to send the same range many times.
export function enqueue(shift, sample, cap = limit) {
  const queue = shift.report ?? { flight: null, pending: null, n: shift.told ?? 0 };
  if (queue.final) throw Error("shift already ended");
  const n = queue.n + 1;
  const { session, task, slot, epoch, lease } = shift;
  const delta = { ...sample, v: 1, session, task, slot, epoch, lease, shift: shift.n, lo: n, n, final: !!sample.final };
  if (queue.pending && (queue.pending.said?.ref != null || delta.said?.ref != null)) return false;
  const row = queue.pending ? combine(queue.pending, delta) : delta;
  if (!fits(row, cap)) return false;
  const next = { ...queue, n, final: row.final };
  if (queue.flight) next.pending = row;
  else next.flight = JSON.stringify(row);
  shift.report = next;
  return true;
}

export function acknowledge(shift, [number, n]) {
  const q = shift.report;
  if (number !== shift.n || !q?.flight || JSON.parse(q.flight).n !== n) return false;
  shift.report = { ...q, flight: q.pending ? JSON.stringify(q.pending) : null, pending: null };
  shift.told = n;
  return true;
}

export function receive(session, row, machine, apply) {
  if (!machine || session.machine !== machine) throw Error("unverified report machine");
  if (row.session !== (session.name ?? session.session) || row.lease !== session.lease ||
      row.slot !== session.slot || row.task !== session.task || JSON.stringify(row.epoch) !== JSON.stringify(session.epoch)) {
    throw Error("unverified report assignment");
  }
  if (row.v !== 1 || ![row.shift, row.lo, row.n].every(n => Number.isSafeInteger(n) && n > 0) ||
      row.lo > row.n || typeof row.final !== "boolean" || !fits(row, limit)) throw Error("invalid report range");
  const end = [row.shift, row.n], last = session.reported ?? [0, 0];
  if (pair(end, last) <= 0) return { ack: end };
  const next = session.reportedFinal || !last[0] ? [last[0] + 1, 1] : [last[0], last[1] + 1];
  if (row.shift > session.shift || pair([row.shift, row.lo], next) !== 0) return { next };
  apply(row);
  session.reported = end;
  session.reportedFinal = row.final;
  return { ack: end };
}
