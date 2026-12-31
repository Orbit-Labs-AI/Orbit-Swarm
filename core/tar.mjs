import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";

const gzipAsync = promisify(zlib.gzip);

const BLOCK = 512;
const ZERO_BLOCK = Buffer.alloc(BLOCK);
const cmpBytes = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function octal(value, width) {
  const text = Math.max(0, Math.floor(value)).toString(8);
  if (text.length >= width) throw new Error(`tar octal overflow: ${value} for width ${width}`);
  return text.padStart(width - 1, "0") + "\0";
}

function makeHeader({ name, mode, size, typeflag }) {
  const header = Buffer.alloc(BLOCK);
  Buffer.from(name).copy(header, 0, 0, 100);
  header.write(octal(mode, 8), 100, 8, "ascii");
  header.write(octal(0, 8), 108, 8, "ascii");
  header.write(octal(0, 8), 116, 8, "ascii");
  header.write(octal(size, 12), 124, 12, "ascii");
  header.write(octal(0, 12), 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write(typeflag, 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += header[i];
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}

function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (Buffer.byteLength(String(len)) + Buffer.byteLength(body) !== len) {
    len = Buffer.byteLength(String(len)) + Buffer.byteLength(body);
  }
  return Buffer.from(`${len}${body}`, "utf8");
}

function padBlock(buf) {
  const rem = buf.length % BLOCK;
  return rem === 0 ? buf : Buffer.concat([buf, Buffer.alloc(BLOCK - rem)]);
}

function normalizeArchivePath(raw, directory = false) {
  if (typeof raw !== "string" || !raw || /[\0\r\n]/.test(raw)) throw new Error(`invalid archive path: ${JSON.stringify(raw)}`);
  if (/^(?:\/|[a-z]:)/i.test(raw) || raw.includes("\\")) throw new Error(`unsafe archive path: ${raw}`);
  let name = raw.replace(/^(\.\/)+/, "");
  if (directory) name = name.replace(/\/+$/, "");
  if (directory && (!name || name === ".")) return "";
  if (name.split("/").some(p => !p || p === "." || p === "..")) throw new Error(`unsafe archive path: ${raw}`);
  return name;
}

export function packTar(entries) {
  const files = entries.map(e => ({
    path: normalizeArchivePath(e.path, false),
    mode: (e.mode & 0o111) ? 0o755 : 0o644,
    data: Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data)
  })).sort((a, b) => cmpBytes(a.path, b.path));

  const seenFiles = new Set();
  const dirs = new Set();
  for (const f of files) {
    if (seenFiles.has(f.path)) throw new Error(`duplicate tar entry: ${f.path}`);
    seenFiles.add(f.path);
    const parts = f.path.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  const chunks = [];
  const pushEntry = (entryPath, mode, typeflag, data = Buffer.alloc(0)) => {
    const name = typeflag === "5" ? entryPath + "/" : entryPath;
    if (Buffer.byteLength(name, "utf8") > 100) {
      const pax = paxRecord("path", name);
      chunks.push(makeHeader({ name: "PaxHeaders/entry", mode: 0o644, size: pax.length, typeflag: "x" }));
      chunks.push(padBlock(pax));
    }
    chunks.push(makeHeader({ name, mode, size: data.length, typeflag }));
    if (data.length) chunks.push(padBlock(data));
  };
  for (const dir of [...dirs].sort(cmpBytes)) pushEntry(dir, 0o755, "5");
  for (const file of files) pushEntry(file.path, file.mode, "0", file.data);
  chunks.push(ZERO_BLOCK, ZERO_BLOCK);
  return Buffer.concat(chunks);
}

export function releaseFiles(root, skip, parents) {
  const files = [];
  function walk(dir, prefix) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + item.name;
      if (skip?.has(name)) continue;
      const file = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (parents && !parents.has(name)) throw new Error(`extra directory not in MANIFEST: ${name}`);
        walk(file, name + "/");
      } else if (item.isFile()) {
        const { mode, size } = fs.lstatSync(file);
        files.push({ file, name: normalizeArchivePath(name), mode, size });
      } else throw new Error(`refusing symlink or non-regular file in release tree: ${name}`);
    }
  }
  if (!fs.lstatSync(root).isDirectory()) throw new Error(`release root must be a directory: ${root}`);
  walk(root, "");
  return files.sort((a, b) => cmpBytes(a.name, b.name));
}

