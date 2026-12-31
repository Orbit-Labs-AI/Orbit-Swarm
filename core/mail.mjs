import { canReceive, chiefOf, heir, holds, leadOf, readers } from "./address.mjs";
import { times } from "./mail-store.mjs";
import { read } from "./origin.mjs";
import { checkedHere, recheck } from "./guard.mjs";

export const here = hub => (hub.ledger ?? hub.localLedger)?.name ?? "here";
export function atHome(hub, m) {
  const writer = hub.ledger ?? hub.localLedger;
  return writer ? writer.owns("message", m) : m?.hub === "here";
}
const local = (hub, row) => !hub.ledger || row?.machine === hub.ledger.id;
export const mailbox = hub => hub.live.message ??= {
  lanes: new Map(), waiters: new Map(), pending: new Set(), handed: new Map()
};

export function put(hub, row, recipients) {
  const id = hub.tables.message.add({ ...row, hub: here(hub) });
  if (row.thread == null) hub.tables.message.set(id, { thread: id });
  issue(hub, id, recipients, row.at);
  return id;
}

export function issue(hub, id, recipients, sent = hub.now()) {
  const added = [];
  for (const { name, via, instead } of recipients) {
    if (hub.store.value("SELECT 1 FROM receipt WHERE reader=? AND message=?", name, id)) continue;
    hub.tables.receipt.add({ message: id, reader: name, hub: here(hub), via, sent, instead });
    added.push(name);
  }
  if (added.length) hub.after(() => {
    for (const name of added) deliver(hub, name);
  });
}

function lineage(hub, name) {
  return [name, ...hub.modules.post.predecessors(hub, name)];
}

const delegated = new Set(["raised", "forwarded"]);
export function voice(hub, id, name) {
  for (const who of lineage(hub, name)) {
    const r = hub.store.get(`SELECT via,instead FROM receipt WHERE message=? AND reader=?
      AND NOT EXISTS (SELECT 1 FROM receipt WHERE message=? AND instead=?)`, id, who, id, who);
    if (r && !delegated.has(r.via)) return r.instead ?? who;
  }
}

export function standing(hub, id, viewer) {
  const receipts = hub.store.all(`SELECT * FROM ${times} WHERE message=? ORDER BY reader`, id);
  const ends = hub.store.all("SELECT reader,[end],hub,handed,read FROM seen WHERE message=? AND [end]<>'' ORDER BY reader,[end],hub", id);
  const replies = hub.tables.message.all("WHERE re=? AND state='done' ORDER BY at,machine,id", id)
    .filter(r => hub.modules.message.isReply(hub, r))
    .map(r => ({ ...r, reader: voice(hub, id, r.sender) ?? r.sender }));
  return receipts.map(({ reader, via, sent, handed, read, instead }) => {
    const visible = reader === viewer || Boolean(hub.tables.session.get(reader));
    const answers = replies.filter(r => r.reader === (instead ?? reader));
    const list = visible ? ends.filter(e => e.reader === reader).map(e => ({
      end: e.end, hub: e.hub, handed: e.handed ?? undefined, read: e.read ?? undefined,
      answered: answers.find(r => (r.hub === e.hub || r.machine === e.hub) && r.end === e.end)?.at
    })) : undefined;
    return { reader, via, sent, instead: instead ?? undefined, handed: handed ?? undefined, read: read ?? undefined,
      answered: answers[0]?.at, ends: list };
  });
}

export function mark(hub, name, ids, only, end = name) {
  const at = hub.now(), machine = here(hub);
  for (const reader of lineage(hub, name)) for (const id of new Set(ids)) {
    const changed = hub.store.run(`INSERT INTO seen (message,reader,[end],hub,handed,read)
      SELECT r.message,r.reader,?,?,?,? FROM receipt r JOIN message m ON m.id=r.message
        WHERE r.reader=? AND r.message=? AND m.era IS NULL AND coalesce(m.state,'done') IN ('open','done')
        AND NOT EXISTS (SELECT 1 FROM receipt n WHERE n.message=r.message AND n.instead=r.reader)
      ON CONFLICT(message,reader,[end],hub) DO UPDATE SET
        handed=coalesce(seen.handed,excluded.handed),read=coalesce(seen.read,excluded.read)
        WHERE (seen.handed IS NULL AND excluded.handed IS NOT NULL) OR (seen.read IS NULL AND excluded.read IS NOT NULL)`,
      end ?? name, machine, only === "read" ? null : at, only === "handed" ? null : at, reader, id);
    if (!changed.changes) continue;
    if (only !== "handed") {
      mailbox(hub).handed.get(reader)?.delete(id);
      const source = hub.tables.message.get(id);
      if (source?.origin === 0) read(hub, name, { via: "message:" + id, origin: 0, zone: source.zone });
    }
    hub.touch("message/" + id);
  }
}

