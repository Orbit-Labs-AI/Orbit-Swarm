import { createHash, randomUUID } from "node:crypto";
import { digest } from "../../core/call.mjs";
import { access, allows, fail, local, through } from "../../core/rights.mjs";
import { control, receiptKey } from "./archive.mjs";
import { selectContext } from "./selection.mjs";

const filters = ["zone", "task", "actor", "ref", "kind", "thread"];
const scopeOf = args => Object.fromEntries(filters.filter(k => args[k] != null).map(k => [k, args[k]]));
const fits = (item, filter) => Object.entries(filter).every(([key, value]) => item[key] === value);
const has = (vector, row) => (vector[row.source] ?? 0) >= row.n;

export function status(hub) {
  const state = control(hub);
  return { v: 1, session_id: state?.board ?? null, active: !!state?.active, epoch: state?.epoch ?? 0,
    since: state?.boundaries[0]?.at ?? null,
    gaps: state?.boundaries.flatMap(({ active, at }, i, boundaries) =>
      active ? [] : [{ from: at, until: boundaries[i + 1]?.at ?? null }]) ?? [] };
}

function cursorStore(hub, caller, state, access) {
  const map = hub.live.historyCursors ??= new Map();
  // Other agents can change state on every turn. Bind positions to this reader's
  // effective rights, then recheck the actual projected prefix before advancing.
  const scope = digest([caller.name, caller.person, caller.end, caller.as, caller.trust, caller.boundary,
    caller.role, caller.session, access.all, access.global, access.shelf, [...access.names].sort(),
    [...access.reach].sort(), [...access.blockedZones ?? []].sort(), state.board, state.epoch, state.active,
    hub.peer?.own?.generation, hub.live.erasure]);
  return {
    read(token) {
      const prior = map.get(token);
      if (prior?.scope === scope) return prior;
    },
    issue(data) {
      if (map.size >= 8192) map.delete(map.keys().next().value);
      const token = randomUUID();
      map.set(token, { ...data, scope });
      return token;
    }
  };
}

// 通过 Swarm 的受限 SQL 窗口再次检查对象和版本，对外不公开账本位置。
export function reader(hub, who) {
  const a = access(hub, who), w = through(hub, who);
  const cache = new Map();
  function object(table, id) {
    const ref = table + "/" + id;
    if (!cache.has(ref)) cache.set(ref, w.tables[table]?.get(id));
    return cache.get(ref);
  }
  function visible(row) {
    if (!row?.payload || who.revoked || who.trust === "outside") return;
    if (row.zone && !allows(a, "see", row.zone)) return;
    const [table, word] = row.ref.split("/");
    const task = row.task && object("task", row.task);
    if (row.task && (!task || task.held || task.era && !a.all)) return;
    const item = { id: row.id, kind: row.kind, actor: row.actor, zone: row.zone, task: row.task,
      ref: row.ref, version: row.version, links: [], data: {}, summary: "", binding: null,
      partial: false, ...JSON.parse(row.payload) };
    if ((who.role === "verify" || task?.verifier === who.name) && who.name !== row.actor &&
        (/^(contribution|execution|input|verdict)\./.test(item.kind) || item.kind === "check.judged")) return;
    if (table === "message") {
      const m = object(table, Number(word));
      if (!m || m.held || !["open","done"].includes(m.state) || m.era && !a.all) return;
      if (["message.sent","baseline.message"].includes(item.kind)) {
        const shown = w.row(row.ref, who);
        if (!shown?.text || shown.replaced) return;
        item.summary = shown.text;
      }
    } else if (table === "artifact") {
      const artifact = object(table, Number(word));
      if (!artifact || artifact.gone || artifact.held || artifact.era && !a.all) return;
      const v = w.store.get("SELECT erased,cause FROM version WHERE entry=? AND n=?", Number(word), row.version);
      if (!v || v.erased || v.cause === "guard") return;
    } else if (table === "session") {
      if (!object(table, word) || !a.all && !a.names.has(word) && !allows(a, "work", row.zone ?? "*")) return;
    } else if (table !== "task") {
      if (!["checks","proof","run","verdict"].includes(table) || !object(table, Number(word))) return;
    } else if (!task) return;
    if (item.kind.startsWith("input.") && !a.all && row.actor !== who.name) return;
    if (item.kind.startsWith("execution.") && !a.all && row.actor !== who.name &&
        !allows(a, "work", row.zone ?? "*")) return;
    return item;
  }
  return { a, w, visible, object };
}

function linkProjection(entry, ids) {
  const links = entry.links.filter(link => ids.has(link.target));
  const partial = links.length !== entry.links.length;
  if (partial && entry.kind.startsWith("input.")) {
    entry.data.items = entry.data.items.filter(item => ids.has(item.id));
    delete entry.data.digest;
  }
  return { ...entry, links, ...(partial && { partial: true }) };
}

function lastAt(list, n) {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid].n <= n) lo = mid + 1;
    else hi = mid;
  }
  return list[lo - 1]?.id;
}

