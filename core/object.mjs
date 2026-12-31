import { createHash, hash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { closeSync, constants, existsSync, fstatSync, openSync, readSync, statfsSync } from "node:fs";
import path from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { problemOf } from "./answer.mjs";
import { STATE } from "./paths.mjs";
import { sweep } from "./object-sweep.mjs";

export const inline = 65536, chunk = 8 * 1024 ** 2, day = 86400000;
const sql = `
  CREATE TABLE IF NOT EXISTS object (digest TEXT PRIMARY KEY, bytes INTEGER NOT NULL, form INTEGER NOT NULL, body BLOB,
    kept INTEGER NOT NULL, at INTEGER NOT NULL, used INTEGER NOT NULL, seen INTEGER);
  CREATE INDEX IF NOT EXISTS object_copy ON object(used) WHERE kept = 0;
  CREATE INDEX IF NOT EXISTS object_walk ON object(used,digest);
  CREATE INDEX IF NOT EXISTS object_check ON object(seen) WHERE form = 2;
  CREATE TABLE IF NOT EXISTS part (whole TEXT NOT NULL, n INTEGER NOT NULL, digest TEXT NOT NULL, bytes INTEGER NOT NULL,
    PRIMARY KEY (whole,n)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS part_digest ON part(digest);
  CREATE TABLE IF NOT EXISTS pin (digest TEXT NOT NULL, holder TEXT NOT NULL, until INTEGER, PRIMARY KEY (digest,holder)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS pin_holder ON pin(holder);`;

const sha = data => hash("sha256", data);
const mismatch = cause => Object.assign(new Error("content does not match its SHA-256", { cause }), { code: "content" });
const missing = digest => Object.assign(new Error("content is missing"), { code: "content.missing", ...(digest && { digest }) });
function check(digest) {
  if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) throw new Error("invalid content digest");
  return digest;
}
export function decode({ form, bytes, body }, digest) {
  if (!Number.isInteger(bytes) || bytes < 0 || bytes > inline || ![0, 1].includes(form) || !body || body.length > inline) throw mismatch();
  const data = form ? zstdDecompressSync(body, { maxOutputLength: Math.max(1, bytes) }) : Buffer.from(body);
  if (data.length !== bytes || sha(data) !== digest) throw mismatch();
  return data;
}

