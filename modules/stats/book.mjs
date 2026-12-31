/** Hourly fold engine: canonical order-independent points, local stale triggers, stats.check and retention. */
import { createHash } from "node:crypto";
import { binsFromMs, binsFromFill, mergeBins } from "./bins.mjs";
import { addNano } from "./money.mjs";
import { HOUR } from "./time.mjs";
import { addTurn, BUILTIN_BOOKS } from "./books-builtin.mjs";

export { BUILTIN_BOOKS };
export const DIMS = ["zone", "person", "machine", "harness", "account", "model", "role", "kind", "word"];
export const MAX_EXTRA_DIMS = 6;
export const DEFAULT_MAX_LINES = 100_000;

// Keep the byte budget independent of years of history. A new installation counts its existing rows once.
function volume(table, amount) {
  return `INSERT INTO hour_space(source,bytes) SELECT '${table}',(SELECT coalesce(sum(${amount(table)}),0) FROM ${table})
    WHERE NOT EXISTS(SELECT 1 FROM hour_space WHERE source='${table}');
    CREATE TRIGGER IF NOT EXISTS ${table}_space_added AFTER INSERT ON ${table} BEGIN
      UPDATE hour_space SET bytes=bytes+(${amount("new")}) WHERE source='${table}';
    END;
    CREATE TRIGGER IF NOT EXISTS ${table}_space_removed AFTER DELETE ON ${table} BEGIN
      UPDATE hour_space SET bytes=bytes-(${amount("old")}) WHERE source='${table}';
    END;
    CREATE TRIGGER IF NOT EXISTS ${table}_space_changed AFTER UPDATE ON ${table} BEGIN
      UPDATE hour_space SET bytes=bytes+(${amount("new")})-(${amount("old")}) WHERE source='${table}';
    END;`;
}

export const BOOK_SQL = `
CREATE TABLE IF NOT EXISTS line (
  id INTEGER PRIMARY KEY,
  book TEXT NOT NULL, name TEXT NOT NULL,
  zone TEXT NOT NULL DEFAULT '', person TEXT NOT NULL DEFAULT '', machine TEXT NOT NULL DEFAULT '',
  harness TEXT NOT NULL DEFAULT '', account TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT '', word TEXT NOT NULL DEFAULT '',
  UNIQUE (book, name, zone, person, machine, harness, account, model, role, kind, word)
);
CREATE INDEX IF NOT EXISTS line_book_name ON line(book, name, zone);
CREATE TABLE IF NOT EXISTS hour (
  line INTEGER NOT NULL, hour INTEGER NOT NULL, n INTEGER NOT NULL, sum INTEGER, bins BLOB,
  PRIMARY KEY (line, hour)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS hour_idx ON hour(hour);
CREATE TABLE IF NOT EXISTS hour_space(source TEXT PRIMARY KEY, bytes INTEGER NOT NULL) WITHOUT ROWID;
${volume("hour", row => `32 + coalesce(length(${row}.bins),0)`)}
${volume("line", row => "64 + " + ["book", "name", ...DIMS].map(key => `length(${row}.${key})`).join("+"))}
CREATE TABLE IF NOT EXISTS fold (
  book TEXT PRIMARY KEY, since INTEGER NOT NULL, until INTEGER NOT NULL,
  samples_since INTEGER NOT NULL, retained INTEGER NOT NULL, next INTEGER, form TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS stale (
  book TEXT NOT NULL, hour INTEGER NOT NULL,
  PRIMARY KEY (book, hour)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS fold_skip (
  book TEXT NOT NULL, hour INTEGER NOT NULL, reason TEXT NOT NULL,
  PRIMARY KEY (book, hour)
) WITHOUT ROWID;
`;

