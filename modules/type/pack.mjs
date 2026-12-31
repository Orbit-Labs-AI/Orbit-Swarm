import { consent, preview } from "../context/consent.mjs";
import { object, refuse } from "./fields.mjs";
import { digest, get, parseName, registry } from "./registry.mjs";
import { dependencies } from "./storage.mjs";

export const label = type => type.board + "/" + (type.scope ? type.scope + ":" : "") + type.id;
export function resolve(hub, text, zone, { read = false } = {}) {
  const { board, id, v } = parseName(text);
  if (board) return get(hub,board,text,v,{ zone, read });
  const matches = [];
  for (const name of registry(hub).boards.keys()) {
    try { matches.push(get(hub,name,text,v,{ zone, read })); }
    catch (error) { if (error.code !== "missing") throw error; }
  }
  if (!matches.length) refuse("there is no type " + text,"missing");
  if (matches.length !== 1) refuse(id + " is a type of " + matches.map(t => t.board).join(", ") + ": say " + label(matches[0]),"unknown");
  return matches[0];
}

export function collect(hub, root) {
  const files = [], digests = {}, needs = [], seen = new Set();
  function add(type) {
    if (type.aside) refuse("a required type is unavailable");
    const key = type.board + "/" + type.id;
    if (seen.has(key)) {
      if (digests[key] !== type.digest) refuse("two meanings for " + key,"clash");
      return;
    }
    seen.add(key);
    digests[key] = type.digest;
    if (type.program === type) { needs.push(key); return; }
    if (type.parent) add(type.parent);
    for (const dep of dependencies(type)) add(get(hub,dep.board,dep.pin,undefined,{ digest:dep.digest }));
    files.push(type.body);
  }
  add(root);
  return { format:1, pack:label(root), at:hub.now(), types:files, digests, needs };
}

function mapReferences(file, names, conf, prefix) {
  const rename = (board, ref) => {
    const { id } = parseName(ref, board);
    return names.has(board + "/" + id) ? prefix + id : ":" + id;
  };
  const next = structuredClone(file);
  next.id = prefix + file.id;
  const base = parseName(file.base,file.board);
  next.base = !prefix && base.scope === undefined && base.v === undefined ? file.base : rename(file.board,file.base);
  for (const [key, value] of Object.entries(next.rules ?? {})) {
    const kin = conf.keys[key]?.kin;
    if (!kin) continue;
    if (object(value)) value.value = rename(kin,value.value);
    else next.rules[key] = rename(kin,value);
  }
  return next;
}
export function packFiles(hub,pack,prefix = "") {
  if (pack.format !== 1 || !Array.isArray(pack.types) || !object(pack.digests) || pack.types.length > 200) refuse("invalid type pack");
  if (prefix && !/^[a-z][a-z0-9-]*$/.test(prefix)) refuse("invalid prefix");
  const entries = new Map();
  for (const file of pack.types) {
    if (!object(file) || typeof file.board !== "string" || typeof file.id !== "string" || typeof file.base !== "string")
      refuse("invalid type pack");
    const conf = registry(hub).boards.get(file.board) ?? refuse("there is no board " + file.board);
    const key = file.board + "/" + file.id;
    if (entries.has(key)) refuse("the same type occurs twice");
    entries.set(key, { key, file, conf });
  }
  const names = new Set(entries.keys());
  const depsOf = key => {
    const { file, conf } = entries.get(key);
    const deps = [];
    const baseKey = file.board + "/" + parseName(file.base,file.board).id;
    if (entries.has(baseKey)) deps.push(baseKey);
    for (const [ruleKey, value] of Object.entries(file.rules ?? {})) {
      const kin = conf.keys[ruleKey]?.kin;
      if (!kin) continue;
      const ref = object(value) ? value.value : value;
      if (typeof ref !== "string") continue;
      const depKey = kin + "/" + parseName(ref,kin).id;
      if (entries.has(depKey) && !deps.includes(depKey)) deps.push(depKey);
    }
    return deps;
  };
  const state = new Map(), ordered = [];
  const visit = (key, trail) => {
    const cur = state.get(key) ?? 0;
    if (cur === 2) return;
    if (cur === 1) {
      const cycle = [...trail.slice(trail.indexOf(key)), key];
      refuse("type pack has a dependency cycle: " + cycle.join(" -> "), "usage");
    }
    state.set(key, 1);
    trail.push(key);
    for (const dep of depsOf(key)) visit(dep, trail);
    trail.pop();
    state.set(key, 2);
    ordered.push(entries.get(key));
  };
  for (const key of entries.keys()) visit(key, []);
  const files = [];
  for (const { key, file, conf } of ordered) {
    const base = file.board + "/" + parseName(file.base,file.board).id, expected = pack.digests[base];
    if (!expected || pack.digests[key] !== digest({ ...file, base:expected })) refuse("wrong digest for " + key);
    files.push(mapReferences(file,names,conf,prefix));
  }
  return { names, files };
}
export function unpack(hub,pack,options,caller,actions) {
  const { names, files } = packFiles(hub,pack,options.prefix ?? "");
  return hub.tx(() => {
    const baseDiffs = [];
    for (const [name,expected] of Object.entries(pack.digests)) if (!names.has(name)) {
      const { board,id } = parseName(name);
      const type = get(hub,board,":" + id);
      if (type.program !== type) refuse("program base differs: " + name,"clash");
      if (type.digest !== expected) {
        baseDiffs.push({ type: name, packDigest: expected, localDigest: type.digest, localVersion: type.v });
      }
    }
    const extra = new Map(), added = [];
    for (const [index,file] of files.entries()) {
      const row = actions.add(hub,file,{ ...options,...options.packOutputs?.get(index),extra,next:!!options.next },caller);
      added.push(row);
    }
    const notes = baseDiffs.map(d =>
      `Built-in base ${d.type} differs from the pack (local v${d.localVersion}); examples were re-checked against the local base.`
    );
    return { types:added, ...(baseDiffs.length ? { baseDiffs, notes } : {}) };
  });
}

export function allow(hub, { type:ref, no = false, confirmed, ticket }, caller) {
  const type = resolve(hub,ref,caller.zone);
  if (type.aside || !type.starts) refuse("this type has nothing to allow");
  const name = label(type), part = { name, digest:type.starts, secrets:type.rules.secrets?.value, no, confirmed, ticket };
  if (!confirmed && !ticket) return { ...preview(hub,caller,part), actions:type.executable };
  const answer = consent(hub,caller,part);
  hub.emit("type.allowed",{ by:caller.name, data:{ board:type.board, scope:type.scope, id:type.id, starts:type.starts, person:caller.person, no } });
  return answer;
}
