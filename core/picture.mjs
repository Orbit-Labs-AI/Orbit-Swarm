import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { pipeline } from "node:stream/promises";
import { createZstdCompress, createZstdDecompress } from "node:zlib";
import { digest } from "./call.mjs";

export const pictureSQL = `
  CREATE TABLE IF NOT EXISTS closing (ledger TEXT PRIMARY KEY, request TEXT NOT NULL, line TEXT NOT NULL,
    members TEXT NOT NULL, why TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS closed (ledger TEXT PRIMARY KEY, last INTEGER NOT NULL, sum TEXT NOT NULL,
    heir TEXT NOT NULL, why TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS returned (ledger TEXT NOT NULL, n INTEGER NOT NULL, sum TEXT NOT NULL, hub TEXT NOT NULL,
    key TEXT, became TEXT NOT NULL, ref TEXT, was TEXT, at INTEGER NOT NULL, PRIMARY KEY(ledger,n,sum)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS file_mark (id INTEGER PRIMARY KEY CHECK(id=1), mark TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS recovery (name TEXT PRIMARY KEY, last INTEGER NOT NULL, sum TEXT NOT NULL);
`;

export const recoveryTables = { closing: { writer: "group" }, closed: { writer: "group" }, returned: { writer: "here" } };

export function fileMark(file, hardware) {
  const { dev, ino, birthtimeNs } = statSync(file, { bigint: true });
  return { hardware, volume: String(dev), inode: String(ino), birth: String(birthtimeNs) };
}

export const sameFile = (a, b) => ["hardware", "volume", "inode", "birth"].every(k => a[k] === b[k]);

export const copyStatus = copied => copied && {
  copied: true,
  copyAdvice: copiedMessage(copied),
  copyAdviceZh: copiedMessage(copied, "zh")
};

export function copiedMessage(copied, lang = "en") {
  if (lang === "zh") {
    if (copied?.id) return "这是 " + copied.id + " 的副本。如果两者都要继续运行，请给当前副本起一个新名字：swarm link rename <名称>。如果要替代 " + copied.id +
      "，请先停掉原机器，再把最新备份恢复到空目录：SWARM_ROOT=<目录> swarm server restore <备份目录>";
    if (copied?.node) return "此电脑必须重新加入：看板文件已被复制，请向邀请人索取新的邀请码。";
    return "这是看板文件的副本，已暂停工作。请停止原看板，把最新的已校验备份恢复到空目录：SWARM_ROOT=新目录 swarm server restore 备份目录。" +
      "如果只剩这份磁盘镜像，请先保留原件，在副本中运行 swarm down，再运行 swarm server backup，校验成功后使用显示的备份目录。";
  }
  if (copied?.id) return "This is a copy of " + copied.id + ". If both go on, give this one a name of its own: swarm link rename NAME. If it takes the place of " + copied.id +
    ", switch that one off and restore its newest backup into an empty folder: SWARM_ROOT=FOLDER swarm server restore BACKUP";
  if (copied?.node) return "This computer must re-join: the board file was copied; ask for a new invitation code";
  return "This is a copy of the board file. Work is paused. Stop the original and restore the latest verified backup into an empty folder: SWARM_ROOT=FOLDER swarm server restore BACKUP. " +
    "If only a disk image remains, preserve it. In a copy, run swarm down, then swarm server backup. Use the folder it prints only if verification succeeds.";
}

function canonicalDir(dir) {
  try { return realpathSync(dir); } catch { return path.resolve(dir); }
}

export function inspectCopyDb(db, file) {
  if (!file || file === ":memory:" || !existsSync(file)) return null;
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='file_mark'").get()) return null;
  const before = db.prepare("SELECT mark FROM file_mark WHERE id=1").get()?.mark;
  if (!before) return null;
  let own;
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='identity'").get()) {
    const saved = db.prepare("SELECT own FROM identity WHERE id=1").get()?.own;
    if (saved) own = JSON.parse(saved);
  }
  if (sameFile(JSON.parse(before), fileMark(file, own?.mark))) return null;
  if (own) return { id: own.id, seed: own.seed, generation: own.generation };
  const node = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='node_line'").get()
    && db.prepare("SELECT device,name,state FROM node_line WHERE id=1").get();
  return node && node.state !== "refused" ? { node: true, device: node.device ?? node.name } : { solo: true };
}

