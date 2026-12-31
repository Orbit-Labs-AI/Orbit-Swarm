import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fields, fill, object, own, refuse } from "./fields.mjs";
import { allocate, current, dependencies, leading, paired, insert, readEvidence, refOf, scopes } from "./storage.mjs";
import { play } from "./try.mjs";
import { declaration, expressions, merge, take } from "./options.mjs";

const registries = new WeakMap(), caches = new WeakMap();
const environment = new Set(["setup","services","image","net","sources","secrets","read","vars","from","keeps","tools","lfs","submodules"]);
const nameOf = /^[a-z][a-z0-9-]{0,31}$/;
const common = new Set(["board","id","title","zh","about","differs","base","abstract","fields","rules","line","cases","format"]);
export function registry(hub) {
  hub = hub.modules ?? hub;
  if (!registries.has(hub)) registries.set(hub, { boards: new Map(), external: new Map() });
  return registries.get(hub);
}

export function expose(hub, key, provider) {
  const { external } = registry(hub);
  if (external.has(key)) {
    if (external.get(key) === provider) return;
    refuse("two boards declare " + key);
  }
  external.set(key, provider);
}

export function board(hub, name, spec) {
  const { boards } = registry(hub);
  if (spec === undefined) return boards.get(name);
  if (!nameOf.test(name) || boards.has(name)) refuse("invalid or duplicate board " + name);
  const keys = Object.fromEntries(Object.entries(spec.keys ?? {}).map(([k, d]) => [k, declaration(name + "." + k, d)]));
  for (const [letter, provider] of Object.entries(spec.public ?? {})) expose(hub, letter, provider);
  boards.set(name, { ...spec, name, keys, facts: spec.facts ?? {}, program: new Map() });
  if (registry(hub).ready && !hub.access) ready(hub);
}

function filesOf(conf) {
  const fromFolder = conf.folder
    ? readdirSync(conf.folder instanceof URL ? fileURLToPath(conf.folder) : conf.folder)
        .filter(f => f.endsWith(".json")).sort()
        .map(file => JSON.parse(readFileSync(join(conf.folder instanceof URL ? fileURLToPath(conf.folder) : conf.folder, file), "utf8")))
    : [];
  if (!conf.builtins) return fromFolder;
  if (!fromFolder.length) return conf.builtins;
  const seen = new Set(fromFolder.map(file => file.id));
  return [...fromFolder, ...conf.builtins.filter(file => !seen.has(file.id))];
}
function configure(hub, name, visiting = new Set()) {
  const conf = registry(hub).boards.get(name) ?? refuse("there is no board " + name, "missing");
  if (conf.loaded) return conf;
  if (visiting.has(name)) refuse("circular board dependency " + name);
  visiting.add(name);
  for (const d of Object.values(conf.keys)) if (d.kin) configure(hub, d.kin, visiting);
  const files = new Map();
  for (const file of filesOf(conf)) {
    if (file.board !== name) refuse(file.id + " belongs to board " + name);
    if (files.has(file.id)) refuse("duplicate type " + file.id);
    files.set(file.id, file);
  }
  const program = new Map();
  function add(id, path = []) {
    if (program.has(id)) return program.get(id);
    if (path.includes(id)) refuse("circular base " + id);
    if (path.length >= 5) refuse("five levels are the most: " + path.join(", "));
    const body = files.get(id) ?? refuse("there is no " + name + " type " + id);
    const base = body.base ? add(body.base.replace(/^:/,""), [...path,id]) : undefined;
    const type = build(hub, body, base, { program: true });
    program.set(id, type);
    return type;
  }
  for (const id of files.keys()) add(id);
  conf.program = program;
  conf.loaded = true;
  visiting.delete(name);
  return conf;
}

function definitionOf(body) {
  const { cases: _cases, ...rest } = body;
  return rest;
}

function compatCases(body) {
  if (!Array.isArray(body.cases)) return body;
  const kept = body.cases.filter(c => c && c.then !== "accepted" && !own(c, "take"));
  if (kept.length === body.cases.length) return body;
  const next = { ...body };
  if (kept.length) next.cases = kept;
  else delete next.cases;
  return next;
}

function orderedBoards(boards) {
  const seen = new Set(), out = [];
  const visit = name => {
    if (seen.has(name)) return;
    seen.add(name);
    const conf = boards.get(name);
    if (!conf) return;
    for (const d of Object.values(conf.keys)) if (d.kin) visit(d.kin);
    out.push(conf);
  };
  for (const name of boards.keys()) visit(name);
  return out;
}

