import { DatabaseSync, constants as sql } from "node:sqlite";
import { Table } from "./store.mjs";
import { charge, read, row } from "./access.mjs";
import { access, allows, fail, levels } from "./rights.mjs";
import { revision } from "./revision.mjs";
import { logPosition } from "./positions.mjs";
import { leaving } from "./leaving.mjs";

const quote = name => '"' + name.replaceAll('"', '""') + '"';
const tokens = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]/g;
function namesSchema(query) {
  const bare = query.replace(tokens, t => /^(?:main|temp)$/i.test(t.slice(1, -1)) ? " main " : " ");
  return /\b(?:main|temp)\s*\./i.test(bare);
}
const eventSees = hasReceipt => `CASE WHEN kind='away.seen' THEN [by]=(SELECT self FROM meta)
    WHEN kind LIKE 'notice.%' AND json_extract(event.data,'$.type')='access-reply' THEN
      NOT (SELECT guest FROM meta) AND EXISTS (SELECT 1 FROM json_each(event.data,'$.to') t JOIN me ON me.name = t.value)
    WHEN class='access' THEN (
      (zone IS NULL AND (SELECT admin_all FROM meta) OR zone IN (SELECT zone FROM reach WHERE level=5))
      AND NOT EXISTS (SELECT 1 FROM json_each(event.data,'$.zones') z WHERE
        CASE WHEN z.value='*' THEN NOT (SELECT admin_all FROM meta)
          ELSE z.value NOT IN (SELECT zone FROM reach WHERE level=5) END))
    ELSE zone IN (SELECT zone FROM reach) OR (zone IS NULL AND ([by] IN (SELECT name FROM me)${hasReceipt ? ` OR (kind LIKE 'message.%' AND EXISTS (
      SELECT 1 FROM main.receipt r WHERE r.reader IN (SELECT name FROM me) AND event.ref = 'message/' || r.message))` : ""})) END`;
const event = { key: "seq", json: ["data"],
  hides: { detail: `NOT coalesce(held,0) AND (zone IN (SELECT zone FROM reach WHERE level>=3)
    OR (zone IS NULL AND ([by]=(SELECT principal FROM meta) OR (SELECT global_work FROM meta))))` } };

function column(name, hides) {
  const field = quote(name);
  if (!hides || !Object.hasOwn(hides, name)) return field;
  const rule = hides[name], level = levels.indexOf(rule);
  if (rule === "never") return "NULL AS " + field;
  const when = level > 0 ? `zone IN (SELECT zone FROM reach WHERE level >= ${level})` : rule;
  return `CASE WHEN ${when} THEN ${field} END AS ${field}`;
}

function views(hub, db) {
  const covered = new Set();
  const hasReceipt = Boolean(hub.tables.receipt);
  for (const { name, type } of hub.store.all(`SELECT name,type FROM pragma_table_list
    WHERE schema='main' AND type IN ('table','virtual') AND name NOT LIKE 'sqlite_%'`)) {
    const { sees, hides } = name === "event" ? { ...event, sees: eventSees(hasReceipt) }
      : name === "home" ? { sees: "zone = '' OR zone IN (SELECT zone FROM reach)" } : hub.tables[name] ?? {};
    const table = quote(name);
    const fields = hub.store.all(`PRAGMA table_info(${table})`).map(c => column(c.name, hides));
    if (type === "virtual") fields.push("rowid AS rowid", table + " AS " + table, "rank AS rank");
    const condition = sees === "zone" ? "zone IN (SELECT zone FROM reach)" : sees || "0";
    db.exec(`CREATE TEMP VIEW ${table} AS SELECT ${fields} FROM main.${table} WHERE ${condition}`);
    covered.add(name);
  }
  return (op, name, field, schema, via) => {
    if (op === sql.SQLITE_SELECT || op === sql.SQLITE_RECURSIVE || op === sql.SQLITE_FUNCTION) return sql.SQLITE_OK;
    if (op === sql.SQLITE_READ && (schema === "temp" || covered.has(via) || !field && covered.has(name) ||
        name === "json_each" || name === "json_tree")) return sql.SQLITE_OK;
    return sql.SQLITE_DENY;
  };
}