export function inspectCopy(root, { readOnly = false, dbFile } = {}) {
  const state = path.join(root, "state");
  const file = dbFile ?? path.join(state, "board.db");
  if (existsSync(file)) {
    try {
      const source = readOnly ? pathToFileURL(file).href + "?mode=ro&immutable=1" : file;
      using db = new DatabaseSync(source, { readOnly: true, timeout: 0 });
      const copied = inspectCopyDb(db, file);
      if (copied) return copied;
    } catch {}
  }
  try {
    const saved = JSON.parse(readFileSync(path.join(state, "keeper.json"), "utf8"));
    if (saved?.root && canonicalDir(saved.root) !== canonicalDir(root)) return { solo: true };
    if (saved?.lock) {
      const st = statSync(path.join(state, "keeper.lock"), { bigint: true, throwIfNoEntry: false });
      if (st && (String(st.dev) !== saved.lock.dev || String(st.ino) !== saved.lock.ino)) return { solo: true };
    }
  } catch {}
  return null;
}

export function checkFile(hub, own) {
  const { store } = hub;
  if (store.file === ":memory:" || !store.value("SELECT 1 FROM sqlite_schema WHERE name='file_mark'")) return true;
  const before = store.value("SELECT mark FROM file_mark WHERE id=1");
  if (!before) return true;
  if (!own && store.value("SELECT 1 FROM sqlite_schema WHERE name='identity'")) {
    const saved = store.value("SELECT own FROM identity WHERE id=1");
    if (saved) own = JSON.parse(saved);
  }
  if (sameFile(JSON.parse(before), fileMark(store.file, own?.mark))) return true;
  if (own) hub.live.copied = { id: own.id, seed: own.seed, generation: own.generation };
  else {
    const node = store.value("SELECT 1 FROM sqlite_schema WHERE name='node_line'")
      && store.get("SELECT device,name,state FROM node_line WHERE id=1");
    hub.live.copied = node && node.state !== "refused" ? { node: true, device: node.device ?? node.name } : { solo: true };
  }
  hub.rest = true;
  return false;
}
const limit = 8 * 1024 * 1024;
const encode = packet => JSON.stringify(packet) + "\n";
const equal = (a, b) => digest(a) === digest(b);
const bucketOf = key => Buffer.from(digest(key), "base64url")[0];
const kinds = ["rows", "events", "answers", "objects"];
const total = image => kinds.reduce((n, k) => n + image[k].length, 0);

function* packets(image) {
  const { rows, events, answers, objects, ...header } = image;
  const tables = Object.create(null);
  for (const [name, , key, fields] of rows) {
    const table = tables[name] ??= { columns: [], rows: 0 };
    table.rows++;
    for (const k of [...Object.keys(key), ...Object.keys(fields)]) if (!table.columns.includes(k)) table.columns.push(k);
  }
  yield encode({ ...header, tables });
  for (const kind of kinds) {
    let batch = [], size = 0, table;
    for (const item of image[kind]) {
      const name = kind === "rows" ? item[0] : "@" + kind;
      const row = kind === "rows" ? item.slice(1) : item;
      const bytes = Buffer.byteLength(JSON.stringify(row)) + 1;
      if (bytes > limit - 512) throw Error("oversized picture row");
      if (batch.length && (table !== name || batch.length === 500 || size + bytes > limit - 512)) {
        yield encode([table, batch]);
        batch = [];
        size = 0;
      }
      table = name;
      batch.push(row);
      size += bytes;
    }
    if (batch.length) yield encode([table, batch]);
  }
  yield encode({ done: true, rows: total(image), digest: image.digest });
}

async function unpack(source) {
  let pending = "", image, tables, done;
  source.setEncoding("utf8");
  for await (const chunk of source) {
    const records = (pending + chunk).split("\n");
    pending = records.pop();
    if (pending.length > limit) throw Error("oversized picture packet");
    for (const record of records) {
      if (done || Buffer.byteLength(record) > limit) throw Error("invalid picture stream");
      const value = JSON.parse(record);
      if (!image) {
        ({ tables, ...image } = value);
        for (const kind of kinds) image[kind] = [];
      } else if (value.done) {
        if (total(image) !== value.rows || value.digest !== image.digest || Object.values(tables).some(t => t.rows !== 0))
          throw Error("wrong picture count or digest");
        done = true;
      } else {
        const [table, rows] = value;
        if (!Array.isArray(rows) || !rows.length || rows.length > 500) throw Error("invalid picture packet");
        if (table.startsWith("@")) {
          const kind = table.slice(1);
          if (!kinds.slice(1).includes(kind)) throw Error("unknown picture record");
          image[kind].push(...rows);
        } else {
          if (!Object.hasOwn(tables, table) || (tables[table].rows -= rows.length) < 0) throw Error("wrong picture table count");
          for (const row of rows) image.rows.push([table, ...row]);
        }
      }
    }
  }
  if (!done || pending) throw Error("incomplete picture");
  return image;
}