export function arrived(hub, name, ids, end = name) {
  hub.tx(() => mark(hub, name, ids, undefined, end));
}

export function unread(hub, name) {
  const names = lineage(hub, name);
  return hub.store.value(`SELECT count(DISTINCT message) FROM unread WHERE reader IN (${names.map(() => "?")})`, ...names);
}

export function unreadInfo(hub, name) {
  const names = lineage(hub, name);
  const row = hub.store.get(`SELECT count(DISTINCT message) AS count, max(message) AS latest FROM unread WHERE reader IN (${names.map(() => "?")})`, ...names);
  return { count: row?.count ?? 0, latest: row?.latest ?? 0 };
}

function foreign(hub, row) {
  const sender = hub.tables.session.get(row.sender);
  const trust = row.sender === "guest" ? "outside" :
    row.sender === "user" || row.sender === "hub" || sender && (sender.person ?? "user") === "user" ? "own" : "member";
  return { ...row, thing: "message:" + row.id, where: "message", from: { name: row.sender, trust } };
}

export function admit(hub, row) {
  return local(hub, row) || recheck(hub, foreign(hub, row));
}

export function screened(hub, row) {
  if (!row || local(hub, row)) return row;
  if (hub.access) return hub.screenMail(row);
  const result = checkedHere(hub, foreign(hub, row));
  return result && { ...row, text: result.text };
}

export function waiting(hub, name, includeHanded = false, passing = false) {
  const names = lineage(hub, name), mailed = mailbox(hub).handed, unique = new Map();
  const rows = hub.tables.message.all(`JOIN unread u ON u.message=message.id
    WHERE u.reader IN (${names.map(() => "?")}) ORDER BY at,machine,id`, ...names);
  for (const row of rows) {
    if (!includeHanded && mailed.get(row.reader)?.has(row.id)) continue;
    const mail = screened(hub, row);
    if (!mail) continue;
    if (!passing && !canReceive(hub, name, row.zone, row.files)) continue;
    if (!unique.has(row.id)) unique.set(row.id, mail);
  }
  return [...unique.values()];
}

function substituteVia(hub, via, next) {
  if (!via || !next) return via;
  const address = via.replace(/^@/, "");
  if (!address.includes("/") || address.endsWith("/*") || holds(hub, via, next.name)) return via;
  const [place] = address.split("/");
  if (place !== "*" && chiefOf(hub, place)?.name === next.name || next.role === "lead" || next.role === "coord") {
    return place === "*" ? "@lead" : "@" + place;
  }
  return next.zone && next.role ? "@" + next.zone + "/" + next.role : "@" + next.name;
}

export function pass(hub, event) {
  const name = event.data?.who ?? event.ref?.split("/").slice(1).join("/") ?? event;
  const session = hub.tables.session.get(name);
  mailbox(hub).waiters.get(name)?.finish();
  if (session?.after) return deliver(hub, session.after);
  if (!session && name !== "@lead") return;
  const fallback = session ? heir(hub, session) : leadOf(hub);
  hub.tx(() => {
    for (const row of waiting(hub, name, true, true)) {
      if (!atHome(hub, row)) continue;
      const { via } = hub.store.get("SELECT via FROM receipt WHERE message=? AND reader=?", row.id, row.reader);
      const known = new Set(hub.store.all("SELECT reader FROM receipt WHERE message=?", row.id).map(r => r.reader));
      const candidates = via?.includes("/") && !via.endsWith("/*") && !via.startsWith("@here/")
        ? readers(hub, via, { name: "hub", role: "hub" }).filter(r => !r.fallback && !known.has(r.name)).map(r => hub.tables.session.get(r.name)) : [];
      const peer = candidates.filter(Boolean).sort((a, b) => a.since - b.since)[0];
      const next = peer ?? fallback;
      if (next && !known.has(next.name) && canReceive(hub,next.name,row.zone,row.files))
        issue(hub, row.id, [{ name: next.name, via: peer ? via : substituteVia(hub, via, next), instead: row.reader }]);
    }
  });
}

