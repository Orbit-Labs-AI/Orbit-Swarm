/** Allocates the next integer above both the table max and any restored/reserved floor in used_block/block. */
export function nextFromFloor(store, kind, col = "id") {
  const tableMax = store.value(`SELECT max("${col}") FROM "${kind}"`) ?? 0;
  const hasUsed = store.value("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'used_block'");
  if (!hasUsed) return tableMax + 1;
  const soloFloor = store.value("SELECT used FROM used_block WHERE kind = ? AND first = 0", kind) ?? 0;
  const hasBlock = store.value("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'block'");
  const blockFloor = hasBlock ? (store.value("SELECT max(first + size - 1) FROM block WHERE kind = ?", kind) ?? 0) : 0;
  const next = Math.max(tableMax, soloFloor, blockFloor) + 1;
  if (!Number.isSafeInteger(next)) throw Error("Number range exhausted");
  store.run("INSERT OR REPLACE INTO used_block (kind, first, used) VALUES (?, 0, ?)", kind, next);
  return next;
}

/** Returns the restored/reserved floor for kind when used_block has an active floor entry, or null otherwise. */
export function activeFloor(store, kind) {
  const hasUsed = store.value("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'used_block'");
  if (!hasUsed) return null;
  const solo = store.value("SELECT used FROM used_block WHERE kind = ? AND first = 0", kind);
  const hasBlock = store.value("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'block'");
  const block = hasBlock ? store.value("SELECT max(first + size - 1) FROM block WHERE kind = ?", kind) : null;
  const high = Math.max(solo ?? 0, block ?? 0);
  return high > 0 ? high : null;
}

export const numberSQL = `
  CREATE TABLE IF NOT EXISTS block(kind TEXT, first INTEGER, size INTEGER NOT NULL, ledger TEXT NOT NULL,
    PRIMARY KEY(kind,first)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS block_owner ON block(ledger,kind,first);
  CREATE TABLE IF NOT EXISTS used_block(kind TEXT, first INTEGER, used INTEGER NOT NULL,
    PRIMARY KEY(kind,first)) WITHOUT ROWID;`;

const reserve = 1000, near = 64, week = 7 * 86400000;
const remaining = `SELECT b.first,b.size,coalesce(u.used,0) AS used FROM block b
  LEFT JOIN used_block u USING(kind,first) WHERE b.ledger=? AND b.kind=? AND coalesce(u.used,0)<b.size`;

export class Numbers {
  #high = new Map();
  #started = new Map();
  #granted = new Map();
  #granting = new Map();
  #filling;

  constructor(ledger) {
    this.ledger = ledger;
    this.db = ledger.store;
    const { hub } = ledger;
    for (const [name, schema] of ledger.rows.schemas) {
      if (schema.writer === "group") continue;
      const table = hub.tables[name];
      const columns = this.db.all(`PRAGMA table_info("${name}")`);
      const key = columns.find(c => c.pk && c.type === "INTEGER" && c.name === table?.key);
      if (key) table.number = () => this.next(name);
      const column = key?.name ?? columns.find(c => c.name === "number")?.name;
      if (column) this.#high.set(name, `SELECT max("${column}") FROM "${name}"`);
    }
    hub.peer?.handle?.("numbers", (args, from) => this.grant(args, from));
  }

