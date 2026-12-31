/** Web Push RFC 8291 (aes128gcm) encryption, RFC 8292 VAPID ES256 signing, HTTP delivery and local OS fallback. */
import {
  createCipheriv, createECDH, createHmac,
  createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as cryptoSign
} from "node:crypto";
import { execFile } from "node:child_process";

const KEY_INFO_PREFIX = Buffer.from("WebPush: info\x00", "utf8");
const CEK_INFO = Buffer.from("Content-Encoding: aes128gcm\x00", "utf8");
const NONCE_INFO = Buffer.from("Content-Encoding: nonce\x00", "utf8");
const ONE = Buffer.from([0x01]);
const DELIMITER_FINAL = Buffer.from([0x02]);

export function b64urlEncode(buf) {
  return Buffer.from(buf).toString("base64url");
}

export function b64urlDecode(str) {
  return Buffer.from(String(str), "base64url");
}

function hmacSha256(key, data) {
  return createHmac("sha256", key).update(data).digest();
}

function hkdfExtract(salt, ikm) {
  return hmacSha256(salt, ikm);
}

function hkdfExpand(prk, info, length) {
  // For RFC 8291 lengths (12, 16, 32), a single HMAC block suffices.
  const t1 = hmacSha256(prk, Buffer.concat([info, ONE]));
  return t1.subarray(0, length);
}

function toBuffer(v) {
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (typeof v === "string") return b64urlDecode(v);
  throw new TypeError("expected Buffer, Uint8Array, or base64url string");
}

/** Generate a fresh P-256 keypair in base64url raw format for VAPID or subscriptions. */
export function generateVapidKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    publicKey: b64urlEncode(ecdh.getPublicKey()),
    privateKey: b64urlEncode(ecdh.getPrivateKey())
  };
}

/** Derive CEK and NONCE per RFC 8291 §3.3-3.4. */
function deriveWebPushKeys({ ecdhSecret, authSecret, uaPublic, asPublic, salt }) {
  const keyInfo = Buffer.concat([KEY_INFO_PREFIX, uaPublic, asPublic]);
  const prkKey = hkdfExtract(authSecret, ecdhSecret);
  const ikm = hkdfExpand(prkKey, keyInfo, 32);
  const prk = hkdfExtract(salt, ikm);
  const cek = hkdfExpand(prk, CEK_INFO, 16);
  const nonce = hkdfExpand(prk, NONCE_INFO, 12);
  return { prkKey, ikm, prk, cek, nonce };
}

/**
 * Encrypt a Web Push payload using RFC 8291 / RFC 8188 aes128gcm content coding.
 * Optional asPrivateKey and salt allow deterministic verification against RFC 8291 §5.
 */
export function encryptPush(payload, {
  p256dh,
  auth,
  asPrivateKey = null,
  salt = null,
  recordSize = 4096,
  padLength = 0
} = {}) {
  const plaintext = Buffer.isBuffer(payload)
    ? payload
    : Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload), "utf8");
  const uaPublic = toBuffer(p256dh);
  const authSecret = toBuffer(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error("p256dh must be a 65-byte uncompressed P-256 public key");
  }
  if (authSecret.length !== 16) {
    throw new Error("auth secret must be 16 bytes");
  }

  const ecdh = createECDH("prime256v1");
  if (asPrivateKey) {
    ecdh.setPrivateKey(toBuffer(asPrivateKey));
  } else {
    ecdh.generateKeys();
  }
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const usedSalt = salt ? toBuffer(salt) : randomBytes(16);
  if (usedSalt.length !== 16) throw new Error("salt must be 16 bytes");

  const { cek, nonce, ikm, prk } = deriveWebPushKeys({
    ecdhSecret, authSecret, uaPublic, asPublic, salt: usedSalt
  });

  const pad = padLength > 0 ? Buffer.alloc(padLength, 0) : Buffer.alloc(0);
  const padded = Buffer.concat([plaintext, DELIMITER_FINAL, pad]);
  if (padded.length + 16 > recordSize) {
    throw new Error(`payload exceeds single-record aes128gcm limit (${recordSize} bytes)`);
  }

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1 + 65);
  usedSalt.copy(header, 0);
  header.writeUInt32BE(recordSize, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  return {
    body: Buffer.concat([header, encrypted]),
    header,
    ciphertext: encrypted,
    salt: usedSalt,
    asPublic,
    cek,
    nonce,
    ikm,
    prk
  };
}

