import { object } from "./fields.mjs";
import { digest, get, parseName, registry } from "./registry.mjs";
import { allocate, current, keyOf, refOf, scopes } from "./storage.mjs";

const PUBLISHED = new Set(["valid", "replaced", "dropped"]);

function parseJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return undefined; }
}

function normalizeRow(raw, origin) {
  if (!object(raw)) return null;
  const board = raw.board, scope = raw.scope ?? "", id = raw.id, version = Number(raw.version ?? raw.v);
  if (typeof board !== "string" || typeof id !== "string" || !Number.isSafeInteger(version) || version < 1) return null;
  const body = parseJson(raw.body, undefined);
  const deps = parseJson(raw.dependencies, []);
  return {
    board, scope, id, version,
    base: raw.base ?? null,
    based: raw.based == null ? null : Number(raw.based),
    parentDigest: raw.parentDigest ?? null,
    state: raw.state ?? "valid",
    body,
    digest: raw.digest ?? null,
    starts: raw.starts ?? null,
    by: raw.by ?? "unknown",
    person: raw.person ?? null,
    at: raw.at ?? 0,
    origin: raw.origin ?? origin ?? null,
    asked: raw.asked ?? null,
    trial: raw.trial ?? null,
    why: raw.why ?? null,
    ended: raw.ended ?? null,
    dependencies: deps,
    evidence: raw.evidence == null ? null : typeof raw.evidence === "string" ? raw.evidence : JSON.stringify(raw.evidence),
    cost: raw.cost ?? null
  };
}

/** Extract final published type rows from raw rows or stray ledger lines. */
export function extractReturningTypes(input, origin) {
  if (!Array.isArray(input) || !input.length) return [];
  if (input.every(item => object(item) && !Array.isArray(item.rows))) {
    return input.map(r => normalizeRow(r, origin)).filter(r => r && PUBLISHED.has(r.state));
  }
  const byKey = new Map();
  for (const line of input) {
    const entry = typeof line === "string" ? parseJson(line, null) : line;
    if (!Array.isArray(entry?.rows)) continue;
    for (const change of entry.rows) {
      if (!Array.isArray(change) || change[0] !== "type") continue;
      const [, op, key, fields] = change;
      if (!object(key)) continue;
      const id = JSON.stringify([key.board, key.scope ?? "", key.id, Number(key.version)]);
      if (op === "drop") byKey.delete(id);
      else if (op === "add") byKey.set(id, { ...key, ...fields, origin: fields?.origin ?? entry.from ?? origin ?? null });
      else if (op === "set") {
        const prior = byKey.get(id);
        if (prior) byKey.set(id, { ...prior, ...fields });
      }
    }
  }
  return [...byKey.values()].map(r => normalizeRow(r, origin)).filter(r => r && PUBLISHED.has(r.state));
}

function parentKeyOf(row) {
  if (!row.base || row.based == null) return null;
  try {
    const parsed = parseName(row.base, row.board);
    return row.board + "/" + (parsed.scope ?? "") + ":" + parsed.id + "@" + row.based;
  } catch { return null; }
}

function depKeysOf(row) {
  if (!Array.isArray(row.dependencies)) return [];
  const out = [];
  for (const dep of row.dependencies) {
    if (!object(dep) || typeof dep.board !== "string" || typeof dep.pin !== "string") continue;
    try {
      const parsed = parseName(dep.pin, dep.board);
      if (parsed.v != null) out.push(dep.board + "/" + (parsed.scope ?? "") + ":" + parsed.id + "@" + parsed.v);
    } catch {}
  }
  return out;
}

function sortReturning(rows) {
  const byKey = new Map();
  for (const row of rows) byKey.set(keyOf(row), row);
  const order = [], state = new Map(), cyclic = new Set();
  function visit(key) {
    const mark = state.get(key);
    if (mark === 2) return;
    if (mark === 1) { cyclic.add(key); return; }
    state.set(key, 1);
    const row = byKey.get(key);
    if (row) {
      const deps = [parentKeyOf(row), ...depKeysOf(row)].filter(k => k && byKey.has(k));
      for (const dep of deps) {
        visit(dep);
        if (cyclic.has(dep)) cyclic.add(key);
      }
      order.push(row);
    }
    state.set(key, 2);
  }
  for (const key of byKey.keys()) visit(key);
  return { order, cyclic };
}