  #paired() {
    return !!this.db.value("SELECT 1 FROM block LIMIT 1");
  }

  #maximum(kind) {
    const query = this.#high.get(kind);
    if (!query) throw Error("Unknown number kind");
    const floors = JSON.parse(this.db.value("SELECT value FROM setting WHERE name='restore.floors'") ?? "{}");
    return Math.max(this.db.value(query) ?? 0, floors[kind] ?? 0, this.db.value("SELECT used FROM used_block WHERE kind=? AND first=0", kind) ?? 0);
  }

  async grant({ requests, seed }, name) {
    const { hub } = this.ledger, helm = hub.live.helm;
    if (!helm?.copies().includes(name) || !Array.isArray(requests) || requests.length > this.#high.size)
      throw Error("Only a full copy may request numbers");
    const remote = name !== this.ledger.name && hub.peer?.links instanceof Map;
    if (remote) {
      const synced = this.ledger.acked(name, this.ledger.seed) > 0 || Number.isSafeInteger(seed) && seed > 0;
      if (!synced)
        throw Object.assign(Error("Waiting for " + name + " to finish initial sync before reserving numbers"), { code: "away", status: 503 });
      const pending = this.#granted.get(name);
      if (pending && this.ledger.acked(name, this.ledger.group) < pending) return pending;
      if (this.#granting.has(name)) return this.#granting.get(name);
    }
    const run = (async () => {
      const seq = await helm.propose(() => {
        for (const { kind, small, large } of requests) {
          const sizes = [...small ? [near] : [], ...large ? [large] : []];
          if (large && (!Number.isSafeInteger(large) || large < reserve)) throw Error("Invalid reserve size");
          let first = Math.max(this.#maximum(kind) + 1,
            this.db.value("SELECT first+size FROM block WHERE kind=? ORDER BY first DESC LIMIT 1", kind) ?? 1);
          for (const size of sizes) {
            if (!Number.isSafeInteger(first + size)) throw Error("Number range exhausted");
            this.db.run("INSERT INTO block VALUES(?,?,?,?)", kind, first, size, name);
            first += size;
          }
        }
        return this.ledger.seq(this.ledger.group) + 1;
      });
      if (remote && Number.isSafeInteger(seq)) this.#granted.set(name, seq);
      return seq;
    })();
    if (remote) this.#granting.set(name, run);
    try { return await run; }
    finally { if (remote) this.#granting.delete(name); }
  }

  needsRefill() {
    const { hub, name } = this.ledger;
    if (!this.#paired() && !(hub.live.helm?.copies?.().length > 1)) return false;
    for (const kind of this.#high.keys()) {
      const available = this.db.all(remaining, name, kind);
      if (!available.some(b => b.size < reserve && b.used * 2 < b.size)
        || !available.some(b => b.size >= reserve && b.used * 2 < b.size)) return true;
    }
    return false;
  }

  async refill() {
    const { hub, name, group } = this.ledger, lead = hub.live.helm?.lead();
    if (!lead || !this.ledger.seq(this.ledger.seed)) return false;
    if (this.#filling) return this.#filling;
    if (!this.#paired() && !(hub.live.helm?.copies?.().length > 1)) return false;
    const requests = [];
    for (const kind of this.#high.keys()) {
      const available = this.db.all(remaining, name, kind);
      const small = !available.some(b => b.size < reserve && b.used * 2 < b.size);
      const far = available.find(b => b.size >= reserve && b.used * 2 < b.size);
      const count = this.#started.get(kind);
      const large = far ? 0 : Math.max(reserve, count ? Math.ceil(count.n * week / Math.max(60000, hub.now() - count.at)) : 0);
      if (small || large) requests.push({ kind, small, large });
    }
    if (!requests.length) return true;
    this.#filling = (async () => {
      const n = lead === name ? await this.grant({ requests }, name) : await hub.peer.request(lead, "numbers", { requests, seed: this.ledger.seq(this.ledger.seed) });
      if (!Number.isSafeInteger(n) || n < 1) throw Error("Invalid number reservation");
      await this.ledger.reached({ [group]: n });
      return true;
    })();
    try { return await this.#filling; }
    finally { this.#filling = undefined; }
  }

  next(kind) {
    const { hub, name } = this.ledger;
    if (!this.#paired() && name === this.ledger.seed) {
      const slot = hub.live.helm?.state?.slot;
      if (slot && !slot.kid && JSON.parse(slot.line).rows.some(([table]) => table === "block"))
        throw Object.assign(Error("Waiting for the first number reservation"), { status: 503, code: "away" });
      const n = this.#maximum(kind) + 1;
      if (!Number.isSafeInteger(n)) throw Error("Number range exhausted");
      this.db.run("INSERT OR REPLACE INTO used_block VALUES(?,0,?)", kind, n);
      return n;
    }
    const connected = !!hub.live.helm?.lead();
    const block = this.db.get(remaining + " AND b.size>=? ORDER BY b.size>=?, b.first LIMIT 1", name, kind, connected ? 0 : reserve, reserve);
    const logError = error => {
      if (hub.closing || error.name === "AbortError" || error.code === "away" || error.code === "maybe") return;
      hub.log("reserving numbers:", error.message);
    };
    if (!block) {
      if (connected && !hub.closing) hub.clock?.later?.("numbers:refill", 0, () => this.refill().catch(logError));
      throw Object.assign(Error("No numbers left; restore the link to the lead and retry"), { status: 503, code: "away" });
    }
    const { first, used, size } = block;
    this.db.run("INSERT OR REPLACE INTO used_block VALUES(?,?,?)", kind, first, used + 1);
    if (!this.#started.has(kind)) this.#started.set(kind, { at: hub.now(), n: 0 });
    this.#started.get(kind).n++;
    if (connected && used + 1 >= Math.ceil(size / 2))
      hub.after(() => this.refill().catch(logError));
    return first + used;
  }

  burn(name) {
    this.db.run("INSERT OR REPLACE INTO used_block SELECT kind,first,size FROM block WHERE ledger=?", name);
  }
}
