import { hash } from "node:crypto";
import { fail, may } from "./rights.mjs";

export function purpose(row, operation) {
  return { zone: row.zone, for: "repo/" + row.id + "/" + operation,
    digest: hash("sha256", JSON.stringify(["repo", operation, row.id, row.remote_host, row.remote])) };
}

const refused = () => fail(403, "this use of the secret has not been approved here");

function resolve(hub, use, zone, attempt) {
  const check = /^check\/C?(\d+)$/.exec(use);
  if (check) {
    const row = hub.tables.checks.get(Number(check[1]));
    if (!row || row.zone !== zone || !["on", "new"].includes(row.state) || row.until != null && row.until <= hub.now()) throw refused();
    const edit = row.pending?.allowed && !row.pending.waiting && row.pending.definition;
    const pending = edit && (!attempt || attempt.version === edit.version);
    const target = pending ? edit : row;
    if (pending || row.state === "new") {
      if (!attempt && row.state === "new" && !row.allowed && !row.pending?.allowed) {
        throw fail(403, `approve check C${row.id} first (swarm check allow C${row.id}) before allowing a secret for it`);
      }
      const trial = attempt ? hub.tables.proof.get(attempt.proof ?? -1) : { zone, kind: "trial" };
      if (attempt && (!trial || trial.ended != null || trial.kind !== "trial" || trial.about !== "check/" + row.id ||
          trial.zone !== zone || attempt.version != null && target.version !== attempt.version)) throw refused();
      if (pending && target.version === row.version || !hub.modules.check.approved(hub, trial,
        { check: row.id, version: target.version, digest: target.digest, command: target.command })) throw refused();
    } else if (attempt?.version != null && attempt.version !== row.version || !hub.modules.check.approved(hub, { zone, kind: "real" },
      { check: row.id, version: row.version, digest: row.digest, command: row.command })) throw refused();
    if (attempt?.recipe) {
      const repo = hub.tables.repo.get(attempt.repo);
      if (repo?.zone !== zone || repo.trunk_state !== "green" || repo.trunk_tip !== attempt.commit ||
          recipe(target.command, target.env) !== attempt.recipe) throw refused();
    }
    return { zone, for: "check/C" + row.id, digest: target.digest };
  }
  const repo = /^repo\/(.+)\/(github|webhook)$/.exec(use);
  if (repo) {
    const row = hub.tables.repo.get(repo[1]);
    if (!row || row.zone !== zone || !row.remote || !row.remote_host) throw refused();
    return purpose(row, repo[2]);
  }
  const server = /^server\/([0-9a-f]{64})$/.exec(use);
  if (server) return { zone, for: use, digest: server[1] };
  throw refused();
}

const recipe = (command, env) => hash("sha256", JSON.stringify([command, env]));
const localPerson = hub => hub.live.node ? hub.tables.node_line.get(1)?.person : hub.person ?? "user";

export function memberPurpose(hub, { use, zone, attempt }, who) {
  if (who.name !== who.person || typeof use !== "string" || typeof zone !== "string" || !may(hub, who, "work", zone)) throw refused();
  return resolve(hub, use, zone, attempt);
}

function owner(hub, caller) {
  if (caller.person !== (hub.person ?? "user") || caller.person !== caller.name || caller.trust !== "own") throw refused();
  return localPerson(hub);
}

export async function approveUses(hub, { zone, for: use }, caller) {
  owner(hub, caller);
  if (hub.live.node) return Promise.all([...new Set(zone)].map(id =>
    hub.live.memberClient.request("purpose", { use, zone: id })));
}

export function secretRecord(hub, name) {
  if (!hub.tables.secret || typeof name !== "string" || !name) return null;
  const exact = hub.tables.secret.get(name);
  if (exact) return exact;
  const lower = name.toLowerCase();
  const matches = hub.tables.secret.all().filter(row => row.name.toLowerCase() === lower);
  return matches.length === 1 ? matches[0] : null;
}

export function hasSecretGrant(hub, { name, person, zone, for: use, digest }) {
  const record = secretRecord(hub, name);
  if (!record || record.person !== person) return false;
  return record.uses.some(entry => entry.for === use && entry.digest === digest &&
    entry.zone === zone && (entry.until == null || hub.now() < entry.until));
}

export function allowSecret(hub, { name, zone, for: use, ends }, caller, verified) {
  const person = owner(hub, caller), now = hub.now(), exact = hub.tables.secret.get(name);
  const old = exact ?? secretRecord(hub, name);
  if (old && old.person !== person || ends != null && ends <= now) throw refused();
  const targets = verified ?? [...new Set(zone)].map(id => resolve(hub, use, id));
  const allowed = targets.map(target => ({ ...target, until: ends ?? null }));
  const retained = (old?.uses ?? []).filter(entry => !allowed.some(next => next.zone === entry.zone && next.for === entry.for));
  if (old && old.name !== name) hub.tables.secret.drop(old.name);
  hub.tables.secret.put({ name, person, uses: [...retained, ...allowed], at: now });
  hub.emit("secret.allowed", { by: person, data: { name, uses: allowed, at: now, what: use } });
  return { name, uses: allowed };
}

export function denySecret(hub, { name }, caller) {
  const record = secretRecord(hub, name);
  if (record?.person !== owner(hub, caller)) throw refused();
  hub.tables.secret.drop(record.name);
  return { name: record.name, revoked: true };
}

function intended(hub, { person, zone, digest, check, for: use, origin, shared }) {
  if (person !== localPerson(hub) || shared || origin != null || !zone || !digest) throw refused();
  return check != null ? "check/" + check : use ?? "server/" + digest;
}

export async function checkUse(hub, input) {
  const use = intended(hub, input), { zone, repo, commit, command, env, proof, version } = input;
  if (!hub.live.node || use.startsWith("server/")) return resolve(hub, use, zone, input);
  if (use.startsWith("check/") && (input.check == null || !commit || !repo || !command || !env)) throw refused();
  const attempt = input.check == null ? undefined : { repo, commit, proof, version, recipe: recipe(command, env) };
  const target = await hub.live.memberClient.request("purpose", { use, zone, attempt });
  if (target.zone !== zone || target.digest !== input.digest) throw refused();
  return target;
}

function permission(hub, input, verified) {
  const { secretName, person, zone, digest } = input;
  const name = intended(hub, input), record = secretRecord(hub, secretName);
  if (!record || record.person !== person) throw refused();
  const target = verified ?? resolve(hub, name, zone, input);
  if (target.digest !== digest || !record.uses.some(entry => entry.for === target.for && entry.digest === digest &&
      entry.zone === zone && (entry.until == null || hub.now() < entry.until))) throw refused();
  return { target, record };
}

export function useSecret(hub, input) {
  return recordUse(hub, input);
}

function recordUse(hub, input, verified) {
  return hub.tx(() => {
    const { target, record } = permission(hub, input, verified);
    hub.tables.secret.set(record.name, { last: hub.now() });
    hub.emit("secret.used", { by: input.person, data: { name: record.name, ...target } });
    return true;
  });
}

export async function getSecret(hub, input, getKey) {
  const { record } = permission(hub, input, await checkUse(hub, input));
  const value = await getKey(record.name) ?? (record.name !== input.secretName ? await getKey(input.secretName) : undefined);
  if (!value) throw refused();
  recordUse(hub, input, await checkUse(hub, input));
  return value;
}
