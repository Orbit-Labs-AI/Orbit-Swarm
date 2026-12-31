import { randomUUID } from "node:crypto";
import { eventScope } from "./thin.mjs";
import { onRevoke, seesErasure, selfPerson, through, ticket } from "./rights.mjs";
import { positions, positionOf } from "./positions.mjs";

const list = values => [...new Set([values ?? []].flat().flatMap(v => String(v).split(",")).filter(Boolean))].sort();
const limit = 1024 * 1024;
// Networks of phones, proxies and tunnels drop a line that is silent for long; a page takes one that has missed two beats for dead (web/limits.js).
const BEAT = 15000, LATE = 2000;
const invalid = () => Object.assign(Error("the position is not available"), { status: 404 });

function selection(view, who, { zone, kind, mine, of }) {
  const { where: terms, values: args } = eventScope();
  const self = selfPerson(who);
  if (self) {
    terms.push("(kind != 'away.seen' OR [by] = ?)");
    args.push(self);
    terms.push("(kind NOT LIKE 'notice.%' OR coalesce(json_extract(data,'$.type'),'') != 'access-reply' OR EXISTS (SELECT 1 FROM json_each(data,'$.to') WHERE value=?))");
    args.push(self);
  } else {
    terms.push("kind != 'away.seen'");
    terms.push("(kind NOT LIKE 'notice.%' OR coalesce(json_extract(data,'$.type'),'') != 'access-reply')");
  }
  for (const [name, field] of [["zone", zone], ["ref", of], ["kind", kind]]) {
    const items = list(field);
    if (!items.length) continue;
    const compare = items.map(item => {
      if (name === "kind" && item.endsWith("*")) {
        args.push(item.slice(0, -1));
        return "instr(kind,?) = 1";
      }
      args.push(item);
      return name + " = ?";
    });
    terms.push("(" + compare.join(" OR ") + ")");
  }
  if (mine === true || mine === "1") {
    const termsOfReader = ["[by] = ?"];
    args.push(who.name);
    if (view.tables.receipt) {
      termsOfReader.push(`(kind='message.sent' AND EXISTS (
        SELECT 1 FROM receipt r WHERE r.reader=? AND r.message=CAST(substr(event.ref,9) AS INTEGER)
          AND event.ref='message/' || r.message))`);
      args.push(who.name);
    }
    terms.push("(" + termsOfReader.join(" OR ") + ")");
  }
  return { sql: "WHERE " + terms.join(" AND "), args };
}

function programReaderKey(hub, who) {
  if (!who || hub.store.readOnly) return null;
  if (who.end) {
    const dev = hub.tables.device?.get(who.end);
    if (dev?.kind === "program" && dev.state === "open" && dev.cut == null) return "program " + dev.id;
  }
  if (who.role === "program" && who.name && hub.tables.program?.get(who.name)?.dropped == null) {
    return "program " + who.name;
  }
  return null;
}

function programScope(view, filter) {
  const reach = view.access?.reach ? [...view.access.reach].sort(([a], [b]) => a.localeCompare(b)) : [];
  return JSON.stringify({ reach, sql: filter.sql, args: filter.args });
}