// seen 只约束副本展示顺序，不能生成业务上的 cites/received 关系。
export function order(batches) {
  const bySource = new Map(), children = new Map(), remaining = new Map();
  for (const row of batches) {
    if (!bySource.has(row.source)) bySource.set(row.source, []);
    bySource.get(row.source).push(row);
  }
  for (const list of bySource.values()) list.sort((a, b) => a.n - b.n);
  let ready = [];
  for (const batch of batches) {
    const parents = [];
    for (const [source, n] of Object.entries(batch.seen)) {
      const list = bySource.get(source), prior = list && lastAt(list, n);
      if (!prior) continue;
      if (!children.has(prior)) children.set(prior, []);
      children.get(prior).push(batch);
      parents.push(prior);
    }
    batch.parents = parents.sort();
    remaining.set(batch.id, parents.length);
    if (!parents.length) ready.push(batch);
  }
  const rows = [];
  while (ready.length) {
    const next = [];
    ready.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    for (const batch of ready) {
      rows.push(batch);
      for (const child of children.get(batch.id) ?? []) {
        const left = remaining.get(child.id) - 1;
        remaining.set(child.id, left);
        if (!left) next.push(child);
      }
    }
    ready = next;
  }
  if (rows.length !== batches.length) throw fail(409, "inconsistent history dependencies");
  return rows;
}

function collect(hub, view, cut, scope) {
  const selected = new Map(), ids = new Set();
  const keys = filters.filter(k => scope[k] != null);
  const where = ["payload IS NOT NULL", ...keys.map(k => k + "=?")].join(" AND ");
  for (const row of hub.store.each("SELECT * FROM history_entry WHERE " + where + " ORDER BY batch,ordinal",
    ...keys.map(k => scope[k]))) {
    if (!has(cut, row)) continue;
    const item = view.visible(row);
    if (!item) continue;
    ids.add(item.id);
    if (!selected.has(row.batch)) selected.set(row.batch, []);
    selected.get(row.batch).push(item);
  }
  const batches = [];
  for (const [id, items] of selected) {
    const { source, n, seen } = hub.tables.history_batch.get(id);
    batches.push({ id, source, n, seen: JSON.parse(seen), entries: items.map(e => linkProjection(e, ids)) });
  }
  return order(batches);
}

function narrow(hub, rows, filter) {
  if (!Object.keys(filter).length) return rows;
  const { thread, ...other } = filter;
  const ids = new Set(), selected = [];
  for (const row of rows) {
    const entries = row.entries.filter(e => fits(e, other) && (thread == null || hub.tables.history_entry.get(e.id).thread === thread));
    if (!entries.length) continue;
    for (const item of entries) ids.add(item.id);
    selected.push({ ...row, entries });
  }
  for (const row of selected) row.entries = row.entries.map(e => linkProjection(e, ids));
  return order(selected);
}

// An authorization change can remove fields while leaving every entry ID intact.
function fingerprint(rows) {
  const hash = createHash("sha256");
  for (const { id, parents, entries } of rows) hash.update(JSON.stringify([id, parents, entries]));
  return hash.digest("base64url");
}

function after(rows) {
  const end = new Set();
  for (const row of rows) {
    for (const parent of row.parents) end.delete(parent);
    end.add(row.id);
  }
  return [...end].sort();
}

// Receipts stay opaque. Compact the join of the supplied and observed frontiers
// only when the issuing Hub has evidence that one dominates the other.
function merge(hub, supplied = [], selected = []) {
  const rows = [...new Set([...supplied, ...selected])].map(id => hub.tables.history_batch.get(id));
  const covered = new Map();
  for (const row of rows) for (const [source, n] of Object.entries(JSON.parse(row.seen)))
    covered.set(source, Math.max(covered.get(source) ?? 0, n));
  return rows.filter(row => row.n > (covered.get(row.source) ?? 0)).map(row => row.id).sort();
}

export function caughtUp(hub, tokens) {
  if (!tokens) return true;
  if (!Array.isArray(tokens) || tokens.some(id => typeof id !== "string")) throw fail(400, "invalid commit receipt");
  return tokens.every(id => !!hub.tables.history_batch.get(id));
}

function resolve(hub, view, ref, version) {
  if (typeof ref !== "string" || !ref) throw fail(400, "missing history reference");
  let entry = view.visible(hub.tables.history_entry.get(ref));
  if (!entry && version != null) {
    for (const row of hub.store.each(`SELECT e.* FROM history_entry e JOIN history_batch b ON e.batch=b.id
        WHERE e.ref=? AND e.version=? AND e.payload IS NOT NULL AND e.kind NOT LIKE 'contribution.%'
        ORDER BY b.stamp DESC,e.source DESC,e.n DESC,e.ordinal DESC`, ref, /^\d+$/.test(version) ? Number(version) : version)) {
      entry = view.visible(row);
      if (entry) break;
    }
  }
  if (!entry || version != null && String(entry.version) !== String(version)) throw fail(404, "no visible history entry");
  const ids = new Set(entry.links.map(l => l.target).filter(id => view.visible(hub.tables.history_entry.get(id))));
  return linkProjection(entry, ids);
}