function writeRow(hub, row) {
  const cols = [
    "board", "scope", "id", "version", "base", "based", "prior", "state", "body", "digest", "starts",
    "by", "person", "at", "origin", "asked", "trial", "why", "ended", "dependencies", "evidence", "cost", "parentDigest"
  ];
  const values = cols.map(k => {
    if (k === "body") return JSON.stringify(row.body);
    if (k === "dependencies") return JSON.stringify(row.dependencies ?? []);
    if (k === "trial") return row.trial == null ? null : typeof row.trial === "string" ? row.trial : JSON.stringify(row.trial);
    return row[k] ?? null;
  });
  hub.store.run(
    "INSERT INTO type (" + cols.map(k => '"' + k + '"').join(",") + ") VALUES (" + cols.map(() => "?").join(",") + ")",
    ...values
  );
  hub.touch(refOf(row));
  hub.touch(refOf(row) + "@" + row.version);
}

/**
 * Reconcile type rows from a hub that led apart against this hub's type table.
 * Within each (board, scope, id):
 * - identical digests deduplicate (remapping version if different),
 * - conflicting definitions at the same version (or against an active incumbent) receive a fresh dropped number,
 * - returning subtypes and cross-board dependencies are remapped by origin and digest before lookup,
 * - unverifiable or mismatched identities are quarantined and never bound to a coincidentally matching local version.
 */
export function reconcileTypes(hub, input, { origin } = {}) {
  const map = new Map(), quarantined = new Map(), reconciled = [];
  const rows = extractReturningTypes(input, origin);
  if (!rows.length) return { map, quarantined, reconciled };
  const boards = registry(hub).boards;
  const { order, cyclic } = sortReturning(rows);

  const run = () => {
    for (const row of order) {
      const incomingKey = keyOf(row);
      const failOne = reason => {
        quarantined.set(incomingKey, { row, reason });
        reconciled.push({ key: incomingKey, board: row.board, scope: row.scope, id: row.id, from: row.version, to: null, digest: row.digest, status: "quarantined", reason });
      };
      if (cyclic.has(incomingKey)) { failOne("circular type dependency"); continue; }
      if (!boards.has(row.board) || !object(row.body) || row.body.board !== row.board || row.body.id !== row.id || typeof row.digest !== "string" || !row.digest) {
        failOne("unverifiable type definition");
        continue;
      }
      if (!Array.isArray(row.dependencies)) { failOne("invalid type dependencies"); continue; }

      // Program types are verified solely by exact digest match against local program rows.
      if (row.by === "program" || !row.base) {
        const local = current(hub, row.board, "", row.id);
        if (local && local.digest === row.digest) {
          const status = local.version === row.version ? "same" : "dedup";
          const entry = { board: row.board, scope: row.scope, id: row.id, from: row.version, to: local.version, digest: row.digest, status };
          map.set(incomingKey, entry);
          reconciled.push({ key: incomingKey, ...entry });
        } else {
          failOne("program type digest mismatch");
        }
        continue;
      }

      // Resolve and verify parent ancestry before allowing lookup.
      let baseParsed;
      try { baseParsed = parseName(row.base, row.board); } catch { failOne("invalid parent reference"); continue; }
      const baseScope = baseParsed.scope ?? "", baseId = baseParsed.id;
      if (!Number.isSafeInteger(row.based) || row.based < 1 || !scopes(row.scope).includes(baseScope)) {
        failOne("invalid parent scope or version");
        continue;
      }
      const pKey = row.board + "/" + baseScope + ":" + baseId + "@" + row.based;
      if (quarantined.has(pKey)) { failOne("parent definition unresolved: " + pKey); continue; }
      const effectiveBased = map.has(pKey) ? map.get(pKey).to : row.based;
      const localParent = current(hub, row.board, baseScope, baseId, effectiveBased);
      if (!localParent || !row.parentDigest || localParent.digest !== row.parentDigest) {
        failOne("parent digest mismatch for " + pKey);
        continue;
      }

      // Verify body digest against the verified parent digest.
      if (digest({ ...row.body, base: localParent.digest }) !== row.digest) {
        failOne("type digest does not match body");
        continue;
      }

      // Resolve and remap every cross-board dependency by origin and digest.
      const remappedDeps = [];
      let depError = null;
      for (const dep of row.dependencies) {
        if (!object(dep) || typeof dep.board !== "string" || typeof dep.pin !== "string" || typeof dep.digest !== "string") {
          depError = "invalid cross-board dependency";
          break;
        }
        let dp;
        try { dp = parseName(dep.pin, dep.board); } catch { depError = "invalid dependency pin"; break; }
        const dScope = dp.scope ?? "", dId = dp.id, dV = dp.v;
        if (dV == null || !scopes(row.scope).includes(dScope)) { depError = "invalid dependency scope or version"; break; }
        const dKey = dep.board + "/" + dScope + ":" + dId + "@" + dV;
        if (quarantined.has(dKey)) { depError = "dependency unresolved: " + dKey; break; }
        const effectiveDV = map.has(dKey) ? map.get(dKey).to : dV;
        const localDep = current(hub, dep.board, dScope, dId, effectiveDV);
        if (!localDep || localDep.digest !== dep.digest) { depError = "dependency digest mismatch for " + dKey; break; }
        remappedDeps.push({ ...dep, pin: dScope + ":" + dId + "@" + effectiveDV });
      }
      if (depError) { failOne(depError); continue; }

      const existing = hub.store.all(
        "SELECT * FROM type WHERE board=? AND scope=? AND id=? AND state IN ('valid','replaced','dropped') ORDER BY version",
        row.board, row.scope, row.id
      );
      const same = existing.find(e => e.digest === row.digest);
      if (same) {
        const status = same.version === row.version ? "same" : "dedup";
        const entry = { board: row.board, scope: row.scope, id: row.id, from: row.version, to: same.version, digest: row.digest, status };
        map.set(incomingKey, entry);
        reconciled.push({ key: incomingKey, ...entry });
        continue;
      }

      const atVersion = existing.find(e => e.version === row.version);
      const incumbent = existing.find(e => e.state === "valid");
      const conflicts = Boolean(atVersion || (incumbent && row.state === "valid"));
      const targetVersion = conflicts ? allocate(hub, row.board, row.scope, row.id) : row.version;
      const targetState = conflicts ? "dropped" : row.state;
      const nextRow = {
        ...row,
        version: targetVersion,
        based: effectiveBased,
        prior: null,
        state: targetState,
        dependencies: remappedDeps,
        at: row.at || hub.now(),
        ended: targetState === "valid" ? null : (row.ended ?? hub.now()),
        why: conflicts ? ("reconciled split-leader version @" + row.version + (origin ? " from " + origin : "")) : row.why
      };
      writeRow(hub, nextRow);

      // Verify the stored reconciled row restores cleanly with its exact digest.
      const restored = get(hub, nextRow.board, nextRow.scope + ":" + nextRow.id, nextRow.version, { digest: nextRow.digest, read: true });
      if (restored.aside) {
        hub.store.run("DELETE FROM type WHERE board=? AND scope=? AND id=? AND version=?", nextRow.board, nextRow.scope, nextRow.id, nextRow.version);
        failOne("reconciled type could not be verified: " + restored.aside);
        continue;
      }
      hub.emit(targetState === "valid" ? "type.added" : "type.dropped", {
        ref: refOf(nextRow),
        zone: nextRow.scope || null,
        by: nextRow.by,
        data: { board: nextRow.board, scope: nextRow.scope, id: nextRow.id, version: nextRow.version, zone: nextRow.scope || null }
      });
      const status = conflicts ? "remapped" : "imported";
      const entry = { board: row.board, scope: row.scope, id: row.id, from: row.version, to: targetVersion, digest: row.digest, status };
      map.set(incomingKey, entry);
      reconciled.push({ key: incomingKey, ...entry });
    }
  };

  if (hub.store.inTransaction) run();
  else hub.tx(run);
  return { map, quarantined, reconciled };
}

