import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function associated({ life, incarnation, config, voters, witnesses }, { n, prev, sum, ballot, next }, kid) {
  return Buffer.from(JSON.stringify([kid, life, incarnation, config, voters.toSorted(), witnesses?.toSorted(), n, prev, sum, ballot, next]));
}

export function seal(group, slot, { key, kid }) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(associated(group, slot, kid));
  const body = cipher.update(slot.line, "utf8");
  const bytes = Buffer.concat([iv, body, cipher.final(), cipher.getAuthTag()]);
  return { ...slot, kid, line: bytes.toString("base64") };
}

export function open(group, { kid, ...slot }, keys) {
  const ring = keys instanceof Map ? keys.get(kid) : keys.kid === kid ? keys.key : undefined;
  const key = ring?.key ?? ring;
  if (!kid || !key) throw Error("No matching key for this group line");
  const bytes = Buffer.from(slot.line, "base64");
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12), { authTagLength: 16 });
  cipher.setAAD(associated(group, slot, kid));
  cipher.setAuthTag(bytes.subarray(-16));
  const body = cipher.update(bytes.subarray(12, -16));
  return { ...slot, line: Buffer.concat([body, cipher.final()]).toString("utf8") };
}

export class SealedTail {
  constructor(store) {
    this.store = store;
    store.declare("CREATE TABLE IF NOT EXISTS sealed(n INTEGER PRIMARY KEY, bytes BLOB NOT NULL)");
  }

  learn(slot, state) {
    const { life, incarnation, config, voters, witnesses } = state;
    const scope = { life, incarnation, config, voters, witnesses };
    if (!slot.kid) throw Error("A witness never stores a clear proposal");
    this.store.run("INSERT INTO sealed VALUES(?,?)", slot.n, Buffer.from(JSON.stringify({ slot, scope })));
  }

  read(n) {
    const bytes = this.store.value("SELECT bytes FROM sealed WHERE n=?", n);
    return bytes && JSON.parse(Buffer.from(bytes).toString());
  }

  trim(heads) {
    if (!heads) return;
    const copies = Object.keys(heads);
    const n = Math.min(...copies.map(id => heads[id][0]));
    if (!n || !Number.isSafeInteger(n)) return;
    const record = this.read(n);
    if (record && !archive([record.slot], copies, heads).length)
      this.store.run("DELETE FROM sealed WHERE n<=?", n);
  }
}

export function archive(tail, copies, heads) {
  const sums = new Map(tail.map(v => [v.n, v.sum]));
  // Only chain-verified heads enter here; a later ACK covers a shorter retained tail.
  const last = tail.at(-1)?.n ?? 0;
  const safe = copies.map(id => heads[id]).map(p =>
    p && p[1] && Number.isSafeInteger(p[0]) && (p[0] > last || sums.get(p[0]) === p[1]) ? p[0] : 0);
  const through = safe.length ? Math.min(...safe) : 0;
  return tail.filter(slot => slot.n > through);
}