export function packDirToTar(dir) {
  return packTar(releaseFiles(dir).map(({ name, mode, file }) => ({ path: name, mode, data: fs.readFileSync(file) })));
}

function normalizeGzHeader(gz) {
  // RFC 1952 header: bytes 4..7 = MTIME (0), byte 9 = OS (3 = Unix)
  gz.writeUInt32LE(0, 4);
  gz[9] = 3;
  return gz;
}

export function compressTarGz(tarBuf) {
  return normalizeGzHeader(Buffer.from(zlib.gzipSync(tarBuf, { level: 6 })));
}

export async function compressTarGzAsync(tarBuf) {
  return normalizeGzHeader(Buffer.from(await gzipAsync(tarBuf, { level: 6 })));
}

export function compressTarXz(tarBuf) {
  return execFileSync("xz", ["-6", "--threads=1", "-c"], {
    input: tarBuf, timeout: 300_000,
    maxBuffer: Math.max(64 * 1024 * 1024, tarBuf.length + 1024 * 1024)
  });
}

export function compressTarXzAsync(tarBuf) {
  const maxBytes = Math.max(64 * 1024 * 1024, tarBuf.length + 1024 * 1024);
  return new Promise((resolve, reject) => {
    const child = spawn("xz", ["-6", "--threads=1", "-c"], { stdio: ["pipe", "pipe", "pipe"] });
    const chunks = [];
    let total = 0, errText = "", done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      finish(new Error("xz compression timed out after 300000 ms"));
    }, 300_000);
    child.stdout.on("data", chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        try { child.kill("SIGKILL"); } catch {}
        finish(new Error(`xz output exceeded maxBuffer (${maxBytes} bytes)`));
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.setEncoding("utf8").on("data", part => { errText = (errText + part).slice(-1000); });
    child.stdin.on("error", err => { if (err.code !== "EPIPE") finish(err); });
    child.on("error", err => finish(err));
    child.on("close", (code, signal) => {
      if (code === 0) finish(null, Buffer.concat(chunks, total));
      else finish(new Error(`xz failed (${signal ?? code})${errText ? ": " + errText.trim() : ""}`));
    });
    child.stdin.end(tarBuf);
  });
}

export function decompressArchive(bytes, format) {
  if (format === "gz") return zlib.gunzipSync(bytes, { maxOutputLength: 512 * 1024 * 1024 });
  if (format === "xz") {
    return execFileSync("xz", ["-dc"], {
      input: bytes,
      maxBuffer: 512 * 1024 * 1024
    });
  }
  throw new Error(`unsupported archive format: ${format}`);
}

function readStr(buf, start, end) {
  let stop = start;
  while (stop < end && buf[stop] !== 0) stop++;
  return buf.subarray(start, stop).toString("utf8");
}

function readOctal(buf, start, end) {
  if (buf[start] & 0x80) {
    let n = 0n;
    for (let i = start + 1; i < end; i++) n = (n << 8n) | BigInt(buf[i]);
    return Number(n);
  }
  const s = readStr(buf, start, end).trim();
  return s ? parseInt(s, 8) : 0;
}

function parsePax(buf) {
  const out = {};
  let pos = 0;
  while (pos < buf.length) {
    const space = buf.indexOf(0x20, pos);
    if (space < 0) break;
    const len = parseInt(buf.subarray(pos, space).toString("ascii"), 10);
    if (!Number.isFinite(len) || len <= 0 || pos + len > buf.length) break;
    const rec = buf.subarray(space + 1, pos + len - 1).toString("utf8");
    const eq = rec.indexOf("=");
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    pos += len;
  }
  return out;
}

