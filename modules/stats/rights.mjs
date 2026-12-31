/** Consistent authorization scope, per-figure/per-field rights (§3.11), and leak-free viewer ETags. */
import { boundaryOf } from "../zone.mjs";
import { createHash } from "node:crypto";
import { access as coreAccess, levels } from "../../core/rights.mjs";

export const COST_FIGURES = new Set(["cost", "cost.task", "tokens", "hit", "context"]);
export const GUARD_FIGURES = new Set(["guard", "missed"]);
export const FLEET_FIGURES = new Set(["fleet.installs", "fleet.use", "fleet.faults", "fleet.quality"]);

export function resolveScope(hub, caller = { owner: true }) {
  if ("access" in hub) caller = hub.access;
  else if (caller.name && caller.trust) caller = coreAccess(hub,caller);
  const allZones = hub.store.all("SELECT id,parent,isolated FROM zone");
  const zoneMap = new Map(allZones.map(z => [z.id, z]));

  let owner = false, admin = false, human = true, person = "user", name = "user", globalLevel = 0;
  let reach = null; // Map<zoneId, levelInt (1..5)>
  let ownAccounts = null, sharedAccounts = null, ownMachines = null;
  let rightsRev = 0;

  if (caller && typeof caller === "object" && "reach" in caller && "global" in caller) {
    // Already a core/rights access object.
    owner = Boolean(caller.all);
    admin = owner || caller.global >= 5;
    human = Boolean(caller.human);
    person = caller.caller?.person ?? "user";
    name = caller.caller?.name ?? person;
    globalLevel = caller.global ?? 0;
    reach = caller.reach;
  } else if (caller && typeof caller === "object" && caller.person && !("zones" in caller) && !("level" in caller) && !("owner" in caller) && !("admin" in caller) && !("agent" in caller)) {
    const a = coreAccess(hub, caller);
    owner = Boolean(a.all);
    admin = owner || a.global >= 5;
    human = Boolean(a.human);
    person = a.caller.person;
    name = a.caller.name;
    globalLevel = a.global;
    reach = a.reach;
  } else {
    const v = caller ?? { owner: true };
    owner = v.owner === true && !v.zones && v.level == null && !v.agent;
    human = v.agent ? false : (v.human ?? true);
    person = v.person ?? (owner ? "user" : v.name ?? "guest");
    name = v.name ?? person;
    const lvlNum = typeof v.level === "string" ? Math.max(0, levels.indexOf(v.level)) : (v.level ?? (owner ? 5 : 1));
    globalLevel = v.admin ? 5 : (owner ? 5 : lvlNum);
    admin = owner || Boolean(v.admin) || globalLevel >= 5;
    ownAccounts = v.accounts ? new Set(v.accounts) : null;
    sharedAccounts = v.sharedAccounts ? new Set(v.sharedAccounts) : null;
    ownMachines = v.machines ? new Set(v.machines) : null;
    rightsRev = v.revision ?? 0;

    if (!owner) {
      reach = new Map();
      if (v.zones instanceof Map) {
        for (const [z, l] of v.zones) reach.set(z, typeof l === "string" ? levels.indexOf(l) : l);
      } else if (v.zones) {
        const list = v.zones instanceof Set ? [...v.zones] : Array.isArray(v.zones) ? v.zones : Object.keys(v.zones);
        for (const z of list) reach.set(z, typeof v.zones === "object" && !Array.isArray(v.zones) && !(v.zones instanceof Set) ? (typeof v.zones[z] === "string" ? levels.indexOf(v.zones[z]) : v.zones[z]) : lvlNum);
      } else {
        for (const z of allZones) {
          if (!boundaryOf(zoneMap, z.id)) reach.set(z.id, lvlNum);
        }
      }
    }
  }

  // Expand zone hierarchy: a grant on 'core' applies to non-isolated descendants 'core.*'.
  const effectiveLevel = zoneId => {
    if (owner) return 5;
    if (!zoneId || zoneId === "*") return globalLevel;
    if (reach?.has(zoneId)) return reach.get(zoneId);
    // Walk up non-isolated ancestors.
    let cur = zoneId;
    while (cur) {
      const row = zoneMap.get(cur);
      if (reach?.has(cur)) return reach.get(cur);
      if (row?.isolated) return 0;
      const dot = cur.lastIndexOf(".");
      cur = row?.parent ?? (dot > 0 ? cur.slice(0, dot) : null);
    }
    return zoneMap.get(zoneId)?.isolated ? 0 : (reach ? 0 : globalLevel);
  };

  const isDescendant = (candidate, root) =>
    !root || candidate === root || candidate.startsWith(root + ".");

  const canSeeZone = zoneId => {
    if (owner) return true;
    if (!zoneId) return globalLevel >= 1 || (reach ? [...reach.values()].some(l => l >= 1) : false);
    return effectiveLevel(zoneId) >= 1;
  };

  const canWorkZone = zoneId => (owner ? true : effectiveLevel(zoneId) >= 3);
  const canLeadZone = zoneId => (owner ? true : effectiveLevel(zoneId) >= 4);

  const visibleZoneSet = (requestedZone = null) => {
    if (owner) {
      if (!requestedZone) return null; // null means unrestricted
      return new Set([requestedZone, ...allZones.filter(z => isDescendant(z.id, requestedZone)).map(z => z.id)]);
    }
    const set = new Set();
    for (const z of allZones) {
      if (isDescendant(z.id, requestedZone) && effectiveLevel(z.id) >= 1) set.add(z.id);
    }
    if (reach) {
      for (const [zid, lvl] of reach) {
        if (lvl >= 1 && isDescendant(zid, requestedZone)) set.add(zid);
      }
    }
    return set;
  };

  const resolveFigureBase = (figName, requestedZone = null) => {
    const mapped = figName === "cost-task" ? "cost.task" : figName;
    if (FLEET_FIGURES.has(mapped) || GUARD_FIGURES.has(mapped) || COST_FIGURES.has(mapped)) return mapped;
    if (!hub?.tables?.type || !hub?.store) return mapped;
    const colon = mapped.indexOf(":");
    const wantScope = colon >= 0 ? mapped.slice(0, colon) : null;
    const id = colon >= 0 ? mapped.slice(colon + 1) : mapped;
    const candidates = wantScope !== null
      ? hub.store.all("SELECT scope, id, base, body FROM type WHERE board='figure' AND state='valid' AND scope=? AND id=?", wantScope, id)
      : hub.store.all("SELECT scope, id, base, body FROM type WHERE board='figure' AND state='valid' AND id=?", id);
    if (!candidates.length) return mapped;
    const walk = row => {
      let cur = row, hops = 0;
      while (cur && hops++ < 6) {
        const rawBase = cur.base ?? (() => { try { return JSON.parse(cur.body)?.base; } catch { return null; } })();
        if (!rawBase) break;
        const clean = String(rawBase).replace(/^:/, "");
        const baseName = clean === "cost-task" ? "cost.task" : clean;
        if (FLEET_FIGURES.has(baseName) || GUARD_FIGURES.has(baseName) || COST_FIGURES.has(baseName)) return baseName;
        const c = clean.indexOf(":");
        const bScope = c >= 0 ? clean.slice(0, c) : "";
        const bId = c >= 0 ? clean.slice(c + 1) : clean;
        const next = hub.store.get("SELECT scope, id, base, body FROM type WHERE board='figure' AND state='valid' AND scope=? AND id=?", bScope, bId)
          ?? (c < 0 && cur.scope ? hub.store.get("SELECT scope, id, base, body FROM type WHERE board='figure' AND state='valid' AND scope=? AND id=?", cur.scope, bId) : null);
        if (!next) return baseName;
        cur = next;
      }
      return cur?.id === "cost-task" ? "cost.task" : (cur?.id ?? mapped);
    };
    if (requestedZone) {
      for (let z = requestedZone; z; ) {
        const hit = candidates.find(c => c.scope === z);
        if (hit) return walk(hit);
        const dot = z.lastIndexOf(".");
        z = dot > 0 ? z.slice(0, dot) : "";
      }
      const glob = candidates.find(c => c.scope === "");
      if (glob) return walk(glob);
    }
    const bases = candidates.map(walk);
    return bases.find(b => FLEET_FIGURES.has(b)) ?? bases.find(b => GUARD_FIGURES.has(b)) ?? bases.find(b => COST_FIGURES.has(b)) ?? bases[0];
  };

  /** Checks whether caller holds required right to request a specific figure in requestedZone. */
  const requiredLevelForFigure = (figName, requestedZone = null) => {
    const base = resolveFigureBase(figName, requestedZone);
    if (FLEET_FIGURES.has(base)) return 5;
    if (GUARD_FIGURES.has(base)) return 4;
    if (COST_FIGURES.has(base)) return 3;
    const modDef = hub?.figures?.get(base);
    if (modDef?.right) {
      const idx = levels.indexOf(modDef.right);
      if (idx > 0) return idx;
    }
    return 1;
  };

  const mayReadFigure = (figName, requestedZone = null) => {
    const base = resolveFigureBase(figName, requestedZone);
    if (FLEET_FIGURES.has(base)) {
      const collectOn = hub.setting("collect");
      if (!collectOn) return { ok: false, code: "right", message: "fleet figures require collect to be enabled" };
      if (!admin) return { ok: false, code: "right", message: "fleet figures need the right admin" };
      return { ok: true };
    }
    const req = requiredLevelForFigure(base, requestedZone);
    if (owner) return { ok: true };
    if (requestedZone) {
      const lvl = effectiveLevel(requestedZone);
      // Do not reveal hidden zone existence when caller cannot even see it.
      if (lvl < 1) return { ok: true, empty: true };
      if (lvl < req) {
        const rightName = levels[req];
        const label = COST_FIGURES.has(base) ? "costs" : figName;
        return { ok: false, code: "right", message: `${label} need the right ${rightName} on ${requestedZone}` };
      }
      return { ok: true };
    }
    // Global request: permitted if caller has >= req on at least one visible zone (or globalLevel >= req).
    const maxLvl = Math.max(globalLevel, ...(reach ? [...reach.values()] : [0]));
    if (maxLvl < req) {
      const rightName = levels[req];
      const label = COST_FIGURES.has(figName) ? "costs" : figName;
      return { ok: false, code: "right", message: `${label} need the right ${rightName}` };
    }
    return { ok: true };
  };

  /** Filter for rows inside a figure: returns true iff row's zone is permitted at figure's required level. */
  const rowVisible = (figName, zoneId, requestedZone = null) => {
    if (requestedZone && !isDescendant(zoneId || "", requestedZone)) return false;
    if (owner) return true;
    const req = requiredLevelForFigure(figName);
    if (!zoneId) return globalLevel >= req && !requestedZone;
    return effectiveLevel(zoneId) >= req;
  };

  /** Per-split visibility predicate (§3.11). */
  const splitMode = (by, requestedZone = null) => {
    if (!by) return { ok: true, mode: "none" };
    if (by === "person") {
      if (!human) return { ok: false, code: "right", message: "agents cannot split figures by person" };
      if (owner || admin) return { ok: true, mode: "all" };
      if (requestedZone && effectiveLevel(requestedZone) >= 4) return { ok: true, mode: "all" };
      const anyLead = reach ? [...reach.values()].some(l => l >= 4) : false;
      return { ok: true, mode: (!requestedZone && anyLead) ? "lead-zones" : "self" };
    }
    if (by === "account") {
      if (owner) return { ok: true, mode: "all" };
      if (admin) return { ok: true, mode: "service" };
      return { ok: true, mode: "own" };
    }
    if (by === "machine") {
      if (owner || admin) return { ok: true, mode: "all" };
      return { ok: true, mode: "own" };
    }
    return { ok: true, mode: "all" };
  };

  const canSeePerson = (targetPerson, rowZone) => {
    if (!human) return false;
    if (owner || admin) return true;
    if (targetPerson === person || targetPerson === name) return true;
    return rowZone ? effectiveLevel(rowZone) >= 4 : false;
  };

  const accountLabel = acct => {
    if (!acct) return null;
    if (owner) return acct;
    if (ownAccounts?.has(acct) || sharedAccounts?.has(acct)) return acct;
    if (admin) return String(acct).split("-")[0].split("/")[0] || "service";
    return null;
  };

  const canSeeMachine = machine => {
    if (owner || admin) return true;
    if (!ownMachines) return machine === "here";
    return ownMachines.has(machine);
  };

  const scopeKey = () => {
    const entries = reach ? [...reach.entries()].sort((a, b) => a[0].localeCompare(b[0])) : null;
    return JSON.stringify({ owner, admin, human, person, globalLevel, entries, rightsRev });
  };

  return {
    owner, admin, human, person, name, globalLevel, reach, rightsRev, zoneMap,
    effectiveLevel, canSeeZone, canWorkZone, canLeadZone, visibleZoneSet,
    requiredLevelForFigure, mayReadFigure, rowVisible, splitMode,
    canSeePerson, accountLabel, canSeeMachine, scopeKey, isDescendant
  };
}

/**
 * Computes a viewer-scoped ETag from normalized request, effective time/slot bounds, caller rights scope,
 * and ONLY the visible data & completeness fingerprint (never a global event seq or hidden zone mutation).
 */
export function computeFiguresEtag(normalizedRequest, scope, resultBody) {
  const hash = createHash("sha256");
  hash.update(JSON.stringify(normalizedRequest));
  hash.update("|");
  hash.update(scope.scopeKey());
  hash.update("|");
  // Hash visible result excluding wall-clock 'at' so identical visible data yields identical ETag!
  const { at: _ignored, ...stable } = resultBody;
  hash.update(JSON.stringify(stable));
  return '"' + hash.digest("hex").slice(0, 20) + '"';
}