const programSync = new WeakMap();
const NOOP = Symbol("type.program.noop");

function storedType(hub, boardName, id) {
  const depRow = current(hub, boardName, "", id);
  if (!depRow) return undefined;
  const dep = restoreType(hub, depRow, undefined, new Set());
  return dep.aside ? undefined : dep;
}

function inspectProgram(hub, type, lookup) {
  const row = current(hub, type.board, "", type.id);
  const parent = type.parent ? (storedType(hub, type.board, type.parent.id) ?? type.parent) : undefined;
  if (!row) return { action: "add", row, parent };
  if (row.by !== "program") return { action: "clash", row, parent };
  let storedBody = null, storedDeps = [];
  try { storedBody = JSON.parse(row.body); } catch {}
  try { storedDeps = JSON.parse(row.dependencies ?? "[]"); } catch {}
  const defChanged = !storedBody || canonical(definitionOf(storedBody)) !== canonical(definitionOf(type.body));
  const baseChanged = Boolean(parent && (row.parentDigest !== parent.digest || row.based !== parent.v));
  const depChanged = dependencies(type).some(d => {
    const dep = lookup(d.board, d.name);
    const cur = Array.isArray(storedDeps) && storedDeps.find(x => x.board === d.board && x.name === d.name);
    return Boolean(dep && (!cur || cur.digest !== dep.digest || cur.pin !== (":" + dep.id + "@" + dep.v)));
  });
  return { action: defChanged || baseChanged || depChanged ? "upgrade" : "same", row, parent };
}

export function needsProgramSync(hub) {
  const store = registry(hub);
  if (!store.ready || !hub.tables?.type) return false;
  const lookup = (boardName, id) => storedType(hub, boardName, id) ?? store.boards.get(boardName)?.program.get(id);
  for (const conf of orderedBoards(store.boards)) for (const type of conf.program.values()) {
    if (inspectProgram(hub, type, lookup).action !== "same") return true;
  }
  return false;
}

function writeProgramTypes(hub) {
  const store = registry(hub);
  const hadStored = Boolean(hub.store.value("SELECT 1 FROM type LIMIT 1"));
  const lookup = (boardName, id) => storedType(hub, boardName, id) ?? store.boards.get(boardName)?.program.get(id);
  let changed = false;
  for (const conf of orderedBoards(store.boards)) for (const type of conf.program.values()) {
    const { action, row, parent } = inspectProgram(hub, type, lookup);
    if (action === "same") continue;
    if (action === "clash") refuse("program type conflicts with " + type.id, "clash");
    if (action === "add") {
      const body = hadStored ? compatCases(type.body) : type.body;
      const staleBase = Boolean(parent && (parent.digest !== type.parent?.digest || parent.v !== type.parent?.v));
      const staleDep = dependencies(type).some(d => {
        const dep = lookup(d.board, d.name);
        return dep && (dep.digest !== d.digest || (":" + dep.id + "@" + dep.v) !== d.pin);
      });
      const built = body !== type.body || staleBase || staleDep ? build(hub, body, parent, { program: true, lookup }) : type;
      insert(hub, built, { state: "valid", origin: "program" });
      changed = true;
    } else {
      const v = allocate(hub, type.board, "", type.id);
      const built = build(hub, compatCases(type.body), parent, { program: true, v, lookup });
      insert(hub, built, { state: "valid", prior: row.version, origin: "program" });
      changed = true;
    }
  }
  return changed;
}

function canSyncProgram(hub) {
  return Boolean(
    registry(hub).ready && hub.tables?.type && hub.ledger && hub.live?.helm
    && !hub.store.readOnly && !hub.closing && !hub.live.restarting && !hub.live.successor
    && !hub.ledger.picture?.dirty && hub.ledger.seq(hub.ledger.seed) > 0 && leading(hub)
  );
}

