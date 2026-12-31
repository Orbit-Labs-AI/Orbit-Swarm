export function enqueue(rows, request, now) {
  const existing = rows.find(r => r.key === request.key);
  if (existing) {
    if (existing.op !== request.op || existing.host !== request.host ||
      JSON.stringify(existing.payload) !== JSON.stringify(request.payload)) throw new Error("Outbox key used for another operation");
    return existing;
  }
  const row = { ...request, at: now, next_at: now, tries: 0, state: "queued" };
  rows.push(row);
  return row;
}

export function available(rows, host) {
  let at = 0;
  for (const row of rows) if (row.host === host) {
    if (row.state === "sending") return Infinity;
    if (row.sent != null) at = Math.max(at, row.sent + 1000);
    if (row.state === "retry") at = Math.max(at, row.next_at);
  }
  return at;
}

export function reserve(rows, host, now) {
  if (now < available(rows, host)) return null;
  const row = rows.find(r => r.host === host && ["queued", "retry"].includes(r.state) && r.next_at <= now);
  if (!row) return null;
  return Object.assign(row, { state: "sending", tries: row.tries + 1, sent: now });
}

export function result(row, response, now) {
  if (row.state !== "sending") throw new Error("Outbox attempt is no longer current");
  const { status, retry } = response;
  if (status === 429 || status === 403 && retry) {
    row.next_at = Math.max(now + 1000, retry ?? now + 60_000);
    row.state = "retry";
  } else if (status >= 200 && status < 300) {
    row.state = "done";
    row.result = response.result;
  } else if (!status || status === 408 || status >= 500) row.state = "uncertain";
  else row.state = "refused";
  return row;
}
