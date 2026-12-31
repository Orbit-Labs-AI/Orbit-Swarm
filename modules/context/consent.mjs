import { hash, randomUUID } from "node:crypto";
import { fail } from "../../core/answer.mjs";

export const consentSQL = `CREATE TABLE IF NOT EXISTS consent (digest TEXT NOT NULL, person TEXT NOT NULL,
  name TEXT NOT NULL, secrets TEXT, at INTEGER NOT NULL, PRIMARY KEY(digest,person)) WITHOUT ROWID;`;

export function manifest(files) {
  const rows = files.map(({ path, digest }) => [path, digest]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  if (!rows.length || rows.some(([p, d], i) => !p || !/^[a-f0-9]{64}$/.test(d) || rows[i - 1]?.[0] === p))
    fail("content", "a skill needs a unique path and checked digest for every file");
  return hash("sha256", JSON.stringify(rows));
}

function local(caller) {
  const trusted = caller.trust === "own" || caller.trust === "member" && caller.end;
  if (!trusted || caller.viaHub || caller.remote || !caller.person || caller.person !== caller.name || caller.session || !["device", "terminal"].includes(caller.proof))
    fail("person", "only the person at this machine can decide what it runs");
  return caller.person;
}
function names(secrets) {
  if (!Array.isArray(secrets) || secrets.some(s => typeof s !== "string" || !/^[\w.-]+$/.test(s)))
    fail("content", "list only secret names");
  return JSON.stringify([...new Set(secrets)].sort());
}

function intent(caller, { name, digest, secrets = [], no = false }) {
  if (!name || !/^[a-f0-9]{64}$/.test(digest) || typeof no !== "boolean") fail("content", "show the exact part and digest first");
  return JSON.stringify([local(caller), caller.end, name, digest, names(secrets), no]);
}
export function preview(hub, caller, part, ticket = randomUUID()) {
  const decisions = hub.live.consents ??= new Map(), now = hub.now();
  for (const [id, d] of decisions) if (d.until <= now) decisions.delete(id);
  decisions.set(ticket, { person: local(caller), digest: part.digest, secrets: [...(part.secrets ?? [])], intent: intent(caller, part), until: now + 300000 });
  return { confirmed: part.digest, ticket };
}
export function checkPreview(hub, caller, { name, confirmed, ticket, no = false }) {
  local(caller);
  const decisions = hub.live.consents, prior = decisions?.get(ticket);
  if (!prior || prior.until <= hub.now() || prior.pending || prior.digest !== confirmed ||
      prior.intent !== intent(caller, { name, digest: confirmed, secrets: prior.secrets, no })) {
    if (prior && prior.until <= hub.now()) decisions.delete(ticket);
    fail("state", "the part or its confirmation changed; show it again");
  }
  return prior;
}
export function consent(hub, caller, part, { allowExpired = false } = {}) {
  const person = local(caller), { name, digest, secrets = [], no = false, confirmed, ticket } = part;
  const decisions = hub.live.consents, prior = decisions?.get(ticket);
  decisions?.delete(ticket);
  if (!prior || (!allowExpired && prior.until <= hub.now()) || digest !== confirmed || prior.intent !== intent(caller, part))
    fail("state", "the part or its confirmation changed; show it again");
  for (const [id, d] of decisions) if (d.person === person && d.digest === digest) decisions.delete(id);
  if (no) hub.store.run("DELETE FROM consent WHERE digest=? AND person=?", digest, person);
  else hub.store.run("INSERT OR REPLACE INTO consent VALUES (?,?,?,?,?)", digest, person, name, names(secrets), hub.now());
  return { name, digest, no };
}
export function approved(hub, person, required) {
  return Array.isArray(required) && required.every(p => p && allowed(hub, person, p.digest, p.secrets));
}

export function allowed(hub, person, digest, secrets = []) {
  const row = hub.store.get("SELECT secrets FROM consent WHERE digest=? AND person=?", digest, person);
  return !!row && names(secrets) === (row.secrets ?? "[]");
}