// On a paired cluster, only the confirmed leader writes built-in program type additions/upgrades,
// always through helm.propose so every peer applies the same *1 group line and timestamps.
export function syncProgram(hub) {
  if (!canSyncProgram(hub) || !needsProgramSync(hub)) return;
  let state = programSync.get(hub);
  if (!state) programSync.set(hub, state = { running: false, tries: 0 });
  if (state.running) return;
  hub.later("type.program", 0, async () => {
    if (state.running || !canSyncProgram(hub) || !needsProgramSync(hub)) return;
    state.running = true;
    try {
      await hub.live.helm.propose(() => {
        if (!writeProgramTypes(hub)) throw NOOP;
      });
      state.tries = 0;
    } catch (error) {
      if (error === NOOP || hub.closing) {
        state.tries = 0;
        return;
      }
      if (error.name === "AbortError" || error.code === "away" || error.code === "maybe" || error.errcode === 5) {
        if (canSyncProgram(hub) && needsProgramSync(hub)) {
          const wait = Math.min(5000, 250 * 2 ** Math.min(4, state.tries++));
          hub.later("type.program", wait, () => syncProgram(hub));
        }
        return;
      }
      hub.fault("upgrading program types", error);
    } finally {
      state.running = false;
    }
  });
}

export function ready(hub) {
  const store = registry(hub);
  for (const name of store.boards.keys()) configure(hub, name);
  if (!hub.tables?.type) return;
  if (!hub.store.readOnly && leading(hub) && (!paired(hub) || hub.store.inTransaction)) {
    hub.tx(() => writeProgramTypes(hub));
  }
  store.ready = true;
  if (!hub.store.readOnly && paired(hub) && !hub.store.inTransaction && hub.ledger && hub.live?.helm) {
    syncProgram(hub);
  }
}

function freeze(x) {
  if (x && typeof x === "object" && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x)) freeze(v);
  }
  return x;
}
function canonical(x) {
  if (Array.isArray(x)) return "[" + x.map(canonical).join(",") + "]";
  if (object(x)) return "{" + Object.keys(x).sort().filter(k => x[k] !== undefined).map(k => JSON.stringify(k) + ":" + canonical(x[k])).join(",") + "}";
  return JSON.stringify(x);
}
export const digest = x => "sha256:" + createHash("sha256").update(canonical(x)).digest("hex");

function validate(file, base, program) {
  if (!object(file) || !nameOf.test(file.id ?? "")) refuse("invalid type id");
  if (Buffer.byteLength(JSON.stringify(file)) > 16384) refuse("a type file has at most 16 KB");
  for (const k of Object.keys(file)) if (!common.has(k)) refuse(file.id + ": there is no " + k);
  if (file.format !== undefined && file.format !== 1) refuse("this program reads type format 1");
  for (const [k,limit] of [["title",40],["about",200],["differs",300]]) {
    if (typeof file[k] !== "string" || !file[k].trim() || [...file[k]].length > limit) refuse(file.id + " needs " + k + " of at most " + limit + " characters");
  }
  for (const [k,limit] of [["line",4],["cases",30]]) if (own(file,k) && (!Array.isArray(file[k]) || file[k].length > limit)) refuse(file.id + " has at most " + limit + " " + k);
  if (own(file,"abstract") && typeof file.abstract !== "boolean") refuse(file.id + " needs a flag for abstract");
  if (!program && !base || base && base.board !== file.board) refuse(file.id + " needs a base of " + file.board);
  if (base?.chain.length >= 5) refuse("five levels are the most: " + base.chain.join(", "));
  if (own(file,"rules") && !object(file.rules)) refuse(file.id + " needs rules");
}

