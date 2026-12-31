/** Declared periodic deadlines (expects / S108 / S145), announced silences and nightly audits. */
import { fail } from "../../core/answer.mjs";
import { isNeverSilenced } from "./codes.mjs";

export const SILENCE_MAX_MS = 7 * 86_400_000;
export const AUDIT_BATCH_LIMIT = 200;

export const EXPECT_SQL = `
CREATE TABLE IF NOT EXISTS expect_deadline (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  machine TEXT NOT NULL,
  subject TEXT NOT NULL,
  every INTEGER NOT NULL,
  class TEXT NOT NULL,
  code TEXT NOT NULL,
  thing TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_ok INTEGER NOT NULL,
  due INTEGER NOT NULL,
  trouble INTEGER
);
CREATE INDEX IF NOT EXISTS expect_due ON expect_deadline(machine, due) WHERE enabled = 1;
CREATE TABLE IF NOT EXISTS silence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thing TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'zone',
  zone TEXT,
  person TEXT,
  machine TEXT NOT NULL DEFAULT 'here',
  by TEXT NOT NULL,
  why TEXT NOT NULL,
  starts INTEGER NOT NULL,
  ends INTEGER NOT NULL,
  ended INTEGER
);
CREATE INDEX IF NOT EXISTS silence_active ON silence(thing, ends) WHERE ended IS NULL;
CREATE TABLE IF NOT EXISTS audit_history (
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  at INTEGER NOT NULL,
  mended INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS audit_recent ON audit_history(name, subject, at);
`;

export function expectId(kind, machine, subject) {
  return `${kind}@${machine}:${subject}`;
}

export class ExpectRegistry {
  constructor(store) {
    this.store = store;
    store.declare(EXPECT_SQL);
  }

  /** Register or enable a periodic deadline owned by `machine`. Never resets an already-overdue deadline on restart. */
  register({ kind, machine = "here", subject = kind, every, class: cls = "hub", code = "missing", thing, now = Date.now() }) {
    if (!kind || !Number.isFinite(every) || every <= 0) throw new Error("expect requires kind and positive every");
    const id = expectId(kind, machine, subject);
    const existing = this.store.get("SELECT * FROM expect_deadline WHERE id = ?", id);
    if (existing) {
      if (!existing.enabled) {
        this.store.run(
          "UPDATE expect_deadline SET enabled = 1, every = ?, class = ?, code = ?, thing = ?, last_ok = ?, due = ? WHERE id = ?",
          every, cls, code, thing ?? `expect/${kind}`, now, now + every, id
        );
      } else {
        this.store.run(
          "UPDATE expect_deadline SET every = ?, class = ?, code = ?, thing = ? WHERE id = ?",
          every, cls, code, thing ?? `expect/${kind}`, id
        );
      }
      return this.store.get("SELECT * FROM expect_deadline WHERE id = ?", id);
    }
    const resolvedThing = thing ?? `expect/${kind}`;
    this.store.run(
      `INSERT INTO expect_deadline (id, kind, machine, subject, every, class, code, thing, enabled, last_ok, due, trouble)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL)`,
      id, kind, machine, subject, every, cls, code, resolvedThing, now, now + every
    );
    return this.store.get("SELECT * FROM expect_deadline WHERE id = ?", id);
  }

  /** Retire a deadline on disable so no spurious fault fires. */
  retire({ kind, machine = "here", subject = kind }) {
    const id = expectId(kind, machine, subject);
    this.store.run("UPDATE expect_deadline SET enabled = 0, trouble = NULL WHERE id = ?", id);
  }

  /**
   * Advance a deadline ONLY on successful occurrence from its owning machine.
   * One machine can never advance another machine's deadline.
   */
  succeeded({ kind, machine = "here", subject = kind, now = Date.now() }) {
    const id = expectId(kind, machine, subject);
    const row = this.store.get("SELECT * FROM expect_deadline WHERE id = ?", id);
    if (!row || row.machine !== machine) return null;
    // Guard against backward clock jump moving due backwards below current last_ok + every.
    const nextOk = Math.max(row.last_ok, now);
    const nextDue = nextOk + row.every;
    this.store.run(
      "UPDATE expect_deadline SET last_ok = ?, due = ?, trouble = NULL WHERE id = ?",
      nextOk, nextDue, id
    );
    return this.store.get("SELECT * FROM expect_deadline WHERE id = ?", id);
  }