const quote = text => String(text).replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n").split("\n").map(s => "| " + s).join("\n");
export function frame(hub, rows, name, digest = false) {
  const items = hub.modules.message.letters(hub, rows, name, digest);
  const fullIds = [], text = [];
  for (const { row: m, lines, action, summary } of items) {
    if (summary) {
      text.push("#" + m.id + " " + summary.replace(/[\r\n\u0085\u2028\u2029]/g, " "));
      continue;
    }
    const from = m.sender + (m.origin === 1 ? " (has read outside texts)" : "");
    const header = "[#" + m.id + "] from " + from + ", " + m.kind;
    const to = m.to?.length ? ", to " + m.to.map(a => a.startsWith("@") ? a : "@" + a).join(", ") : "";
    const due = m.due ? ", until " + new Date(m.due).toTimeString().slice(0, 5) : "";
    text.push([header + to + due, ...lines.map(quote), action].filter(Boolean).join("\n"));
    fullIds.push(m.id);
  }
  return { text: text.join("\n\n"), ids: items.flatMap(i => i.ids ?? [i.row.id]), fullIds, cut: rows.some(m => m.wakes && m.urgent) };
}

export function deliver(hub, name) {
  const { lanes, waiters, pending, handed } = mailbox(hub);
  if (hub.closing) return;
  if (lanes.has(name)) { pending.add(name); return; }
  const s = hub.tables.session.get(name);
  if (s && !(s.end ? hub.mine("session/" + name) : local(hub, s))) return;
  if (!s || s.ended != null || s.after) return pass(hub, name);
  const predecessors = lineage(hub, name);
  if (predecessors.some(n => lanes.has(n))) return;
  const rows = waiting(hub, name);
  if (waiters.has(name)) return void waiters.get(name).look(rows);
  if (!rows.length || !["idle", "working"].includes(s.state)) return;
  if (!rows.some(r => r.state == null && r.urgent || r.wakes === true || r.wakes === "working" && s.state === "working")) return;
  const { text, ids, fullIds, cut } = frame(hub, rows, name);
  if (!ids.length) return;
  const done = Promise.withResolvers();
  lanes.set(name, done.promise);
  const attempt = async () => {
    let taken = false;
    try {
      taken = await hub.hand(s, text, { ids, fullIds, cut });
      if (!hub.closing && taken) {
        hub.tx(() => {
          for (const row of rows) if (ids.includes(row.id)) mark(hub, row.reader, [row.id], "handed", name);
        });
        for (const row of rows) if (ids.includes(row.id)) {
          if (!handed.has(row.reader)) handed.set(row.reader, new Set());
          handed.get(row.reader).add(row.id);
        }
      }
    } catch (error) {
      if (!hub.closing) hub.fault("mail to " + name, error);
    } finally {
      lanes.delete(name);
    }
    const again = pending.delete(name);
    if (hub.closing) return;
    const now = hub.tables.session.get(name);
    if (again || taken || waiters.has(name) || now?.after || now?.ended != null) return deliver(hub, name);
  };
  attempt().then(done.resolve, done.reject);
  return done.promise;
}

export function resume(hub) {
  // Seek to the next key prefix instead of walking a backlog once per message.
  const names = hub.store.all(`WITH RECURSIVE lanes(reader) AS (
    SELECT min(reader) FROM unread UNION ALL
    SELECT (SELECT min(u.reader) FROM unread u WHERE u.reader>lanes.reader) FROM lanes WHERE reader IS NOT NULL
  ) SELECT reader FROM lanes WHERE reader IS NOT NULL`);
  for (const { reader } of names) deliver(hub, reader);
}

const HOLD = 210_000, ENOUGH = 3;

export function wait(hub, name, ms, signal) {
  const { waiters } = mailbox(hub);
  return new Promise(resolve => {
    const finish = list => {
      waiters.delete(name);
      hub.at("wait " + name);
      signal?.removeEventListener("abort", gone);
      resolve(list ?? []);
      return true;
    };
    const gone = () => finish();
    const end = hub.now() + ms, look = list => {
      if (list.some(m => m.wakes || m.urgent) || list.length >= ENOUGH) return finish(list);
      const next = list.length ? Math.min(end, list[0].at + HOLD) : end;
      if (next <= hub.now()) return finish(list);
      hub.at("wait " + name, next, () => look(waiting(hub, name)));
      return false;
    };
    waiters.get(name)?.finish();
    waiters.set(name, { look, finish });
    if (signal?.aborted) return gone();
    signal?.addEventListener("abort", gone, { once: true });
    if (!mailbox(hub).lanes.has(name)) look(waiting(hub, name));
    else hub.at("wait " + name, end, gone);
  });
}