export function build(hub, input, base, { program = false, stored = false, scope = "", v = 1, by = "program", readers, outputs, preflight = false, lookup = (name, id) => get(hub, name, id) } = {}) {
  const file = structuredClone(input);
  validate(file, base, program);
  const trusted = Boolean(program || stored);
  const { boards, external } = registry(hub);
  const spec = boards.get(file.board) ?? refuse("there is no board " + file.board);
  const conf = spec.protected ? { ...spec, facts: { ...spec.facts, ...spec.protected(program ? file.id : base.program.id) } } : spec;
  const { id } = file, pin = scope + ":" + id + "@" + v;
  if (base?.chain.includes(pin)) refuse("circular base " + pin);
  const schema = fields(base?.fields, file.fields, id, { taken: Object.keys(conf.facts), readers, from: id, trusted });
  const rules = { ...base?.rules };
  const ctx = { file, schema, conf, readers, lookup, trusted };
  if (!base) for (const [k,d] of Object.entries(conf.keys)) {
    rules[k] = d;
    if (d.kin && d.value !== undefined) rules[k] = merge(d, undefined, { value: d.value }, k, ctx);
    if (d.type === "rule" && d.value !== undefined) rules[k] = merge(d, undefined, d.value, k, ctx);
  }
  for (const [key, change] of Object.entries(file.rules ?? {})) {
    if (!own(conf.keys,key)) refuse(id + ": the board " + file.board + " has no rule " + key);
    rules[key] = merge(conf.keys[key], rules[key], change, id + " " + key, ctx);
  }
  const chain = [...base?.chain ?? [], pin];
  const type = { ...file, v, scope, by, chain, fields: schema, rules, abstract: !!file.abstract, aside: null,
    digest: digest(base ? { ...file, base: base.digest } : file), line: file.line ?? base?.line ?? [] };
  const { compiled, shape } = expressions(conf, type, external);
  const starts = Object.fromEntries(Object.entries(rules)
    .filter(([k,d]) => (d.starts || file.board === "env" && environment.has(k)) && d.value !== undefined)
    .map(([k,d]) => [k, d.kin ? { board: d.kin, value: d.value, starts: d.startsDigest } : d.value]));
  type.starts = Object.keys(starts).length ? digest(starts).slice(7) : null;
  type.launches = Object.values(rules).some(d => d.starts && (d.kin ? d.launches : Array.isArray(d.value) ? d.value.length :
    object(d.value) ? Object.keys(d.value).length : d.value != null && d.value !== false));
  Object.defineProperties(type, {
    body: { value: file },
    executable: { value: freeze(starts) },
    definition: { value: { replay: conf.replay, simulate: conf.simulate } },
    act: { value: conf.act },
    program: { value: program ? type : base.program },
    parent: { value: base },
    shape: { value: shape },
    is: { value: name => chain.some(link => link === name || link.split("@")[0] === (name.includes(":") ? name : ":" + name)) },
    fill: { value: (given, context) => fill(schema, given, context, id) },
    reply: { value: (given, outer, context) => fill(rules.reply?.value ?? {}, given, { ...context, outer }, "reply") },
    take: { value: (key, given, now) => {
      if (!own(rules,key)) refuse(id + ": the board " + file.board + " has no rule " + key);
      return take(rules[key], given, id + " " + key, lookup, now);
    } },
    rule: { value: (key, sub) => compiled.get(sub === undefined ? key : key + "." + sub) }
  });
  if (!preflight) play(type, outputs, { trusted });
  freeze(file);
  return freeze(type);
}

export function parseName(text, board, version) {
  const matched = /^(?:([a-z][\w-]*)\/)?(?:([\w.-]*):)?([a-z][a-z0-9-]{0,31})(?:@([1-9]\d*))?$/.exec(text);
  if (!matched || matched[1] && board && matched[1] !== board || matched[4] && version != null && Number(matched[4]) !== Number(version)) refuse("invalid type " + text);
  return { board: matched[1] ?? board, scope: matched[2], id: matched[3], v: matched[4] ? Number(matched[4]) : version == null ? undefined : Number(version) };
}

export function get(hub, name, text, version, { zone, digest: expected, read = false } = {}) {
  const parsed = parseName(text,name,version);
  const { id,scope,v } = parsed;
  const conf = configure(hub, parsed.board);
  const paths = scope === undefined ? scopes(zone) : [scope];
  const absent = () => refuse("there is no " + conf.name + " type " + text + " (swarm type list --board " + conf.name + ")", "missing");
  if (zone !== undefined && scope !== undefined && !scopes(zone).includes(scope)) absent();
  if (!hub.tables?.type || !registry(hub).ready) {
    const type = conf.program.get(id);
    if (scope || !type || v !== undefined && type.v !== v || expected && expected !== type.digest) absent();
    return type;
  }
  for (const path of paths) {
    const row = current(hub,conf.name,path,id,v);
    if (!row) continue;
    const type = restoreType(hub,row,expected,new Set());
    if (type.aside && v === undefined) refuse(id + " is set aside: " + type.aside,"old");
    return type;
  }
  if (read && zone === undefined && scope === undefined && !expected) {
    const rows = v === undefined
      ? hub.store.all("SELECT * FROM type WHERE board=? AND id=? AND state='valid' ORDER BY scope", conf.name, id)
      : hub.store.all("SELECT * FROM type WHERE board=? AND id=? AND version=? AND state IN ('valid','replaced','dropped') ORDER BY scope", conf.name, id, v);
    if (rows.length === 1) {
      const type = restoreType(hub, rows[0], expected, new Set());
      if (type.aside && v === undefined) refuse(id + " is set aside: " + type.aside, "old");
      return type;
    }
    if (rows.length > 1) {
      refuse("several " + conf.name + " types are called " + id + ": " + rows.map(r => (r.scope ? r.scope + ":" : ":") + r.id).join(", ") + "; name one or pass --zone", "usage");
    }
  }
  if (expected && v !== undefined && scope !== undefined) return aside({ board:conf.name,scope,id,version:v,digest:expected },"the exact version is unavailable");
  absent();
}