export function channel(hub, who, filters = {}) {
  const view = through(hub, who), owner = view === hub && !who.external;
  let verify = ticket(hub, who);
  function valid() {
    if (verify()) return true;
    if (!owner || hub.closing) return false;
    try { verify = ticket(hub, who); return verify(); }
    catch (e) { if (e.status === 403) return false; throw e; }
  }
  const filter = selection(view, who, filters), { sql, args } = filter;
  const state = owner ? null : positions(hub, who, filter);
  const progKey = !owner ? programReaderKey(hub, who) : null;
  const progScope = progKey ? programScope(view, filter) : null;
  const gap = () => hub.store.value("SELECT seq FROM reader WHERE name='gap'") ?? 0;
  const visibleGap = () => owner ? gap() : 0;
  const top = () => Math.max(visibleGap(), view.store.value("SELECT seq FROM event " + sql + " ORDER BY seq DESC LIMIT 1", ...args) ?? 0);
  function position(seq = top()) {
    if (owner) return seq;
    return positionOf(state, seq);
  }
  function persist(seq, token) {
    if (!progKey || hub.store.readOnly || hub.closing || !Number.isSafeInteger(seq) || typeof token !== "string") return;
    hub.store.run("INSERT OR REPLACE INTO reader(name,seq,made,after,state,at) VALUES (?,?,1,?,'runs',?)",
      progKey, seq, JSON.stringify({ token, scope: progScope }), hub.now());
  }
  function resume(value) {
    if (owner) return /^\d+$/.test(value) && +value >= gap() && +value <= hub.seq ? +value : undefined;
    const known = state.seq.get(value);
    if (known !== undefined) return known;
    if (progKey && typeof value === "string") {
      const saved = hub.store.get("SELECT seq, after FROM reader WHERE name=?", progKey);
      if (saved?.after) {
        try {
          const info = JSON.parse(saved.after);
          if (info?.token === value && info.scope === progScope && saved.seq >= gap() && saved.seq <= hub.seq) {
            state.ids.set(saved.seq, value);
            state.seq.set(value, saved.seq);
            return saved.seq;
          }
        } catch {}
      }
    }
    return undefined;
  }
  function before(at) {
    if (!/^\d+$/.test(at) || !Number.isSafeInteger(Number(at))) throw invalid();
    const seq = view.store.value("SELECT max(seq) FROM event " + sql + " AND at<?", ...args, Number(at)) ?? 0;
    if (seq < gap()) {
      const pruned = hub.store.get("SELECT seq,at FROM reader WHERE name='gap'");
      return Number(at) > pruned.at ? position(pruned.seq) : undefined;
    }
    return position(seq);
  }
  function receipt() {
    if (owner) return;
    const id = randomUUID();
    if (state.receipts.size >= 512) state.receipts.delete(state.receipts.keys().next().value);
    state.receipts.set(id, top());
    return id;
  }
  function applied(id) {
    if (!id) return [];
    if (!state?.receipts.has(id)) throw invalid();
    return state.receipts.get(id) <= top() ? [id] : [];
  }
  const confirmations = (start, end) => state ? [...state.receipts].filter(([, seq]) => seq > start && seq <= end).map(([id]) => id) : [];
  function page(since, through, line = hub.modules.log?.lineFor, limit = 400) {
    const low = resume(since), high = through == null ? top() : resume(through);
    if (low === undefined || high === undefined || high < low) throw invalid();
    const result = view.history(sql + " AND seq>? AND seq<=? ORDER BY seq LIMIT ?", ...args, low, high, limit + 1);
    const rows = result.slice(0, limit).map(e => {
      const item = line(e, { owner });
      if (!owner) delete item.origin;
      return { ...item, seq: position(e.seq) };
    });
    if (progKey) {
      const lastSeq = rows.length ? result[rows.length - 1].seq : high;
      const lastToken = rows.length ? rows.at(-1).seq : position(lastSeq);
      persist(lastSeq, lastToken);
    }
    return { rows, ...(result.length > limit && { page: rows.at(-1).seq }) };
  }
  const activeFilters = {
    zone: list(filters.zone), kind: list(filters.kind), of: list(filters.of),
    mine: filters.mine === true || filters.mine === "1"
  };
  return { hub, who, view, owner, valid, top, gap: visibleGap, position, persist, resume, before, receipt, applied, confirmations, page, filters: activeFilters };
}

