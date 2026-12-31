import { parentPort, workerData } from "node:worker_threads";
import { adapter } from "../../harness/index.mjs";
import { safeMessage } from "../../core/guard.mjs";

const { names, allowed, personal, query, read, dirs } = workerData;
const start = performance.now(), rows = [], candidates = [];
const wanted = String(query.words ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
const expired = () => performance.now() - start > 4500;
let damaged = 0, frontier = null, more = false;
for (const harness of names) {
  const api = adapter(null, harness), dir = dirs?.[harness];
  const bound = allowed.filter(t => t.harness === harness);
  if (personal && !query.agent) {
    for (const meta of await api.talks({ since: query.since, dir })) {
      const link = bound.find(t => t.id === meta.id);
      candidates.push({ ...meta, harness, agent: link?.agent });
    }
  } else candidates.push(...bound);
  if (expired()) { more = true; break; }
}
for (const t of candidates.sort((a, b) => b.at - a.at)) {
  if (read && t.id !== query.id || query.agent && t.agent !== query.agent) continue;
  if (expired() || rows.length >= query.limit) { more = true; break; }
  frontier = t.at;
  const info = { id: t.id, harness: t.harness, title: safeMessage(t.title ?? t.id), at: t.at, agent: t.agent,
    ...(personal && t.cwd && { cwd: t.cwd }) };
  if (!read && !wanted.length) { rows.push(info); continue; }
  const hits = [], opts = { from: read ? query.from : 0, dir: dirs?.[t.harness], file: t.file,
    damaged: n => { damaged += n; } };
  for await (const part of adapter(null, t.harness).spoken(t.id, opts)) {
    if (expired()) { more = true; break; }
    const text = safeMessage(part.text) ?? "", low = text.toLowerCase();
    if (!read && !wanted.every(w => low.includes(w))) continue;
    const from = read ? 0 : Math.max(0, low.indexOf(wanted[0]) - 100);
    hits.push({ n: part.n, at: part.at, who: part.who, text: text.slice(from, from + (read ? 16000 : 600)) });
    if (hits.length >= (read ? query.limit : 5)) { more = true; break; }
  }
  if (read || hits.length) rows.push({ ...info, hits });
  if (read) break;
}
parentPort.postMessage({ rows, damaged, frontier, more });