/** Cluster-aware async reconciliation: writes group-table type rows via helm.propose when linked. */
export async function reconcile(hub, input, options = {}) {
  const rows = extractReturningTypes(input, options.origin);
  if (!rows.length) return { map: new Map(), quarantined: new Map(), reconciled: [] };
  if (hub.live?.helm) return hub.live.helm.propose(() => reconcileTypes(hub, rows, options));
  return reconcileTypes(hub, rows, options);
}

function resolveRef(hub, board, rawName, v, zone, reconciliation, expectedDigest) {
  if (!rawName || v == null) return { ok: true, remapped: false, v };
  let parsed;
  try { parsed = parseName(rawName, board, v); }
  catch { return { ok: false, quarantine: true, reason: "invalid type reference " + rawName }; }
  const paths = parsed.scope === undefined ? scopes(zone) : [parsed.scope];
  const map = reconciliation?.map, quarantined = reconciliation?.quarantined;

  for (const scope of paths) {
    const key = board + "/" + scope + ":" + parsed.id + "@" + parsed.v;
    if (quarantined?.has(key)) {
      return { ok: false, quarantine: true, reason: quarantined.get(key).reason };
    }
    if (map?.has(key)) {
      const m = map.get(key);
      if (expectedDigest && expectedDigest !== m.digest) {
        return { ok: false, quarantine: true, reason: "item type digest mismatch for " + key };
      }
      return { ok: true, remapped: m.to !== parsed.v, scope, id: parsed.id, from: parsed.v, to: m.to, digest: m.digest };
    }
  }
  for (const scope of paths) {
    const local = current(hub, board, scope, parsed.id, parsed.v);
    if (!local) continue;
    if (expectedDigest && local.digest !== expectedDigest) {
      return { ok: false, quarantine: true, reason: "local version digest differs for " + board + "/" + scope + ":" + parsed.id + "@" + parsed.v };
    }
    return { ok: true, remapped: false, scope, id: parsed.id, from: parsed.v, to: local.version, digest: local.digest };
  }
  return { ok: false, quarantine: true, reason: "missing type definition " + board + "/" + rawName + "@" + parsed.v };
}