async function flush(dir) {
  const handle = await fs.open(dir, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

async function* chunks(source) {
  if (typeof source === "string" || ArrayBuffer.isView(source)) source = [source];
  let parts = [], size = 0;
  for await (const item of source) {
    const data = Buffer.from(item);
    for (let start = 0; start < data.length;) {
      const slice = data.subarray(start, start + chunk - size);
      parts.push(slice);
      start += slice.length;
      size += slice.length;
      if (size === chunk) {
        yield Buffer.concat(parts, size);
        parts = [];
        size = 0;
      }
    }
  }
  if (size) yield Buffer.concat(parts, size);
}

export class Objects {
  #copies = new Set();
  activeCopies = new Set();
  get held() { return this.#copies.size > 0; }
  hold() {
    const id = Symbol();
    this.#copies.add(id);
    return () => this.#copies.delete(id);
  }
  reclaimCopyPins() {
    if (this.store.readOnly) return 0;
    const rows = this.store.all("SELECT DISTINCT holder FROM pin WHERE holder LIKE 'backup/%' OR holder LIKE 'copy/%'");
    let removed = 0;
    for (const { holder } of rows) {
      if (this.activeCopies.has(holder)) continue;
      removed += this.store.run("DELETE FROM pin WHERE holder=?", holder).changes;
    }
    return removed;
  }
  writing = new Map();
  used = new Map();
  constructor(hub) {
    this.hub = hub;
    this.store = hub.store;
    const memory = this.store.file === ":memory:";
    this.root = path.join(memory ? STATE : path.dirname(this.store.file), memory ? "objects-" + randomUUID() : "objects");
    if (!this.store.readOnly) this.store.declare(sql);
  }
  path(digest) { return path.join(this.root, check(digest).slice(0, 2), digest); }
  info(digest) { return this.store.get("SELECT form,bytes,kept FROM object WHERE digest=?", check(digest)); }
  parts(digest) { return this.store.all("SELECT n,digest,bytes FROM part WHERE whole=? ORDER BY n", check(digest)); }
  missing(digests) {
    return [...new Set(digests)].filter(d => {
      const row = this.info(d);
      return !row || row.form === 2 && !existsSync(this.path(d)) ||
        row.form === 3 && this.parts(d).some(p => !this.info(p.digest) || p.bytes > inline && !existsSync(this.path(p.digest)));
    });
  }
  pin(digest, holder, ms = holder.startsWith("upload/") ? 7 * day : holder.startsWith("call/") ? 3600000 : null) {
    this.store.run("INSERT OR REPLACE INTO pin VALUES (?,?,?)", check(digest), holder, ms == null ? null : this.hub.now() + ms);
  }
  free(holder) {
    this.activeCopies.delete(holder);
    this.store.run("DELETE FROM pin WHERE holder=?", holder);
  }

  #save(digest, bytes, form, body, { holder, ms, kept = true }) {
    const at = this.hub.now();
    this.store.run(`INSERT INTO object VALUES (?,?,?,?,?,?,?,NULL)
      ON CONFLICT(digest) DO UPDATE SET kept=1 WHERE excluded.kept AND NOT object.kept`,
      digest, bytes, form, body, Number(kept || form < 2), at, Math.floor(at / day));
    if (holder) this.pin(digest, holder, ms);
    return digest;
  }
  now(text, options = {}) {
    const data = Buffer.from(text);
    if (data.length > inline) throw new Error("above 64 KiB, prepare the content before the commit");
    const packed = zstdCompressSync(data), compress = packed.length < data.length;
    return this.#save(sha(data), data.length, +compress, compress ? packed : data, options);
  }
  #verified(digest) {
    const row = this.store.get("SELECT form,bytes,body FROM object WHERE digest=?", check(digest));
    if (!row || row.form > 1) throw missing(digest);
    try {
      return { data: decode(row, digest), row };
    } catch (cause) {
      this.store.exec("PRAGMA query_only=ON");
      throw Object.assign(problemOf("broken", "the board is damaged and takes nothing until it is restored"), { cause });
    }
  }
  #reportMissing(digest, reason) {
    if (!this.hub || this.hub.closing || this.hub.store?.readOnly || this.hub.rest) return;
    const seen = this.hub.live.missingObjects ??= new Set();
    if (seen.has(digest)) return;
    seen.add(digest);
    const machine = this.hub.ledger?.id ?? "here";
    try {
      this.hub.emit("data.missing", {
        ref: "machine/" + machine, by: "hub", level: 3, class: "data", code: "object.missing",
        thing: "store/" + machine,
        text: `Stored object ${digest.slice(0, 12)} is missing or failed SHA-256 verification (${reason}).`,
        data: { digest, reason, code: "object.missing" }
      });
    } catch {}
  }
  inline(digest) { return this.#verified(digest).data; }
  review(digest) {
    const row = this.info(digest);
    if (!row || row.bytes > 1024 ** 2) return null;
    if (row.form < 2) return this.inline(digest);
    if (row.form !== 2) throw mismatch();
    let file;
    try {
      file = openSync(this.path(digest), constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = fstatSync(file);
      if (!stat.isFile() || stat.size !== row.bytes) return null;
      const data = Buffer.alloc(row.bytes);
      for (let at = 0; at < data.length;) {
        const n = readSync(file, data, at, data.length - at, at);
        if (!n) return null;
        at += n;
      }
      if (sha(data) === digest) return data;
      this.#reportMissing(digest, "hash mismatch");
      return null;
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ELOOP") {
        this.#reportMissing(digest, error.code);
        return null;
      }
      throw error;
    } finally { if (file !== undefined) closeSync(file); }
  }
  frame(digest) {
    const { row: { form, bytes, body } } = this.#verified(digest);
    return { object: digest, form, bytes, body: Buffer.from(body).toString("base64") };
  }
  accept({ object, form, bytes, body }, options = {}) {
    if (typeof body !== "string" || body.length > Math.ceil(inline / 3) * 4) throw mismatch();
    const data = Buffer.from(body, "base64");
    if (data.toString("base64") !== body) throw mismatch();
    try { decode({ form, bytes, body: data }, object); } catch (cause) { throw mismatch(cause); }
    if (this.info(object)) this.inline(object);
    return this.#save(object, bytes, form, data, options);
  }

  async #file(data, digest, options) {
    const dir = path.join(this.root, "new"), tmp = path.join(dir, randomUUID());
    const target = this.path(digest), prefix = path.dirname(target);
    const pending = "put/" + randomUUID();
    this.writing.set(digest, (this.writing.get(digest) ?? 0) + 1);
    try {
      this.pin(digest, pending, 3600000);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await fs.writeFile(tmp, data, { mode: 0o600, flag: "wx", flush: true });
      if (await fs.mkdir(prefix, { recursive: true, mode: 0o700 })) await flush(this.root);
      let exists = false;
      try {
        const file = await fs.lstat(target);
        exists = file.isFile() && file.size === data.length && sha(await fs.readFile(target)) === digest;
      }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      if (!exists) await fs.rename(tmp, target);
      await flush(prefix);
      return this.store.tx(() => this.#save(digest, data.length, 2, null, options));
    } finally {
      const left = this.writing.get(digest) - 1;
      if (left) this.writing.set(digest, left);
      else this.writing.delete(digest);
      this.free(pending);
      await fs.rm(tmp, { force: true });
    }
  }
  async put(source, options = {}) {
    const sum = createHash("sha256"), parts = [], holder = "upload/" + randomUUID();
    let bytes = 0, last;
    const stage = async data => {
      const part = { holder, kept: options.kept };
      const digest = data.length <= inline ? this.now(data, part) : await this.#file(data, sha(data), part);
      parts.push({ digest, bytes: data.length });
    };
    try {
      for await (const data of chunks(source)) {
        if (last) await stage(last);
        sum.update(data);
        bytes += data.length;
        last = data;
      }
      const digest = sum.digest("hex");
      if (options.digest !== undefined && digest !== options.digest) throw mismatch();
      if (bytes <= inline) return this.now(last ?? Buffer.alloc(0), options);
      if (bytes <= chunk) return await this.#file(last, digest, options);
      await stage(last);
      return this.store.tx(() => {
        parts.forEach((p, n) => this.store.run("INSERT OR IGNORE INTO part VALUES (?,?,?,?)", digest, n, p.digest, p.bytes));
        return this.#save(digest, bytes, 3, null, options);
      });
    } finally { if (parts.length) this.free(holder); }
  }

  async #read(digest, bytes) {
    const file = this.path(digest);
    try {
      const info = await fs.lstat(file);
      if (info.isFile() && info.size === bytes) {
        const data = await fs.readFile(file);
        if (data.length === bytes && sha(data) === digest) return data;
      }
      if (this.store.readOnly) throw missing(digest);
      const bad = path.join(this.root, "bad");
      await fs.mkdir(bad, { recursive: true, mode: 0o700 });
      await fs.rename(file, path.join(bad, digest + "-" + randomUUID()));
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    throw missing(digest);
  }
  async *stream(digest, { from = 0, to } = {}) {
    const row = this.info(digest);
    if (!row) throw missing(digest);
    to ??= row.bytes;
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from || to > row.bytes) throw new RangeError("invalid content range");
    this.used.set(digest, Math.floor(this.hub.now() / day));
    if (row.form !== 3) {
      const data = row.form === 2 ? await this.#read(digest, row.bytes) : this.inline(digest);
      yield data.subarray(from, to);
      return;
    }
    const sum = from === 0 && to === row.bytes ? createHash("sha256") : null;
    let start = 0;
    for (const part of this.parts(digest)) {
      if (part.bytes < 1 || part.bytes > chunk || part.digest === digest || this.info(part.digest)?.form === 3) throw mismatch();
      const end = start + part.bytes;
      if (end > from && start < to) {
        const data = await this.get(part.digest);
        if (data.length !== part.bytes) throw mismatch();
        sum?.update(data);
        yield data.subarray(Math.max(0, from - start), to - start);
      }
      start = end;
    }
    if (start !== row.bytes || (sum && sum.digest("hex") !== digest)) throw mismatch();
  }
  async get(digest) { return Buffer.concat(await Array.fromAsync(this.stream(digest))); }
  flushUsed() {
    if (!this.used.size) return;
    this.store.tx(() => {
      for (const [digest, used] of this.used) this.store.run("UPDATE object SET used=? WHERE digest=? AND used<?", used, digest, used);
    });
    this.used.clear();
  }
  available() {
    const { bavail, bsize } = statfsSync(this.store.file === ":memory:" ? process.cwd() : path.dirname(this.store.file));
    return bavail * bsize;
  }
  room() {
    const size = where => this.store.value("SELECT coalesce(sum(bytes),0) FROM object WHERE " + where);
    return { rows: size("form<2"), files: size("form=2"), kept: size("kept AND form<3"), copies: size("NOT kept AND form<3"), free: this.available() };
  }
  sweep(options) { return sweep(this, options); }
}