export class Picture {
  constructor(ledger, checksum) {
    this.ledger = ledger;
    this.hub = ledger.hub;
    this.store = ledger.store;
    this.checksum = checksum;
    if (this.store.file !== ":memory:") {
      const mark = fileMark(this.store.file, this.hub.peer?.own?.mark);
      const before = this.store.value("SELECT mark FROM file_mark WHERE id=1");
      if (before && !sameFile(JSON.parse(before), mark)) throw Error("this machine is being checked: the board file changed");
      if (!before) this.store.run("INSERT INTO file_mark VALUES(1,?)", JSON.stringify(mark));
    }
  }

  attach() {
    const peer = this.hub.peer;
    if (!peer?.handle) return;
    const authorize = from => {
      const link = peer.links?.get(from), info = link?.info, current = this.generation;
      if (!info || info.paused || !peer.copies?.().includes(from) || !current
          || ["board", "life", "incarnation"].some(k => !current[k] || current[k] !== info[k]))
        throw Error("requires a verified current copy");
    };
    const track = fn => peer.trackCompare ? peer.trackCompare(fn) : fn();
    peer.handle("digest", (_, from) => track(async () => {
      authorize(from);
      const result = this.sums();
      await this.hub.flushed?.();
      authorize(from);
      return result;
    }));
    peer.handle("repair", (remote, from) => track(async () => {
      authorize(from);
      const repaired = this.repair(remote);
      await this.hub.flushed();
      authorize(from);
      return repaired;
    }));
    peer.handle("picture", async ({ base = {} }, from) => {
      authorize(from);
      return this.stream(this.anchors(base), () => authorize(from));
    });
  }

  anchors(cursor) {
    return Object.fromEntries(Object.entries(cursor).filter(([, n]) => n > 0)
      .map(([name, n]) => [name, [n, this.ledger.sumAt(name, n)]]).filter(([, [, sum]]) => sum));
  }

  get generation() { return this.hub.peer?.own?.generation; }
  get erased() {
    const frontier = { ...this.hub.peer?.own?.erased };
    if (this.hub.tables.wipe) for (const { hub, n } of this.store.all("SELECT hub,max(seq) AS n FROM wipe GROUP BY hub"))
      frontier[hub] = Math.max(n, frontier[hub] ?? 0);
    return frontier;
  }
  get dirty() { return !!this.store.value("SELECT 1 FROM recovery LIMIT 1"); }

  checkpoints() {
    const heads = this.ledger.heads();
    for (const { name, last, sum } of this.store.all("SELECT * FROM recovery")) {
      if (last) heads[name] = [last, sum];
      else delete heads[name];
    }
    return heads;
  }

  snapshot(have = {}) {
    const { ledger, hub, store } = this;
    if (this.dirty || !ledger.seq(ledger.seed)) throw Error("this hub needs a checked picture first");
    const heads = ledger.heads(), vector = ledger.vector(), anchors = {};
    for (const [name, [n, sum]] of Object.entries(have)) {
      if (!n || !sum || ledger.sumAt(name, n) !== sum) throw Error("no common picture checkpoint");
      anchors[name] = [n, sum];
    }
    const rows = [...ledger.rows.all()];
    const events = hub.events.all("ORDER BY seq").filter(e => ledger.sharedEvent(e.kind) && e.origin && e.ledgerSeq != null);
    const answers = store.all("SELECT * FROM answer WHERE place IS NOT NULL AND (state='begun' OR at>=?)", hub.now() - 7 * 86400000);
    const objects = [];
    if (hub.objects) for (const d of ledger.digests({ rows })) {
      const info = hub.objects.info(d);
      if (!info) throw Error("a picture reference is missing");
      if (info.form <= 1) objects.push(hub.objects.frame(d));
    }
    const times = Object.fromEntries(store.all("SELECT name,at FROM head").map(h => [h.name, h.at]));
    const sums = Object.fromEntries(Object.entries(heads).map(([name, pair]) => [name, pair[1]]));
    const image = { snapshot: true, origin: ledger.id, ...this.generation, vector, heads, anchors, sums, times,
      erased: { ...this.erased }, at: store.value("SELECT max(at) FROM head"), rows, events, answers, objects,
      closings: store.all("SELECT * FROM closed_at ORDER BY ledger") };
    return { ...image, digest: digest(image) };
  }

