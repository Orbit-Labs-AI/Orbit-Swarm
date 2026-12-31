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

const postAddress = (zone, role) => zone ? "@" + zone + "/" + role : "@" + role;

function unreadReceipts(hub, name) {
  const names = lineage(hub, name);
  if (!names.length) return [];
  const rows = hub.tables.message.all(`JOIN unread u ON u.message=message.id
    WHERE u.reader IN (${names.map(() => "?").join(",")}) ORDER BY at,machine,id`, ...names);
  const seen = new Set(), out = [];
  for (const row of rows) {
    const key = row.id + "|" + row.reader;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

function roleAddress(hub, via) {
  const raw = String(via ?? "").replace(/^@/, "");
  const at = raw.indexOf("/");
  if (at < 1) return null;
  const place = raw.slice(0, at), role = raw.slice(at + 1);
  if (!place || !role || role === "*" || raw.startsWith("here/")) return null;
  if (place !== "*" && hub.tables.person?.get(place)) return null;
  return { place, role, address: "@" + raw };
}

function knownReaders(hub, id) {
  return new Set(hub.store.all("SELECT reader FROM receipt WHERE message=?", id).map(r => r.reader));
}

function postSince(hub, name, { zone, role }) {
  const now = hub.now();
  const row = zone
    ? hub.tables.post.first("WHERE session=? AND role=? AND state='held' AND (until IS NULL OR until>?) AND (zone=? OR substr(zone,1,?)=?) ORDER BY since,zone",
      name, role, now, zone, zone.length + 1, zone + ".")
    : hub.tables.post.first("WHERE session=? AND role=? AND state='held' AND (until IS NULL OR until>?) AND zone='' ORDER BY since", name, role, now);
  return row?.since;
}

function roleHolders(hub, address, { known, sender, oldName, zone, role, requirePost = false }) {
  const found = [];
  for (const reader of readers(hub, address, { name: "hub", role: "hub" })) {
    if (reader.fallback || reader.name === sender || reader.name === oldName || known.has(reader.name)) continue;
    const session = hub.tables.session.get(reader.name);
    if (!session || session.ended != null || session.after) continue;
    const since = role && zone != null ? postSince(hub, session.name, { zone, role }) : undefined;
    if (requirePost && since == null) continue;
    found.push({ session, since: since ?? session.since, via: reader.via });
  }
  found.sort((a, b) => a.since - b.since || a.session.name.localeCompare(b.session.name));
  return found;
}

function transfer(hub, row, { via, next, peer }) {
  if (!next || next.name === row.sender || next.name === row.reader) return;
  const known = knownReaders(hub, row.id);
  if (known.has(next.name) || !canReceive(hub, next.name, row.zone, row.files)) return;
  issue(hub, row.id, [{ name: next.name, via: peer ? via : substituteVia(hub, via, next), instead: row.reader }]);
}

export function pass(hub, event) {
  const name = event.data?.who ?? event.ref?.split("/").slice(1).join("/") ?? event;
  const session = hub.tables.session.get(name);
  mailbox(hub).waiters.get(name)?.finish();
  if (session?.after) return deliver(hub, session.after);
  if (!session && name !== "@lead") return;
  const fallback = session ? heir(hub, session) : leadOf(hub);
  hub.tx(() => {
    for (const row of unreadReceipts(hub, name)) {
      if (!atHome(hub, row)) continue;
      const receipt = hub.store.get("SELECT via FROM receipt WHERE message=? AND reader=?", row.id, row.reader);
      const via = receipt?.via, known = knownReaders(hub, row.id);
      const role = roleAddress(hub, via);
      let peer = null, next = null;
      if (role) {
        const holders = roleHolders(hub, role.address, { known, sender: row.sender, oldName: row.reader, zone: role.place, role: role.role });
        peer = holders[0]?.session ?? null;
        if (!peer) next = chiefOf(hub, role.place) ?? fallback;
      } else if (via?.includes("/") && !via.endsWith("/*") && !via.startsWith("@here/")) {
        const people = roleHolders(hub, via, { known, sender: row.sender, oldName: row.reader });
        peer = people[0]?.session ?? null;
      }
      if (!peer && !next) next = fallback;
      transfer(hub, row, { via, next: peer ?? next, peer: Boolean(peer) });
    }
  });
}

function belongsToPost(hub, receipt, { name, zone, role }) {
  const via = receipt?.via;
  if (!via) return false;
  if (via === postAddress(zone, role)) return true;
  const chief = hub.modules.post?.chiefRoleOf?.(hub, role);
  if (chief && zone && via === "@" + zone) return true;
  if (chief && !zone && via === "@lead") return true;
  if (zone && via === "@" + zone + "/*") {
    const now = hub.now();
    const active = hub.tables.post.all("WHERE session=? AND state IN ('held','leaving') AND (until IS NULL OR until>?)", name, now);
    return !active.some(p => p.zone === zone || p.zone.startsWith(zone + "."));
  }
  return false;
}

export function passPost(hub, event) {
  const data = event?.data ?? {}, name = data.who ?? event?.ref?.split("/").slice(1).join("/");
  if (!name || data.role == null || data.zone == null) return pass(hub, event);
  const zone = data.zone, role = data.role, session = hub.tables.session.get(name);
  mailbox(hub).waiters.get(name)?.finish();
  if (session?.after) return;
  const now = hub.now();
  if (hub.tables.post.first("WHERE session=? AND zone=? AND role=? AND state IN ('held','leaving') AND (until IS NULL OR until>?)", name, zone, role, now)) return;
  const address = postAddress(zone, role);
  hub.tx(() => {
    for (const row of unreadReceipts(hub, name)) {
      if (!atHome(hub, row)) continue;
      const receipt = hub.store.get("SELECT via FROM receipt WHERE message=? AND reader=?", row.id, row.reader);
      if (!belongsToPost(hub, receipt, { name, zone, role })) continue;
      const known = knownReaders(hub, row.id);
      const holders = roleHolders(hub, address, { known, sender: row.sender, oldName: row.reader, zone, role, requirePost: true });
      let peer = holders[0]?.session ?? null, next = peer;
      if (!peer) next = zone ? chiefOf(hub, zone) : leadOf(hub);
      if (next && (known.has(next.name) || next.name === row.sender || next.name === row.reader)) next = null;
      transfer(hub, row, { via: receipt.via, next, peer: Boolean(peer) });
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
