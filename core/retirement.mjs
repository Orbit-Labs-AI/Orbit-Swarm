import { records } from "./link.mjs";
import { problemOf } from "./answer.mjs";

const same = (a, b) => a?.board === b.board && a.life === b.life && a.incarnation === b.incarnation;
const invalid = () => Error("The takeover receipt does not match this board's history");
const parse = value => typeof value === "string" ? JSON.parse(value) : value;

async function returnPolicy(hub, types) {
  const [{ chiefOf, leadOf, participant }, { may }, { check }, { put }] = await Promise.all([
    import("./address.mjs"), import("./rights.mjs"), import("./guard.mjs"), import("./mail.mjs")
  ]);
  const actor = name => {
    if (!name || name === "hub") return null;
    if (name === "user") return { name: "user", role: "user", person: "user", trust: "own" };
    const session = hub.tables.session?.get(name);
    if (session && (session.ended != null || session.after)) return null;
    const who = participant(hub, name);
    if (!who) return null;
    return session ? { ...session, ...who } : who;
  };
  const screenText = (who, text, zone, where = "message") => {
    if (!hub.modules?.guard || hub.resting?.has("guard")) return text;
    const answer = check(hub, { text, where, place: zone ?? where, from: who, zone, routing: where === "message" });
    return answer.action === "pass" ? answer.text : null;
  };
  return {
    erased(table, key, fields) {
      const id = table === "session" ? key.name : table === "version" ? key.entry : key.id;
      const ref = (table === "version" ? "artifact" : table) + "/" + id;
      if (hub.tables.wipe?.first("WHERE ref=? OR ref=?", ref, ref + "@" + key.n)) return true;
      if (table === "message") {
        if (parse(fields?.plan)?.erased) return true;
        const row = hub.tables.message?.get(key.id);
        return Boolean(row?.plan?.erased || hub.store.value("SELECT 1 FROM event WHERE ref=? AND kind='message.erased' LIMIT 1", "message/" + key.id));
      }
      if (table === "version") {
        if (fields?.erased != null) return true;
        const v = hub.store.get("SELECT erased FROM version WHERE entry=? AND n=?", key.entry, key.n);
        if (v?.erased != null) return true;
        return Boolean(hub.store.value("SELECT 1 FROM event WHERE ref=? AND kind='context.dropped' AND json_extract(data,'$.forgotten')=1 LIMIT 1", "artifact/" + key.entry));
      }
      if (table === "artifact") {
        return Boolean(hub.store.value("SELECT 1 FROM event WHERE ref=? AND kind='context.dropped' AND json_extract(data,'$.forgotten')=1 LIMIT 1", "artifact/" + key.id));
      }
      return false;
    },
    visible(table, key) {
      if (table === "message") return Boolean(hub.tables.message);
      if (table === "version") {
        const a = hub.tables.artifact?.get(key.entry);
        return Boolean(a && !a.gone && !a.held && a.era == null && (!a.zone || hub.tables.zone?.get(a.zone)?.state !== "closed"));
      }
      if (table === "usage") return Boolean(hub.tables.usage);
      if (table === "seen") return Boolean(hub.tables.seen || hub.store.value("SELECT 1 FROM sqlite_schema WHERE name='seen'"));
      return false;
    },
    allowed(_key, fields) {
      if (!fields?.text || fields.held || fields.state === "held" || fields.state === "dropped") return false;
      if (fields.zone && hub.tables.zone?.get(fields.zone)?.state !== "open") return false;
      const who = actor(fields.sender);
      if (!who) return false;
      try {
        if (!may(hub, who, "say", fields.zone ?? "*")) return false;
      } catch (error) {
        if ([403, 404].includes(error.status)) return false;
        throw error;
      }
      if (screenText(who, fields.text, fields.zone) == null) return false;
      const data = parse(fields.data);
      if (data && Object.keys(data).length && screenText(who, JSON.stringify(data), fields.zone) == null) return false;
      return true;
    },
    reconcileType(rows) {
      if (!types || !rows.length || !rows.every(([table]) => table === "type")) return null;
      let ref = null, quarantined = false, matched = false;
      for (const [, op, key] of rows) {
        if (op !== "add" || !key?.board || !key?.id || key.version == null) continue;
        const k = key.board + "/" + (key.scope ?? "") + ":" + key.id + "@" + key.version;
        if (types.quarantined?.has(k)) {
          quarantined = true;
          ref = "type/" + k;
        } else if (types.map?.has(k)) {
          matched = true;
          const m = types.map.get(k);
          ref = "type/" + m.board + "/" + m.scope + ":" + m.id + "@" + m.to;
        }
      }
      if (quarantined) return { became: "listed", ref };
      return matched ? { became: "known", ref } : null;
    },
    remap(table, key, fields) {
      const row = { ...key, ...fields };
      if (!hub.modules?.type?.remapItem) return row;
      if (table === "version" && !row.zone) {
        const a = hub.tables.artifact?.get(row.entry);
        if (a?.zone) row.zone = a.zone;
      }
      const res = hub.modules.type.remapItem(hub, table, row, types);
      return res.ok ? res.row : null;
    },
    resend(row, { returned }) {
      const who = actor(row.sender);
      const text = who && screenText(who, row.text, row.zone);
      if (!text) return null;
      const data = parse(row.data);
      const leader = (row.zone ? chiefOf(hub, row.zone) : leadOf(hub))?.name ?? "user";
      const now = hub.now();
      const id = put(hub, {
        at: now, sender: row.sender, to: [leader], zone: row.zone ?? null, task: row.task ?? null,
        kind: "note", v: 1, text, data: data ?? null, files: null,
        wakes: null, urgent: null, re: null, replaces: null, due: null, wake: null,
        round: 1, state: "done", closed: now, answered: now, returned,
        machine: hub.ledger.id, origin: row.origin ?? null, ruleset: row.ruleset ?? null,
        trace: row.trace ?? null
      }, [{ name: leader, via: "@lead" }]);
      hub.emit("message.sent", { ref: "message/" + id, zone: row.zone ?? null, by: row.sender,
        data: { type: "note", kind: "note", returned: true, readers: 1, other: leader, what: "#" + id } });
      return "message/" + id;
    },
    beside(row, { cause }) {
      if (row.cause === "guard" || row.erased != null || row.thin != null || !row.digest) return null;
      const a = hub.tables.artifact?.get(row.entry);
      if (!a || a.gone || a.held || a.era != null) return null;
      if (a.zone && hub.tables.zone?.get(a.zone)?.state !== "open") return null;
      const info = hub.objects?.info(row.digest);
      if (!info) return null;
      if (info.bytes <= 1024 ** 2) {
        const raw = hub.objects.review(row.digest);
        if (raw && !raw.includes(0)) {
          const text = raw.toString();
          if (Buffer.from(text).equals(raw) && text.trim()) {
            const who = actor(row.by) ?? { name: row.by ?? "user", person: "user", trust: "outside" };
            if (screenText(who, text, a.zone, "file") == null) return null;
          }
        }
      }
      const n = hub.store.value("SELECT coalesce(max(n),0)+1 FROM version WHERE entry=?", a.id);
      const data = typeof row.data === "string" ? row.data : JSON.stringify(row.data ?? {});
      hub.store.run(`INSERT INTO version(entry,n,state,cause,base,kind,v,extension,digest,bytes,data,origin,"by",task,why,at,proposed,binary)
        VALUES (?,?,'beside',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        a.id, n, cause, row.base ?? null, row.kind ?? a.kind, row.v ?? a.v ?? 1,
        row.extension ?? a.place?.split(".").at(-1) ?? null, row.digest, row.bytes ?? info.bytes,
        data, row.origin ?? null, row.by ?? "user", row.task ?? a.task ?? null, row.why ?? "returned",
        hub.now(), 0, row.binary ?? 0);
      hub.store.run(`UPDATE artifact SET beside=(SELECT count(*) FROM version WHERE entry=? AND state='beside'
        AND cause IS NOT 'guard' AND erased IS NULL) WHERE id=?`, a.id, a.id);
      hub.emit("context.beside", { ref: "artifact/" + a.id, zone: a.zone, by: row.by ?? "user",
        data: { path: (a.zone ?? "swarm") + ":" + a.place, type: row.kind ?? a.kind, version: n, head: a.version, cause } });
      return "artifact/" + a.id + "@" + n;
    },
    addMissing(table, key, fields) {
      if (table === "seen") {
        if (!hub.tables.message?.get(key.message)) return;
        const target = hub.ledger.name;
        if (hub.store.value("SELECT 1 FROM seen WHERE message=? AND reader=? AND [end]=? AND hub IN (?,?)",
            key.message, key.reader, key.end, key.hub, target)) return;
        hub.store.run("INSERT OR IGNORE INTO seen(message,reader,[end],hub,handed,read) VALUES(?,?,?,?,?,?)",
          key.message, key.reader, key.end, target, fields.handed ?? null, fields.read ?? null);
      } else if (table === "usage") {
        const schema = hub.ledger.rows.schemas.get("usage");
        if (!schema || hub.store.value(`SELECT 1 FROM usage WHERE ${schema.where}`, ...schema.keys.map(k => key[k]))) return;
        const row = { ...key, ...fields };
        const cols = schema.columns.filter(c => row[c] !== undefined);
        hub.store.run(`INSERT OR IGNORE INTO usage(${cols.map(c => '"' + c + '"').join(",")}) VALUES(${cols.map(() => "?").join(",")})`,
          ...cols.map(c => row[c]));
      }
    }
  };
}

export function retired(hub) {
  if (hub.live.successor)
    throw problemOf("away", "This machine was superseded by {name}. Review returned work there.", { name: hub.live.successor });
}

export function hold(hub, successor) {
  hub.live.successor = successor;
  hub.rest = true;
  hub.clock.close();
  hub.work.stop(Error("This board is in recovery"));
  for (const link of hub.peer.links.values()) link.close();
}

// The transport has already checked both certificates against the original
// pairing. A larger life number alone is not a succession proof.
export async function retire(hub, former, successor, claim) {
  const { store, ledger, peer } = hub;
  const { receipt, parent, next, heads } = claim;
  if (typeof receipt !== "string" || !receipt || !same(parent, peer.own.generation) || next.board !== parent.board
      || next.life !== parent.life + 1 || !next.incarnation || next.incarnation === parent.incarnation
      || successor !== former + "~" + next.life || !heads?.[ledger.seed]?.[0]) throw invalid();
  const prior = store.get("SELECT * FROM superseded WHERE id=1");
  if (prior && (prior.receipt !== receipt || prior.successor !== successor || prior.incarnation !== next.incarnation)) throw invalid();
  const local = ledger.heads();
  for (const [name, [n, digest]] of Object.entries(heads)) {
    if (!Number.isSafeInteger(n) || !n || !digest) throw invalid();
    if (local[name]?.[0] >= n && ledger.sumAt(name, n) !== digest) throw invalid();
  }
  const [seedN, seedSum] = heads[ledger.seed];
  if (ledger.sumAt(ledger.seed, seedN) !== seedSum) throw invalid();
  store.tx(() => {
    store.run("INSERT OR IGNORE INTO superseded VALUES(1,?,?,?,?)", receipt, successor, next.incarnation, hub.now());
    store.run("UPDATE outbox SET state='maybe' WHERE state='waiting'");
    store.run("UPDATE job SET state='unsure',why='Review on the successor' WHERE state IN ('open','begun')");
  });
  hold(hub, successor);
  await hub.flushed();
  for (const [name, [n]] of Object.entries(local)) {
    const [last, digest] = heads[name] ?? [0, ""];
    if (n > last) ledger.picture.preserve(name, last, digest);
  }
  await hub.flushed();
  return { receipt, heads: local };
}

export function originalObject(hub, { receipt, digest, from = 0 }) {
  const { store, ledger } = hub;
  if (!hub.live.successor || store.value("SELECT receipt FROM superseded WHERE id=1") !== receipt) throw invalid();
  const referenced = store.all("SELECT body FROM stray").some(row => ledger.digests(JSON.parse(row.body)).includes(digest));
  if (!referenced) throw Object.assign(Error("content is missing"), { code: "missing" });
  return hub.peer.content.stream(digest, { from });
}

export async function* originals(hub, { receipt, heads }) {
  const { store, ledger } = hub;
  if (!hub.live.successor || store.value("SELECT receipt FROM superseded WHERE id=1") !== receipt) throw invalid();
  for (const [name, [n, digest]] of Object.entries(heads)) {
    if (ledger.sumAt(name, n) !== digest) throw invalid();
    for (let i = n + 1, end = ledger.seq(name); i <= end; i++) {
      const row = store.get("SELECT body,sum FROM stray WHERE name=? AND n=?", name, i);
      if (!row || row.sum !== ledger.picture.checksum(row.body) || ledger.sumAt(name, i) !== row.sum)
        throw Error("A return needs a verified, scrubbed original");
      yield row.body + "\n";
    }
  }
}

export async function recover(hub, link, from) {
  const { store, ledger, peer } = hub, { recovery, generation } = peer.own;
  const saved = store.get("SELECT prior,boundary FROM succession WHERE receipt=?", recovery.id);
  if (!saved || recovery.pending || recovery.kind !== "takeover") throw invalid();
  const parent = JSON.parse(saved.prior), { heads } = JSON.parse(saved.boundary);
  const claim = { receipt: recovery.id, parent, next: generation, heads };
  const result = await link.request("retire", claim, 10000);
  if (result?.receipt !== recovery.id) throw invalid();
  const cursor = Object.create(null);
  const staged = [];
  for (const [name, [n, digest]] of Object.entries(result.heads)) {
    const [last, previous] = heads[name] ?? [0, ""];
    if (n > last) cursor[name] = [last, previous];
    else if (n) {
      if (n === last && digest !== previous) throw invalid();
      const known = ledger.sumAt(name, n);
      const base = store.value("SELECT base FROM head WHERE name=?", name) ?? 0;
      if (known != null ? known !== digest : n >= base) throw invalid();
    }
  }
  const stream = await link.stream("return", { receipt: recovery.id, heads: cursor }, AbortSignal.timeout(30000));
  for await (const { raw, entry } of records(stream)) {
    const { from: name, n, prev } = entry, prior = cursor[name], hash = ledger.picture.checksum(raw);
    if (!prior || n !== prior[0] + 1 || prev !== prior[1] || n > result.heads[name][0]
        || !Array.isArray(entry.rows) || !Array.isArray(entry.events)) throw invalid();
    if (n === result.heads[name][0] && hash !== result.heads[name][1]) throw invalid();
    if (!store.value("SELECT 1 FROM returned WHERE ledger=? AND n=? AND sum=?", name, n, hash)) {
      store.tx(() => store.run("INSERT OR IGNORE INTO stray VALUES(?,?,?,?)", name, n, hash, raw));
      staged.push([name, n, hash]);
    }
    cursor[name] = [n, hash];
  }
  for (const [name, [n, digest]] of Object.entries(cursor))
    if (n !== result.heads[name][0] || digest !== result.heads[name][1]) throw invalid();
  // Never create answer evidence for a partial or mismatched branch.
  const stagedBodies = staged.map(position => store.value("SELECT body FROM stray WHERE name=? AND n=? AND sum=?", ...position));
  const stagedEntries = stagedBodies.map(body => JSON.parse(body));
  const types = hub.modules?.type?.reconcile
    ? await hub.modules.type.reconcile(hub, stagedEntries, { origin: from })
    : null;
  const policy = await returnPolicy(hub, types);
  for (let i = 0; i < staged.length; i++) {
    const body = stagedBodies[i];
    const entry = stagedEntries[i];
    if (!entry.rows.some(([table, , key, fields]) => policy.erased(table, key, fields))) {
      for (const digest of ledger.digests(entry)) {
        if (hub.objects?.info(digest)?.kept) continue;
        try {
          const content = await link.stream("return.object", { receipt: recovery.id, digest, from: 0 }, AbortSignal.timeout(30000));
          await hub.objects.put(content, { digest, kept: true });
        } catch (error) {
          if (link.done || hub.signal.aborted) throw error;
        }
      }
    }
    ledger.picture.return(body, policy);
  }
  await hub.flushed();
  store.tx(() => store.run("UPDATE neighbor SET recovered=? WHERE id=? AND retired=?", hub.now(), from, recovery.id));
  await hub.flushed();
  peer.emit("recovered:" + from);
}