  async stream(have, authorize) {
    const image = this.snapshot(have);
    await this.hub.flushed?.();
    const ready = () => {
      authorize?.();
      if (this.dirty || !equal(image.erased, this.erased)) throw Error("picture invalidated during transfer");
    };
    ready();
    return Readable.from((function* () {
      for (const packet of packets(image)) {
        ready();
        yield packet;
      }
    })()).compose(createZstdCompress());
  }

  async give(stream, have) {
    await pipeline(await this.stream(have), stream);
  }

  async load(stream) {
    const image = await pipeline(stream, createZstdDecompress(), unpack);
    this.install(image, true);
    await this.hub.flushed?.();
  }

  held(line, source) {
    const closing = this.store.get("SELECT * FROM closing WHERE ledger=?", line.from);
    if (!closing) return false;
    const proof = source?.fenced;
    return !proof || proof.request !== closing.request || proof.source === line.from || !Number.isSafeInteger(proof.n)
      || proof.n < line.n || proof.n === line.n && proof.sum !== this.checksum(line)
      || !JSON.parse(closing.members).includes(proof.source);
  }

  // Fresh installations journal only the shipped catalogue before pairing.
  // Action-free built-in inserts can be replaced by the seed's catalogue even across versions.
  #bootstrap(image) {
    const { ledger } = this, group = ledger.group;
    if (!ledger.solo || ledger.seq(ledger.seed) || !ledger.seq(group) || !(image.vector?.[group] >= 1)) return;
    const builtin = (name, fields) => name === "type" && fields.by === "program"
      || (name === "ruleset" || name === "rule_use") && fields.by === "hub";
    let hasBuiltin = false;
    for (const [name,, , fields] of image.rows) if (builtin(name, fields)) { hasBuiltin = true; break; }
    if (!hasBuiltin) return;
    const common = new Map();
    for (const line of ledger.follow(group)) {
      if (line.call || line.events.length || !line.rows.length) return;
      for (const [name, op, key, fields] of line.rows) {
        const id = digest([name, key]);
        if (op === "add" && builtin(name, fields) && !common.has(id)) common.set(id, { name, key, fields });
        else if (name === "type" && op === "set" && common.get(id)?.fields?.state === "pending"
          && equal(fields, { state: "valid" })) {
          const prior = common.get(id);
          common.set(id, { ...prior, fields: { ...prior.fields, ...fields } });
        } else return;
      }
    }
    return common.size ? common : undefined;
  }

  #check(image, replace, bootstrap) {
    const { ledger, hub } = this, { digest: expected, ...contents } = image;
    if (!image.snapshot || digest(contents) !== expected) throw Error("wrong picture digest");
    if (this.generation && ["board", "life", "incarnation"].some(k => image[k] !== this.generation[k]))
      throw Error("another board generation");
    if (Object.entries(this.erased).some(([k, n]) => !(image.erased[k] >= n))) throw Error("older erasure frontier");
    if (!image.vector[ledger.seed] || !Number.isSafeInteger(image.at) || image.at > (hub.now() + 60000) * 1000)
      throw Error("incompatible picture clock or seed");
    if (!equal(Object.keys(image.vector).sort(), Object.keys(image.heads).sort())) throw Error("incomplete picture heads");
    for (const [name, n] of Object.entries(image.vector)) {
      const [number, sum] = image.heads[name];
      if (!Number.isSafeInteger(n) || n <= 0 || number !== n || !sum || image.sums[name] !== sum
          || !Number.isSafeInteger(image.times[name]) || image.times[name] > image.at) throw Error("invalid picture head");
      if (n > ledger.seq(name) && (this.held({ from: name, n }) || hub.live.helm?.held?.({ from: name, n }, image.origin)))
        throw Error("a pending close fences this picture");
      const end = this.store.get("SELECT last,sum FROM closed WHERE ledger=?", name);
      if (end && (n > end.last || n === end.last && sum !== end.sum)) throw Error("closed suffix in picture");
    }
    const first = !ledger.seq(ledger.seed);
    if (!replace && !first) {
      if (Object.entries(image.vector).every(([id, n]) => ledger.sumAt(id, n) === image.heads[id][1])) return false;
      throw Error("an initial snapshot needs an empty hub");
    }
    for (const [name, [n, sum]] of Object.entries(this.checkpoints())) {
      if (first && (name === ledger.name || name === ledger.solo) && !image.vector[name]) continue;
      if (bootstrap && name === ledger.group) continue;
      const covered = image.vector[name] ?? 0;
      // Incoming wipes scrub the ledger before replay, which rejects any wiped or unverified suffix.
      if (replace && covered < n && name !== ledger.group && ledger.sumAt(name, covered) === (image.sums[name] ?? "")) continue;
      const common = image.vector[name] === n ? image.heads[name] : image.anchors[name];
      if (!(image.vector[name] >= n) || common?.[0] !== n || common[1] !== sum)
        throw Error("the picture would hide a local branch or trimmed frontier");
    }
    for (const event of image.events) {
      if (!event.origin || !Number.isSafeInteger(event.sourceSeq) || !Number.isSafeInteger(event.ledgerSeq)
          || event.ledgerSeq < 1 || !(event.ledgerSeq <= image.vector[event.origin])) throw Error("missing picture event identity");
    }
    for (const answer of image.answers) {
      const [origin, n, sum] = JSON.parse(answer.place);
      if (!sum || !(n > 0 && n <= image.vector[origin]) || n === image.vector[origin] && sum !== image.heads[origin][1])
        throw Error("invalid picture retry evidence");
    }
    return true;
  }

  #replay(image) {
    const { ledger, store } = this, positions = { ...image.vector }, heads = this.checkpoints();
    const suffix = Object.keys(heads).filter(name => heads[name][0] > (positions[name] ?? 0));
    if (!suffix.length) return;
    const query = `SELECT * FROM ledger l WHERE name IN (SELECT value FROM json_each(?))
      AND n > coalesce((SELECT value FROM json_each(?) WHERE key=l.name),0) ORDER BY pos`;
    for (const row of store.each(query, JSON.stringify(suffix), JSON.stringify(positions))) {
      if (row.wiped || row.n !== (positions[row.name] ?? 0) + 1 || this.checksum(row.body) !== row.sum)
        throw Error("a damaged or erased branch cannot be replayed");
      const line = JSON.parse(row.body);
      if (this.held(line) || line.n > store.value("SELECT last FROM closed WHERE ledger=?", line.from)
          || Object.entries(line.seen).some(([name, n]) => (positions[name] ?? 0) < n)
          || ledger.digests(line).some(d => !this.hub.objects.info(d))) throw Error("the local suffix needs recovery");
      for (const change of line.rows) ledger.rows.apply(change, line);
      positions[row.name] = row.n;
    }
    if (suffix.some(name => positions[name] !== heads[name][0])) throw Error("the picture would hide a trimmed local suffix");
  }

  install(image, replace = false) {
    const bootstrap = this.#bootstrap(image);
    if (bootstrap) replace = false;
    if (!this.#check(image, replace, bootstrap)) return false;
    const { store, ledger, hub } = this;
    const rejected = new Map(store.all("SELECT name,last FROM recovery").map(r => [r.name, r.last]));
    if (rejected.has(ledger.name)) throw Error("a rejected local ledger needs a new identity");
    const events = image.events.filter(e => e.ledgerSeq > rejected.get(e.origin)
      || !store.value("SELECT 1 FROM event WHERE origin=? AND sourceSeq=?", e.origin, e.sourceSeq));
    // Keep this database's inode, jobs, promises and outbox. SQLite's commit is the single switch.
    hub.tx(() => {
      for (const [name, last] of rejected) {
        store.run("DELETE FROM event WHERE origin=? AND ledgerSeq>?", name, last);
        store.run("DELETE FROM answer WHERE json_extract(place,'$[0]')=? AND json_extract(place,'$[1]')>?", name, last);
        store.run("UPDATE outbox SET state='maybe' WHERE json_extract(place,'$[0]')=? AND json_extract(place,'$[1]')>?", name, last);
        store.run("DELETE FROM ledger WHERE name=? AND n>?", name, last);
        if (!last) store.run("DELETE FROM head WHERE name=?", name);
        else store.run("UPDATE head SET n=?,sum=? WHERE name=?", last, ledger.sumAt(name, last), name);
      }
      // Before this first verified catalogue, tz and any untouched startup telemetry notice were solo defaults.
      if (bootstrap) {
        store.run("DELETE FROM group_setting WHERE name='tz'");
        if (store.tableInfo("notice").length && image.rows.some(([n, op, k]) => n === "notice" && op === "add" && k?.id === 1)) {
          const cleared = store.run("DELETE FROM notice WHERE id=1 AND source='telemetry/notice' AND cause='telemetry:notice' AND [by]='hub' AND state='open' AND seen IS NULL AND settled IS NULL").changes;
          if (cleared && ledger.solo && !image.vector[ledger.solo]) {
            const soloLines = [...ledger.follow(ledger.solo)];
            const soloSafe = soloLines.every(line => !line.call && line.rows.every(([n, op, k]) =>
              n === "notice" && (op === "add" || op === "set") && k?.id === 1));
            if (soloSafe) {
              store.run("DELETE FROM event WHERE origin=?", ledger.solo);
              store.run("DELETE FROM ledger WHERE name=?", ledger.solo);
              store.run("DELETE FROM head WHERE name=?", ledger.solo);
            }
          }
        }
      }
      if (replace) {
        for (const name of ledger.rows.schemas.keys()) store.exec('DELETE FROM "' + name + '"');
        store.exec("DELETE FROM aside");
      }
      store.exec("DELETE FROM closed_at");
      for (const { ledger: name, origin, n } of image.closings) {
        if (!origin.startsWith("*") || !(n > 0 && n <= image.vector[origin])) throw Error("invalid closing cut");
        store.run("INSERT INTO closed_at VALUES(?,?,?)", name, origin, n);
      }
      for (const object of image.objects) hub.objects.accept(object);
      const seen = bootstrap ? new Set() : null;
      for (const row of image.rows) {
        const [name,, key, values] = row;
        const id = bootstrap ? digest([name, key]) : null;
        if (id && bootstrap.has(id)) {
          seen.add(id);
          ledger.rows.apply([name, "set", key, values], image);
        } else ledger.rows.apply(row, image);
      }
      if (bootstrap) {
        const order = { rule_use: 0, ruleset: 1, type: 2 };
        const extra = [...bootstrap.entries()].filter(([id]) => !seen.has(id))
          .sort((a, b) => (order[a[1].name] ?? 9) - (order[b[1].name] ?? 9));
        for (const [, { name, key }] of extra) ledger.rows.apply([name, "drop", key], image);
      }
      if (replace) this.#replay(image);
      for (const a of image.answers) {
        const old = store.get("SELECT call,state FROM answer WHERE device=? AND caller=? AND key=?", a.device, a.caller, a.key);
        if (old && (old.call !== a.call || old.state !== "begun" && old.state !== a.state)) throw Error("conflicting retry evidence");
        store.run("INSERT OR REPLACE INTO answer(device,caller,key,call,state,body,at,place) VALUES(?,?,?,?,?,?,?,?)",
          a.device, a.caller, a.key, a.call, a.state, a.body, a.at, a.place);
      }
      for (const [name, [n, sum]] of Object.entries(image.heads)) {
        if (ledger.seq(name) >= n && !(bootstrap && name === ledger.group)) continue;
        store.run("DELETE FROM ledger WHERE name=?", name);
        store.run("INSERT OR REPLACE INTO head VALUES(?,?,?,?,?,?)", name, n, sum, n, sum, image.times[name]);
      }
      if (bootstrap) {
        // Drop references to the discarded local startup catalogue so pre-pairing solo lines never fork against the seed's timestamps.
        for (const local of new Set([ledger.solo, ledger.name])) {
          if (!local || image.heads[local] || !ledger.seq(local)) continue;
          let prev = "", lastN = 0, lastSum = "", lastAt = 0;
          for (const row of store.all("SELECT pos,n,sum,at,body FROM ledger WHERE name=? ORDER BY n", local)) {
            const line = JSON.parse(row.body);
            delete line.seen[ledger.group];
            line.prev = prev;
            const body = JSON.stringify(line), nextSum = this.checksum(body);
            if (body !== row.body) {
              store.run("UPDATE ledger SET sum=?,body=? WHERE pos=?", nextSum, body, row.pos);
              if (line.call) store.run("UPDATE answer SET place=? WHERE device=? AND caller=? AND key=?",
                JSON.stringify([local, row.n, nextSum]), line.call.end, line.call.who, line.call.key);
            }
            prev = lastSum = nextSum;
            lastN = row.n;
            lastAt = row.at;
          }
          if (lastN) store.run("UPDATE head SET n=?,sum=?,at=? WHERE name=?", lastN, lastSum, lastAt, local);
        }
      }
      if (image.vector[ledger.name] && (replace || image.origin === ledger.name)) {
        ledger.numbers?.burn(ledger.name);
      }
      store.run("DELETE FROM recovery");
      ledger.observe(image.at);
    }, { ...image, events });
    if (hub.peer?.own) hub.peer.own.erased = image.erased;
    hub.beat?.();
    return true;
  }

  sums() {
    const tables = Object.create(null);
    for (const [name, , key, fields] of this.ledger.rows.all()) {
      const buckets = tables[name] ??= Array.from({ length: 256 }, () => createHash("sha256"));
      buckets[bucketOf(key)].update(digest({ key, fields }));
    }
    for (const [name, buckets] of Object.entries(tables)) tables[name] = buckets.map(h => h.digest("base64url"));
    return { generation: this.generation, heads: this.ledger.heads(), erased: this.erased, tables };
  }

  compare(remote, local = this.sums()) {
    const differences = [];
    if (!equal([local.generation, local.heads, local.erased], [remote.generation, remote.heads, remote.erased]))
      throw Object.assign(Error("compare only at the same cut"), { code: "cut", status: 409 });
    for (const table of new Set([...Object.keys(local.tables), ...Object.keys(remote.tables)])) {
      for (let bucket = 0; bucket < 256; bucket++)
        if (local.tables[table]?.[bucket] !== remote.tables[table]?.[bucket]) differences.push({ table, bucket });
    }
    return differences;
  }

  // Only replay bytes retained here. Another copy supplies checksums, never replacement values.
  repair(remote, differences = this.compare(remote)) {
    if (!differences.length || this.dirty) return false;
    const wanted = new Set(differences.map(({ table, bucket }) => table + ":" + bucket));
    const { ledger, store } = this, rows = new Map();
    const prefix = new Map(store.all("SELECT name,base,baseSum FROM head").map(h => [h.name, [h.base, h.baseSum ?? ""]]));
    for (const row of store.each("SELECT name,n,sum,body,wiped FROM ledger ORDER BY pos")) {
      const prior = prefix.get(row.name);
      if (!prior || prior[0] + 1 !== row.n || row.wiped || this.checksum(row.body) !== row.sum) return false;
      const line = JSON.parse(row.body);
      if (line.n !== row.n || line.from !== row.name || line.prev !== prior[1]) return false;
      prefix.set(row.name, [row.n, row.sum]);
      for (const [name, op, key, patch] of line.rows) {
        if (!wanted.has(name + ":" + bucketOf(key))) continue;
        const token = digest([name, key]);
        if (op === "add") rows.set(token, [name, "add", key, patch]);
        else if (op === "set" && rows.has(token)) Object.assign(rows.get(token)[3], patch);
        else rows.delete(token);
      }
    }
    if (!rows.size || !equal(Object.fromEntries(prefix), remote.heads)) return false;
    const unchanged = Error("no matching reconstruction"), refs = new Set();
    try {
      this.hub.tx(() => {
        for (const [name,, key, fields] of ledger.rows.all()) {
          const token = digest([name, key]), row = rows.get(token);
          if (!row) continue;
          if (equal(row[3], fields)) rows.delete(token);
          else row[1] = "set";
        }
        for (const row of rows.values()) {
          ledger.rows.apply(row, { snapshot: true });
          const table = this.hub.tables[row[0]];
          if (table) refs.add(table.ref({ ...row[2], ...row[3] }));
        }
        if (this.compare(remote).length) throw unchanged;
      }, { snapshot: true, events: [], refs });
      return true;
    } catch (error) {
      if (error === unchanged) return false;
      throw error;
    }
  }

  preserve(name, last, sum = this.ledger.sumAt(name, last)) {
    const { store } = this;
    if (sum == null || this.ledger.sumAt(name, last) !== sum) throw Error("unknown closing checkpoint");
    return store.tx(() => {
      const rejected = new Map([[name, last]]);
      for (const row of store.each("SELECT name,n,body,sum,wiped FROM ledger ORDER BY pos")) {
        if (row.wiped) {
          if (row.n > rejected.get(row.name)) throw Error("a wiped branch needs a scrubbed recovery source");
          continue;
        }
        if (this.checksum(row.body) !== row.sum) throw Error("a damaged branch needs a verified recovery source");
        const line = JSON.parse(row.body);
        if (!(row.n > rejected.get(row.name)) && !Object.entries(line.seen).some(([k, n]) => n > rejected.get(k))) continue;
        if (!rejected.has(row.name)) rejected.set(row.name, row.n - 1);
        store.run("INSERT OR IGNORE INTO stray VALUES(?,?,?,?)", row.name, row.n, row.sum, row.body);
      }
      for (const [id, n] of rejected) if (this.ledger.seq(id) > n)
        store.run("INSERT OR REPLACE INTO recovery VALUES(?,?,?)", id, n, this.ledger.sumAt(id, n));
      return Object.fromEntries(rejected);
    });
  }

  return(input, policy = {}) {
    const line = typeof input === "string" ? JSON.parse(input) : input;
    const { from, n, call } = line, sum = this.checksum(input), { hub, ledger, store } = this;
    const known = store.get("SELECT * FROM returned WHERE ledger=? AND n=? AND sum=?", from, n, sum);
    if (known) return known;
    if (!store.value("SELECT 1 FROM stray WHERE name=? AND n=? AND sum=?", from, n, sum)) throw Error("unknown stray");
    const saved = call && store.get("SELECT call FROM answer WHERE device=? AND caller=? AND key=?", call.end, call.who, call.key);
    if (saved && saved.call !== call.of) throw Error("conflicting return key");
    const entry = call && !saved ? { end: call.end, who: call.who, key: call.key, of: call.of, state: "returned" } : undefined;
    return hub.tx(() => {
      let became = saved ? "known" : "listed", ref = null;
      const erased = line.rows.some(([table, , key, fields]) => policy.erased?.(table, key, fields) === true);
      if (erased) became = "known";
      const typeStatus = !saved && !erased && policy.reconcileType ? policy.reconcileType(line.rows) : null;
      if (typeStatus) {
        became = typeStatus.became;
        ref = typeStatus.ref ?? ref;
      }
      for (const [table, op, key, fields] of saved || erased || typeStatus ? [] : line.rows) {
        if (op !== "add" || !policy.visible?.(table, key) || policy.erased?.(table, key, fields) !== false) continue;
        if (table === "message" && policy.allowed?.(key, fields) && policy.resend) {
          const mapped = policy.remap ? policy.remap(table, key, fields) : { ...key, ...fields };
          if (mapped) {
            const sent = policy.resend(mapped, { returned: { hub: from, at: line.at, was: key.id, ...(mapped.kind ? { type: mapped.kind, v: mapped.v } : {}) }, wake: false, close: false });
            if (sent != null) { ref = sent; became = "sent"; }
          }
        } else if (table === "version" && policy.beside) {
          const mapped = policy.remap ? policy.remap(table, key, fields) : { ...key, ...fields };
          if (mapped) {
            const placed = policy.beside(mapped, { cause: "returned" });
            if (placed != null) { ref = placed; became = "beside"; }
          }
        } else if ((table === "usage" || table === "seen") && policy.addMissing) {
          policy.addMissing(table, key, fields);
          if (became === "listed") became = "known";
        }
      }
      if (became === "listed") {
        const task = line.rows.find(([table, op]) => table === "task" && op === "add");
        if (task?.[2]?.id) ref = "task/" + task[2].id;
      }
      if (entry) {
        entry.answer = JSON.stringify(became === "sent" ? ref : { hub: from, review: "returned" });
        if (became === "sent") entry.state = "done";
      }
      const at = hub.now();
      store.run("INSERT INTO returned VALUES(?,?,?,?,?,?,?,?,?)", from, n, sum, ledger.name, call?.key ?? null, became, ref, null, at);
      if (became !== "listed") store.run("DELETE FROM stray WHERE name=? AND n=? AND sum=?", from, n, sum);
      return { ledger: from, n, sum, hub: ledger.name, became, ref, at };
    }, undefined, entry);
  }
}