export function bookForm(book) {
  const payload = {
    name: book.name, table: book.table, at: book.at ?? null, where: book.where ?? null,
    by: book.by ?? null, counts: book.counts ?? null, sums: book.sums ?? null,
    bins: book.bins ?? null, version: book.version ?? 1
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}

const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const BOOK_NAME = /^[a-zA-Z0-9_.-]+$/;

export function validateBook(book) {
  if (!book?.name || !book.table) throw new Error("a book needs a name and a table");
  if (!BOOK_NAME.test(book.name)) throw new Error(`book ${book.name} has an invalid name`);
  if (!IDENT.test(book.table)) throw new Error(`book ${book.name} uses an invalid table ${book.table}`);
  if (book.at != null && !IDENT.test(book.at)) throw new Error(`book ${book.name} uses an invalid at column ${book.at}`);
  const extra = Object.keys(book.by ?? {}).filter(k => k !== "zone");
  if (extra.length > MAX_EXTRA_DIMS) {
    throw new Error(`book ${book.name} declares ${extra.length} properties beside zone; limit is ${MAX_EXTRA_DIMS}`);
  }
  for (const k of Object.keys(book.by ?? {})) {
    if (!DIMS.includes(k)) throw new Error(`book ${book.name} uses unknown dimension ${k}`);
  }
  return book;
}

export function allBooks(hub) {
  const books = { ...BUILTIN_BOOKS };
  const add = (name, def) => {
    if (Object.hasOwn(books, name)) return;
    books[name] = validateBook({ ...def, name });
  };
  if (hub?.books instanceof Map) {
    for (const [name, def] of hub.books) add(name, def);
  }
  for (const mod of Object.values(hub?.modules ?? {})) {
    for (const [name, def] of Object.entries(mod?.books ?? {})) add(name, def);
  }
  return books;
}

function normDims(dims = {}) {
  const out = {};
  for (const d of DIMS) out[d] = dims[d] == null ? "" : String(dims[d]);
  return out;
}

function tupleKey(name, dims) {
  return JSON.stringify([name, ...DIMS.map(d => dims[d] ?? "")]);
}

function makeAccumulator() {
  const rows = new Map();
  let last, series;
  const ensure = (name, dims) => {
    if (dims !== last || !series) {
      const key = tupleKey("", dims);
      series = rows.get(key);
      if (!series) {
        series = { dims: normDims(dims), fields: new Map() };
        rows.set(key,series);
      }
      last = dims;
    }
    let rec = series.fields.get(name);
    if (!rec) {
      rec = { name, dims: series.dims, n: 0n, sum: null, msObs: null, fillObs: null, rawBins: null, isBin: false };
      series.fields.set(name,rec);
    }
    return rec;
  };
  return {
    addCount(name, dims, count = 1) {
      const c = BigInt(count);
      if (c === 0n) return;
      const rec = ensure(name, dims);
      rec.n += c;
      rec.sum = (rec.sum ?? 0n) + c;
    },
    addSum(name, dims, value, count = 1) {
      const rec = ensure(name, dims);
      rec.n += BigInt(count);
      if (value != null) rec.sum = addNano(rec.sum ?? 0n, BigInt(value));
    },
    addMsBin(name, dims, ms) {
      if (ms == null || !Number.isFinite(Number(ms))) return;
      const rec = ensure(name, dims);
      rec.isBin = true;
      rec.n += 1n;
      const clamped = Math.max(0, Math.trunc(Number(ms)));
      rec.sum = (rec.sum ?? 0n) + BigInt(clamped);
      (rec.msObs ??= []).push(clamped);
    },
    addFillBin(name, dims, context, window) {
      if (context == null || window == null || window <= 0) return;
      const rec = ensure(name, dims);
      rec.isBin = true;
      rec.n += 1n;
      (rec.fillObs ??= []).push([context, window]);
    },
    addEncodedBin(name, dims, n, sum, buf) {
      const rec = ensure(name, dims);
      rec.isBin = true;
      rec.n += BigInt(n);
      if (sum != null) rec.sum = addNano(rec.sum ?? 0n, BigInt(sum));
      if (buf && buf.length) (rec.rawBins ??= []).push(buf);
    },
    entries() {
      const list = [];
      for (const series of rows.values()) for (const rec of series.fields.values()) {
        if (rec.n === 0n) continue;
        let bins = null;
        if (rec.isBin) {
          const parts = [];
          if (rec.msObs?.length) parts.push(binsFromMs(rec.msObs));
          if (rec.fillObs?.length) parts.push(binsFromFill(rec.fillObs));
          if (rec.rawBins?.length) parts.push(...rec.rawBins);
          bins = parts.length ? mergeBins(parts) : null;
        }
        list.push({ name: rec.name, dims: rec.dims, n: rec.n, sum: rec.sum, bins });
      }
      list.sort((a, b) => tupleKey(a.name, a.dims).localeCompare(tupleKey(b.name, b.dims)));
      return list;
    }
  };
}

/** Executes a declarative (SQL) or custom-fold book over half-open [since, until). */
export function computeSlice(store, book, since, until, period, options) {
  validateBook(book);
  const acc = makeAccumulator();
  if (typeof book.fold === "function") {
    const meta = book.fold(store, since, until, acc, period, options) ?? {};
    return {
      entries: acc.entries(),
      rebuildable: new Set(meta.rebuildable ?? [...(book.scalarFields ?? []), ...(book.binFields ?? [])])
    };
  }

  const dims = Object.entries(book.by ?? {});
  const dimCols = dims.map(([k, expr]) => `${expr} AS "${k}"`);
  const where = [`${book.at} >= ?`, `${book.at} < ?`, ...(book.where ? [`(${book.where})`] : [])].join(" AND ");
  const rebuildable = new Set([...Object.keys(book.counts ?? {}), ...Object.keys(book.sums ?? {}), ...Object.keys(book.bins ?? {})]);
  const exprs = [
    ...Object.entries(book.counts ?? {}).map(([name, expr]) => `(${expr}) AS "c:${name}"`),
    ...Object.entries(book.sums ?? {}).map(([name, expr]) => `CAST((${expr}) AS TEXT) AS "s:${name}"`),
    ...Object.entries(book.bins ?? {}).map(([name, expr]) => `(${expr}) AS "b:${name}"`)
  ];
  if (!exprs.length) return { entries: [], rebuildable };
  const sql = `SELECT ${[...dimCols, ...exprs].join(", ")} FROM ${book.table} WHERE ${where}`;
  for (const row of store.all(sql, since, until)) {
    const d = {};
    for (const [k] of dims) d[k] = row[k] ?? "";
    for (const name of Object.keys(book.counts ?? {})) if (row[`c:${name}`]) acc.addCount(name, d, Number(row[`c:${name}`]));
    for (const name of Object.keys(book.sums ?? {})) if (row[`s:${name}`] != null) acc.addSum(name, d, BigInt(row[`s:${name}`]), 1);
    for (const name of Object.keys(book.bins ?? {})) if (row[`b:${name}`] != null) acc.addMsBin(name, d, Number(row[`b:${name}`]));
  }
  return { entries: acc.entries(), rebuildable };
}

function getOrCreateLine(store, bookName, name, dims, maxLines) {
  const existing = store.value(
    "SELECT id FROM line WHERE book=? AND name=? AND zone=? AND person=? AND machine=? AND harness=? AND account=? AND model=? AND role=? AND kind=? AND word=?",
    bookName, name, dims.zone, dims.person, dims.machine, dims.harness, dims.account, dims.model, dims.role, dims.kind, dims.word
  );
  if (existing != null) return existing;
  if (store.value("SELECT count(*) FROM line") >= maxLines) return null;
  return store.run(
    "INSERT INTO line (book, name, zone, person, machine, harness, account, model, role, kind, word) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    bookName, name, dims.zone, dims.person, dims.machine, dims.harness, dims.account, dims.model, dims.role, dims.kind, dims.word
  ).lastInsertRowid;
}

// A closed hour has already been verified. Its raw samples may no longer exist.
export function appendClosedTurn(store, hour, dims, sample) {
  const acc = makeAccumulator();
  addTurn(acc, dims, sample);
  for (const { name, dims, n, sum, bins } of acc.entries()) {
    const line = getOrCreateLine(store, "turns", name, dims, DEFAULT_MAX_LINES);
    if (line == null) throw new Error("too many lines to adjust the closed hour");
    const prior = bins && store.value("SELECT bins FROM hour WHERE line=? AND hour=?", line, hour);
    store.run(`INSERT INTO hour(line,hour,n,sum,bins) VALUES(?,?,?,?,?)
      ON CONFLICT(line,hour) DO UPDATE SET n=n+excluded.n, sum=sum+excluded.sum, bins=excluded.bins`,
      line, hour, n, sum, prior ? mergeBins([prior, bins]) : bins);
  }
}

export function ensureFoldRow(store, book) {
  const form = bookForm(book);
  const row = store.get("SELECT * FROM fold WHERE book = ?", book.name);
  if (row) return row;
  const initial = { book: book.name, since: 0, until: 0, samples_since: 0, retained: 0, next: null, form };
  store.run("INSERT INTO fold (book, since, until, samples_since, retained, next, form) VALUES (?,?,?,?,?,?,?)",
    initial.book, initial.since, initial.until, initial.samples_since, initial.retained, initial.next, initial.form);
  return initial;
}

export function foldHour(store, book, hourIndex, { maxLines = DEFAULT_MAX_LINES, expectGeneration = null } = {}) {
  const since = hourIndex * HOUR, until = (hourIndex + 1) * HOUR;
  const genBefore = expectGeneration ?? store.generation;
  const foldBefore = store.get("SELECT * FROM fold WHERE book = ?", book.name);
  if (foldBefore && since < foldBefore.since) {
    store.run("DELETE FROM stale WHERE book = ? AND hour = ?", book.name, hourIndex);
    return { skipped: "sealed" };
  }
  const plan = computeSlice(store, book, since, until);

  return store.tx(() => {
    if (expectGeneration != null && store.generation !== genBefore) {
      store.run("INSERT OR IGNORE INTO stale (book, hour) VALUES (?, ?)", book.name, hourIndex);
      return { rescheduled: true };
    }
    const row = ensureFoldRow(store, book);
    const form = bookForm(book);
    if (since < row.since) {
      store.run("DELETE FROM stale WHERE book = ? AND hour = ?", book.name, hourIndex);
      return { skipped: "sealed" };
    }
    const resolved = [];
    let capped = false;
    for (const entry of plan.entries) {
      if (!plan.rebuildable.has(entry.name)) continue;
      if (entry.bins != null && since < row.samples_since) continue;
      const lineId = getOrCreateLine(store, book.name, entry.name, entry.dims, maxLines);
      if (lineId == null) { capped = true; break; }
      resolved.push({ lineId, entry });
    }
    if (capped) {
      store.run("DELETE FROM hour WHERE hour = ? AND line IN (SELECT id FROM line WHERE book = ?)", hourIndex, book.name);
      store.run("INSERT OR REPLACE INTO fold_skip (book, hour, reason) VALUES (?, ?, 'capacity')", book.name, hourIndex);
      store.run("DELETE FROM stale WHERE book = ? AND hour = ?", book.name, hourIndex);
      return { capped: true, lines: 0 };
    }
    store.run("DELETE FROM fold_skip WHERE book = ? AND hour = ?", book.name, hourIndex);
    const fieldsToReplace = [...plan.rebuildable].filter(f => {
      const isBinField = book.binFields?.includes(f) || Object.hasOwn(book.bins ?? {}, f);
      return !(isBinField && since < row.samples_since);
    });
    if (fieldsToReplace.length) {
      const marks = fieldsToReplace.map(() => "?").join(",");
      store.run(`DELETE FROM hour WHERE hour = ? AND line IN (SELECT id FROM line WHERE book = ? AND name IN (${marks}))`,
        hourIndex, book.name, ...fieldsToReplace);
    }
    for (const { lineId, entry } of resolved) {
      store.run("INSERT INTO hour (line, hour, n, sum, bins) VALUES (?,?,?,?,?)",
        lineId, hourIndex, entry.n, entry.sum === null ? null : entry.sum, entry.bins);
    }
    store.run("UPDATE fold SET until = max(until, ?), form = ? WHERE book = ?", until, form, book.name);
    store.run("DELETE FROM stale WHERE book = ? AND hour = ?", book.name, hourIndex);
    return { folded: true, lines: resolved.length };
  });
}

export function canonicalHour(store, bookName, hourIndex, { onlyFields = null } = {}) {
  const rows = store.all(
    `SELECT l.book, l.name, l.zone, l.person, l.machine, l.harness, l.account, l.model, l.role, l.kind, l.word,
            h.hour, CAST(h.n AS TEXT) AS n, CAST(h.sum AS TEXT) AS sum, h.bins
     FROM hour h CROSS JOIN line l ON l.id = h.line WHERE h.hour = ? AND l.book = ?`,
    hourIndex, bookName
  );
  const out = [];
  for (const r of rows) {
    if (onlyFields && !onlyFields.has(r.name)) continue;
    out.push({
      book: r.book, name: r.name,
      zone: r.zone, person: r.person, machine: r.machine, harness: r.harness,
      account: r.account, model: r.model, role: r.role, kind: r.kind, word: r.word,
      hour: r.hour, n: r.n, sum: r.sum, bins: r.bins ? Buffer.from(r.bins).toString("hex") : null
    });
  }
  out.sort((a, b) => JSON.stringify([a.name, ...DIMS.map(d => a[d])]).localeCompare(JSON.stringify([b.name, ...DIMS.map(d => b[d])])));
  return out;
}

export function checkBookHour(store, book, hourIndex, { repair = true, maxLines = DEFAULT_MAX_LINES, onWrong = null } = {}) {
  const row = store.get("SELECT * FROM fold WHERE book = ?", book.name);
  const since = hourIndex * HOUR, until = (hourIndex + 1) * HOUR;
  if (row && since < row.since) return { ok: true, skipped: "sealed" };
  if (store.value("SELECT 1 FROM fold_skip WHERE book = ? AND hour = ?", book.name, hourIndex)) return { ok: true, skipped: "capacity" };
  const plan = computeSlice(store, book, since, until);
  const comparableFields = new Set([...plan.rebuildable].filter(f => {
    const isBin = book.binFields?.includes(f) || Object.hasOwn(book.bins ?? {}, f);
    return !(isBin && row && since < row.samples_since);
  }));
  const expected = plan.entries
    .filter(e => comparableFields.has(e.name))
    .map(e => ({
      book: book.name, name: e.name, ...e.dims, hour: hourIndex,
      n: String(e.n), sum: e.sum === null ? null : String(e.sum), bins: e.bins ? e.bins.toString("hex") : null
    }));
  const stored = canonicalHour(store, book.name, hourIndex, { onlyFields: comparableFields });
  if (JSON.stringify(stored) === JSON.stringify(expected)) return { ok: true, lines: stored.length };
  if (repair) foldHour(store, book, hourIndex, { maxLines });
  const mismatch = { book: book.name, hour: hourIndex, lines: Math.max(stored.length, expected.length), was: stored, is: expected };
  onWrong?.(mismatch);
  return { ok: false, repaired: repair, ...mismatch };
}

export function markStale(store, bookName, hourIndex) {
  const row = store.get("SELECT since, until FROM fold WHERE book = ?", bookName);
  if (!row) return false;
  const ms = hourIndex * HOUR;
  if (ms < row.since || ms >= row.until) return false;
  store.run("INSERT OR IGNORE INTO stale (book, hour) VALUES (?, ?)", bookName, hourIndex);
  return true;
}

export function drainStale(store, books, { limit = 24, maxLines = DEFAULT_MAX_LINES } = {}) {
  const byName = books instanceof Map ? books : new Map(Object.values(books).map(b => [b.name, b]));
  const results = [];
  for (const { book: name, hour } of store.all("SELECT book, hour FROM stale ORDER BY hour DESC, book LIMIT ?", limit)) {
    const book = byName.get(name);
    if (!book) { store.run("DELETE FROM stale WHERE book = ? AND hour = ?", name, hour); continue; }
    results.push({ book: name, hour, ...foldHour(store, book, hour, { maxLines }) });
  }
  return results;
}
