import { leads } from "./hub.mjs";
import { access, allows, fail, isBoundedScope, may, placeOf } from "./rights.mjs";

const words = new Set(["all", "lead", "me", "here", "user", "hub"]);
const deny = (text, status = 403) => { throw fail(status, text); };
const live = s => s && s.ended == null && !s.after;
export const leadOf = hub => hub.tables.session.first("WHERE role = 'lead' AND zone IS NULL AND coalesce(boundary,'')='' AND ended IS NULL AND after IS NULL ORDER BY since DESC");
export function chiefOf(hub, zone) {
  if (hub.modules.post?.standIn && zone) {
    const { name } = hub.modules.post.standIn(hub, zone);
    return name ? hub.tables.session.get(name) : undefined;
  }
  for (let id = zone; id; id = id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : "") {
    const chief = hub.tables.zone.get(id)?.chief;
    if (chief) {
      const reader = successor(hub, chief);
      if (reader) return reader;
    }
  }
  return leadOf(hub);
}

function successor(hub, name) {
  if (!name) return undefined;
  if (hub.modules.post?.lineage) {
    const lin = hub.modules.post.lineage(hub, name);
    if (lin.conflict) deny(`lineage @${lin.root} has multiple active sessions; reconcile before routing`, 409);
    if (lin.current) {
      const tip = hub.tables.session.get(lin.current);
      if (live(tip)) return tip;
    }
    if (lin.sessions.length) return undefined;
  }
  const seen = new Set();
  for (let s = hub.tables.session.get(name); s && !seen.has(s.name); s = s.after && hub.tables.session.get(s.after)) {
    if (live(s)) return s;
    seen.add(s.name);
  }
}

export function heir(hub, s) {
  const next = successor(hub, s.name);
  if (next) return next;
  const work = s.task && hub.tables.task.get(s.task);
  return successor(hub, work?.owner) ?? chiefOf(hub, s.zone);
}

export function parse(address) {
  const match = /^@([A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)*|\*)(?:\/([A-Za-z][\w-]*|\*))?$/.exec(address);
  const [, name, role] = match ?? [];
  if (!name || name === "*" && (!role || role === "*") || role && (words.has(name) && name !== "here" || /^T\d+$/.test(name)))
    deny(`invalid address ${address}: use @name, @zone/role or @T12`, 400);
  return role ? { zone: name, role } : /^T\d+$/.test(name) ? { task: Number(name.slice(1)) } : { name };
}

export function taken(hub, name) {
  if (words.has(name) || /^T\d+$/.test(name)) return "word";
  if (hub.tables.zone.get(name)) return "zone";
  if (hub.tables.session.get(name)) return "agent";
  if (hub.tables.person?.get(name)) return "person";
}

export function boundary(hub, id) {
  for (let zone = id; zone; zone = zone.includes(".") ? zone.slice(0, zone.lastIndexOf(".")) : "") {
    if (hub.tables.zone.get(zone)?.isolated) return zone;
  }
}

export function granted(hub, who, right, place) {
  if (who?.role === "hub") return true;
  if (hub.access || isBoundedScope(who) || who?.person && who.trust) return may(hub, who, right, place);
  return hub.modules.rights?.may?.(hub, who, right, place);
}

export function canReceive(hub, name, zone, files) {
  if (name === "guest" && !zone) return false;
  if (!zone && !files?.length || ["user", "hub"].includes(name)) return true;
  if (name === "@lead") return !boundary(hub, zone);
  const s = hub.tables.session.get(name);
  if (s?.ended != null || s?.after) return false;
  if (s && !s.person && !s.end && !files?.length &&
      (s.boundary || boundary(hub, s.zone)) === boundary(hub, zone)) return true;
  const who = participant(hub, name);
  if (!who) return false;
  try {
    const rights = access(hub, who);
    if (zone && !allows(rights, "see", zone)) return false;
    return !files?.length || files.every(ref => {
      const file = hub.tables.artifact.get(Number(ref.slice(1).split("@", 1)[0]));
      return file && !file.gone && !file.held && allows(rights, "see", placeOf(file));
    });
  } catch (error) {
    if (error.status !== 403) throw error;
    return false;
  }
}

export function participant(hub, name) {
  if (name === "guest") return { name, person: name, trust: "outside" };
  if (name === "user" || name === "hub") return { name: "user", person: "user", trust: "own", role: "user" };
  const s = hub.tables.session.get(name);
  if (s) return { name, person: s.person || "user", end: s.end ?? undefined, trust: s.person && s.person !== "user" ? "member" : "swarm" };
  if (hub.tables.person?.get(name)) return { name, person: name, trust: "member" };
}

function allowed(hub, caller, session, right = "say") {
  if (["user", "hub"].includes(session.name)) return true;
  const place = session.zone || session.boundary;
  if (place) {
    const ok = granted(hub, caller, right, place);
    if (ok != null) return ok;
  }
  return !place && session.role === "lead" || leads(caller) || boundary(hub, caller.zone) === boundary(hub, place);
}

