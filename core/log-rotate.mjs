import fs from "node:fs";
import path from "node:path";

export const LOG_MAX_BYTES = 10 * 1024 * 1024;
export const LOG_MAX_FILES = 5;

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

function shift(file, maxFiles) {
  if (maxFiles <= 1) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.rmSync(`${file}.${maxFiles - 1}`, { force: true });
  for (let i = maxFiles - 2; i >= 1; i--) {
    const src = `${file}.${i}`;
    if (fs.existsSync(src)) fs.renameSync(src, `${file}.${i + 1}`);
  }
  if (fs.existsSync(file)) fs.renameSync(file, `${file}.1`);
}

export function rotateLogFile(file, { maxBytes = LOG_MAX_BYTES, maxFiles = LOG_MAX_FILES } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw RangeError("maxBytes must be a positive integer");
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1) throw RangeError("maxFiles must be a positive integer");
  const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (size < maxBytes) return false;
  shift(file, maxFiles);
  return true;
}

export function openRotatingLog(file, { maxBytes = LOG_MAX_BYTES, maxFiles = LOG_MAX_FILES } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw RangeError("maxBytes must be a positive integer");
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1) throw RangeError("maxFiles must be a positive integer");
  ensureDir(path.dirname(file));
  rotateLogFile(file, { maxBytes, maxFiles });
  let fd = fs.openSync(file, "a", 0o600);
  try { fs.fchmodSync(fd, 0o600); } catch {}
  let bytes = fs.fstatSync(fd).size;
  let closed = false;

  function rotate() {
    fs.closeSync(fd);
    fd = null;
    shift(file, maxFiles);
    fd = fs.openSync(file, "a", 0o600);
    try { fs.fchmodSync(fd, 0o600); } catch {}
    bytes = 0;
  }

  function write(chunk) {
    if (closed || chunk == null) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    if (!buf.length) return;
    try {
      let offset = 0;
      while (offset < buf.length) {
        if (bytes >= maxBytes) rotate();
        const room = maxBytes - bytes;
        let end = Math.min(buf.length, offset + room);
        if (end < buf.length) {
          const nl = buf.lastIndexOf(10, end - 1);
          if (nl >= offset) end = nl + 1;
          else if (bytes > 0) { rotate(); continue; }
        }
        let pos = offset;
        while (pos < end) {
          const n = fs.writeSync(fd, buf, pos, end - pos);
          if (n <= 0) return;
          pos += n;
        }
        bytes += pos - offset;
        offset = pos;
      }
    } catch {}
  }

  function close() {
    if (closed) return;
    closed = true;
    if (fd != null) {
      try { fs.closeSync(fd); } catch {}
      fd = null;
    }
  }

  return { file, maxBytes, maxFiles, write, rotate, close, size: () => bytes };
}
