/** The hub serializes writes, publishes only committed changes and owns one deadline per timer key. */
import { scheduler, setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import pkg from "../package.json" with { type: "json" };
import { Table } from "./store.mjs";
import { isDiskFull } from "./answer.mjs";
import { Reactions } from "./react.mjs";
import { Clock } from "./clock.mjs";
import { cut, history, limits, thin, upgraded } from "./thin.mjs";
import { boundEvidence } from "./scrub.mjs";
import { changed, closeWindows, through } from "./rights.mjs";
import { copy } from "./copy.mjs";
import { checkpoint, closeFar, far, noteWrite, writable } from "./far.mjs";
import { Jobs, outcome } from "./job.mjs";

import { Ledger, alone } from "./ledger.mjs";
import { checkFile } from "./picture.mjs";
import { pendingReview } from "./call.mjs";
import { Objects } from "./object.mjs";
import { doVerb, read, row } from "./access.mjs";
import { MODULE_FILE, use, start, stop, scheduled } from "./frame.mjs";
import { door } from "./door.mjs";
import { expectWipes, incomingWipes } from "./erasure.mjs";
import { answer, ask, bindAnswers } from "./relay.mjs";

const EVENT_BYTES = 4096;
export const fitsEvent = data => data == null || Buffer.byteLength(JSON.stringify(data)) <= EVENT_BYTES;

export function machineOf(hub, by, ref) {
  const [kind, id] = ref?.split("/") ?? [];
  if (kind === "machine" && id) return id;
  const table = hub.tables[kind];
  if (id && table?.columns?.includes("machine") && table.columns.includes(table.key)) {
    const found = hub.store.value(`SELECT machine FROM ${table.name} WHERE ${table.key}=?`, id);
    if (found) return found;
  }
  return (by && hub.tables.session?.columns.includes("machine") &&
    hub.store.value("SELECT machine FROM session WHERE name=?", by)) || (hub.ledger?.id ?? "here");
}

function changes() {
  return { events: [], refs: new Set(), tasks: [], rows: new Map(), mutations: [], customOrders: new Set() };
}

export const LEVELS = ["fact", "notice", "warning", "error"];

const TABLES = `
CREATE TABLE IF NOT EXISTS event (
  seq INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT, zone TEXT, by TEXT,
  level INTEGER NOT NULL DEFAULT 0,
  text TEXT, data TEXT, detail TEXT,
  machine TEXT NOT NULL DEFAULT 'here',
  origin TEXT, sourceSeq INTEGER,
  ledgerSeq INTEGER,
  class TEXT, code TEXT, thing TEXT, trouble INTEGER,
  trace TEXT,
  hop INTEGER NOT NULL DEFAULT 0,
  held INTEGER, era TEXT);
CREATE INDEX IF NOT EXISTS event_ref ON event(ref, seq);
CREATE INDEX IF NOT EXISTS event_zone ON event(zone, seq);
CREATE INDEX IF NOT EXISTS event_kind ON event(kind, seq);
CREATE INDEX IF NOT EXISTS event_by ON event(by, seq) WHERE by IS NOT NULL;
CREATE INDEX IF NOT EXISTS event_level ON event(level, seq) WHERE level > 0;
CREATE INDEX IF NOT EXISTS event_trace ON event(trace, seq) WHERE trace IS NOT NULL;
CREATE INDEX IF NOT EXISTS event_detail ON event(seq) WHERE detail IS NOT NULL;
CREATE INDEX IF NOT EXISTS event_at ON event(at);
CREATE INDEX IF NOT EXISTS event_trouble ON event(trouble, seq) WHERE trouble IS NOT NULL;
CREATE INDEX IF NOT EXISTS event_samples ON event(trouble, at) WHERE level>=2 AND trouble IS NOT NULL;
CREATE INDEX IF NOT EXISTS event_fault ON event(class, at, seq) WHERE class IS NOT NULL;
CREATE INDEX IF NOT EXISTS event_code ON event(code, seq) WHERE code IS NOT NULL;
CREATE INDEX IF NOT EXISTS event_timeline ON event(at, origin, seq) WHERE origin IS NOT NULL;
CREATE INDEX IF NOT EXISTS event_untraced ON event(level) WHERE trace IS NULL;
CREATE INDEX IF NOT EXISTS event_crash_report ON event(json_extract(data,'$.report'))
  WHERE kind='hub.started' AND json_extract(data,'$.report') IS NOT NULL;
CREATE INDEX IF NOT EXISTS event_line ON event(origin, ledgerSeq);
CREATE TABLE IF NOT EXISTS reader (
  name TEXT PRIMARY KEY,
  seq INTEGER NOT NULL, made INTEGER NOT NULL DEFAULT 1, after TEXT,
  state TEXT NOT NULL DEFAULT 'runs', at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS stuck (
  step TEXT NOT NULL, what TEXT NOT NULL, tries INTEGER NOT NULL, next INTEGER, why TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (step, what)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS stuck_next ON stuck(next) WHERE next IS NOT NULL;
CREATE TABLE IF NOT EXISTS rest (
  step TEXT PRIMARY KEY, since INTEGER NOT NULL, why TEXT NOT NULL, by TEXT NOT NULL, version TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS job (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, key TEXT NOT NULL,
  side TEXT,
  ref TEXT, data TEXT, by TEXT, state TEXT NOT NULL,
  more TEXT,
  attempt INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, next INTEGER NOT NULL, began INTEGER, why TEXT,
  trace TEXT, hop INTEGER NOT NULL DEFAULT 0, UNIQUE (kind, key));
CREATE INDEX IF NOT EXISTS job_open ON job(next) WHERE state = 'open';
CREATE INDEX IF NOT EXISTS job_ready ON job(kind,state,next);
CREATE INDEX IF NOT EXISTS job_side ON job(kind, side) WHERE state IN ('begun','unsure');
CREATE TABLE IF NOT EXISTS made (module TEXT PRIMARY KEY, n INTEGER NOT NULL, after TEXT, version TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS span (
  zone TEXT NOT NULL, origin TEXT NOT NULL, after INTEGER NOT NULL DEFAULT 0, last INTEGER NOT NULL,
  chapter TEXT NOT NULL, PRIMARY KEY (chapter, zone, origin)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS span_position ON span(zone,origin,last);
CREATE TABLE IF NOT EXISTS answer (device TEXT, caller TEXT, key TEXT, call TEXT NOT NULL,
  state TEXT NOT NULL, body TEXT, at INTEGER NOT NULL, place TEXT, PRIMARY KEY (device, caller, key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS setting (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS group_setting (name TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export class Hub {
  handles = new Map();
  verbs = new Map();
  reads = new Map();
  rows = new Map();
  tables = {};
  modules = {};
  settings = new Map(Object.entries(limits));
  live = {};
  #checks = [];
  #preparations = [];
  kinds = new Map();
  aliases = new Map();
  jobs = new Map();
  timings = new Map();
  #stop = new AbortController();
  get signal() { return this.#stop.signal; }
  door(name) { return door(name); }
  get closing() { return this.signal.aborted; }
  #replaying = false;
  #telemetry = null;
  get replaying() { return this.#replaying || Boolean(this.#news?.remote); }
  #listeners = new Set();
  #news = null;
  #disk;
  #queue = [];
  #telling = false;
  #touched = new Set();
  #faults = new Set();
  #maintenance;
  #initialSweep;
  #admitting = false;
  #avalancheEmitting = false;
  #traceBurst = new Map();
  #slowTimes = [];
  #measureTime;

  constructor(store, { owner = true, now = Date.now, steady = () => performance.now(), log = console.error, verifyIdempotent = false } = {}) {
    Object.assign(this, { store, owner, now, log });
    this.#measureTime = steady;
    this.clock = new Clock(this, steady, (key, run) => this.#guard(key, run));
    if (!store.readOnly) {
      store.declare(TABLES);
      store.version(pkg.version);
      store.exec("PRAGMA wal_autocheckpoint=0");
    }
    if (!store.readOnly) store.run("INSERT OR IGNORE INTO reader(name,seq,at) VALUES ('head',0,?)", now());
    this.reactions = new Reactions(this, { verifyIdempotent });
    this.work = new Jobs(this);
    store.write = task => this.tx(task);
    store.onFailure = error => this.#failFlush(error);
    this.objects = new Objects(this);
    this.events = new Table(store, "event", { key: "seq", json: ["data"] });
    this.events.number = () => this.#reserve();
  }

  cut(chapter, zones, numbers) { return cut(this, chapter, zones, numbers); }
  thin() { return thin(this); }

  maintain() {
    if (!this.#maintenance) this.#maintenance = this.thin().then(async () => {
      await this.#initialSweep;
      if (!this.closing && this.modules.context && !this.resting.size) await this.objects.sweep({ verify: true });
      if (!this.closing) await this.store.reserve();
      if (!this.closing) this.store.run("UPDATE reader SET at=? WHERE name='thin night'", this.now());
    }).finally(() => { this.#maintenance = undefined; });
    return this.#maintenance;
  }

  history(rest = {}, ...values) {
    if (typeof rest !== "string") return history(this, rest);
    return this.store.all(`SELECT seq, at, kind, ref, zone, by, level, machine, class, text, data, held,
      trace, hop, origin, sourceSeq, ledgerSeq, code, thing, trouble, detail IS NOT NULL AS more
      FROM event ${rest}`, ...values).map(row => upgraded(this, this.events.read(row)));
  }

  get machine() { return this.ledger?.id ?? "here"; }
  get seq() { return this.store.value("SELECT seq FROM reader WHERE name='head'"); }
  get complete() { return 1 + (this.store.value("SELECT seq FROM reader WHERE name='gap'") ?? 0); }

  first(at) { return this.store.value("SELECT min(seq) FROM event WHERE at>=?", at) ?? undefined; }

  mine(ref) {
    if (!this.ledger || !ref || ref === "each") return true;
    const table = ref.split("/", 1)[0];
    if (this.tables[table] && !this.ledger.rows.schemas.has(table)) return true;
    return this.ledger.mine(ref);
  }

  register(module) {
    const { name, sql, tables } = module;
    const prepare = () => {
      if (sql && !this.store.readOnly) this.store.declare(sql);
      if (!this.store.readOnly && module.settings) {
        const names = Object.keys(module.settings).filter(k => module.settings[k].global);
        if (names.length) {
          const old = `name IN (SELECT value FROM json_each(?)) OR
            CASE WHEN json_valid(name) THEN json_extract(name,'$[0]')='zone' AND json_extract(name,'$[2]') IN (SELECT value FROM json_each(?)) END`;
          const keys = JSON.stringify(names);
          this.store.run(`INSERT INTO group_setting SELECT * FROM setting WHERE ${old}`, keys, keys);
          this.store.run(`DELETE FROM setting WHERE ${old}`, keys, keys);
        }
      }
      for (const [key, options] of Object.entries(tables ?? {})) {
        const table = this.tables[key] = new Table(this.store, key, options);
        table.changed = (table, before, after) => {
          if (!this.#news) return;
          if (this.#news.checking && !isDeepStrictEqual(before, after)) {
            const coalescingJob = key === "job" && before && after && before.id === after.id && this.jobs.get(after.kind)?.coalesce;
            if (!coalescingJob) this.#news.mutations.push(key);
          }
          for (const row of [before, after]) if (row) {
            const ref = table.ref(row);
            if (ref) this.#news.refs.add(ref);
            if (!this.#news.rows.has(key)) this.#news.rows.set(key, new Set());
            this.#news.rows.get(key).add(table.identity(row));
          }
        };
      }
      if (!this.store.readOnly) for (const digest of module.digests ?? []) {
        const [table, column] = digest.split(".");
        this.store.exec(`CREATE INDEX IF NOT EXISTS "digest ${digest}" ON ${table}(${column})`);
      }
      if (!this.store.readOnly) return this.reactions.prepare(module);
    };
    let install;
    try { install = this.store.readOnly ? prepare() : this.store.tx(prepare); }
    catch (error) {
      for (const key of Object.keys(tables ?? {})) delete this.tables[key];
      throw error;
    }
    install?.();
    if (name === "history") this.captureHistory = module.captureHistory;
    if (name === "telemetry") this.#telemetry = module;
    for (const [kind, spec] of Object.entries(module.events ?? {}))
      for (const [old, data] of Object.entries(spec.was ?? {})) this.aliases.set(old, { kind, data });
    if (module.check) this.#checks.push(module.check);
    if (module.prepare) this.#preparations.push(module.prepare);
    for (const group of ["events", "due", "jobs", "follow", "derived", "books", "figures", "retries"]) {
      const target = this[group === "events" ? "kinds" : group] ??= new Map();
      for (const [key, spec] of Object.entries(module[group] ?? {})) target.set(key, typeof spec === "function" ? spec : { ...spec, module: name });
    }
    this.watch ??= new Map();
    this.upkeep ??= new Map();
    for (const [key, spec] of Object.entries(module.watch ?? {})) {
      if (spec?.every != null) this.upkeep.set(key, { ...spec, name: key, module: name, file: module[MODULE_FILE] ?? spec.file ?? null });
      else this.watch.set(key, { ...spec, module: name });
    }
    this.heals ??= new Map();
    for (const [kind, fn] of Object.entries(module.heals ?? {})) {
      const list = this.heals.get(kind) ?? [];
      list.push({ fn, module: name });
      this.heals.set(kind, list);
    }
    this.doctor ??= [];
    for (const check of module.doctor ?? []) this.doctor.push({ ...check, module: name });
  }

  use(...modules) { return use(this, modules); }

  skip(step, why, by) { return this.commit(() => this.reactions.skip(step, why, by)); }
  resume(step) { return this.commit(() => this.reactions.resume(step)); }

  care(key, refs, run) { this.after(() => this.reactions.care(key, refs, run)); }

  order(kind, options) {
    if (!this.#news) return this.commit(() => this.order(kind, options));
    return this.work.order(kind, options, this.#news.cause);
  }

  #failFlush(error) {
    this.#stop.abort(error);
    this.work.stop(error);
    this.clock.close();
  }

  flushed() {
    return this.store.flushed().catch(error => {
      this.#failFlush(error);
      throw error;
    });
  }
  through(who) { return through(this, who); }
  copy(folder, options) { return copy(this, folder, options); }
  far(name, args, caller, options) { return far(this, name, args, caller, options); }

  async dispatch(run) {
    const limit = performance.now() + 2000;
    while (this.seq - this.store.value("SELECT seq FROM reader WHERE name='on'") > 1000) {
      if (this.rest || this.closing || performance.now() >= limit)
        throw Object.assign(Error("the hub is catching up; retry the command"), { code: "away" });
      this.reactions.settle();
      await scheduler.yield();
    }
    const until = performance.now() + 5000;
    for (;;) {
      if (this.closing) throw Object.assign(Error("the hub is stopping"), { code: "away" });
      const before = this.store.generation;
      try {
        const result = await run();
        await this.flushed();
        return result;
      } catch (error) {
        if (error.errcode !== 5 || this.store.generation !== before) throw error;
        if (performance.now() + 200 > until) throw Object.assign(Error("the database is locked by another program; retry later"), { code: "away" });
        await delay(200, undefined, { signal: this.signal });
      }
    }
  }

  join(id) {
    if (this.ledger) throw new Error("this hub is already linked");
    this.ledger = this.localLedger?.join(id) ?? new Ledger(this, id);
    this.events.number = () => this.#reserve();
    for (const module of Object.values(this.modules)) module.join?.(this);
    bindAnswers(this);
    return this.ledger;
  }

  count(name, n = 1, scope) {
    const tel = this.#telemetry ?? this.modules.telemetry;
    if (this.replaying || !tel) return false;
    if (!this.#news) return tel.count(this, name, n, scope);
    this.after(() => tel.count(this, name, n, scope));
    return true;
  }

  countOwnType(typeDef, lookup, scope) {
    const tel = this.#telemetry ?? this.modules.telemetry;
    if (this.replaying || !tel?.recordOwnTypeUse) return false;
    if (!this.#news) return tel.recordOwnTypeUse(this, typeDef, lookup, scope);
    this.after(() => tel.recordOwnTypeUse(this, typeDef, lookup, scope));
    return true;
  }

  async start() {
    if (this.rest) return;
    if (!checkFile(this)) return;
    this.starting = true;
    const blockMark = this.settings?.has("diskMarks") ? this.setting("diskMarks")?.[2] : 2;
    const minFree = Number.isFinite(blockMark) && blockMark < 1
      ? Math.max(128 * 1024 ** 2, Math.ceil(blockMark * 1024 ** 3) + 64 * 1024 ** 2)
      : undefined;
    await this.store.reserve({ minFree });
    if (this.store.needsCheckpoint) await checkpoint(this);
    if (!this.ledger) this.localLedger ??= alone(this);
    this.events.number = () => this.#reserve();
    this.objects.reclaimCopyPins();
    this.reactions.settle();
    await start(this);
    this.starting = false;
    if (this.rest) return;
    this.reactions.start();
    if (this.modules.context && !this.resting.size) this.#initialSweep = this.objects.sweep().catch(error => this.fault("object sweep", error));
    this.work.kick();
    this.clock.start();
  }

  async close() {
    this.#stop.abort();
    this.work.stop(Object.assign(Error("the hub is stopping"), { code: "away" }));
    this.reactions.close();
    this.clock.close();
    this.#touched.clear();
    await Promise.all([this.#maintenance, this.#initialSweep]);
    await stop(this);
    closeWindows(this);
    await closeFar(this);
    await this.flushed();
    this.#listeners.clear();
  }

  #setting(name) {
    const setting = this.settings.get(name);
    if (!setting) throw new Error(`there is no setting ${name}`);
    return { initial: setting.value, table: setting.global ? "group_setting" : "setting" };
  }

  #key(name, zone) {
    if (zone == null) return name;
    const key = JSON.stringify(["zone", zone, name]);
    if (this.settings.has(key)) throw Error("zone setting conflicts with a global name");
    return key;
  }

  setting(name, zone) {
    const { initial, table } = this.#setting(name);
    const saved = this.store.value(`SELECT value FROM ${table} WHERE name = ?`, this.#key(name, zone));
    if (saved !== undefined) return JSON.parse(saved);
    return zone == null ? initial : this.setting(name);
  }

  setTo(name, value, zone) {
    const { initial, table } = this.#setting(name), key = this.#key(name, zone);
    if (value === undefined) return this.store.run(`DELETE FROM ${table} WHERE name=?`, key);
    const wrongType = typeof value !== typeof initial || Array.isArray(value) !== Array.isArray(initial);
    if (wrongType || value == null || typeof value === "number" && !Number.isFinite(value))
      throw new Error(`${name} expects a value like ${JSON.stringify(initial)}`);
    this.store.run(`INSERT INTO ${table} (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value`, key, JSON.stringify(value));
  }

  get dry() { return this.#news?.dry === true; }

  commit(task, { key, device, caller, call, dry, issues, waits, entry } = {}) {
    if (dry && waits) throw Error("a waiting command cannot run dry");
    const db = this.store, rollback = {};
    const enter = dry && this.#news ? run => this.isolate("dry", undefined, run) : run => this.tx(run, undefined, entry);
    let result;
    try {
      enter(() => {
        if (dry) this.#news.dry = true;
        const identity = [device, caller, key];
        if (key != null) {
          if (![device, caller, call].every(x => typeof x === "string" && x.length)) throw Error("a key needs a device, a caller and a command digest");
          const known = db.get("SELECT * FROM answer WHERE device=? AND caller=? AND key=?", ...identity);
          if (known) {
            if (!known.call) throw Object.assign(Error("this may have happened; look before you repeat it"), { code: "maybe" });
            if (known.call !== call) throw Object.assign(Error("this key was used for another command"), { code: "again" });
            if (known.state === "issued") throw Object.assign(Error("already issued: revoke it and issue a new one"), { code: "again" });
            if (entry) entry.replayed = true;
            const body = known.body == null ? undefined : JSON.parse(known.body);
            result = known.state === "begun" ? this.work.wait(body) : outcome(known.state, body);
            return known.state === "begun" ? undefined : result;
          }
        }
        result = task();
        if (typeof result?.then === "function") throw TypeError("a commit can't wait");
        if (dry) throw rollback;
        if (result?.[pendingReview]) return result;
        if (waits && !result?.done) throw Error("a waiting verb must order a job");
        if (waits && this.jobs.get(db.value("SELECT kind FROM job WHERE id=?", result.id))?.coalesce)
          throw Error("a waiting verb cannot coalesce");
        if (key != null) {
          const state = waits ? "begun" : issues ? "issued" : "done";
          const body = waits || issues ? result?.id : result;
          db.run("INSERT INTO answer(device,caller,key,call,state,body,at) VALUES (?,?,?,?,?,?,?)",
            ...identity, call, state, JSON.stringify(body) ?? null, this.now());
        }
        const reply = result;
        if (waits) result = result.done;
        return reply;
      });
    } catch (error) { if (error !== rollback) throw error; }
    return result;
  }

  // A step's memory effects are part of its savepoint, including callbacks and waiters.
  isolate(step, parent, run) {
    const outer = this.#news, child = changes();
    child.cause = { hop: (parent?.hop ?? 0) + 1, trace: parent?.trace ?? (parent?.seq && "#" + parent.seq) };
    const customOrder = Object.hasOwn(this, "order") ? this.order : null;
    this.store.exec("SAVEPOINT step");
    this.#news = child;
    if (customOrder) {
      this.order = (kind, options, ...rest) => {
        child.customOrders.add(kind + "\0" + (options?.key ?? ""));
        return customOrder.call(this, kind, options, ...rest);
      };
    }
    try {
      if (child.cause?.hop >= 32) throw Object.assign(Error("a chain of events ends after 32: " + parent.kind), { code: "loop" });
      const result = this.measure(step, run);
      if (typeof result?.then === "function") throw TypeError(step + " can't wait; make it a job");
      this.store.exec("RELEASE step");
      outer.events.push(...child.events);
      if (child.contributions) (outer.contributions ??= []).push(...child.contributions);
      outer.tasks.push(...child.tasks);
      for (const ref of child.refs) outer.refs.add(ref);
      for (const [table, ids] of child.rows) {
        if (!outer.rows.has(table)) outer.rows.set(table, new Set());
        for (const id of ids) outer.rows.get(table).add(id);
      }
      if (child.cause && (!outer.cause || child.cause.hop > outer.cause.hop)) outer.cause = child.cause;
      for (const k of child.customOrders) outer.customOrders.add(k);
      this.#lastStepOrders = child.customOrders;
      return result;
    } catch (error) {
      if (this.store.inTransaction) this.store.exec("ROLLBACK TO step; RELEASE step");
      throw error;
    } finally {
      if (customOrder) this.order = customOrder;
      this.#news = outer;
    }
  }

  #lastStepOrders = new Set();

  checkIdempotent(step, parent, run) {
    const outer = this.#news, child = changes();
    child.checking = true;
    child.cause = { hop: (parent?.hop ?? 0) + 1, trace: parent?.trace ?? (parent?.seq && "#" + parent.seq) };
    const db = this.store;
    const origRun = db.run.bind(db), origAll = db.all.bind(db);
    const customOrder = Object.hasOwn(this, "order") ? this.order : null;
    const firstOrders = this.#lastStepOrders;
    const newCustomNonCoalescing = [];
    const beforeJobs = origAll("SELECT id, kind, key, state, data, more FROM job ORDER BY id");
    const rawSnapshots = new Map();
    const dmlTable = /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+["`\[]?(\w+)/i;
    const skipRaw = new Set(["event", "reader", "stuck", "job"]);
    db.exec("SAVEPOINT idempotent_check");
    this.#news = child;
    if (customOrder) {
      this.order = (kind, options) => {
        const tag = kind + "\0" + (options?.key ?? "");
        if (!firstOrders.has(tag) && !this.jobs.get(kind)?.coalesce) newCustomNonCoalescing.push({ kind });
        return { id: 0, done: Promise.resolve() };
      };
    }
    db.run = (sql, ...args) => {
      const m = dmlTable.exec(sql);
      const tbl = m?.[1];
      if (tbl && !skipRaw.has(tbl) && !rawSnapshots.has(tbl)) {
        try { rawSnapshots.set(tbl, JSON.stringify(origAll(`SELECT * FROM "${tbl}"`))); }
        catch {}
      }
      return origRun(sql, ...args);
    };
    try {
      const result = run();
      if (typeof result?.then === "function") throw TypeError(step + " can't wait; make it a job");
      const afterJobs = origAll("SELECT id, kind, key, state, data, more FROM job ORDER BY id");
      const beforeJobIds = new Set(beforeJobs.map(j => j.id));
      const newNonCoalescing = [
        ...afterJobs.filter(j => !beforeJobIds.has(j.id) && !this.jobs.get(j.kind)?.coalesce),
        ...newCustomNonCoalescing
      ];
      const mutated = new Set(child.mutations);
      for (const [tbl, snap] of rawSnapshots) {
        try {
          if (JSON.stringify(origAll(`SELECT * FROM "${tbl}"`)) !== snap) mutated.add(tbl);
        } catch {}
      }
      const problems = [];
      if (child.events.length) problems.push(`emitted ${child.events.length} event(s): ${child.events.map(e => e.kind).join(", ")}`);
      if (newNonCoalescing.length) problems.push(`ordered non-coalescing job(s): ${newNonCoalescing.map(j => j.kind).join(", ")}`);
      if (mutated.size) problems.push(`mutated table(s): ${[...mutated].join(", ")}`);
      if (problems.length) {
        throw Object.assign(new Error(`step "${step}" is not idempotent: second run ${problems.join("; ")}`), { idempotency: true });
      }
    } finally {
      db.run = origRun;
      if (customOrder) this.order = customOrder;
      if (db.inTransaction) db.exec("ROLLBACK TO idempotent_check; RELEASE idempotent_check");
      this.#news = outer;
    }
  }

  tx(task, remote, call) {
    if (this.#news) return task();
    writable(this);
    const news = this.#news = changes();
    let result;
    try {
      const run = this.#disk && !remote ? () => { this.emit("hub.disk", this.#disk); return task(); } : task;
      const ledger = this.ledger ?? this.localLedger;
      result = this.store.tx(remote ? () => {
        news.remote = true;
        incomingWipes(this, remote);
        run();
        news.entry = remote;
        for (const { seq, detail, ...event } of remote.events)
          this.#record({ ...event, seq: this.#reserve(), sourceSeq: event.sourceSeq ?? seq,
            ledgerSeq: event.ledgerSeq ?? remote.seq, more: !!detail }, detail);
        for (const ref of remote.refs ?? []) news.refs.add(ref);
      } : ledger ? () => ledger.capture(run, news, call) : run);
      if (remote && this.live.pendingWipes) expectWipes(this);
      if (!remote && this.#disk) {
        this.#disk = undefined;
        news.tasks.push(() => this.later("recover disk space", 0, () => this.maintain()));
      }
    } catch (cause) {
      if (!isDiskFull(cause)) throw cause;
      const released = this.store.releaseSpare();
      const machine = this.ledger?.id ?? "here";
      const text = "The disk is full: nothing was written. Free some space and retry the command.";
      this.#disk ??= { at: this.now(), level: 3, class: "machine", code: "disk.full", thing: "disk/" + machine, by: "hub", ref: "machine/" + machine, text, detail: cause.message };
      this.live.diskFull = { at: this.now(), releasedSpare: Boolean(released || (this.store.spareNeeded && !this.store.hasSpare)) };
      throw Object.assign(Error(text, { cause }), { code: "full" });
    } finally { this.#news = null; }
    return scheduled(() => {
      for (const event of news.events) if (event.ref) news.refs.add(event.ref);
      changed(this);
      noteWrite(this);
      if (news.entry || news.events.length || news.refs.size || news.tasks.length || news.rows.size) this.#tell(news);
      this.reactions.settle();
      return result;
    });
  }

  #reserve() {
    return this.store.value("UPDATE reader SET seq=seq+1, at=? WHERE name='head' RETURNING seq", this.now());
  }

  emit(kind, fields = {}) {
    if (!this.#news) return this.tx(() => this.emit(kind, fields));
    if (!this.kinds.has(kind) && this.modules[kind.split(".")[0]]?.events) throw Error("nobody declares the event " + kind);
    if (!fitsEvent(fields.data)) throw Error(`event data exceeds ${EVENT_BYTES} bytes`);
    const { cause } = this.#news;
    const draft = { ...fields, seq: this.#reserve(), kind, at: fields.at ?? this.now(),
      level: fields.level ?? 0, trace: fields.trace ?? cause?.trace, hop: cause?.hop ?? 0 };
    draft.machine ??= machineOf(this, draft.by, draft.ref);
    for (const prepare of this.#preparations) prepare(this, draft);
    if (draft.text?.length > 300) draft.text = [...draft.text].slice(0, 300).join("");
    if (draft.detail != null) draft.detail = boundEvidence(draft.detail).text;
    if (draft.level >= 2 && !kind.startsWith("trouble.") && !this.#admitting) {
      this.#admitting = true;
      try { scheduled(() => this.modules.trouble?.take?.(this, draft)); }
      finally { this.#admitting = false; }
    }
    const { seq, at, ref, zone, by, level, machine, class: category, text, data, detail, code, thing, trouble, trace, hop } = draft;
    const event = { seq, at, kind, ref, zone, by, level, machine, class: category, text, data, more: !!detail, code, thing, trouble, trace, hop };
    if (this.ledger) event.origin = this.ledger.id;
    const recorded = this.#record(event, detail);
    if (draft.trace && kind !== "hub.loop" && !this.#avalancheEmitting && !this.replaying &&
        !draft.data?.bulkImport && !this.live.bulkImport && !this.rest && !this.closing && !this.store.readOnly) {
      const now = draft.at;
      const limit = this.live.avalancheLimit ?? 1000;
      let bucket = this.#traceBurst.get(draft.trace);
      if (!bucket || now - bucket.start >= 60_000) {
        if (this.#traceBurst.size > 512) {
          for (const [k, b] of this.#traceBurst) if (now - b.start >= 60_000) this.#traceBurst.delete(k);
        }
        bucket = { start: now, count: 0, reported: false };
        this.#traceBurst.set(draft.trace, bucket);
      }
      bucket.count++;
      if (bucket.count >= limit && !bucket.reported) {
        bucket.reported = true;
        this.#avalancheEmitting = true;
        try {
          const machine = this.ledger?.id ?? "here";
          this.emit("hub.loop", {
            ref: draft.ref ?? "machine/" + machine, zone: draft.zone, by: "hub", level: 3,
            class: "hub", code: "avalanche", thing: "hub/" + machine, trace: draft.trace,
            text: `Trace ${draft.trace} emitted ${bucket.count} events within 60 seconds.`,
            data: { trace: draft.trace, count: bucket.count, windowSec: 60, kind, code: "avalanche" }
          });
        } finally {
          this.#avalancheEmitting = false;
        }
      }
    }
    return recorded;
  }

  #record(event, detail) {
    this.events.add({ ...event, detail });
    const events = this.#news.events;
    events.push(event);
    if (events.at(-2)?.seq > event.seq) events.sort((a, b) => a.seq - b.seq);
    return event;
  }

  contribute(fact) {
    if (!this.#news || this.replaying) throw Error("a contribution needs a local transaction");
    (this.#news.contributions ??= []).push(fact);
  }

  /** The row of REF has changed in a way that is not worth an event, such as the step a session is on. Several changes travel together. */
  touch(ref) {
    if (this.closing) return;
    if (this.#news) return void this.#news.refs.add(ref);
    if (!this.#touched.size) this.later("publish touches", 120, () => {
      const refs = this.#touched;
      this.#touched = new Set();
      this.#tell({ ...changes(), refs });
      this.reactions.settle();
    });
    this.#touched.add(ref);
  }

  /** Runs TASK once the transaction under way is kept; what reaches out to a terminal, a repository or the network belongs here. */
  after(task) {
    if (this.#news) this.#news.tasks.push(task);
    else this.#guard("afterwards", task);
  }

  listen(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #tell(news) {
    this.#queue.push(news);
    if (this.#telling) return;
    this.#telling = true;
    try {
      for (let next; (next = this.#queue.shift());) {
        const prevReplay = this.#replaying;
        if (next.remote) this.#replaying = true;
        try {
          this.reactions.changed(next);
        } finally {
          this.#replaying = prevReplay;
        }
        if (this.#listeners.size) {
          const recipients = [...this.#listeners];
          const deliver = () => {
            for (const listener of recipients) if (this.#listeners.has(listener))
              this.#guard("a listener", () => listener(next));
          };
          if (this.store.sync) this.flushed().then(deliver, error => this.#stop.abort(error));
          else deliver();
        }
        for (const task of next.tasks ?? []) this.#guard("afterwards", task);
      }
    } finally {
      this.#telling = false;
      this.#faults.clear();
    }
  }

  measure(step, run) {
    this.step?.(step);
    const start = this.#measureTime();
    try { return run(); }
    finally {
      const elapsed = this.#measureTime() - start;
      if (elapsed > 50) {
        const entry = this.timings.get(step) ?? { slow: 0, max: 0, reported: -Infinity };
        entry.slow++;
        entry.max = Math.max(entry.max, elapsed);
        this.timings.set(step, entry);
        if (elapsed > 250 && start - entry.reported >= 3600000 && !this.rest && !this.closing && !this.store.readOnly) {
          entry.reported = start;
          this.after(() => this.emit("hub.heavy", { level: 2, by: "hub", data: { step, ms: Math.round(elapsed) } }));
        }
        const isCommit = /^commit\b/.test(step);
        if ((elapsed > 1000 || (isCommit && elapsed > 200)) && !this.rest && !this.closing && !this.store.readOnly) {
          const cutoff = start - 3_600_000;
          while (this.#slowTimes.length && this.#slowTimes[0] < cutoff) this.#slowTimes.shift();
          this.#slowTimes.push(start);
          if (this.#slowTimes.length >= 3 && (this.live.hubSlowerReportedAt == null || start - this.live.hubSlowerReportedAt >= 3_600_000)) {
            this.live.hubSlowerReportedAt = start;
            const machine = this.ledger?.id ?? "here";
            const count = this.#slowTimes.length;
            this.after(() => this.emit("hub.heavy", {
              ref: "machine/" + machine, by: "hub", level: 2, class: "hub", code: "slower",
              thing: "hub/" + machine,
              text: `Hub saw ${count} slow operations within an hour (latest ${step}: ${Math.round(elapsed)} ms).`,
              data: { step, ms: Math.round(elapsed), count, code: "slower" }
            }));
          }
        }
      }
    }
  }

  #guard(where, task) {
    try {
      const result = scheduled(() => this.measure(where, task));
      return typeof result?.then === "function" ? result.catch(error => this.fault(where, error)) : result;
    } catch (error) {
      this.fault(where, error);
    }
  }

  /** A failing reaction must not report its own report. Independent recurrences belong to the trouble's history. */
  fault(where, error) {
    if (this.#faults.has(where)) return;
    this.#faults.add(where);
    const key = `${where}: ${error.message}`;
    this.log(new Date(this.now()).toISOString(), where, error.stack ?? error);
    try {
      scheduled(() => {
        const diskFull = isDiskFull(error) || error.code === "full" || /ENOSPC|no space left|disk (?:is )?full/i.test(key);
        const story = diskFull ? "hub.disk" : "hub.fault";
        const site = error.stack?.match(/^\s*at (.+?\.m?js:\d+):\d+/m)?.[1];
        const machine = this.ledger?.id ?? "here";
        this.emit("hub.fault", { level: 3, by: "hub", ref: "machine/" + machine, machine, story, detail: error.stack ?? key,
          ...(diskFull && { class: "machine", code: "disk.full", thing: "disk/" + machine }),
          data: { step: where, site, code: diskFull ? "disk.full" : (error.code ?? error.name) } });
        this.count(story);
        if (this.modules.telemetry?.recordError && !this.resting?.has("telemetry")) {
          try { this.modules.telemetry.recordError(this, error, { site, at: this.now() }); } catch {}
        }
      });
    } catch (second) {
      this.log("could not record it:", second.message);
    }
  }

  at(key, at, task) {
    if (this.#news) this.after(() => this.clock.at(key, at, task));
    else this.clock.at(key, at, task);
  }

  later(key, ms, task) {
    if (this.#news) this.after(() => this.clock.later(key, ms, task));
    else this.clock.later(key, ms, task);
  }

  rearm() { this.clock.rearm(); }
  dueAt(key) { return this.clock.dueAt(key); }

  checkWrite(verb, args, caller) {
    for (const check of this.#checks) check(this, verb, args, caller);
  }

  do(name, given, caller, call) { return doVerb(this, name, given, caller, call); }
  read(name, args, view) { return read(this, name, args, view); }
  row(ref, view) { return row(this, ref, view); }
  ask(end, op, body, options) { return ask(this, end, op, body, options); }
  answer(op, run) { return answer(this, op, run); }
}

export const leads = caller => ["lead", "user", "hub"].includes(caller?.role);
export const chief = caller => leads(caller) || caller?.role === "coord";