function remapPin(hub, defaultBoard, pin, zone, reconciliation) {
  if (typeof pin !== "string" || !pin.includes("@")) return { ok: true, pin, remapped: false };
  let parsed;
  try { parsed = parseName(pin, defaultBoard); }
  catch { return { ok: false, quarantine: true, reason: "invalid pinned type " + pin }; }
  const res = resolveRef(hub, parsed.board, (parsed.scope ?? "") + ":" + parsed.id, parsed.v, zone, reconciliation);
  if (!res.ok) return res;
  const nextPin = parsed.board + "/" + (res.scope ? res.scope + ":" : "") + res.id + "@" + res.to;
  return { ok: true, pin: res.remapped ? nextPin : pin, remapped: res.remapped };
}

/**
 * Remap a returning item row's type version (and any nested check/env pins) using reconciliation output
 * before lookup or execution. Quarantines unresolved or digest-mismatched references.
 */
export function remapReturningItem(hub, table, row, reconciliation, { digest: expectedDigest } = {}) {
  if (!object(row)) return { ok: false, quarantine: true, reason: "invalid returning item" };
  const zone = row.zone ?? "";
  if (table === "message" || table === "artifact" || table === "version") {
    const board = table === "message" ? "message" : "context";
    const kind = row.kind, v = row.v;
    if (!kind || v == null) return { ok: true, remapped: false, row };
    const res = resolveRef(hub, board, kind, Number(v), zone, reconciliation, expectedDigest);
    if (!res.ok) return res;
    if (!res.remapped) return { ok: true, remapped: false, row };
    return { ok: true, remapped: true, from: res.from, to: res.to, row: { ...row, v: res.to } };
  }
  if (table === "notice") {
    const type = row.type, v = row.v;
    if (!type || v == null) return { ok: true, remapped: false, row };
    const res = resolveRef(hub, "notice", type, Number(v), zone, reconciliation, expectedDigest);
    if (!res.ok) return res;
    if (!res.remapped) return { ok: true, remapped: false, row };
    return { ok: true, remapped: true, from: res.from, to: res.to, row: { ...row, v: res.to } };
  }
  if (table === "task") {
    const spec = parseJson(row.spec, {});
    const v = spec?.v ?? row.v;
    let remapped = false;
    let nextSpec = object(spec) ? structuredClone(spec) : {};
    if (row.kind && v != null) {
      const res = resolveRef(hub, "task", row.kind, Number(v), zone, reconciliation, expectedDigest);
      if (!res.ok) return res;
      if (res.remapped) { nextSpec.v = res.to; remapped = true; }
    }
    if (Array.isArray(nextSpec.sheet?.conditions)) {
      for (const c of nextSpec.sheet.conditions) {
        for (const [field, b] of [["read", "check"], ["env", "env"]]) {
          if (typeof c?.[field] === "string" && c[field].includes("@")) {
            const p = remapPin(hub, b, c[field], zone, reconciliation);
            if (!p.ok) return p;
            if (p.remapped) { c[field] = p.pin; remapped = true; }
          }
        }
      }
    }
    if (!remapped) return { ok: true, remapped: false, row };
    const outSpec = typeof row.spec === "string" ? JSON.stringify(nextSpec) : nextSpec;
    return { ok: true, remapped: true, row: { ...row, spec: outSpec, ...(row.v != null ? { v: nextSpec.v } : {}) } };
  }
  if (table === "check") {
    let remapped = false;
    const next = { ...row };
    for (const [field, b] of [["read", "check"], ["env", "env"]]) {
      if (typeof next[field] === "string" && next[field].includes("@")) {
        const p = remapPin(hub, b, next[field], zone, reconciliation);
        if (!p.ok) return p;
        if (p.remapped) { next[field] = p.pin; remapped = true; }
      }
    }
    return { ok: true, remapped, row: next };
  }
  return { ok: true, remapped: false, row };
}