function verifyLinkInside(entryPath, linkTarget) {
  if (!linkTarget || linkTarget.startsWith("/") || linkTarget.includes("\0")) {
    throw new Error(`archive link escapes root: ${entryPath} -> ${linkTarget}`);
  }
  const parent = path.posix.dirname(entryPath);
  const resolved = path.posix.normalize(path.posix.join(parent === "." ? "" : parent, linkTarget));
  if (resolved === ".." || resolved.startsWith("../") || path.posix.isAbsolute(resolved)) {
    throw new Error(`archive link escapes root: ${entryPath} -> ${linkTarget}`);
  }
}

export function inspectTar(tarBuf) {
  if (tarBuf.length < BLOCK || tarBuf.length % BLOCK !== 0) {
    throw new Error("corrupt tar archive: invalid block alignment");
  }
  const entries = [];
  const seen = new Set();
  let offset = 0;
  let pax = null;
  let gnuLongName = null;
  let gnuLongLink = null;

  while (offset + BLOCK <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + BLOCK);
    offset += BLOCK;
    if (header.every(b => b === 0)) break;

    const stored = readOctal(header, 148, 156);
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += (i >= 148 && i < 156) ? 0x20 : header[i];
    if (stored !== sum) throw new Error("corrupt tar archive: header checksum mismatch");

    const typeflag = String.fromCharCode(header[156] || 48);
    const mode = readOctal(header, 100, 108);
    const rawSize = readOctal(header, 124, 136);
    const size = pax?.size !== undefined ? Number(pax.size) : rawSize;
    if (!Number.isSafeInteger(size) || size < 0 || offset + size > tarBuf.length) {
      throw new Error("corrupt tar archive: entry exceeds buffer");
    }
    const data = tarBuf.subarray(offset, offset + size);
    const padded = Math.ceil(size / BLOCK) * BLOCK;
    offset += padded;

    if (typeflag === "x") { pax = parsePax(data); continue; }
    if (typeflag === "g") { continue; }
    if (typeflag === "L") { gnuLongName = readStr(data, 0, data.length); continue; }
    if (typeflag === "K") { gnuLongLink = readStr(data, 0, data.length); continue; }

    const prefix = readStr(header, 345, 500);
    const baseName = readStr(header, 0, 100);
    const rawName = pax?.path ?? gnuLongName ?? (prefix ? `${prefix}/${baseName}` : baseName);
    const rawLink = pax?.linkpath ?? gnuLongLink ?? readStr(header, 157, 257);
    pax = null; gnuLongName = null; gnuLongLink = null;

    if (["3", "4", "6"].includes(typeflag)) {
      throw new Error(`refusing special device/fifo in archive: ${rawName}`);
    }
    if (typeflag === "1") {
      throw new Error(`refusing hard link in archive: ${rawName}`);
    }
    if (typeflag === "2") {
      verifyLinkInside(normalizeArchivePath(rawName, false), rawLink);
      throw new Error(`refusing symlink in archive: ${rawName} -> ${rawLink}`);
    }
    if (!["0", "5"].includes(typeflag)) {
      throw new Error(`refusing unsupported tar entry type '${typeflag}': ${rawName}`);
    }

    const isDir = typeflag === "5";
    const norm = normalizeArchivePath(rawName, isDir);
    if (isDir && norm === "") continue;
    if (seen.has(norm)) throw new Error(`duplicate entry in archive: ${norm}`);
    seen.add(norm);
    entries.push({ path: norm, type: isDir ? "dir" : "file", mode, size, data, linkname: rawLink });
  }
  return entries;
}

export function extractArchiveSafe(bytes, format, dir) {
  const entries = inspectTar(decompressArchive(bytes, format));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory() || fs.readdirSync(dir).length) throw new Error(`staging directory must be empty: ${dir}`);
  for (const { path: name, type, data, mode } of entries) {
    const file = path.join(dir, name);
    fs.mkdirSync(type === "dir" ? file : path.dirname(file), { recursive: true, mode: 0o755 });
    if (type === "file") {
      fs.writeFileSync(file, data, { flag: "wx", mode: 0o600 });
      fs.chmodSync(file, mode & 0o111 ? 0o755 : 0o644);
    }
  }
  return entries;
}