function members(hub, zone, role) {
  if (hub.modules.post?.members) return hub.modules.post.members(hub, zone, { below: true, role })
    .map(s => typeof s === "string" ? hub.tables.session.get(s) : s).filter(live);
  return hub.tables.session.all("WHERE ended IS NULL AND after IS NULL").filter(s =>
    (zone === "*" || s.zone === zone || s.zone?.startsWith(zone + ".")) && (!role || s.role === role));
}

export function addresses(hub, q = "", caller) {
  const rows = hub.tables.session.all("WHERE ended IS NULL AND after IS NULL").filter(s => allowed(hub, caller, s))
    .map(s => ({ address: "@" + s.name, title: s.title ?? s.name, readers: 1 }));
  const listed = new Set(rows.map(r => r.address));
  const addPerson = (id, title) => {
    const address = "@" + id;
    if (!id || id === caller?.name || listed.has(address)) return;
    listed.add(address);
    rows.push({ address, title: title ?? id, readers: 1 });
  };
  const outside = caller?.name === "guest" || caller?.person === "guest" || caller?.trust === "outside";
  if (!outside) {
    if (caller?.name !== "user" && !caller?.owner) addPerson("user", "user");
    if (typeof hub.tables.person?.all === "function") {
      const iso = boundary(hub, caller?.zone);
      const memberDirect = !hub.access && caller?.trust === "member" && !leads(caller) && hub.tables.granted;
      const myZones = memberDirect
        ? new Set(hub.tables.granted.all("WHERE person=? AND (until IS NULL OR until>?)", caller.person ?? caller.name, hub.now()).map(g => g.zone))
        : null;
      const seesPerson = id => {
        if (iso && !canReceive(hub, id, iso)) return false;
        if (!memberDirect) return true;
        if (myZones.has("*")) return true;
        return hub.tables.granted.all("WHERE person=? AND (until IS NULL OR until>?)", id, hub.now())
          .some(g => g.zone === "*" || myZones.has(g.zone));
      };
      const addAddress = (address, title, readers) => {
        if (!address || listed.has(address)) return;
        listed.add(address);
        rows.push({ address, title, readers });
      };
      for (const p of hub.tables.person.all("WHERE state='open' ORDER BY id")) {
        if (seesPerson(p.id)) addPerson(p.id, p.title);
        const agents = hub.tables.session.all("WHERE ended IS NULL AND after IS NULL AND (person=? OR substr(name,1,?)=?)", p.id, p.id.length + 1, p.id + "/")
          .filter(s => allowed(hub, caller, s));
        if (!agents.length) continue;
        addAddress("@" + p.id + "/*", p.title, agents.length);
        const names = new Set(agents.map(s => s.root ?? s.name));
        for (const name of names) addAddress("@" + p.id + "/" + name, p.title, 1);
      }
    }
  }
  for (const { id, title } of hub.tables.zone.all("WHERE state='open'")) {
    if (!allowed(hub, caller, { zone: id })) continue;
    const chief = chiefOf(hub, id);
    rows.push({ address: "@" + id, title, readers: chief && chief.name !== caller.name && allowed(hub, caller, chief) ? 1 : 0 });
    const group = members(hub, id).filter(s => allowed(hub, caller, s) && s.name !== caller.name);
    for (const role of new Set(["*", ...group.map(s => s.role)]))
      rows.push({ address: `@${id}/${role}`, title, readers: group.filter(s => role === "*" || s.role === role).length });
  }
  return rows.filter(row => row.address.includes(q));
}

