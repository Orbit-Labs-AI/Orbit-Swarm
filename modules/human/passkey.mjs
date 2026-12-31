import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { pageProof } from "../../core/browser.mjs";
import { digest } from "../../core/call.mjs";
import { fail } from "../../core/answer.mjs";

export const PASSKEY_SQL = `CREATE TABLE IF NOT EXISTS human_passkey(
  id TEXT PRIMARY KEY, credential TEXT NOT NULL UNIQUE, publicKey TEXT NOT NULL, counter INTEGER NOT NULL
) WITHOUT ROWID;`;

const hash = value => createHash("sha256").update(value).digest();
const nonce = () => randomBytes(32).toString("base64url");
const refuse = () => fail("person", "Confirm this answer with your passkey on the page where you are signed in.");
const lifetime = 120000;

function page(hub, caller) {
  const proof = caller[pageProof];
  if (!proof || caller.proof !== "device" || caller.name !== caller.person || !(caller.page || caller.end) ||
      caller.agent || caller.session || caller.remote || caller.dry) refuse();
  const { origin, hostname, protocol } = new URL(proof.origin);
  if (origin !== proof.origin || (protocol !== "https:" && !(hostname === "localhost" && protocol === "http:")))
    fail("person", "Open this notice on localhost or the public HTTPS page to use your passkey.");
  const salt = hub.tables.person.get(caller.person)?.salt;
  const legacyId = digest([origin, caller.person, salt]);
  const canonicalId = hostname === "localhost" && protocol === "http:"
    ? digest(["http://localhost", caller.person, salt])
    : legacyId;
  const credential = hub.tables.human_passkey.get(canonicalId)
    ?? (canonicalId !== legacyId ? hub.tables.human_passkey.get(legacyId) : undefined);
  return { id: credential ? credential.id : canonicalId, origin, rpId: hostname, credential };
}

function binding(n, a, caller) {
  return digest(["settle", n.id, n.rev, n.type, n.v, n.source, n.zone, n.data, n.title, n.why, n.body,
    n.detail, n.about, n.to, a.by, a.choice, a.text, a.how, a.points, a.instead, a.keep, a.place, a.ends, a.most,
    caller.page, caller.end]);
}

export function challenge(hub, n, a, caller) {
  const { id, origin, rpId, credential } = page(hub, caller);
  const tickets = hub.live.touches ??= new Map();
  const at = hub.now(), challenge = nonce(), create = credential ? undefined : nonce();
  for (const [key, ticket] of tickets) if (ticket.at + lifetime <= at) tickets.delete(key);
  if (tickets.size >= 512) tickets.delete(tickets.keys().next().value);
  tickets.set(challenge, { id, at, create, binding: binding(n, a, caller) });
  return { challenge, create, credential: credential?.credential, rpId, origin, account: caller.person, handle: id };
}

function bytes(text) {
  if (typeof text !== "string" || text.length > 8192 || !/^[a-zA-Z0-9_-]+$/.test(text)) refuse();
  const raw = Buffer.from(text, "base64url");
  if (raw.toString("base64url") !== text) refuse();
  return raw;
}

function ceremony(data, host, creating) {
  const client = bytes(data.client), auth = bytes(data.auth), record = JSON.parse(client.toString());
  if (record.origin !== host.origin || record.type !== (creating ? "webauthn.create" : "webauthn.get") ||
      record.crossOrigin || record.topOrigin || auth.length < 37 || !auth.subarray(0, 32).equals(hash(host.rpId)) ||
      (auth[32] & 5) !== 5 || Boolean(auth[32] & 64) !== creating || (auth[32] & 16) && !(auth[32] & 8)) refuse();
  return { client, auth, challenge: record.challenge, counter: auth.readUInt32BE(33) };
}

export function confirmTouch(hub, n, answer, caller) {
  const host = page(hub, caller), tickets = hub.live.touches;
  const header = caller[pageProof].assertion;
  if (!header || header.length > 12000) refuse();
  let entry;
  try {
    const value = JSON.parse(header), rawId = bytes(value.id);
    if (rawId.length > 1023) refuse();
    const get = ceremony(value, host, false);
    const ticket = tickets?.get(get.challenge);
    if (!ticket) refuse();
    tickets.delete(get.challenge);
    if (ticket.id !== host.id || ticket.binding !== binding(n, answer, caller) ||
        hub.now() < ticket.at || hub.now() >= ticket.at + lifetime) refuse();
    let key = host.credential?.publicKey;
    if (ticket.create) {
      if (host.credential) refuse();
      const creation = ceremony(value.registration, host, true);
      if (creation.challenge !== ticket.create || creation.auth.length < 55 || creation.auth.readUInt16BE(53) !== rawId.length ||
          !creation.auth.subarray(55, 55 + rawId.length).equals(rawId)) refuse();
      key = value.registration.key;
    } else if (host.credential?.credential !== value.id || value.registration) refuse();
    const publicKey = createPublicKey({ key: bytes(key), type: "spki", format: "der" });
    const prior = host.credential?.counter ?? 0;
    if (publicKey.asymmetricKeyType !== "ec" || publicKey.asymmetricKeyDetails.namedCurve !== "prime256v1" ||
        (prior || get.counter) && get.counter <= prior ||
        !verify("sha256", Buffer.concat([get.auth, hash(get.client)]), publicKey, bytes(value.signature))) refuse();
    entry = { id: host.id, credential: value.id, publicKey: key, counter: get.counter };
  } catch { refuse(); }
  if (host.credential) hub.tables.human_passkey.set(host.id, { counter: entry.counter });
  else hub.tables.human_passkey.add(entry);
  answer.proof = "touch";
}
