import { createCipheriv, createDecipheriv, hash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readJsonSafe, writeJsonAtomic } from "./release.mjs";
import { broken, writeAtomic } from "./snapshot.mjs";

export const MAGIC = Buffer.from("SWB1");
const KEY_BYTES = 32;
export const HEADER_BYTES = 24, TAG_BYTES = 16;
export const generateBackupKey = () => randomBytes(KEY_BYTES);

function keyIdBytes(key) {
  if (key?.length !== KEY_BYTES) throw broken("a backup key must contain 32 bytes");
  return hash("sha256", key, "buffer").subarray(0, 8);
}

export const keyIdHex = key => keyIdBytes(key).toString("hex");
const keyIdString = key => keyIdBytes(key).toString("base64url");

export function peekKeyIdHex(bytes) {
  if (bytes.length < HEADER_BYTES + TAG_BYTES || !bytes.subarray(0, 4).equals(MAGIC)) {
    throw broken("not a valid SWB1 encrypted file");
  }
  return bytes.subarray(4, 12).toString("hex");
}

// SWB1 | key id | fresh 96-bit nonce | ciphertext | GCM tag. The relative name is authenticated too.
function envelope(key, name, prefix, tag) {
  if (!name || name.includes("\\") || name.startsWith("/")) throw broken("expected a relative POSIX backup path");
  const id = keyIdBytes(key);
  const header = prefix ?? Buffer.concat([MAGIC, id, randomBytes(12)]);
  if (prefix && peekKeyIdHex(prefix) !== id.toString("hex")) throw broken("backup key mismatch");
  const create = prefix ? createDecipheriv : createCipheriv;
  const cipher = create("aes-256-gcm", key, header.subarray(12, HEADER_BYTES));
  cipher.setAAD(Buffer.concat([id, Buffer.from(name)]));
  if (tag) cipher.setAuthTag(tag);
  return { header, cipher };
}

function finish(cipher, name) {
  try { return cipher.final(); }
  catch (cause) { throw broken("encrypted backup authentication failed for " + name, cause); }
}

