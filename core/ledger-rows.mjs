import { isDeepStrictEqual } from "node:util";
import { criticalRowAside, oldFieldProblem } from "./aside-guard.mjs";

const quote = name => '"' + name.replaceAll('"', '""') + '"';
const pick = (row, fields) => Object.fromEntries(fields.map(k => [k, row[k]]));
const keyOf = key => JSON.stringify(key, Object.keys(key).sort());
const value = v => v && typeof v === "object" && Object.hasOwn(v, "hex") ? Buffer.from(v.hex, "hex") : v;
const identifier = /^[A-Za-z_]\w*$/;

export function conflict(reason) {
  throw Object.assign(new Error(reason), { code: "LEDGER_CONFLICT" });
}

function image(prefix, columns) {
  return "json_object(" + columns.map(name => {
    const x = prefix + "." + quote(name);
    return `'${name}',CASE typeof(${x}) WHEN 'blob' THEN json_object('hex',hex(${x})) WHEN 'text' THEN ${x}||'' ELSE ${x} END`;
  }).join(",") + ")";
}

export class LedgerRows {
  schemas = new Map();

  constructor(ledger, extra) {
    const { hub, store } = ledger;
    Object.assign(this, { hub, store, ledger });
    // SQL issued directly by a module must cross the same writer fence as a Table operation.
    store.exec(`PRAGMA recursive_triggers = ON;
      CREATE TEMP TABLE recording(active INTEGER);
      CREATE TEMP TABLE changed(tbl TEXT, before TEXT, after TEXT)`);
    for (const mod of [...Object.values(hub.modules), { tables: extra }]) {
      if (hub.resting?.has(mod.name)) continue;
      for (const name of new Set([...(mod.shared ?? []), ...Object.keys(mod.tables ?? {}).filter(k => mod.tables[k].writer)])) {
        if (this.schemas.has(name)) continue;
        const { writer, home } = mod.tables?.[name] ?? {};
        const local = mod.tables?.[name]?.privateColumns ?? [];
        const info = store.all("SELECT * FROM pragma_table_info(?)", name);
        const columns = info.map(c => c.name).filter(k => !local.includes(k));
        const keys = info.filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => c.name);
        const zone = mod.owned?.[name];
        if (![name, ...columns].every(k => identifier.test(k)) || !keys.length || keys.some(k => !columns.includes(k)))
          throw Error(`shared table ${name} needs a primary key`);
        if (writer === "zone" && !home && !columns.includes("zone") && !zone)
          throw Error(`shared table ${name} needs a zone or home`);
        this.schemas.set(name, { columns, keys, writer, home, zone, local, where: keys.map(k => quote(k) + " IS ?").join(" AND ") });
        // 归档只随原始提交追加。擦除在各副本本地执行，不能再次记录为普通写入。
        if (writer === "archive") continue;
        for (const op of ["INSERT", "UPDATE", "DELETE"]) {
          const before = op === "INSERT" ? "NULL" : image("OLD", columns);
          const after = op === "DELETE" ? "NULL" : image("NEW", columns);
          const action = op === "UPDATE" && local.length ? "UPDATE OF " + columns.map(quote).join(",") : op;
          store.exec(`CREATE TEMP TRIGGER ${quote("record_" + name + "_" + op)} AFTER ${action} ON main.${quote(name)}
            WHEN EXISTS(SELECT 1 FROM recording) BEGIN INSERT INTO changed VALUES('${name}',${before},${after}); END`);
        }
      }
    }
  }

  adoptAside() {
    for (const { tbl, key } of this.store.all("SELECT DISTINCT tbl,key FROM aside")) {
      const schema = this.schemas.get(tbl);
      if (!schema) continue;
      const id = JSON.parse(key);
      const fields = this.store.all("SELECT col,value FROM aside WHERE tbl=? AND key=?", tbl, key);
      const whole = schema.keys.every(k => fields.some(f => f.col === k));
      const patch = Object.fromEntries(fields.filter(f => !schema.keys.includes(f.col)).map(f => [f.col, JSON.parse(f.value)]));
      if (!whole && !Object.keys(patch).some(k => schema.columns.includes(k))) continue;
      this.store.run("DELETE FROM aside WHERE tbl=? AND key=?", tbl, key);
      this.apply([tbl, whole ? "add" : "set", id, patch], { snapshot: true });
    }
  }

  enrollment(name) {
    const changes = [];
    for (const [table, { columns, keys, writer }] of this.schemas) {
      if (!["here", "end", "agent"].includes(writer) || !columns.includes("hub")) continue;
      const source = quote(table), moved = new Map();
      for (const { row } of this.store.each(`SELECT ${image(source, columns)} AS row FROM ${source}
          WHERE hub IN (?, 'here') ORDER BY ${keys.map(quote)}`, this.ledger.solo)) {
        const values = JSON.parse(row), key = pick(values, keys);
        if (!keys.includes("hub")) {
          changes.push([table, "set", key, { hub: name }]);
          continue;
        }
        const target = { ...key, hub: name }, id = keyOf(target);
        const fields = pick(values, columns.filter(k => !keys.includes(k)));
        for (const { col, value } of this.store.all("SELECT col,value FROM aside WHERE tbl=? AND key=?", table, keyOf(key)))
          fields[col] = JSON.parse(value);
        const previous = moved.get(id);
        if (!previous) moved.set(id, [table, "add", target, fields]);
        else {
          for (const [column, value] of Object.entries(fields)) {
            const prior = previous[3][column];
            if (prior == null) previous[3][column] = value;
            else if (value != null && !isDeepStrictEqual(prior, value)) {
              if (table !== "seen" || !["read", "handed"].includes(column)) conflict("incompatible end histories");
              previous[3][column] = Math.min(prior, value);
            }
          }
        }
        changes.push([table, "drop", key]);
      }
      changes.push(...moved.values());
    }
    return changes;
  }

  start() { this.store.exec("INSERT INTO recording VALUES(1)"); }

  inGroup(name, origin) {
    return this.schemas.get(name).writer === "group" || name === "session" && origin === "program";
  }

  groupChange() {
    for (const { tbl, origin } of this.store.each("SELECT tbl,json_extract(coalesce(after,before),'$.origin') AS origin FROM changed"))
      if (this.inGroup(tbl, origin)) return true;
    return false;
  }

  finish(line) {
    const rows = [];
    this.store.exec("DELETE FROM recording");
    for (const { tbl, before, after } of this.store.all("SELECT * FROM changed ORDER BY rowid")) {
      const old = JSON.parse(before), next = JSON.parse(after);
      const { keys, columns } = this.schemas.get(tbl), key = pick(old ?? next, keys);
      if (Object.values(key).includes(null)) conflict("a shared row needs its whole key");
      if (old && next && !isDeepStrictEqual(key, pick(next, keys))) conflict("a shared key cannot change");
      if (!this.#allows(tbl, old, next, line)) conflict("stale attachment turn");
      const blocked = criticalRowAside(this.store, tbl, key);
      if (blocked) throw oldFieldProblem(blocked);
      if (!next) rows.push([tbl, "drop", key]);
      else {
        const full = !old || this.schemas.get(tbl).writer === "agent" && next.turn > old.turn;
        const fields = columns.filter(k => !keys.includes(k) && (full || !isDeepStrictEqual(old[k], next[k])));
        if (!old || fields.length) rows.push([tbl, old ? "set" : "add", key, pick(next, fields)]);
      }
      if (!old || !next) this.store.run("DELETE FROM aside WHERE tbl=? AND key=?", tbl, keyOf(key));
    }
    this.store.exec("DELETE FROM changed");
    return rows;
  }

  #allows(name, old, next, line) {
    const { writer, zone, home } = this.schemas.get(name);
    if (writer === "agent" && next) {
      if (!Number.isSafeInteger(next.turn)) conflict("missing attachment turn");
      if (old && old.turn > next.turn) return false;
      if (old && old.turn === next.turn && old.hub !== next.hub && !line.enroll) {
        const local = old.hub === "here" && next.hub === line.from && this.ledger.provisional(line);
        if (!local) conflict("conflicting attachment turn");
      }
      if (old && next.turn > old.turn) old = null;
    }
    for (const row of [old, next]) {
      if (!row) continue;
      const owner = this.ledger.writer(name, row, line.seen);
      if (["here", "agent", "end"].includes(writer)) {
        if (owner === "here" && this.ledger.provisional(line)) continue;
        if (line.enroll && row === next && owner === line.enroll) continue;
      }
      // A move is the old writer's final act. Only a ready, unclaimed task may change machines.
      const transfer = name === "task" && row === next && old && old.zone !== next.zone && owner && next.machine === owner
        && [old, next].every(t => t.state === "ready" && !t.owner && !t.branch && !t.pack);
      if ((writer || zone) && owner !== line.from && !transfer) conflict(`wrong home or writer for ${name}`);
      if ((writer === "zone" || zone) && !this.hub.live.helm?.writer) {
        const place = home ? home(this.hub, row) : row[zone ?? "zone"];
        if (place != null && line.term < this.hub.live.helm?.fence?.(place)) conflict("old term for zone");
      }
    }
    return true;
  }

  #aside(tbl, op, key, fields) {
    const k = keyOf(key);
    if (op !== "set") this.store.run("DELETE FROM aside WHERE tbl=? AND key=?", tbl, k);
    for (const [col, v] of Object.entries(fields))
      this.store.run("INSERT OR REPLACE INTO aside VALUES(?,?,?,?)", tbl, k, col, JSON.stringify(v));
  }

  apply([name, op, key, patch = {}], line) {
    const schema = this.schemas.get(name), { store } = this;
    if (!identifier.test(name) || !["add", "set", "drop", "wipe"].includes(op) || !key || !Object.keys(key).length
        || Object.values(key).includes(null) || typeof patch !== "object" || !patch || Array.isArray(patch))
      conflict("invalid ledger row");
    if (!schema) {
      if (store.value("SELECT 1 FROM sqlite_schema WHERE name=? COLLATE NOCASE", name)) conflict("unshared table");
      this.#aside(name, op, key, op === "drop" || op === "wipe" ? {} : { ...key, ...patch });
      return;
    }
    const { keys, columns, local, where, writer } = schema;
    if (writer === "archive" && !line.snapshot &&
        (op !== "add" || patch.source !== line.from || patch.n !== line.n)) conflict("invalid history source");
    if (keys.length !== Object.keys(key).length || keys.some(k => !Object.hasOwn(key, k) || Object.hasOwn(patch, k))
        || local.some(k => Object.hasOwn(patch, k))) conflict("invalid key or local field");
    const args = keys.map(k => value(key[k])), table = quote(name);
    const old = store.get(`SELECT ${columns.map(quote)} FROM ${table} WHERE ${where}`, ...args);
    const fields = Object.keys(patch).filter(k => columns.includes(k));
    const next = op === "drop" || op === "wipe" ? null : { ...old, ...key, ...pick(patch, fields) };
    if (!line.snapshot && !this.#allows(name, old, next, line)) return;
    const higher = writer === "agent" && next && old && next.turn > old.turn;
    if (higher && columns.some(k => !Object.hasOwn(key, k) && !Object.hasOwn(patch, k))) conflict("incomplete attachment");
    if (op !== "add" && !old) conflict("missing ledger row");
    if (op === "add" && old && !higher) {
      if (columns.some(k => !isDeepStrictEqual(old[k], value(next[k])))) conflict("conflicting row under a shared key");
      return;
    }
    if (!next) store.run(`DELETE FROM ${table} WHERE ${where}`, ...args);
    else if (!old) {
      const names = [...keys, ...fields];
      store.run(`INSERT INTO ${table} (${names.map(quote)}) VALUES (${names.map(() => "?")})`, ...names.map(k => value(next[k])));
    } else if (fields.length) {
      store.run(`UPDATE ${table} SET ${fields.map(k => quote(k) + "=?")} WHERE ${where}`, ...fields.map(k => value(next[k])), ...args);
    }
    this.#aside(name, op, key, next ? pick(patch, Object.keys(patch).filter(k => !columns.includes(k))) : {});
  }

  *all() {
    for (const [name, { keys, columns }] of this.schemas) {
      for (const { row } of this.store.each(`SELECT ${image(quote(name), columns)} AS row FROM ${quote(name)} ORDER BY ${keys.map(quote)}`)) {
        const values = JSON.parse(row), key = pick(values, keys);
        for (const k of keys) delete values[k];
        for (const { col, value } of this.store.all("SELECT col,value FROM aside WHERE tbl=? AND key=?", name, keyOf(key)))
          Object.defineProperty(values, col, { value: JSON.parse(value), enumerable: true });
        yield [name, "add", key, values];
      }
    }
    for (const { tbl, key } of this.store.each("SELECT DISTINCT tbl,key FROM aside ORDER BY tbl,key")) {
      if (this.schemas.has(tbl)) continue;
      const id = JSON.parse(key), fields = this.store.all("SELECT col,value FROM aside WHERE tbl=? AND key=?", tbl, key);
      yield [tbl, "add", id, Object.fromEntries(fields.filter(f => !Object.hasOwn(id, f.col)).map(f => [f.col, JSON.parse(f.value)]))];
    }
  }
}