export function readers(hub, address, caller) {
  const via = address.startsWith("@") ? address : "@" + address, { name, zone, task, role } = parse(via);
  const target = zone ?? name, place = target === "here" ? caller.zone : target;
  const { session } = hub.tables, direct = session.get(via.slice(1)), person = place && hub.tables.person?.get(place);
  function unknown() {
    let near = addresses(hub, via.slice(0, 3), caller).slice(0, 5).map(r => r.address);
    if (!near.length && via.length > 1) near = addresses(hub, via.slice(0, 2), caller).slice(0, 5).map(r => r.address);
    deny(`nobody is called ${via}${near.length ? "; near: " + near.join(", ") : ""}`, 404);
  }
  function requireWrite(s) {
    if (allowed(hub, caller, s)) return;
    if (!allowed(hub, caller, s, "see")) unknown();
    deny(`you may read ${s.zone} but not write to it`);
  }
  const personAgents = (id, segment) => {
    const all = session.all("WHERE person=?", id);
    if (segment === "*") return all.filter(live);
    const matches = all.filter(s => s.name === segment || s.root === segment || s.before === segment);
    const tips = new Map();
    for (const s of matches) {
      const tip = live(s) ? s : successor(hub, s.name);
      if (tip && live(tip) && (tip.person ?? null) === id) tips.set(tip.name, tip);
    }
    return [...tips.values()];
  };
  let found, fallback;
  if (name === "all") {
    if (!leads(caller)) deny("@all is for whoever leads the swarm");
    found = members(hub, "*").filter(s => !boundary(hub, s.zone) && allowed(hub, caller, s));
  } else if (name === "me") found = [caller];
  else if (name === "lead") found = [leadOf(hub)];
  else if (name === "user" || name === "hub" || name === "guest" || person && !zone) found = [{ name }];
  else if (direct) found = [heir(hub, direct)];
  else if (person && role === "*") {
    const owned = personAgents(place, "*");
    const named = members(hub, "*").filter(s => s.name.startsWith(place + "/"));
    found = [...new Map([...owned, ...named].map(s => [s.name, s])).values()].filter(s => allowed(hub, caller, s));
  } else if (person && role) {
    const owned = personAgents(place, role);
    if (!owned.length) unknown();
    found = owned;
  } else if (task != null) {
    const work = hub.tables.task.first("WHERE number = ?", task);
    if (work && allowed(hub, caller, work)) {
      found = [work.owner, work.verifier].map(id => successor(hub, id)).filter(Boolean);
      if (!found.length) found = [chiefOf(hub, work.zone)];
    }
  } else if (place && (place === "*" || hub.tables.zone.get(place) || place === caller.zone)) {
    if (place !== "*") requireWrite({ zone: place });
    found = role ? members(hub, place, role === "*" ? undefined : role).filter(s => allowed(hub, caller, s)) : [chiefOf(hub, place)];
    if (!found.length && role !== "*" && place !== "*") {
      found = [chiefOf(hub, place)];
      fallback = `no ${role} in ${place}; sent to its lead`;
    }
  }
  if (!found) unknown();
  const result = new Map();
  for (const s of found) {
    if (s?.name === caller.name && name !== "me") continue;
    if (s) requireWrite(s);
    const iso = place && place !== "*" ? boundary(hub, place) : null;
    const targetVia = fallback ? (s ? "@" + place : "@lead") : via;
    if (!s && iso) {
      result.set("user", { name: "user", via: fallback ? "@" + place : via, isolatedLeaderless: place, ...(fallback && { fallback }) });
      continue;
    }
    const reader = s?.name ?? "@lead";
    result.set(reader, { name: reader, via: targetVia, ...(fallback && { fallback }) });
  }
  return [...result.values()];
}

export const holds = (hub, address, name) => readers(hub, address, { name: "hub", role: "hub" })
  .some(r => r.name === name && !r.fallback);

export function route(hub, caller, to, { zone, task, earlier } = {}) {
  const targets = new Set(), found = new Map(), isolated = new Set();
  const check = id => {
    const root = boundary(hub, id);
    if (root) isolated.add(root);
  };
  const work = task && (/^T\d+$/.test(task) ? hub.tables.task.first("WHERE number = ?", Number(task.slice(1))) : hub.tables.task.get(task));
  const workZone = work && allowed(hub, caller, work, "see") ? work.zone : undefined;
  // "@here" is where the message stands, not where its sender happens to sit.
  const here = zone ?? earlier?.zone ?? workZone ?? caller.zone;
  for (const given of to) {
    const via = here ? given.replace(/^@here(?=\/|$)/, "@" + here) : given;
    const target = via.slice(1).split("/")[0];
    const place = target === "here" ? caller.zone : /^T\d+$/.test(target)
      ? hub.tables.task.first("WHERE number = ?", Number(target.slice(1)))?.zone : hub.tables.zone.get(target)?.id;
    if (place) targets.add(place);
    check(place);
    for (const r of readers(hub, via, caller)) {
      check(hub.tables.session.get(r.name)?.zone);
      if (!found.has(r.name)) found.set(r.name, r);
    }
  }
  const specified = [zone, work?.zone, earlier?.zone].filter(Boolean);
  for (const id of [...specified, caller.zone]) check(id);
  const [locked] = isolated;
  if (locked) {
    const outside = [...found.keys()].some(name => !canReceive(hub, name, locked));
    if (outside || [...specified, ...targets].some(id => boundary(hub, id) !== locked) || isolated.size > 1)
      deny("that zone is isolated: write to it alone");
  }
  return { found: [...found.values()], zone: locked ?? earlier?.zone ?? zone ?? work?.zone ?? caller.zone ?? (targets.size === 1 ? [...targets][0] : undefined) };
}

export function destinations(to = [], body = "") {
  const addresses = new Set(to.map(a => a.startsWith("@") ? a : "@" + a));
  let head = 0;
  for (const match of body.matchAll(/@[\w.*\/-]+(?=$|[\s,，、:：])[\s,，、:：]*/gy)) {
    addresses.add(match[0].trim().replace(/[,，、:：]+$/, ""));
    head += match[0].length;
  }
  return { addresses: [...addresses], head };
}