function p256PrivateKeyObject(rawPriv, rawPub) {
  const d = toBuffer(rawPriv);
  let pub = rawPub ? toBuffer(rawPub) : null;
  if (!pub) {
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(d);
    pub = ecdh.getPublicKey();
  }
  const x = pub.subarray(1, 33);
  const y = pub.subarray(33, 65);
  return createPrivateKey({
    key: { kty: "EC", crv: "P-256", x: b64urlEncode(x), y: b64urlEncode(y), d: b64urlEncode(d) },
    format: "jwk"
  });
}

/** Sign an RFC 8292 VAPID ES256 JWT Authorization header. */
export function signVapid({
  endpoint,
  subject = "mailto:swarm@localhost",
  publicKey,
  privateKey,
  nowSec = Math.floor(Date.now() / 1000),
  ttlSec = 12 * 3600
}) {
  const url = new URL(endpoint);
  const audience = `${url.protocol}//${url.host}`;
  const header = b64urlEncode(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const payload = b64urlEncode(JSON.stringify({
    aud: audience,
    exp: nowSec + Math.min(ttlSec, 24 * 3600),
    sub: subject
  }));
  const signingInput = `${header}.${payload}`;
  const keyObj = p256PrivateKeyObject(privateKey, publicKey);
  const sig = cryptoSign("sha256", Buffer.from(signingInput, "utf8"), {
    key: keyObj,
    dsaEncoding: "ieee-p1363"
  });
  const jwt = `${signingInput}.${b64urlEncode(sig)}`;
  const pubStr = typeof publicKey === "string" ? publicKey : b64urlEncode(publicKey);
  return { jwt, authorization: `vapid t=${jwt}, k=${pubStr}`, audience };
}

/**
 * Send one encrypted Web Push message (RFC 8291 + RFC 8292 + RFC 8030 Topic: swarm).
 * Returns { ok, status, dead } where dead=true on HTTP 404/410 so caller clears the subscription.
 */
export async function sendWebPush(subscription, payload, {
  vapid,
  topic = "swarm",
  ttl = 3600,
  urgent = false,
  fetchFn = globalThis.fetch,
  allowLocalHttp = false
} = {}) {
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    throw new Error("incomplete push subscription");
  }
  const url = new URL(subscription.endpoint);
  if (url.protocol !== "https:" && !(allowLocalHttp && (url.hostname === "127.0.0.1" || url.hostname === "localhost"))) {
    throw new Error("push endpoint must use https");
  }

  const sealed = encryptPush(payload, {
    p256dh: subscription.keys.p256dh,
    auth: subscription.keys.auth
  });
  const headers = {
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    "TTL": String(ttl),
    "Topic": String(topic),
    "Urgency": urgent ? "high" : "normal"
  };
  if (vapid?.publicKey && vapid?.privateKey) {
    const signed = signVapid({
      endpoint: subscription.endpoint,
      subject: vapid.subject ?? "mailto:swarm@localhost",
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey
    });
    headers["Authorization"] = signed.authorization;
  }

  try {
    const res = await fetchFn(subscription.endpoint, {
      method: "POST",
      headers,
      body: sealed.body
    });
    if (res.status === 404 || res.status === 410) {
      return { ok: false, dead: true, status: res.status };
    }
    if (res.status >= 200 && res.status < 300) {
      return { ok: true, dead: false, status: res.status };
    }
    return { ok: false, dead: false, retryable: res.status >= 500 || res.status === 429, status: res.status };
  } catch (err) {
    return { ok: false, dead: false, retryable: true, status: 0, error: err.message };
  }
}

/**
 * Local OS notification fallback (macOS osascript / Linux notify-send).
 * Never interpolates text into a shell string (argv-only to prevent injection).
 */
export function sendLocalNotice({ title, body = "", platform = process.platform, execFn = execFile } = {}) {
  const safeTitle = String(title ?? "Swarm").slice(0, 120);
  const safeBody = String(body ?? "").slice(0, 240);
  return new Promise(resolve => {
    if (platform === "darwin") {
      const script = "on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run";
      execFn("/usr/bin/osascript", ["-e", script, "--", safeTitle, safeBody], { timeout: 3000 }, err => {
        resolve({ ok: !err, channel: "osascript", ...(err ? { error: err.message } : {}) });
      });
    } else if (platform === "linux") {
      execFn("notify-send", ["--", safeTitle, safeBody], { timeout: 3000 }, err => {
        resolve({ ok: !err, channel: "notify-send", ...(err ? { error: err.message } : {}) });
      });
    } else {
      resolve({ ok: false, channel: "none", error: "unsupported platform" });
    }
  });
}
