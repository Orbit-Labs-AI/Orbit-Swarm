import { problemOf } from "./answer.mjs";

export const CRITICAL_TABLES = Object.freeze(new Set([
  "person", "granted", "device", "invite", "program", "post",
  "zone", "home", "closing", "closed", "wipe",
  "type", "checks", "env", "consent", "quarantine", "ruleset", "rule_use", "halt", "secret"
]));

const CRITICAL_UNKNOWN_TABLE = /^(?:grant|right|access|policy|rule|wipe|erase|isolat|quarantine|consent|halt|guard|permit|fence|deny|restrict|auth|secret|device|member|person|program|zone_|home_|check_|env_)/i;

export const UPGRADE_SAFE_OPS = Object.freeze(new Set([
  "health", "machines", "me", "links", "link.show",
  "server", "server.show", "server.status",
  "update", "update.check", "update.show", "update.apply", "update.plan"
]));

const BOARD_MODULES = Object.freeze({
  task: "task", message: "message", notice: "human", context: "context",
  check: "check", env: "env", resource: "resource", role: "post", tag: "task", figure: "stats"
});

const hasAsideTable = new WeakMap();

function asideExists(store) {
  if (!store || typeof store.value !== "function") return false;
  if (hasAsideTable.get(store)) return true;
  const found = Boolean(store.value("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='aside'"));
  if (found) hasAsideTable.set(store, true);
  return found;
}

function parseJson(raw) {
  try { return JSON.parse(raw); }
  catch { return raw; }
}

function canonicalKey(key) {
  return JSON.stringify(key, Object.keys(key).sort());
}

export function oldFieldProblem(entry) {
  const fields = entry.fields.length ? entry.fields.slice(0, 4).join(", ") : entry.tbl;
  return problemOf(
    "old",
    "this operation depends on newer {table} fields ({fields}); upgrade Swarm before continuing",
    { table: entry.tbl, fields },
    { next: "swarm update" }
  );
}

function mustUnderstandFields(cols) {
  const raw = cols.get("mustUnderstand") ?? cols.get("$mustUnderstand");
  if (!raw) return null;
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw === "string" && raw.trim()) return [raw.trim()];
  if (raw === true) return [...cols.keys()].filter(k => k !== "mustUnderstand" && k !== "$mustUnderstand");
  return null;
}

function rowOf(hub, tbl, keyObj) {
  const table = hub.tables?.[tbl];
  if (!table || !keyObj) return null;
  if (Object.hasOwn(keyObj, table.key)) {
    try { return table.get(keyObj[table.key]) ?? null; }
    catch { return null; }
  }
  return null;
}

function addToMapSet(map, key, value) {
  let list = map.get(key);
  if (!list) map.set(key, list = []);
  list.push(value);
}

function addPersonZone(map, person, zone, entry) {
  let zones = map.get(person);
  if (!zones) map.set(person, zones = new Map());
  if (!zones.has(zone)) zones.set(zone, entry);
}