export function project(hub, who, method, args = {}) {
  if (!who?.name && who?.owner) who = local;
  const info = status(hub), state = control(hub);
  if (args.session_id && args.session_id !== info.session_id) throw fail(409, "different shared session");
  if (method === "status") return caughtUp(hub, args.after) ? info : { ...info, status: "pending" };
  if (!state) throw fail(409, "shared history is not enabled");
  const ledger = hub.ledger ?? hub.localLedger;
  if (!ledger || ledger.picture.dirty || hub.live.pendingWipes) throw fail(503, "history is recovering");
  if (!caughtUp(hub, args.after)) return { ...info, status: "pending" };
  const view = reader(hub, who), cursors = cursorStore(hub, who, state, view.a);
  if (args.task && /^T\d+$/.test(args.task))
    args = { ...args, task: hub.handles.get("task").find(view.w, args.task)?.id ?? args.task };
  const frontier = tokens => merge(hub, args.after, tokens);
  if (method === "receipt") {
    const end = who.end ?? who.device ?? ledger.name;
    if (!args.key) throw fail(400, "missing submission key");
    const lookup = key => hub.store.get("SELECT id FROM history_batch WHERE receipt=?", receiptKey(end, who.name, key));
    const row = lookup(args.key) ?? (args.key.startsWith("once:") ? null : lookup("once:" + args.key));
    return row ? { ...info, status: "confirmed", commit_id: row.id, after: frontier([row.id]) } : { ...info, status: "pending" };
  }
  if (method === "get") {
    const entry = resolve(hub, view, args.ref, args.version);
    return { ...info, entry, after: frontier([hub.tables.history_entry.get(entry.id).batch]) };
  }
  const cut = ledger.vector();
  if (method === "context") {
    if (!info.active) throw fail(409, "history is paused");
    const selected = selectContext(hub, view, who, args);
    return { ...info, ...selected, after: frontier(selected.after) };
  }
  const filter = method === "list" || method === "snapshot" ? scopeOf(args) : {};
  let scope = {}, at = cut, start = 0, previous;
  const reset = { ...info, status: "reset" };
  if (method === "changes" || method === "list") {
    previous = cursors.read(method === "list" ? args.at : args.cursor);
    if (!previous || previous.type !== "cut") return reset;
    scope = previous.filter;
    if (method === "list") {
      at = previous.cut;
      if (args.page) {
        const page = cursors.read(args.page);
        if (page?.type !== "page" || page.at !== args.at || page.match !== digest(filter)) return reset;
        start = page.start;
      }
    }
  }
  let rows = collect(hub, view, at, method === "snapshot" ? filter : scope);
  if (previous && previous.visible !== fingerprint(rows.filter(row => has(previous.cut, row)))) return reset;
  if (method === "list") rows = narrow(hub, rows, filter);
  if (method === "slice") {
    const entries = rows.flatMap(r => r.entries);
    const ids = new Set([resolve(hub, view, args.ref).id]);
    for (let i = entries.length - 1; i >= 0; i--)
      if (ids.has(entries[i].id)) for (const link of entries[i].links) ids.add(link.target);
    const included = entries.filter(e => ids.has(e.id));
    return { ...info, entries: included, partial: included.some(e => e.partial),
      after: frontier([hub.tables.history_entry.get(args.ref).batch]) };
  }
  if (method === "snapshot") {
    const cursor = cursors.issue({ type: "cut", cut, filter, visible: fingerprint(rows) });
    const latest = new Map();
    for (const batch of rows) for (const item of batch.entries)
      if (!/^(input|execution|dependency|contribution)\./.test(item.kind) && !["message.read","message.handed"].includes(item.kind))
        latest.set(item.ref, { id: item.id, ref: item.ref, version: item.version, state: item.data.state });
    return { ...info, at: cursor, cursor, after: frontier(after(rows)), objects: [...latest.values()] };
  }
  const limit = args.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw fail(400, "limit must be 1 to 500");
  const changes = method === "changes";
  const remaining = changes ? rows.filter(row => !has(previous.cut, row)) : rows.slice(start);
  const picked = remaining.slice(0, limit), more = picked.length < remaining.length;
  const output = { ...info, rows: picked.map(({ id, parents, entries }) => ({ id, parents, entries })) };
  if (changes) {
    const next = more ? { ...previous.cut } : cut;
    if (more) for (const row of picked) next[row.source] = row.n;
    const consumed = rows.filter(row => has(next, row));
    output.cursor = cursors.issue({ type: "cut", cut: next, filter: scope, visible: fingerprint(consumed) });
    output.more = more;
    output.after = frontier(after(consumed));
  } else if (more) output.page = cursors.issue({ type: "page", at: args.at, start: start + limit, match: digest(filter) });
  return output;
}
