/** One SQLite connection per hub owns its statements and the transaction that encloses a command. */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DB } from "./paths.mjs";
import { activeFloor, nextFromFloor } from "./numbers.mjs";

const FLOOR = 1;
const boardFile = file => path.basename(file) === path.basename(DB);
const WAL_LIMIT = 8 * 1024 ** 2;
const spareBytes = 64 * 1024 ** 2;
const signature = Buffer.from("Orbit Swarm disk reserve\n");

async function readExact(handle, buffer, length, position) {
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset);
    if (!bytesRead) return offset;
    offset += bytesRead;
  }
  return offset;
}

let source = 0;
export class Store {
  #db;
  #made = new Map();
  #open = false;
  #lock;
  #spare;
  #reserving;
  #generation = 0;
  #durable = 0;
  #cover = 0;
  #running = Promise.resolve();
  #queued;
  #created = false;
  failure;
  get generation() { return this.#generation; }
  get writing() { return this.#open; }
  get inTransaction() { return this.#db.isTransaction; }

  constructor(file, { readOnly = false, sync } = {}) {
    this.readOnly = readOnly;
    this.sync = sync ?? (readOnly || file === ":memory:" ? undefined : () => this.#sync());
    const existed = file !== ":memory:" && fs.existsSync(file);
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.file = file;
    this.source = file === ":memory:" ? `file:board-${++source}?mode=memory&cache=shared` : file;
    try {
      if (!readOnly && file !== ":memory:") {
        const prefix = boardFile(file) ? path.join(path.dirname(file), "hub") : file;
        this.#lock = new DatabaseSync(prefix + ".lock");
        try { this.#lock.exec("BEGIN EXCLUSIVE"); }
        catch (error) {
          if (error.errcode !== 5) throw error;
          let holder = "another process";
          try {
            const pid = fs.readFileSync(prefix + ".pid", "utf8").trim();
            if (/^\d+$/.test(pid)) holder = "process " + pid;
          } catch (cause) {
            throw Object.assign(Error("the board is open in another process", { cause }), { code: "away" });
          }
          throw Object.assign(Error("the board is open in " + holder), { code: "away" });
        }
        fs.writeFileSync(prefix + ".pid", String(process.pid));
      }
      this.#db = new DatabaseSync(this.source, { timeout: 0, readOnly });
      if (!readOnly && file !== ":memory:" && !existed) {
        try { fs.chmodSync(file, 0o600); } catch {}
      }
      this.#db.enableDefensive(true);
      this.#db.exec("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA mmap_size=0");
      if (!readOnly) {
        const floor = this.value("PRAGMA user_version");
        if (floor > FLOOR) {
          const version = this.value("SELECT 1 FROM sqlite_schema WHERE name='setting'")
            && this.value("SELECT value FROM setting WHERE name='minProgramVersion'");
          throw Error(`this board needs orbit-swarm ${version ? JSON.parse(version) : "schema " + floor} or newer; go back with the backup from before the update`);
        }
        const pages = this.value("PRAGMA page_count"), size = this.value("PRAGMA page_size");
        const cache = Math.max(16384, Math.min(65536, Math.floor(pages * size / 16384)));
        this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-${cache};
          PRAGMA journal_size_limit=${WAL_LIMIT}; PRAGMA fullfsync=ON; PRAGMA checkpoint_fullfsync=ON`);
        if (!pages) {
          this.#db.exec(`PRAGMA synchronous=FULL; PRAGMA user_version=0; PRAGMA wal_checkpoint(FULL); PRAGMA synchronous=NORMAL`);
        }
      }
    } catch (cause) {
      this.#db?.close();
      this.#lock?.close();
      if (cause.code === "away") throw cause;
      throw new Error(`${file}: ${cause.message}`, { cause });
    }
  }

  get needsCheckpoint() {
    return !this.readOnly && this.file !== ":memory:" && (fs.statSync(this.file + "-wal", { throwIfNoEntry: false })?.size ?? 0) > WAL_LIMIT;
  }
  get spareNeeded() { return !this.readOnly && boardFile(this.file); }
  get hasSpare() {
    if (!this.#spare) return false;
    const { file, ino, dev } = this.#spare;
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.ino === ino && stat.dev === dev && stat.size === spareBytes) return true;
    this.#spare = undefined;
    return false;
  }

  reserve({ minFree } = {}) {
    if (this.readOnly || this.hasSpare || !boardFile(this.file)) return;
    return this.#reserving ??= this.#makeSpare(minFree).finally(() => { this.#reserving = undefined; });
  }

  async #makeSpare(minFree) {
    const dir = path.dirname(this.file), file = path.join(dir, "spare");
    const space = await fs.promises.statfs(dir);
    const freeBytes = space.bavail * space.bsize;
    const createFloor = minFree ?? 1024 ** 3;
    if (freeBytes < createFloor && !fs.existsSync(file)) return;
    let created = true;
    await using data = await fs.promises.open(file, "wx+", 0o600).catch(error => {
      if (error.code !== "EEXIST") throw error;
      created = false;
      const { O_RDWR, O_APPEND, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
      return fs.promises.open(file, O_RDWR | O_APPEND | O_NOFOLLOW | O_NONBLOCK);
    });
    const info = await data.stat();
    const collision = () => Error("the disk reserve path is already in use; stop the board and preserve state/spare elsewhere before swarm up");
    if (!created) {
      if (!info.isFile() || info.nlink !== 1 || info.size > spareBytes) throw collision();
      const headLen = Math.min(info.size, signature.length);
      if (headLen > 0) {
        const header = Buffer.alloc(headLen);
        if ((await readExact(data, header, headLen, 0)) !== headLen ||
            !header.equals(signature.subarray(0, headLen))) throw collision();
      }
    }
    if (info.size < spareBytes) {
      const needed = spareBytes - info.size;
      const resumeFloor = needed + Math.min(createFloor, spareBytes);
      if (!created && freeBytes < resumeFloor) return;
      const block = Buffer.alloc(1024 ** 2);
      signature.copy(block);
      if (!created) {
        // A power cut can leave any prefix of the repeated block. Never extend other contents.
        const part = Buffer.alloc(block.length);
        for (let at = 0; at < info.size; at += block.length) {
          const n = Math.min(block.length, info.size - at);
          if ((await readExact(data, part, n, at)) !== n || !part.subarray(0, n).equals(block.subarray(0, n))) throw collision();
        }
      }
      try {
        for (let at = info.size; at < spareBytes;) {
          const rest = block.subarray(at % block.length);
          await data.writeFile(rest);
          at += rest.length;
        }
        await data.sync();
      } catch (error) {
        const current = fs.lstatSync(file, { throwIfNoEntry: false });
        if (created && current?.ino === info.ino && current.dev === info.dev) await fs.promises.unlink(file);
        throw error;
      }
      if ((await data.stat()).size !== spareBytes) throw collision();
    }
    this.#spare = { file, ino: info.ino, dev: info.dev };
  }

  releaseSpare() {
    if (!this.#spare) return false;
    const { file, ino, dev } = this.#spare;
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    let released = false;
    if (stat?.ino === ino && stat.dev === dev) {
      fs.unlinkSync(file);
      released = true;
    }
    this.#spare = undefined;
    return released;
  }

  async #sync() {
    // Closing a second descriptor for the database itself would release SQLite's locks.
    await using wal = await fs.promises.open(this.file + "-wal", "r+");
    if (process.platform === "darwin") await wal.sync();
    else await wal.datasync();
    if (!this.#created) {
      await using dir = await fs.promises.open(path.dirname(this.file), "r");
      await dir.sync();
      this.#created = true;
    }
  }

  flushed() {
    if (this.failure) return Promise.reject(this.failure);
    if (!this.sync || this.#generation <= this.#durable) return Promise.resolve();
    if (this.#generation <= this.#cover) return this.#running;
    if (!this.#queued) this.#running = this.#queued = this.#running.then(async () => {
      this.#queued = null;
      const cover = this.#cover = this.#generation;
      try { await this.sync(); }
      catch (error) { this.failure = error; try { this.onFailure?.(error); } catch {} throw error; }
      this.#durable = cover;
    });
    return this.#queued;
  }

  #statement(sql) {
    let made = this.#made.get(sql);
    if (made) {
      this.#made.delete(sql);
      this.#made.set(sql, made);
    } else {
      if (this.#made.size >= 512) {
        const [key, oldest] = this.#made.entries().next().value;
        oldest.close();
        this.#made.delete(key);
      }
      this.#made.set(sql, made = this.#db.prepare(sql));
    }
    return made;
  }

  version(version) {
    if (this.value("PRAGMA user_version") || this.readOnly) return;
    this.tx(() => {
      this.exec(`PRAGMA user_version=${FLOOR}`);
      this.run("INSERT OR IGNORE INTO setting(name,value) VALUES ('minProgramVersion',?)", JSON.stringify(version));
    });
  }

  /**
   * Add new columns before running the declarations: an index in them may already need the column.
   * Additive columns (NULL or with DEFAULT) migrate automatically without expanding _schema_columns
   * on an existing table, so older releases can still open the board during reverse trial and rollback;
   * drops, renames, type changes and primary-key changes are refused (pass { extend: true } only for
   * additive extensions, e.g. core/ledger.mjs:71).
   * Destructive change recipe (in one store.tx()):
   *   1. CREATE TABLE "<tbl>_new" (...) with the target schema.
   *   2. INSERT INTO "<tbl>_new" (...) SELECT ... FROM "<tbl>" to copy/transform rows.
   *   3. DROP TABLE "<tbl>" and ALTER TABLE "<tbl>_new" RENAME TO "<tbl>".
   *   4. DELETE FROM _schema_columns WHERE tbl = '<tbl>', then call declare() to recreate indexes and track columns.
   */
  declare(sql, { extend = false } = {}) {
    if (this.readOnly) return;
    using schema = new DatabaseSync(":memory:");
    const quote = name => '"' + name.replaceAll('"', '""') + '"';
    schema.exec(sql);
    this.tx(() => {
      using tables = schema.prepare("SELECT name FROM pragma_table_list WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
      this.exec("CREATE TABLE IF NOT EXISTS _schema_columns (tbl TEXT PRIMARY KEY, cols TEXT NOT NULL) WITHOUT ROWID");
      const normType = t => String(t ?? "").trim().toUpperCase();
      for (const { name } of tables.all()) {
        if (name === "_schema_columns") continue;
        const info = `PRAGMA table_info(${quote(name)})`, existingRows = this.all(info);
        using columns = schema.prepare(info);
        const declaredRows = columns.all(), declared = new Map(declaredRows.map(c => [c.name, c]));
        let saved;
        if (existingRows.length) {
          const existing = new Map(existingRows.map(c => [c.name, c]));
          saved = this.value("SELECT cols FROM _schema_columns WHERE tbl=?", name);
          const tracked = saved ? new Set(JSON.parse(saved)) : null;
          for (const old of existingRows) {
            const next = declared.get(old.name);
            if (!next) {
              if (extend || !tracked?.has(old.name)) continue;
              throw Error(`${name}: column ${old.name} cannot be dropped or renamed`);
            }
            if (normType(old.type) !== normType(next.type)) throw Error(`${name}: column ${old.name} cannot change type from ${old.type} to ${next.type}`);
            if (Boolean(old.pk) !== Boolean(next.pk)) throw Error(`${name}: column ${old.name} cannot change primary key`);
          }
          for (const c of declaredRows) {
            if (existing.has(c.name)) continue;
            if (c.notnull && c.dflt_value === null) throw Error(`${name}: new column ${c.name} must allow NULL or have a DEFAULT`);
            const value = c.dflt_value === null ? "" : " DEFAULT " + c.dflt_value;
            this.exec(`ALTER TABLE ${quote(name)} ADD COLUMN ${quote(c.name)} ${c.type}${c.notnull ? " NOT NULL" : ""}${value}`);
          }
        }
        if (!extend) {
          const prev = saved ?? this.value("SELECT cols FROM _schema_columns WHERE tbl=?", name);
          if (prev == null) {
            const baseCols = existingRows.length
              ? existingRows.filter(c => declared.has(c.name)).map(c => c.name)
              : declaredRows.map(c => c.name);
            this.run("INSERT INTO _schema_columns(tbl,cols) VALUES (?,?)", name, JSON.stringify(baseCols));
          }
        }
      }
      this.exec(sql);
    });
  }

  tableInfo(name) { return this.all(`PRAGMA table_info("${name.replaceAll('"', '""')}")`); }
  exec(sql) { this.#db.exec(sql); }
  all(sql, ...values) { return this.#statement(sql).all(...values); }
  get(sql, ...values) { return this.#statement(sql).get(...values); }
  /** The full-text index numbers its own pages beyond what a JavaScript number holds, and SQLite reports the last of them after a change. */
  run(sql, ...values) {
    if (this.write && !this.#open) return this.write(() => this.run(sql, ...values));
    const statement = this.#statement(sql);
    statement.setReadBigInts(true);
    const { changes, lastInsertRowid } = statement.run(...values);
    return { changes: Number(changes), lastInsertRowid: Number(lastInsertRowid) };
  }
  value(sql, ...values) { return Object.values(this.get(sql, ...values) ?? {})[0]; }
  // A nested read of the same SQL would reset a cached cursor.
  *each(sql, ...values) {
    using statement = this.#db.prepare(sql);
    yield* statement.iterate(...values);
  }

  write(task) { return this.tx(task); }

  tx(task) {
    if (this.failure) throw this.failure;
    if (this.#open || this.readOnly) return task();
    this.#db.exec("BEGIN IMMEDIATE");
    this.#open = true;
    try {
      const result = task();
      if (typeof result?.then === "function") throw new TypeError("a transaction can't wait");
      this.#db.exec("COMMIT");
      this.#generation++;
      return result;
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw error;
    } finally {
      this.#open = false;
    }
  }

  close() {
    for (const statement of this.#made.values()) statement.close();
    this.#made.clear();
    try { this.#db.close(); }
    finally { this.#lock?.close(); }
  }
}

/** Rows of one table as objects: columns named in JSON hold structures, and a row that is put keeps what it doesn't name. */
export class Table {
  #columns;
  #keys;
  #jsonList;

  constructor(store, name, { key = "id", json = [], ref, sees, hides, writer, home, privateColumns } = {}) {
    Object.assign(this, { store, name, source: name, key, json: new Set(json), sees, hides, writer, home, privateColumns });
    this.#jsonList = [...this.json];
    this.ref = ref ?? (row => name + "/" + this.identity(row));
  }

  get columns() {
    if (!this.#columns) {
      const info = this.store.tableInfo(this.name);
      this.#columns = info.map(c => c.name);
      this.#keys = info.filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => c.name);
      if (!this.#keys.length) this.#keys = [this.key];
    }
    return this.#columns;
  }

  get keys() {
    if (!this.#keys) void this.columns;
    return this.#keys;
  }

  identity(row) {
    return this.keys.length === 1 ? row[this.keys[0]] : JSON.stringify(this.keys.map(key => row[key]));
  }

  byIdentity(id, filter = "1") {
    const values = this.keys.length === 1 ? [id] : JSON.parse(id);
    const predicate = this.keys.map(key => `"${key}"=?`).join(" AND ");
    return this.read(this.store.get(`SELECT * FROM ${this.source} WHERE (${filter}) AND ${predicate}`, ...values));
  }

  isolate(fields, machine) {
    const { store, key, name, json } = this, local = "local_" + name, keys = [key, ...fields].join(", ");
    this.source = "joined_" + name;
    this.#columns = this.columns.filter(c => !fields.includes(c));
    if (!store.value("SELECT 1 FROM sqlite_schema WHERE name = ?", local)) {
      store.run(`UPDATE ${name} SET machine = ? WHERE machine = 'here'`, machine);
      store.exec(`CREATE TABLE ${local} AS SELECT ${keys} FROM ${name};
        CREATE UNIQUE INDEX ${local}_key ON ${local}(${key});
        UPDATE ${name} SET ${fields.map(f => f + "=NULL")}`);
    }
    store.exec(`CREATE TEMP VIEW ${this.source} AS SELECT ${this.columns}, ${fields.map(f => local + "." + f)}
        FROM ${name} LEFT JOIN ${local} USING(${key})`);
    this.local = new Table(store, local, { key, json });
    this.machine = machine;
  }

  read(row) {
    if (!row) return undefined;
    const out = { ...row }, list = this.#jsonList;
    for (let i = 0; i < list.length; i++) {
      const name = list[i];
      if (typeof out[name] === "string") out[name] = JSON.parse(out[name]);
    }
    return out;
  }

  #write(row) {
    const fields = [], values = [], columns = this.columns;
    for (const name of Object.keys(row)) {
      const value = row[name];
      if (value === undefined || !columns.includes(name)) continue;
      fields.push(`"${name}"`);
      values.push(value === null ? null : this.json.has(name) ? JSON.stringify(value) : typeof value === "boolean" ? Number(value) : value);
    }
    return { fields, values };
  }

  get(id) { return this.read(this.store.get(`SELECT * FROM ${this.source} WHERE ${this.key} = ?`, id)); }
  all(rest = "", ...values) { return this.store.all(`SELECT * FROM ${this.source} ${rest}`, ...values).map(row => this.read(row)); }
  first(rest = "", ...values) { return this.read(this.store.get(`SELECT * FROM ${this.source} ${rest} LIMIT 1`, ...values)); }
  count(where = "1", ...values) { return this.store.value(`SELECT count(*) FROM ${this.source} WHERE ${where}`, ...values); }

  #change(id, run, adding = false) {
    const { store } = this;
    if (!this.changed) return run();
    if (!store.writing) return store.write(() => this.#change(id, run, adding));
    const before = adding ? undefined : this.get(id);
    const result = run();
    if (result !== false) this.changed(this, before, adding ? this.byIdentity(id ?? result) : this.get(id));
    return result;
  }

  add(row) {
    if ((this.number || this.local) && !this.store.writing) return this.store.write(() => this.add(row));
    if (row[this.key] == null) {
      if (this.number) {
        row = { ...row, [this.key]: this.number() };
      } else if (this.key === "id" && activeFloor(this.store, this.name) != null) {
        if (!this.store.writing) return this.store.write(() => this.add(row));
        row = { ...row, [this.key]: nextFromFloor(this.store, this.name, this.key) };
      }
    }
    return this.#change(this.changed ? this.identity(row) : undefined, () => {
      const programSession = this.name === "session" && row.origin === "program";
      if (this.local && !programSession) this.local.add(row);
      return this.#insert(this.local ? { ...row, machine: row.machine && row.machine !== "here" ? row.machine : this.machine } : row);
    }, true);
  }

  #insert(row) {
    const { fields, values } = this.#write(row);
    const marks = "?,".repeat(fields.length).slice(0, -1);
    return this.store.run(`INSERT INTO ${this.name} (${fields}) VALUES (${marks})`, ...values).lastInsertRowid;
  }

  set(id, change) { return this.#change(id, () => this.#set(id, change)); }

  #set(id, change) {
    if (!this.local) return this.#update(id, change);
    if (this.name === "session" && this.get(id)?.origin === "program") return this.#update(id, change);
    return this.store.write(() => {
      if (!this.local.get(id)) {
        if (this.writer !== "agent" || change.hub !== this.machine || !(change.turn > this.get(id)?.turn))
          throw new Error(`${this.name} ${id} belongs to another hub`);
        this.local.add({ [this.key]: id });
      }
      const saved = this.local.set(id, change);
      return this.#update(id, change) || saved;
    });
  }

  #update(id, change) {
    const { fields, values } = this.#write(change);
    if (!fields.length) return false;
    return this.store.run(`UPDATE ${this.name} SET ${fields.join(" = ?, ")} = ? WHERE ${this.key} = ?`, ...values, id).changes > 0;
  }

  put(row) {
    if (row[this.key] !== undefined && this.set(row[this.key], row)) return row[this.key];
    return this.add(row) && row[this.key];
  }

  drop(id) { return this.#change(id, () => this.#drop(id)); }

  #drop(id) {
    if (!this.local) return this.#delete(id);
    return this.store.write(() => this.local.drop(id) && this.#delete(id));
  }

  #delete(id) { return this.store.run(`DELETE FROM ${this.name} WHERE ${this.key} = ?`, id).changes > 0; }
}