  /**
   * Check overdue deadlines for `machine`.
   * Reuses the same incident across restarts and backward clock jumps (never duplicates!).
   */
  checkDue({ machine = "here", now = Date.now(), openIncident }) {
    const rows = this.store.all(
      "SELECT * FROM expect_deadline WHERE enabled = 1 AND machine = ? AND due <= ?",
      machine, now
    );
    const fired = [];
    for (const row of rows) {
      if (row.trouble != null) {
        // Incident already open for this overdue cycle — do not duplicate!
        continue;
      }
      const fault = {
        kind: "expect.missed",
        level: 2,
        class: row.class,
        code: row.code,
        thing: row.thing,
        ref: `expect/${row.kind}`,
        by: "hub",
        machine: row.machine,
        text: `Expected ${row.kind} (${row.subject}) did not succeed within ${Math.round(row.every / 3600000 * 10) / 10} h.`,
        data: { kind: row.kind, subject: row.subject, last_ok: row.last_ok, due: row.due, every: row.every }
      };
      const troubleId = openIncident ? openIncident(fault, row) : 1;
      this.store.run("UPDATE expect_deadline SET trouble = ? WHERE id = ?", troubleId ?? 1, row.id);
      fired.push({ row: { ...row, trouble: troubleId ?? 1 }, fault });
    }
    return fired;
  }

  /** Add an announced silence (<= 7 days) scoped to an authorized boundary. */
  addSilence({ thing, scope = "zone", zone = null, person = null, machine = "here", by, why, starts = Date.now(), ends }) {
    if (!thing || !by || !why) fail("usage", "say which operation needs a maintenance window and why");
    if (!Number.isFinite(ends) || ends <= starts) fail("usage", "choose a future time with --ends, for example --ends 1h");
    if (ends - starts > SILENCE_MAX_MS) fail("usage", "choose --ends within 7 days");
    const info = this.store.run(
      `INSERT INTO silence (thing, scope, zone, person, machine, by, why, starts, ends, ended)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      thing, scope, zone, person, machine, by, why, starts, ends
    );
    return this.store.get("SELECT * FROM silence WHERE id = ?", Number(info.lastInsertRowid));
  }

  /** Check whether an ordinary fault is covered by an active silence in its exact boundary. */
  isSilenced(fault, { zone = null, person = null, scope = "zone", machine = "here", now = Date.now() } = {}) {
    if (isNeverSilenced(fault)) return false;
    const rows = this.store.all(
      `SELECT * FROM silence WHERE ended IS NULL AND thing = ? AND starts <= ? AND ends > ? AND machine = ?`,
      fault.thing, now, now, machine
    );
    return rows.some(s =>
      (s.scope ?? "zone") === (scope ?? "zone") &&
      (s.zone ?? null) === (zone ?? null) &&
      (s.person == null ? (scope ?? "zone") === "zone" && s.zone != null : s.person === (person ?? null))
    );
  }

  /** Reconcile expired silences once (marks ended and returns them for single reconciliation check). */
  expireSilences(now = Date.now()) {
    const expired = this.store.all("SELECT * FROM silence WHERE ended IS NULL AND ends <= ?", now);
    for (const row of expired) {
      this.store.run("UPDATE silence SET ended = ? WHERE id = ?", now, row.id);
    }
    return expired;
  }

  /**
   * Run declared audits in bounded batches.
   * Read-only unless `apply = true`. Authoritative check runs before mend.
   * Repetition of the same audit subject within 7 days emits `hub/loose.end`.
   */
  runAudits(audits, { apply = false, now = Date.now(), batchLimit = AUDIT_BATCH_LIMIT, onLooseEnd } = {}) {
    const results = [];
    const weekAgo = now - 7 * 86_400_000;
    for (const [name, spec] of Object.entries(audits)) {
      const candidates = (typeof spec.find === "function"
        ? spec.find(this.store, batchLimit)
        : this.store.all(`${spec.sql} LIMIT ?`, batchLimit)
      ).slice(0, batchLimit);
      let mended = 0;
      const repeated = [];
      for (const row of candidates) {
        const subject = String(spec.subject ? spec.subject(row) : row.id ?? row.name ?? JSON.stringify(row));
        const prior = this.store.value(
          "SELECT count(*) FROM audit_history WHERE name = ? AND subject = ? AND at >= ?",
          name, subject, weekAgo
        );
        if (apply && typeof spec.mend === "function") {
          if (spec.recheck && !spec.recheck(this.store, row)) continue;
          if (spec.mend(this.store, row) === false) continue;
          mended++;
          this.store.run("INSERT INTO audit_history (name, subject, at, mended) VALUES (?, ?, ?, 1)", name, subject, now);
        }
        if (prior > 0) {
          repeated.push(subject);
          onLooseEnd?.({
            kind: "audit.repeated",
            level: 2,
            class: "hub",
            code: "loose.end",
            thing: `module/audit`,
            by: "hub",
            text: `Audit "${name}" found recurring orphaned state for ${subject}.`,
            data: { audit: name, subject, prior }
          });
        }
      }
      results.push({ name, found: candidates.length, mended, repeated });
    }
    return results;
  }
}