function open(hub, reach) {
  const db = new DatabaseSync(hub.store.source, { readOnly: true });
  try {
    db.exec(`PRAGMA temp_store=MEMORY; PRAGMA trusted_schema=OFF;
      CREATE TEMP TABLE reach(zone TEXT PRIMARY KEY,level INTEGER) WITHOUT ROWID;
      CREATE TEMP TABLE me(name TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TEMP TABLE meta(admin_all INTEGER NOT NULL, principal TEXT, global_work INTEGER NOT NULL, shelf INTEGER NOT NULL, global_see INTEGER, guest INTEGER, plan_task TEXT, actor_person TEXT, self TEXT);
      CREATE TEMP TABLE common_people(person TEXT PRIMARY KEY) WITHOUT ROWID;`);
    using insert = db.prepare("INSERT INTO reach VALUES(?,?)");
    for (const [zone, level] of reach) insert.run(zone, level);
    const auth = views(hub, db), cache = new Map();
    const delMe = db.prepare("DELETE FROM me");
    const delMeta = db.prepare("DELETE FROM meta");
    const delCommon = db.prepare("DELETE FROM common_people");
    const addMe = db.prepare("INSERT INTO me VALUES(?)");
    const setMeta = db.prepare("INSERT INTO meta VALUES(?,?,?,?,?,?,?,?,?)");
    const fillCommon = hub.tables.granted ? db.prepare(`INSERT INTO common_people
      WITH RECURSIVE above(id) AS (
        SELECT zone FROM reach UNION SELECT coalesce(z.parent,'*') FROM main.zone z JOIN above a ON z.id=a.id WHERE NOT z.isolated
      ) SELECT DISTINCT g.person FROM main.granted g JOIN above a ON a.id=g.zone
        WHERE g.until IS NULL OR g.until>?`) : null;
    const fixed = [delMe, delMeta, delCommon, addMe, setMeta, ...(fillCommon ? [fillCommon] : [])];
    let last, commonRev = -1, commonExpires = 0;
    return {
      identify(a) {
        const rev = revision(hub), now = hub.now();
        const needCommon = fillCommon && (commonRev !== rev.n || now >= commonExpires);
        if (last === a && !needCommon) return;
        last = null;
        if (needCommon) {
          delCommon.run();
          fillCommon.run(now);
          commonRev = rev.n;
          commonExpires = rev.expires;
        }
        delMe.run();
        delMeta.run();
        for (const name of a.names) addMe.run(name);
        const isProgram = a.caller.role === "program" || Boolean(a.caller.name && a.caller.name !== a.caller.person && hub.tables.session?.get(a.caller.name)?.origin === "program");
        const actorPerson = !a.caller.as && a.caller.trust !== "outside" && a.caller.person !== "guest" && !isProgram ? a.caller.person ?? null : null;
        setMeta.run(Number(a.global === 5), a.caller.name, Number(a.global >= 3), Number(a.global > 0 || !!a.shelf),
          Number(a.global >= 1), Number(a.caller.person === "guest" || a.caller.as === "guest"), a.rootPlan?.task ?? null,
          actorPerson, a.human && a.caller.as == null ? a.caller.person : null);
        last = a;
      },
      statement(query) {
        if (cache.has(query)) return cache.get(query);
        if (namesSchema(query)) throw Error("a window cannot name a schema");
        if (cache.size >= 128) {
          const [key, first] = cache.entries().next().value;
          first.close();
          cache.delete(key);
        }
        // FTS5 needs its own shadow tables while executing, never while a module's SQL is being prepared.
        db.setAuthorizer(auth);
        try {
          const statement = db.prepare(query);
          cache.set(query, statement);
          return statement;
        } finally { db.setAuthorizer(null); }
      },
      close() {
        for (const statement of fixed) statement.close();
        for (const statement of cache.values()) statement.close();
        db.close();
      }
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

function ownerBlockedViews(hub, db) {
  const covered = new Set();
  const tables = hub.store.all(`SELECT name,type FROM pragma_table_list
    WHERE schema='main' AND type IN ('table','virtual') AND name NOT LIKE 'sqlite_%'`);
  const colsOf = new Map(tables.map(({ name }) => [name, hub.store.all(`PRAGMA table_info(${quote(name)})`).map(c => c.name)]));
  const names = new Set(tables.map(t => t.name));
  for (const { name, type } of tables) {
    const table = quote(name);
    const cols = colsOf.get(name);
    const fields = cols.map(quote);
    if (type === "virtual") fields.push("rowid AS rowid", table + " AS " + table, "rank AS rank");
    let condition = "1";
    if (name === "zone") condition = "id NOT IN (SELECT zone FROM blocked)";
    else if (cols.includes("zone")) condition = "(zone IS NULL OR zone NOT IN (SELECT zone FROM blocked))";
    else if (name === "halt") condition = "(scope IS NULL OR scope NOT IN (SELECT 'zone/' || zone FROM blocked))";
    else if (cols.includes("entry") && names.has("artifact")) condition = "entry NOT IN (SELECT id FROM main.artifact WHERE zone IN (SELECT zone FROM blocked))";
    else if (cols.includes("task") && names.has("task")) condition = "task NOT IN (SELECT id FROM main.task WHERE zone IN (SELECT zone FROM blocked))";
    else if (cols.includes("message") && names.has("message")) condition = "message NOT IN (SELECT id FROM main.message WHERE zone IN (SELECT zone FROM blocked))";
    else if (cols.includes("proof") && names.has("proof")) condition = "proof NOT IN (SELECT id FROM main.proof WHERE zone IN (SELECT zone FROM blocked))";
    else if (cols.includes("run_id") && names.has("run")) condition = "run_id NOT IN (SELECT id FROM main.run WHERE zone IN (SELECT zone FROM blocked))";
    else if (cols.includes("repo") && names.has("repo")) condition = "repo NOT IN (SELECT id FROM main.repo WHERE zone IN (SELECT zone FROM blocked))";
    else if (name === "words" && names.has("found")) condition = "rowid NOT IN (SELECT id FROM main.found WHERE zone IN (SELECT zone FROM blocked))";
    db.exec(`CREATE TEMP VIEW ${table} AS SELECT ${fields} FROM main.${table} WHERE ${condition}`);
    covered.add(name);
  }
  return (op, name, field, schema, via) => {
    if (op === sql.SQLITE_SELECT || op === sql.SQLITE_RECURSIVE || op === sql.SQLITE_FUNCTION) return sql.SQLITE_OK;
    if (op === sql.SQLITE_READ && (schema === "temp" || covered.has(via) || !field && covered.has(name) ||
        name === "json_each" || name === "json_tree")) return sql.SQLITE_OK;
    return sql.SQLITE_DENY;
  };
}

function openOwnerBlocked(hub, blockedZones) {
  const db = new DatabaseSync(hub.store.source, { readOnly: true });
  try {
    db.exec("PRAGMA temp_store=MEMORY; PRAGMA trusted_schema=OFF; CREATE TEMP TABLE blocked(zone TEXT PRIMARY KEY) WITHOUT ROWID;");
    using insert = db.prepare("INSERT INTO blocked VALUES(?)");
    for (const zone of blockedZones.keys()) insert.run(zone);
    const auth = ownerBlockedViews(hub, db), cache = new Map();
    return {
      identify() {},
      statement(query) {
        if (cache.has(query)) return cache.get(query);
        if (namesSchema(query)) throw Error("a window cannot name a schema");
        if (cache.size >= 128) {
          const [key, first] = cache.entries().next().value;
          first.close();
          cache.delete(key);
        }
        db.setAuthorizer(auth);
        try {
          const statement = db.prepare(query);
          cache.set(query, statement);
          return statement;
        } finally { db.setAuthorizer(null); }
      },
      close() {
        for (const statement of cache.values()) statement.close();
        db.close();
      }
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

function acquire(hub, a) {
  const windows = hub.live.windows ??= new Map();
  const ownerBlocked = Boolean(a.all);
  const key = ownerBlocked
    ? "owner-blocked:" + JSON.stringify([...(a.blockedZones?.keys() ?? [])].sort())
    : JSON.stringify([...a.reach].sort(([x], [y]) => x.localeCompare(y)));
  let entry = windows.get(key);
  if (entry) windows.delete(key);
  else {
    if (windows.size >= 64) {
      const [id, oldest] = windows.entries().next().value;
      oldest.close();
      windows.delete(id);
    }
    entry = ownerBlocked ? openOwnerBlocked(hub, a.blockedZones ?? new Map()) : open(hub, a.reach);
  }
  windows.set(key, entry);
  entry.lastUsed = hub.now();
  entry.identify(a);
  return entry;
}

export function closeWindows(hub) {
  const windows = hub.live.windows;
  if (!windows) return;
  for (const item of windows.values()) item.close();
  windows.clear();
}

export function visibleObjects(hub, store, { shared = false, agent = false } = {}) {
  const queries = Object.values(hub.modules).flatMap(m => m.digests ?? []).flatMap(ref => {
    if (!/^\w+\.\w+$/.test(ref)) throw Error("invalid content reference column");
    if (agent && ref === "run.log") return [];
    const [table, field] = ref.split(".");
    if (shared && !hub.ledger.rows.schemas.has(table)) return [];
    const live = ref === "version.digest" ? hub.store.all("PRAGMA table_info(version)")
      .filter(c => c.name === "thin" || c.name === "erased").map(c => ` AND ${quote(c.name)} IS NULL`).join("") : "";
    return [`SELECT 1 FROM ${quote(table)} WHERE ${quote(field)}=?${live} LIMIT 1`];
  });
  if (shared) queries.push("SELECT 1 FROM ledger WHERE wiped IS NULL AND json_extract(body,'$.call.answer.object')=? LIMIT 1");
  const named = digest => queries.some(query => store.value(query, digest));
  const visible = digest => named(digest) || hub.store.all("SELECT DISTINCT whole FROM part WHERE digest=?", digest).some(row => named(row.whole));
  function require(digest) {
    if (!visible(digest)) throw Object.assign(Error("content is missing"), { code: "content.missing" });
  }
  return {
    info: digest => visible(digest) ? hub.objects.info(digest) : undefined,
    inline(digest) { require(digest); return hub.objects.inline(digest); },
    stream(digest, options) {
      require(digest);
      return (async function* () {
        for await (const data of hub.objects.stream(digest, options)) {
          require(digest);
          yield data;
        }
      })();
    },
    async get(digest) {
      require(digest);
      const result = await hub.objects.get(digest);
      require(digest);
      return result;
    }
  };
}

export function through(hub, who) {
  if ("access" in hub) return hub;
  const caller = Object.freeze({ ...who });
  let a, seen, live;
  function current() {
    if (hub.closing) throw fail(503, "this entrance is closed");
    if (hub.live.pendingWipes) throw Object.assign(Error("waiting for confirmed erasures"), { status: 503 });
    const rev = revision(hub);
    if (!seen || rev.n !== seen.n || hub.now() >= seen.expires) {
      a = access(hub, caller);
      seen = rev;
      live = {};
    }
    return a;
  }
  const initial = current();
  if (initial.all && !initial.blockedZones?.size) return hub;
  const statement = query => acquire(hub, current()).statement(query);
  function administration() {
    const { global, human } = current();
    if (global !== 5 || !human) throw fail(403, "this entrance is closed");
    return hub.modules.watch;
  }
  const store = {
    tableInfo(name) {
      current();
      return typeof name === "string" && name && !/^sqlite_/i.test(name) ? hub.store.tableInfo(name) : [];
    },
    all: (query, ...args) => statement(query).all(...args),
    get: (query, ...args) => statement(query).get(...args),
    value: (query, ...args) => Object.values(store.get(query, ...args) ?? {})[0],
    each: (query, ...args) => store.all(query, ...args)
  };
  return {
    get access() { return current(); },
    logPosition(value) { return logPosition(hub, current().caller, value); },
    sharedHistory(method, args) {
      return hub.modules.history.project(hub, current().caller, method, args);
    },
    get live() { current(); return live; },
    get guests() { return current().human && !!hub.live.public?.guests; },
    audience: target => hub.modules.member.audience(hub, current().caller, target),
    leadZones() {
      const a = current();
      if (!a.rootLead) return [];
      return hub.store.all(`SELECT z.id,z.state FROM granted g JOIN zone z ON z.id=g.zone
        WHERE g.person='lead' AND g.level=4 AND z.isolated AND (g.until IS NULL OR g.until>?)`, hub.now())
        .filter(row => !a.reach.has(row.id)).map(({ id, state }) => ({ id, state }));
    },
    get resting() { return new Map(current().global === 5 ? hub.resting : []); },
    measure: (name, run) => hub.measure(name, run),
    get seq() { return current().global === 5 ? hub.seq : undefined; },
    get timings() { return current().global === 5 ? structuredClone(hub.timings) : new Map(); },
    zoneHome(id) {
      const a = current();
      if (!id || a.blockedZones?.has(id) || (!a.all && !a.reach.has(id))) return;
      return hub.live.helm?.homeOf("zone/" + id);
    },
    visibleLinks: () => {
      const names = new Set(store.all("SELECT id,home FROM zone").map(z => hub.modules.zone.homeOfRow(hub, z)).filter(Boolean));
      if (store.tableInfo("resource").length) {
        for (const row of store.all("SELECT DISTINCT node FROM resource WHERE kind='machine'")) if (row.node) names.add(row.node);
      }
      return hub.modules.board.links(hub, [...names]);
    },
    get machines() { return current().global === 5 ? structuredClone(hub.peer?.topology()) : undefined; },
    health: () => administration().health(hub),
    backups: args => administration().backups(hub, args),
    kit: args => hub.modules.context.show(hub, args, current().caller),
    agentWords(id, query) {
      if (!store.value("SELECT 1 FROM session WHERE name=?", id)) throw fail(404, "nothing here");
      return hub.modules.resource.agentWords(hub, id, query, current().caller);
    },
    screenMail(row) { current(); return hub.modules.message.screened(hub, row); },
    scrubGuest(text, options = {}) { return leaving(hub, { text, to: "guest", by: current().caller, zone: options.zone, task: options.task }); },
    waitsOf(id) { return hub.modules.message.explain(hub, id, current().caller, this); },
    recalls: args => hub.modules.guard.listRecalls(hub, args, current().caller),
    conversations: (args, read) => (read ? hub.modules.context.talk : hub.modules.context.talks)(hub, args, current().caller),
    fleet(name, slots, by) {
      if (current().global !== 5) throw Object.assign(Error("fleet figures need the right admin"), { code: "right" });
      return hub.modules.stats.fleet(hub, name, slots, by);
    },
    away: args => hub.modules.human.showAway(hub, args, current().caller),
    runExcerpt: args => hub.modules.run.excerpt(hub, args, current().caller),
    relayBook(entry, n, part) {
      const { caller } = current();
      if (hub.modules.message.relayBook(hub, caller, entry, n))
        return hub.modules.context.readRelay(hub, caller, entry, n, part);
    },
    get owner() { return Boolean(current().all); }, store, objects: visibleObjects(hub, store, { agent: !current().human }), now: hub.now, events: new Table(store, "event", event),
    tables: Object.fromEntries(Object.entries(hub.tables).map(([name, table]) => [name, new Table(store, name, table)])),
    modules: hub.modules, reads: hub.reads, rows: hub.rows, handles: hub.handles,
    ledger: hub.ledger && { id: hub.ledger.id }, get settings() { return current().global === 5 ? hub.settings : new Map(); },
    setting(key, zone) {
      const scope = current();
      if (zone && !allows(scope, "see", zone)) throw fail(404, "this zone is not available");
      return hub.setting(key, zone);
    },
    get complete() { current(); return hub.complete; },
    get readOnly() { return hub.readOnly; },
    get mode() { return hub.mode; },
    charge() { if (!hub.store.readOnly) charge(hub, caller); },
    read(name, args) { return read(this, name, args); },
    row(ref) { return row(this, ref); },
    history: hub.history
  };
}
