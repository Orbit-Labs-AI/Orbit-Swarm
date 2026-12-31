/** Fixed 40 KiB (256 x 160 B) binary ring buffer recording the last complete steps before abrupt exit. */
import fs from "node:fs";

export const SLOT_SIZE = 160;
export const SLOT_COUNT = 256;
export const RING_SIZE = SLOT_SIZE * SLOT_COUNT;
export const HEADER_SIZE = 18;
export const MAX_PAYLOAD = SLOT_SIZE - HEADER_SIZE;

/** Encodes [step, trace, sum] into <= 142 UTF-8 bytes, dropping optional fields first; marks truncated labels. */
export function encodeSlot(step, trace = null, sum = null) {
  const label = String(step ?? "");
  const cleanTrace = trace == null ? null : String(trace);
  const cleanSum = sum == null ? null : String(sum);

  const candidates = [];
  if (cleanTrace !== null && cleanSum !== null) candidates.push([label, cleanTrace, cleanSum]);
  if (cleanTrace !== null) candidates.push([label, cleanTrace, null]);
  candidates.push([label, null, null]);

  for (const tuple of candidates) {
    const buf = Buffer.from(JSON.stringify(tuple), "utf8");
    if (buf.length <= MAX_PAYLOAD) return { buf, truncated: false };
  }

  // Step label alone exceeds 142 bytes: keep a UTF-8 prefix and mark truncated so skip matching ignores it.
  let end = label.length;
  while (end > 0) {
    const buf = Buffer.from(JSON.stringify([label.slice(0, end), null, null, 1]), "utf8");
    if (buf.length <= MAX_PAYLOAD) return { buf, truncated: true };
    end = Math.floor(end * 0.75);
  }
  return { buf: Buffer.from('["",null,null,1]', "utf8"), truncated: true };
}

export function decodeSlot(bytes, offset = 0) {
  if (offset < 0 || offset + SLOT_SIZE > bytes.length) return null;
  const order = bytes.readDoubleLE(offset);
  const at = bytes.readDoubleLE(offset + 8);
  const length = bytes.readUInt16LE(offset + 16);
  if (length === 0 || length > MAX_PAYLOAD || !Number.isFinite(order) || !Number.isFinite(at)) return null;
  try {
    const raw = bytes.toString("utf8", offset + HEADER_SIZE, offset + HEADER_SIZE + length);
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || typeof parsed[0] !== "string") return null;
    const [step, trace = null, sum = null, truncFlag = 0] = parsed;
    return { order, at, step, trace, sum, truncated: Boolean(truncFlag) };
  } catch {
    return null;
  }
}

export function steps(file) {
  const fd = fs.openSync(file, "w+", 0o600);
  fs.ftruncateSync(fd, RING_SIZE);
  const slot = Buffer.alloc(SLOT_SIZE);
  let order = 0;
  let closed = false;
  return {
    write(step, traceOrAt = null, sum = null, at) {
      if (closed) return;
      let trace = traceOrAt;
      let when = at;
      if (typeof traceOrAt === "number" && sum === null && at === undefined) {
        trace = null;
        when = traceOrAt;
      }
      when ??= Date.now();
      const { buf } = encodeSlot(step, trace, sum);
      slot.fill(0);
      slot.writeDoubleLE(order, 0);
      slot.writeDoubleLE(when, 8);
      slot.writeUInt16LE(buf.length, 16);
      buf.copy(slot, HEADER_SIZE);
      fs.writeSync(fd, slot, 0, SLOT_SIZE, (order % SLOT_COUNT) * SLOT_SIZE);
      order += 1;
    },
    close() {
      if (closed) return;
      closed = true;
      fs.closeSync(fd);
    }
  };
}

export function recent(file) {
  if (!fs.existsSync(file)) return [];
  const bytes = fs.readFileSync(file);
  const rows = [];
  for (let i = 0; i + SLOT_SIZE <= bytes.length; i += SLOT_SIZE) {
    const parsed = decodeSlot(bytes, i);
    if (parsed) rows.push(parsed);
  }
  return rows.sort((a, b) => a.order - b.order);
}

export function lastCompleteStep(file) {
  const rows = recent(file);
  return rows.length ? rows.at(-1) : null;
}