function aside(row, reason) {
  return Object.freeze({ board:row.board, id:row.id, scope:row.scope, v:row.version, digest:row.digest, aside:reason });
}
function matchesSaved(saved, row) {
  return saved.digest === row.digest && saved.body === row.body && saved.by === row.by &&
    saved.starts === row.starts && saved.dependencies === row.dependencies && saved.evidence === row.evidence;
}
function restoreType(hub,row,expected,path) {
  const key = refOf(row) + "@" + row.version;
  if (expected && expected !== row.digest) return aside(row,"the definition changed");
  if (path.has(key) || path.size >= 32) return aside(row,"invalid dependency chain");
  let cache = caches.get(hub);
  if (!row.base && (!row.dependencies || row.dependencies === "[]") && cache) {
    const saved = cache.get(key);
    if (saved && !saved.parent && !saved.bound.length && matchesSaved(saved, row)) {
      if (cache.size >= 400) { cache.delete(key); cache.set(key, saved); }
      return saved.type;
    }
  }
  path.add(key);
  try {
    const resolve = (name, pin, digest) => {
      const ref = parseName(pin,name);
      const dep = current(hub,name,ref.scope,ref.id,ref.v);
      if (!dep || !scopes(row.scope).includes(ref.scope)) refuse("a pinned definition is unavailable");
      const type = restoreType(hub,dep,digest,path);
      if (type.aside) refuse("a pinned definition is unavailable");
      return type;
    };
    const parent = row.base ? resolve(row.board,row.base + "@" + row.based,row.parentDigest) : undefined;
    const deps = !row.dependencies || row.dependencies === "[]" ? [] : JSON.parse(row.dependencies);
    if (!Array.isArray(deps) || deps.some(d => !object(d))) refuse("invalid dependencies");
    const bound = deps.length ? deps.map(d => resolve(d.board,d.pin,d.digest)) : [];
    if (!cache) caches.set(hub, cache = new Map());
    const saved = cache.get(key);
    if (saved && matchesSaved(saved, row) && saved.parent === parent &&
        saved.bound.length === bound.length && bound.every((t,i) => t === saved.bound[i])) {
      if (cache.size >= 400) { cache.delete(key); cache.set(key, saved); }
      return saved.type;
    }
    const lookup = (board,name) => {
      const index = deps.findIndex(d => d.board === board && d.name === name);
      if (index < 0) refuse("unbound dependency");
      return bound[index];
    };
    const file = JSON.parse(row.body);
    if (!object(file) || file.board !== row.board || file.id !== row.id) refuse("incorrect identity");
    const type = build(hub,file,parent,{ program:row.by === "program" || !row.base, stored:true, scope:row.scope, v:row.version, by:row.by,
      lookup, outputs:readEvidence(row.evidence) });
    if (type.digest !== row.digest || type.starts !== row.starts) refuse("the definition changed");
    cache.set(key,{ digest:row.digest, body:row.body, by:row.by, starts:row.starts, dependencies:row.dependencies, evidence:row.evidence, parent, bound, type });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return type;
  } catch (error) {
    if (!(error instanceof SyntaxError) && !["missing","content","old"].includes(error.code) && !/^(?:rule,|a rule )/.test(error.message)) throw error;
    return aside(row,"this version or a required definition cannot be read");
  } finally { path.delete(key); }
}

export function unread(hub) {
  if (!hub.tables?.type) return [];
  return hub.store.all("SELECT * FROM type WHERE state IN ('valid','replaced','dropped')").map(row => restoreType(hub,row,undefined,new Set())).filter(t => t.aside);
}

export function list(hub, name, { zone, all = false } = {}) {
  if (!name) return [...registry(hub).boards.keys()].flatMap(k => list(hub,k,{ zone,all }));
  const conf = configure(hub,name);
  if (!hub.tables?.type || !registry(hub).ready) return [...conf.program.values()];
  const rows = hub.store.all("SELECT * FROM type WHERE board=? AND state='valid' ORDER BY scope,id",name);
  return rows.filter(row => zone === undefined || scopes(zone).includes(row.scope)).map(row => restoreType(hub,row,undefined,new Set()))
    .filter(t => all || !t.aside);
}