export function criticalAside(hub) {
  if (!hub || "access" in hub || !asideExists(hub.store)) return null;
  const rawRows = hub.store.all("SELECT tbl, key, col, value FROM aside");
  if (!rawRows.length) return null;

  const grouped = new Map();
  for (const row of rawRows) {
    const id = row.tbl + "\0" + row.key;
    let bucket = grouped.get(id);
    if (!bucket) {
      bucket = { tbl: row.tbl, keyRaw: row.key, keyObj: parseJson(row.key), cols: new Map() };
      grouped.set(id, bucket);
    }
    bucket.cols.set(row.col, parseJson(row.value));
  }

  const state = {
    entries: [],
    global: null,
    globalWipe: null,
    globalWrite: null,
    persons: new Map(),
    devices: new Map(),
    programs: new Map(),
    invites: new Map(),
    posts: new Map(),
    personZones: new Map(),
    zones: new Map(),
    modules: new Map(),
    boards: new Map(),
    rows: new Map()
  };

  for (const item of grouped.values()) {
    const { tbl, keyRaw, keyObj, cols } = item;
    const known = Boolean(
      hub.tables?.[tbl] ||
      hub.ledger?.rows?.schemas?.has(tbl) ||
      hub.localLedger?.rows?.schemas?.has(tbl)
    );
    const explicit = mustUnderstandFields(cols);
    const activeCols = [...cols.entries()]
      .filter(([k, v]) => v !== null && v !== undefined && !( !known && keyObj && Object.hasOwn(keyObj, k) ))
      .map(([k]) => k);
    let fields = null;
    if (explicit?.length) {
      fields = explicit;
    } else if (CRITICAL_TABLES.has(tbl)) {
      if (activeCols.length || !known) fields = activeCols.length ? activeCols : [tbl];
    } else if (!known && CRITICAL_UNKNOWN_TABLE.test(tbl)) {
      fields = activeCols.length ? activeCols : [tbl];
    }
    if (!fields) continue;

    const entry = { tbl, keyRaw, keyObj, fields };
    state.entries.push(entry);
    let tableRows = state.rows.get(tbl);
    if (!tableRows) state.rows.set(tbl, tableRows = new Map());
    tableRows.set(keyRaw, entry);

    const k = keyObj && typeof keyObj === "object" ? keyObj : {};
    if (tbl === "person") {
      const p = k.id ?? k.person ?? k.name;
      if (p) state.persons.set(p, entry);
      else state.global ??= entry;
    } else if (tbl === "device") {
      const d = k.id ?? k.device;
      if (d) state.devices.set(d, entry);
      else state.global ??= entry;
    } else if (tbl === "program") {
      const p = k.name ?? k.id;
      if (p) state.programs.set(p, entry);
      addToMapSet(state.modules, "surface", entry);
    } else if (tbl === "invite") {
      if (k.id) state.invites.set(k.id, entry);
      addToMapSet(state.modules, "member", entry);
    } else if (tbl === "post") {
      const row = rowOf(hub, "post", k);
      if (row?.session) state.posts.set(row.session, entry);
      if (row?.zone && row.zone !== "*") state.zones.set(row.zone, entry);
      else if (!row?.session) state.global ??= entry;
      addToMapSet(state.modules, "post", entry);
    } else if (tbl === "granted") {
      const p = k.person, z = k.zone;
      if (p && z && z !== "*") addPersonZone(state.personZones, p, z, entry);
      else if (p) state.persons.set(p, entry);
      else state.global ??= entry;
    } else if (tbl === "zone") {
      const z = k.id ?? k.zone;
      if (z && z !== "*") state.zones.set(z, entry);
      else state.global ??= entry;
    } else if (tbl === "home") {
      const z = k.zone;
      if (z && z !== "*") state.zones.set(z, entry);
      else state.global ??= entry;
    } else if (tbl === "closing" || tbl === "closed") {
      state.global ??= entry;
    } else if (tbl === "wipe") {
      const row = rowOf(hub, "wipe", k);
      const z = row?.zone ?? cols.get("zone");
      if (z && z !== "*") state.zones.set(z, entry);
      else {
        state.global ??= entry;
        state.globalWipe ??= entry;
      }
    } else if (tbl === "halt") {
      const row = rowOf(hub, "halt", k);
      const scope = row?.scope ?? cols.get("scope");
      if (typeof scope === "string" && scope.startsWith("zone/")) state.zones.set(scope.slice(5), entry);
      else if (typeof scope === "string" && scope.startsWith("person/")) state.persons.set(scope.slice(7), entry);
      else state.globalWrite ??= entry;
    } else if (tbl === "checks") {
      const row = rowOf(hub, "checks", k);
      const z = row?.zone ?? cols.get("zone");
      if (z && z !== "*") state.zones.set(z, entry);
      addToMapSet(state.modules, "check", entry);
      addToMapSet(state.modules, "run", entry);
      addToMapSet(state.modules, "proof", entry);
    } else if (tbl === "env") {
      const row = rowOf(hub, "env", k);
      const z = row?.zone ?? cols.get("zone");
      if (z && z !== "*") state.zones.set(z, entry);
      addToMapSet(state.modules, "env", entry);
      addToMapSet(state.modules, "run", entry);
    } else if (tbl === "type") {
      const scope = k.scope, board = k.board;
      if (scope && scope !== "*" && hub.tables?.zone?.get(scope)) state.zones.set(scope, entry);
      addToMapSet(state.modules, "type", entry);
      if (board) {
        state.boards.set(board, entry);
        const mod = BOARD_MODULES[board];
        if (mod) addToMapSet(state.modules, mod, entry);
      }
    } else if (tbl === "consent") {
      addToMapSet(state.modules, "context", entry);
      addToMapSet(state.modules, "type", entry);
      addToMapSet(state.modules, "secret", entry);
    } else if (tbl === "quarantine") {
      if (k.who) {
        state.persons.set(k.who, entry);
        state.posts.set(k.who, entry);
      }
      addToMapSet(state.modules, "guard", entry);
    } else if (tbl === "ruleset" || tbl === "rule_use") {
      state.globalWrite ??= entry;
      addToMapSet(state.modules, "guard", entry);
    } else if (tbl === "secret") {
      addToMapSet(state.modules, "secret", entry);
      addToMapSet(state.modules, "run", entry);
      addToMapSet(state.modules, "env", entry);
    } else {
      const row = known ? rowOf(hub, tbl, k) : null;
      const z = k.zone ?? cols.get("zone") ?? row?.zone;
      const p = k.person ?? cols.get("person") ?? row?.person;
      if (z && z !== "*") state.zones.set(z, entry);
      else if (p) state.persons.set(p, entry);
      else state.global ??= entry;
    }
  }

  return state.entries.length ? state : null;
}