export function encryptBuffer(plain, key, name) {
  const { header, cipher } = envelope(key, name);
  return Buffer.concat([header, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

export function decryptBuffer(bytes, key, name) {
  const { cipher } = envelope(key, name, bytes, bytes.subarray(-TAG_BYTES));
  return Buffer.concat([cipher.update(bytes.subarray(HEADER_BYTES, -TAG_BYTES)), finish(cipher, name)]);
}

// Never hold a year's database in a buffer or publish any plaintext before authentication succeeds.
export function transformBackupFile(src, dest, name, { key, resolveKey }) {
  let source;
  try {
    source = fs.openSync(src, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const { size } = fs.fstatSync(source);
    const buffer = Buffer.allocUnsafe(256 * 1024);
    function read(at, n) {
      if (at < 0 || fs.readSync(source, buffer, 0, n, at) !== n) throw broken("truncated backup file " + name);
      return buffer.subarray(0, n);
    }
    const prefix = resolveKey && Buffer.from(read(0, HEADER_BYTES + TAG_BYTES));
    const tag = resolveKey && read(size - TAG_BYTES, TAG_BYTES);
    const { header, cipher } = envelope(resolveKey ? resolveKey(prefix) : key, name, prefix, tag);
    const end = size - (resolveKey ? TAG_BYTES : 0);
    writeAtomic(dest, fd => {
      if (!resolveKey) fs.writeFileSync(fd, header);
      for (let at = resolveKey ? HEADER_BYTES : 0; at < end; at += buffer.length) {
        fs.writeFileSync(fd, cipher.update(read(at, Math.min(buffer.length, end - at))));
      }
      fs.writeFileSync(fd, finish(cipher, name));
      if (!resolveKey) fs.writeFileSync(fd, cipher.getAuthTag());
    });
  } catch (cause) {
    if (cause.code === "ENOENT") throw broken("missing backup file " + name, cause);
    throw cause;
  } finally { if (source != null) fs.closeSync(source); }
}

export function formatRecoveryKey(key) {
  const raw = Buffer.concat([key, keyIdBytes(key).subarray(0, 2)]);
  return "SWB1-" + raw.toString("hex").toUpperCase().match(/.{4}/g).join("-");
}

export function parseRecoveryKey(text) {
  const digits = String(text).trim().toUpperCase().replace(/^SWB1-?/, "").replace(/[-\s]+/g, "");
  if (!/^[0-9A-F]{68}$/.test(digits)) throw broken("invalid recovery key format");
  const data = Buffer.from(digits, "hex"), key = data.subarray(0, KEY_BYTES);
  if (!data.subarray(KEY_BYTES).equals(keyIdBytes(key).subarray(0, 2))) throw broken("recovery key checksum mismatch");
  return key;
}

export function createBackupKeyStore({ stateDir, store }) {
  const file = store ? null : path.join(stateDir, "backup-keys.json");
  const load = () => ({ keys: {}, shown: {}, ...(store ? store.read() : readJsonSafe(file)) });
  function keep(key, shown) {
    const data = load(), keyId = keyIdHex(key);
    data.active = keyId;
    data.keys[keyId] = key.toString("hex");
    if (shown) data.shown[keyId] = Date.now();
    if (store) store.write(data);
    else writeJsonAtomic(file, data);
    return { keyId, key };
  }
  function getKey(wanted) {
    const data = load(), keyId = wanted ?? data.active;
    if (!keyId || !Object.hasOwn(data.keys, keyId)) return null;
    const key = Buffer.from(data.keys[keyId], "hex");
    if (keyIdHex(key) !== keyId) throw broken("stored backup key id mismatch");
    return { keyId, key };
  }
  return {
    getKey,
    hasKey: () => !!getKey(),
    ensureKey: () => getKey() ?? keep(generateBackupKey(), false),
    showOnce() {
      const key = getKey()?.key ?? generateBackupKey();
      if (load().shown[keyIdHex(key)]) {
        throw Object.assign(Error("recovery key was already displayed once; rotate to generate a new key"), { code: "state" });
      }
      const { keyId } = keep(key, true);
      return { keyId, recoveryKey: formatRecoveryKey(key) };
    },
    rotate() {
      const saved = keep(generateBackupKey(), true);
      return { ...saved, recoveryKey: formatRecoveryKey(saved.key) };
    },
    importKey(text) { return { keyId: keep(parseRecoveryKey(text), true).keyId }; }
  };
}

export function witnessKey({ stateDir, store, install, rotate = false, kid, optional = false } = {}) {
  const file = stateDir ? path.join(stateDir, "witness-key.json") : null;
  const current = store ? store.read?.() : file && readJsonSafe(file);
  const history = new Map(Object.entries(current?.prior ?? {}));
  if (current?.key) history.set(current.kid ?? keyIdString(Buffer.from(current.key, "hex")), current.key);
  if (kid && !history.has(kid)) {
    if (optional) return;
    throw Error("No matching key for this group line");
  }
  const active = kid ?? current?.kid;
  const existing = active ? history.get(active) : current?.key;
  const key = install ? Buffer.from(install.key) : rotate || !existing ? generateBackupKey() : Buffer.from(existing, "hex");
  if (key.length !== KEY_BYTES) throw Error("Invalid witness key length");
  const id = keyIdString(key);
  if (install && install.kid !== id || !install && !rotate && active && active !== id) throw Error("Invalid witness key identifier");
  if (install || rotate || !existing) {
    history.delete(id);
    const saved = { kid: id, key: key.toString("hex"), at: Date.now(), prior: Object.fromEntries(history) };
    if (store) store.write(saved);
    else if (file) writeJsonAtomic(file, saved);
  }
  return { kid: id, key };
}