export const SOON = "event: soon\ndata: {}\n\n";
export function stream(c, response, { since, send, rows = true, translations = false, once = false, line, hello = {}, stop, packet, seen = new Set() } = {}) {
  const { view, hub, who, valid, filters = { zone: [], kind: [], of: [], mine: false } } = c;
  const self = selfPerson(who);
  const hiddenReply = e => e.kind?.startsWith("notice.") && e.data?.type === "access-reply" &&
    !(self && Array.isArray(e.data.to) && e.data.to.includes(self));
  const touched = new Set(seen), translated = new Set(), snapshotRows = new Map();
  const restricted = filters.mine || filters.kind.length > 0 || filters.of.length > 0;
  if (rows && !translations && !restricted && view.rows?.has?.("queue")) {
    try {
      const initial = view.row("queue/now", { ...who, owner: c.owner });
      if (initial != null) snapshotRows.set("queue/now", JSON.stringify(initial));
    } catch {}
  }
  function allowTouched(ref, value) {
    if (filters.kind.length) return false;
    if (filters.of.length && !filters.of.includes(ref)) return false;
    if (filters.mine) {
      if (ref.startsWith("message/") || ref.startsWith("queue/")) return false;
      if (ref.startsWith("session/") && ref !== "session/" + who.name) return false;
      if (ref.startsWith("task/") && value && value.owner !== who.name && value.verifier !== who.name) return false;
    }
    if (filters.zone.length && value && value.zone !== undefined && !filters.zone.includes(value.zone)) return false;
    return true;
  }
  let last = seen.size > 200 ? undefined : since == null ? c.top() : c.resume(since);
  let timer, beat, late, figures, closed = false, writing = 0, wake = false;
  const disposers = [];
  function headers() {
    if (response.headersSent || response.destroyed || response.writableEnded) return;
    if (packet) response.respond({ "content-type": "application/x-ndjson" });
    else response.writeHead(200, {
      "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no"
    });
  }
  const leave = final => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearTimeout(beat);
    clearTimeout(late);
    clearTimeout(figures);
    for (const dispose of disposers) dispose();
    if (!response.writableEnded && !response.destroyed) {
      if (typeof final === "string") headers();
      try { response.end(typeof final === "string" ? final : undefined); } catch {}
    }
  };
  function write(text) {
    if (closed || response.writableEnded || response.destroyed) { leave(); return false; }
    try {
      headers();
      response.write(text);
      return true;
    } catch {
      leave();
      return false;
    }
  }
  const revoked = () => leave(packet ? '{"again":true}\n' : "event: again\ndata: {}\n\n");
  // The hub goes and comes back, or could not send something in time: the reader isn't cut off, he asks again from where he stood.
  const soon = () => leave(packet ? undefined : SOON);
  const refuse = error => closed || (error?.status === 403 && !hub.closing && !hub.live.restarting ? revoked() : soon());
  const fault = () => { response.destroy(); leave(); };
  function output(data, kind, seq, done = false) {
    if (closed) return;
    const text = packet ? JSON.stringify(packet(data, kind)) + "\n" :
      (kind ? "event: " + kind + "\n" : seq ? "id: " + seq + "\n" : "") + "data: " + JSON.stringify(data) + "\n\n";
    const bytes = Buffer.byteLength(text), erased = hub.live.erasure;
    if ((response.writableLength ?? 0) + (writing += bytes) > limit) return fault();
    Promise.try(send, () => {
      writing -= bytes;
      if (closed || response.writableEnded || response.destroyed) return leave();
      if (!valid() || erased !== hub.live.erasure && kind !== "erase") return revoked();
      if (!write(text)) return;
      if (done) leave();
    }).catch(refuse);
  }
  const reset = value => output(value, "again", null, true);
  // A beat tells nothing of the board, so it doesn't wait for what a change waits for before it may go out. Only somebody who has lost his right hears that instead.
  const heartbeat = () => {
    beat = setTimeout(() => {
      let isTold = false;
      const tell = () => {
        clearTimeout(late);
        if (closed || isTold) return;
        isTold = true;
        write(packet ? JSON.stringify(packet({}, "beat")) + "\n" : "event: beat\ndata: {}\n\n");
      };
      late = setTimeout(tell, LATE);
      const lost = error => { if (error?.status === 403) refuse(error); };
      try { Promise.resolve(send(tell)).catch(lost); }
      catch (error) { lost(error); }
      if (!closed) heartbeat();
    }, BEAT);
  };
  function flush() {
    try { publish(); }
    catch (error) { fault(); hub.fault("publishing the stream", error); }
  }
  function publish() {
    if (closed) return;
    if (!valid()) return revoked();
    wake = false;
    if (translated.size) {
      const pairs = [...translated].map(ref => view.row(ref, who)).filter(Boolean);
      translated.clear();
      if (pairs.length) output(pairs, "translations");
    }
    if (translations) return;
    const high = c.top();
    if (last === undefined || high < last || last < c.gap() || seen.size > 4096) return reset({});
    if (high === last && !touched.size) return;
    const highPos = c.position(high);
    if (c.owner && high - last > 2000) return reset({ history: highPos });
    let emittedAny = false;
    for (let pages = 0; pages < 10 && !closed; pages++) {
      if (high === last && !touched.size) break;
      const { rows: pageEvents, page } = c.page(c.position(last), highPos, line);
      if (pageEvents.some(e => e.kind === "board.cut" || e.kind === "board.join")) return reset({});
      let events = pageEvents, more = Boolean(page);
      // When replaying rows, split a large event batch so each patch stays within the 200-row cap instead of dropping events with reset.
      if (rows && events.length > 1) {
        const refCap = Math.max(1, 200 - touched.size);
        const batchRefs = new Set();
        let take = 0;
        for (const e of events) {
          if (e.ref && !batchRefs.has(e.ref) && batchRefs.size >= refCap) break;
          if (e.ref) batchRefs.add(e.ref);
          take++;
        }
        if (take < events.length) {
          events = events.slice(0, take);
          more = true;
        }
      }
      if (more && pages === 9) return reset({ history: highPos });
      if (!events.length && !touched.size) break;
      const chunkPos = more ? events.at(-1).seq : highPos;
      const chunkHigh = more ? c.resume(chunkPos) : high;
      if (chunkHigh === undefined) return reset({ history: highPos });
      const patch = { seq: chunkPos, now: hub.now(), heard: hub.heard?.(), events };
      const applied = c.confirmations(last, chunkHigh);
      if (applied.length) patch.applied = applied;
      if (rows) {
        const eventRefs = new Set(events.map(e => e.ref).filter(Boolean));
        const refs = more ? eventRefs : new Set([...touched, ...eventRefs]);
        if (!more) touched.clear();
        if (c.owner && refs.size > 200) return reset({ kinds: [...new Set([...refs].map(r => r.split("/")[0]))] });
        patch.rows = {};
        for (const ref of refs) {
          const fromEvent = eventRefs.has(ref);
          if (!fromEvent && (filters.kind.length || filters.of.length && !filters.of.includes(ref) ||
              filters.mine && (ref.startsWith("message/") || ref.startsWith("queue/")))) continue;
          const value = view.row(ref, { ...who, owner: c.owner });
          if (!fromEvent && !allowTouched(ref, value)) continue;
          if (value == null && !seen.has(ref) && (!c.owner || value === undefined ||
              ref.startsWith("notice/") && hub.tables.notice?.get(Number(ref.slice(7)))?.type === "access-reply")) continue;
          if (!fromEvent && value != null) {
            const serialized = JSON.stringify(value);
            if (snapshotRows.get(ref) === serialized) continue;
            snapshotRows.set(ref, serialized);
          } else if (value != null) {
            snapshotRows.set(ref, JSON.stringify(value));
          } else {
            snapshotRows.delete(ref);
          }
          if (value == null) seen.delete(ref);
          else seen.add(ref);
          patch.rows[ref] = value ?? null;
          if (seen.size > 4096) return reset({});
        }
        const size = Object.keys(patch.rows).length;
        if (size > 200) return reset({});
        if (!size && !events.length && !applied.length) {
          last = chunkHigh;
          if (!more) break;
          continue;
        }
      }
      last = chunkHigh;
      c.persist?.(chunkHigh, chunkPos);
      emittedAny = true;
      const data = hub.modules.translate?.present(hub, "patch", patch) ?? patch;
      output(data, null, events.length && chunkPos);
      if (!more) break;
    }
    if (!emittedAny) return;
    if (!closed && who.pageVersion) figures ??= setTimeout(() => {
      figures = undefined;
      output({ at: hub.now() }, "figures");
    }, 5000);
    if (!closed) timer = setTimeout(() => {
      timer = undefined;
      if (wake) flush();
    }, 100);
  }
  disposers.push(onRevoke(hub, () => { if (!valid()) revoked(); }), hub.listen(({ refs, events }) => {
    for (const e of events ?? []) {
      if (e.kind !== "member.erased" || view !== hub && !seesErasure(hub, view.access, e)) continue;
      seen.delete(e.ref);
      output({ erase: e.ref, seq: c.position() }, "erase");
    }
    const hiddenRefs = rows && events?.length ? new Set(events.filter(hiddenReply).map(e => e.ref).filter(Boolean)) : null;
    if (rows) for (const ref of refs) {
      if (hiddenRefs?.has(ref)) continue;
      if (ref.startsWith("translation/")) translated.add(ref);
      else if (!translations) touched.add(ref);
    }
    if (timer) wake = true;
    else flush();
  }));
  if (stop) disposers.push(stop);
  response.once("close", leave);
  hub.signal.addEventListener("abort", soon, { once: true });
  disposers.push(() => hub.signal.removeEventListener("abort", soon));
  heartbeat();
  output({ ...hello, seq: c.position(last) }, "hello");
  flush();
  if (once) output({}, "beat", null, true); // for a reader whom nothing reaches that streams: what is new, and the end
  return leave;
}