export function criticalRowAside(store, tbl, key) {
  if (!asideExists(store)) return null;
  const keyRaw = canonicalKey(key);
  const rows = store.all("SELECT col, value FROM aside WHERE tbl=? AND key=?", tbl, keyRaw);
  if (!rows.length) return null;
  const cols = new Map(rows.map(r => [r.col, parseJson(r.value)]));
  const explicit = mustUnderstandFields(cols);
  const activeCols = [...cols.entries()].filter(([, v]) => v !== null && v !== undefined).map(([k]) => k);
  if (explicit?.length) return { tbl, keyRaw, keyObj: key, fields: explicit };
  if (CRITICAL_TABLES.has(tbl) && activeCols.length) return { tbl, keyRaw, keyObj: key, fields: activeCols };
  return null;
}

export function blockedZonesFor(blocks, tree, person) {
  if (!blocks) return null;
  const direct = new Map();
  for (const [z, entry] of blocks.zones) direct.set(z, entry);
  if (person && person !== "user") {
    const pz = blocks.personZones.get(person);
    if (pz) for (const [z, entry] of pz) if (!direct.has(z)) direct.set(z, entry);
  }
  if (!direct.size) return null;
  const blocked = new Map(direct);
  if (tree) {
    for (const [id, row] of tree) {
      if (blocked.has(id)) continue;
      let cur = row.parent;
      const seen = new Set([id]);
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        if (direct.has(cur)) {
          blocked.set(id, direct.get(cur));
          break;
        }
        const parentRow = tree.get(cur);
        if (!parentRow || parentRow.isolated) break;
        cur = parentRow.parent;
      }
    }
  }
  return blocked;
}

export function checkOpAside(hub, fn, scope, { args = {}, place, isWrite = false, name } = {}) {
  const opName = name ?? fn?.name ?? "";
  if (UPGRADE_SAFE_OPS.has(opName) || UPGRADE_SAFE_OPS.has(fn?.command)) return;
  if (scope?.callerBlock) throw oldFieldProblem(scope.callerBlock);
  const blocks = scope?.criticalBlocks ?? criticalAside(hub);
  if (!blocks) return;
  if (blocks.global) throw oldFieldProblem(blocks.global);
  if (isWrite && blocks.globalWrite) throw oldFieldProblem(blocks.globalWrite);

  const zones = scope?.blockedZones;
  if (zones?.size) {
    const candidates = [place, args.zone].flat().filter(z => typeof z === "string" && z && z !== "*");
    for (const z of candidates) {
      if (zones.has(z)) throw oldFieldProblem(zones.get(z));
    }
    if (isWrite && place === "*" && blocks.zones.size && fn?.module === "zone") {
      throw oldFieldProblem(blocks.zones.values().next().value);
    }
  }

  if (fn?.module && blocks.modules.has(fn.module)) {
    const entries = blocks.modules.get(fn.module);
    const targetZones = [place, args.zone].flat().filter(z => typeof z === "string" && z && z !== "*");
    for (const entry of entries) {
      if (entry.tbl === "program" && !opName.startsWith("program.")) continue;
      if (entry.tbl === "invite" && !opName.startsWith("member.invite") && !opName.startsWith("member.join") && opName !== "invites") continue;
      if (entry.tbl === "type" && fn.module !== "type" && !isWrite) continue;
      if (targetZones.length && entry.tbl === "checks") {
        const row = rowOf(hub, "checks", entry.keyObj);
        if (row?.zone && !targetZones.includes(row.zone)) continue;
      }
      if (targetZones.length && entry.tbl === "env") {
        const row = rowOf(hub, "env", entry.keyObj);
        if (row?.zone && !targetZones.includes(row.zone)) continue;
      }
      throw oldFieldProblem(entry);
    }
  }

  if (isWrite && fn?.module === "member" && args.name) {
    const pz = blocks.personZones.get(args.name);
    if (pz) {
      const targetZones = [place, args.zone].flat().filter(z => typeof z === "string" && z);
      for (const z of targetZones) if (pz.has(z)) throw oldFieldProblem(pz.get(z));
    }
    if (blocks.persons.has(args.name)) throw oldFieldProblem(blocks.persons.get(args.name));
  }
}
