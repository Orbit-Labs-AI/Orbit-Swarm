import { allBooks, BUILTIN_BOOKS, ensureFoldRow, foldHour } from "./book.mjs";
import { DAY, HOUR, MINUTE, utcHour } from "./time.mjs";

const grace = 2 * MINUTE;

const bookIndexes = {
  time: `CREATE INDEX IF NOT EXISTS stats_session_end ON session(ended,since);
    CREATE INDEX IF NOT EXISTS stats_session_event ON event(ref,at,seq);`,
  letters: "CREATE INDEX IF NOT EXISTS stats_sent ON receipt(sent,message);",
  delivery: ["receipt","seen"].flatMap(table => ["handed","read"].map(field =>
    `CREATE INDEX IF NOT EXISTS ${table}_stats_${field} ON ${table}(${field},message,reader) WHERE ${field} IS NOT NULL;`)).join("\n"),
  answers: `CREATE INDEX IF NOT EXISTS stats_answer ON message(coalesce(closed,answered)) WHERE kind='question';`
};

// A chapter cut changes selection, not the hour's values. Evicting verified
// samples also leaves the aggregate intact. All other sample edits invalidate it.
const ledger = [
  "hour","session","account","model","zone","task","role","harness","machine","person",
  "input","read","write","output","cost","turns","nano","unpriced","uncounted","listed"
];
const sameLedger = ledger.map(field => `old.${field} IS new.${field}`).join(" AND ");
const turnChange = `WHEN NOT ((${sameLedger}) AND (old.samples IS new.samples OR
  (new.samples IS NULL AND EXISTS (SELECT 1 FROM stats_close
    WHERE since<=new.hour AND until>=(CAST(new.hour/${HOUR} AS INTEGER)+1)*${HOUR}))))`;

const safeId = s => String(s).replace(/[^a-zA-Z0-9_]/g, "_");

export function installBookTriggers(store, books) {
  store.tx(() => {
    for (const book of Object.values(books)) {
      if (!book.at) continue;
      ensureFoldRow(store, book);
      if (bookIndexes[book.name]) store.exec(bookIndexes[book.name]);
      else if (!Object.hasOwn(BUILTIN_BOOKS, book.name)) {
        store.exec(`CREATE INDEX IF NOT EXISTS stats_${safeId(book.name)}_${safeId(book.at)} ON ${book.table}(${book.at});`);
      }
      const sources = book.name === "delivery" ? [["receipt","handed"],["receipt","read"],["seen","handed"],["seen","read"]]
        : book.name === "answers" ? [["message","answered"],["message","closed"]] : [[book.table,book.at]];
      const quotedBook = book.name.replace(/'/g, "''");
      for (const [table,col] of sources) {
        const id = `stats_${safeId(book.name)}_${safeId(table)}_${safeId(col)}`;
        const mark = ref => {
          const at = `${ref}.${col}`, hour = `CAST(${at}/${HOUR} AS INTEGER)`, due = `(${hour}+1)*${HOUR}+${grace}`;
          const eligible = `book='${quotedBook}' AND ${at}>=since`;
          return `INSERT INTO stale(book,hour) SELECT book,${hour} FROM fold WHERE ${eligible} ON CONFLICT DO NOTHING;
            UPDATE fold SET next=${due} WHERE ${eligible} AND (next IS NULL OR next>${due});`;
        };
        store.exec(`
          CREATE TRIGGER IF NOT EXISTS ${id}_ins AFTER INSERT ON ${table} BEGIN ${mark("new")} END;
          DROP TRIGGER IF EXISTS ${id}_upd;
          CREATE TRIGGER ${id}_upd AFTER UPDATE ON ${table} ${book.name === "turns" ? turnChange : ""}
            BEGIN ${mark("old")} ${mark("new")} END;
          CREATE TRIGGER IF NOT EXISTS ${id}_del AFTER DELETE ON ${table} BEGIN ${mark("old")} END;`);
      }
    }
  });
}

// Every source transaction records its dirty hours. Process one per kernel turn,
// newest first, and leave the open hour queued until its grace period ends.
export function foldDue(hub, row) {
  const { store } = hub, now = hub.now();
  const book = allBooks(hub)[row.book];
  if (!book) {
    store.run("UPDATE fold SET next=NULL WHERE book=?", row.book);
    return;
  }
  const hour = store.value("SELECT max(hour) FROM stale WHERE book=? AND hour<?",row.book,utcHour(now-grace));
  if (hour != null) foldHour(store, book, hour);
  const first = store.value("SELECT min(hour) FROM stale WHERE book=?",row.book);
  const next = first == null ? null : Math.max(now+1,(first+1)*HOUR+grace);
  store.run("UPDATE fold SET next=? WHERE book=?",next,row.book);
}

export function safeThrough(store, table, books = BUILTIN_BOOKS) {
  const list = Object.values(books).filter(b => b.table === table || b.deps?.includes(table));
  let cutoff = Infinity;
  for (const b of list) {
    const row = store.get("SELECT until FROM fold WHERE book = ?", b.name);
    if (!row || row.until <= 0) return 0;
    cutoff = Math.min(cutoff, row.until);
    const oldestStale = store.value("SELECT min(hour) FROM stale WHERE book = ?", b.name);
    if (oldestStale != null) cutoff = Math.min(cutoff, oldestStale * HOUR);
  }
  if (["task", "event", "edge", "usage", "run", "verdict"].includes(table)) {
    const oldestOpen = store.value("SELECT min(created) FROM task WHERE state NOT IN ('done', 'dropped')");
    if (oldestOpen != null) cutoff = Math.min(cutoff, oldestOpen);
  }
  return Number.isFinite(cutoff) ? cutoff : 0;
}

export const measureHourlyBytes = store => store.value("SELECT coalesce(sum(bytes),0) FROM hour_space");

export function pruneHours(store, { now = Date.now(), hourDays = 400, hourRoom = 256 * 1024 * 1024, slice = 48 } = {}) {
  return store.tx(() => {
    const cutoff = utcHour(now - hourDays * DAY);
    let removed = 0, steps = 0, bytes = measureHourlyBytes(store);
    let oldest = store.value("SELECT min(hour) FROM hour");
    const due = () => oldest != null && (oldest < cutoff || bytes > hourRoom);
    while (steps < slice && due()) {
      removed += store.run("DELETE FROM hour WHERE hour=?", oldest).changes;
      const retained = (oldest + 1) * HOUR;
      store.run("UPDATE fold SET retained=max(retained,?) WHERE until>?", retained, retained);
      bytes = measureHourlyBytes(store);
      oldest = store.value("SELECT min(hour) FROM hour");
      steps++;
    }
    return { removed, bytes, more: due() };
  });
}

export function trim(hub) {
  const now = hub.now(), { more } = pruneHours(hub.store, { now,
    hourDays: hub.setting("hourDays"), hourRoom: hub.setting("hourRoom") });
  hub.at("stats retention", more ? now + 1000 : (utcHour(now) + 1) * HOUR, () => trim(hub));
}
