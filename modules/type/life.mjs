import { isDeepStrictEqual } from "node:util";
import { route } from "../../core/address.mjs";
import { may } from "../../core/rights.mjs";
import { build, get, parseName, registry } from "./registry.mjs";
import { allocate, activate, current, dependencies, identity, insert, leading, proposal, readEvidence, refOf } from "./storage.mjs";
import { object, refuse } from "./fields.mjs";
import { draw } from "./draw.mjs";

export function estimate({ readers, most = 1, every, back }) {
  if (!Number.isSafeInteger(readers) || readers < 0) return Infinity;
  return 300 * (every ? most : 1) * readers * (back === "often" ? readers : 1);
}
function open(hub,scope) {
  if (!hub.dry && !leading(hub)) refuse("the leading hub is away and types are numbered there; --dry and type try work here","away");
  if (scope && hub.tables.zone?.get(scope)?.state !== "open") refuse("unavailable","missing");
}
function event(hub,kind,row,by) {
  const { board, id, scope, version } = row;
  const data = { board, scope, id, version, zone:scope || null };
  if (kind === "added") { data.base = row.base; data.before = row.prior; }
  hub.emit("type." + kind,{ ref:refOf(row), zone:scope || null, data, by });
  hub.count?.("type." + kind, 1, { zone: scope || undefined });
}
function result(row,state = row.state) {
  const { board,scope,id,version:v,digest } = row;
  return { board,scope,id,v,digest,state };
}
function differingKeys(prior, file) {
  const keys = obj => Object.keys(obj ?? {}).sort();
  const changed = (a,b) => [...new Set([...keys(a),...keys(b)])].filter(k => !isDeepStrictEqual(a?.[k], b?.[k]));
  return changed(prior,file).flatMap(k => k === "fields" || k === "rules" ?
    changed(prior[k],file[k]).map(field => k + "." + field) : [k]);
}

function samePurpose(file,prior) {
  return file.about === prior.about && file.differs === prior.differs && file.base === prior.base &&
    isDeepStrictEqual(file.fields,prior.fields) && isDeepStrictEqual(file.rules,prior.rules);
}
function limit(hub,name,initial) {
  return hub.settings?.has(name) ? hub.setting(name) : initial;
}
function population(hub, caller, scope, supplied) {
  const to = object(supplied) ? supplied.value : supplied;
  if (to?.length) {
    const { found } = route(hub,{ ...caller, zone:scope || caller.zone },Array.isArray(to) ? to : [to],{ zone:scope || undefined });
    if (found.some(row => row.name === "@lead")) return;
    return found.length;
  }
  if (!hub.modules.post?.members || !hub.tables.person) return;
  const readers = new Set(hub.modules.post.members(hub,scope || "*",{ below:true }));
  readers.add("user");
  for (const { id } of hub.store.all("SELECT id FROM person WHERE state='open'")) {
    if (!scope || may(hub,{ name:id,person:id },"see",scope)) readers.add(id);
  }
  return readers.size;
}

export function authorizeUse(hub,caller,type,{ zone, readers, most, every, back } = {}) {
  if (!type || type.aside || type.abstract) refuse("this type cannot be used","old");
  if (type.board !== "message") return 0;
  const choose = (key,given) => given === undefined ? type.rules[key]?.value : given;
  const cost = estimate({ readers,most:choose("most",most),every:choose("every",every),back:choose("back",back) });
  if (cost > limit(hub,"typeCost",1000000) && !may(hub,caller,"lead",zone || type.scope || "*"))
    refuse("a lead must approve delivery to this audience","right");
  return cost;
}

export function refused(hub,row,why,by) {
  if (!leading(hub)) refuse("only the leading hub can settle a proposal","away");
  const updated = hub.store.run("UPDATE type SET state='refused',why=?,ended=? WHERE board=? AND scope=? AND id=? AND version=? AND state='proposed'",why,hub.now(),...identity(row),row.version);
  if (!updated.changes) return;
  event(hub,"refused",row,by);
  return result(row,"refused");
}

export function lifecycle({ may, through, screen }) {
  function check(hub,caller,right,scope) {
    if (!may(hub,caller,right,scope || "*")) refuse("unavailable","missing");
  }
  function authorized(hub,who,scope,prior,type,cost) {
    if (may(hub,who,"lead",scope || "*")) return true;
    const executable = !type || type.aside || type.launches || type.starts !== (type.parent?.starts ?? null);
    return !!scope && !executable && cost <= limit(hub,"typeCost",1000000) && may(hub,who,"work",scope)
      && (!prior || prior.person === (who.person ?? who.name));
  }
  function prepare(hub,file,{ zone:scope = "", outputs, checkedDigest, preflight, pinned, next, window, extra } = {},caller) {
    if (!object(file) || !file.base) refuse("an own type needs a base");
    const { board, id } = file;
    const conf = registry(hub).boards.get(board) ?? refuse("there is no board " + board);
    const prior = current(hub,board,scope,id);
    if (prior?.by === "program") refuse("a type of the program cannot be replaced");
    window ??= through(hub,caller);
    const lookup = (name,ref) => {
      const parsed = parseName(ref,name);
      if (parsed.scope === undefined && parsed.v === undefined && extra?.has(name + "/" + parsed.id)) return extra.get(name + "/" + parsed.id);
      return get(window,name,ref,undefined,{ zone:scope });
    };
    const base = lookup(board,file.base);
    if (base.aside || parseName(file.base,board).v && current(hub,board,base.scope,base.id)?.version !== base.v) refuse("the base is unavailable");
    if (pinned && (pinned.base !== base.scope + ":" + base.id || base.v !== pinned.based || base.digest !== pinned.parentDigest || (prior?.version ?? null) !== pinned.prior)) refuse("the base or current version changed","clash");
    if (!prior && hub.store.value("SELECT count(*) FROM type WHERE board=? AND state='valid' AND [by]!='program'",board) >= limit(hub,"typeMost",200)) refuse("this board has enough own types");
    const v = pinned?.version ?? allocate(hub,board,scope,id);
    const to = file.rules?.to ?? base.rules.to?.value;
    const readers = conf.readers ? conf.readers(window,{ zone:scope, to }) :
      board === "message" ? population(hub,caller,scope,to) : undefined;
    const type = build(hub,file,base,{ v,scope,lookup,by:pinned?.by ?? caller.name,readers,outputs,preflight });
    if (checkedDigest && checkedDigest !== type.digest) refuse("the type changed while checking its examples","clash");
    if (prior?.digest === type.digest && prior.starts === type.starts && isDeepStrictEqual(JSON.parse(prior.dependencies),dependencies(type))) return { prior, type, same:true };
    if (prior && next === false) {
      const names = differingKeys(JSON.parse(prior.body), file);
      refuse("there is already a " + id + " here; different: " + (names.join(", ") || "base or dependencies") + "; use --prefix or --next","clash");
    }
    for (const row of window.store.all("SELECT id,body FROM type WHERE board=? AND scope=? AND state='valid' AND id<>?",board,scope,id)) {
      if (samePurpose(file,JSON.parse(row.body))) refuse(id + " does exactly what " + row.id + " does: use " + row.id + ", or change something","clash");
    }
    const cost = board === "message" ? estimate({ readers, most:type.rules.most?.value, every:type.rules.every?.value, back:type.rules.back?.value }) : 0;
    return { prior, type, cost };
  }
  function add(hub,body,options,caller) {
    const scope = options.zone ?? "";
    open(hub,scope);
    check(hub,caller,"say",scope);
    const checked = screen(hub,body,scope,caller,options);
    if (checked.held) return checked;
    const { type, prior, cost, same } = prepare(hub,checked.file,options,caller);
    const answer = row => hub.dry ? { ...result(row), ...draw(type), cases:type.body.cases?.length ?? 0, cost:row.cost } : result(row);
    if (same) return answer(prior);
    const baseRow = type.parent && type.parent.program !== type.parent
      ? current(hub,type.board,type.parent.scope,type.parent.id) : null;
    const pendingBase = Boolean(type.parent && type.parent.program !== type.parent && (!baseRow || baseRow.version !== type.parent.v));
    const pendingDep = dependencies(type).some(d => {
      const parsed = parseName(d.pin,d.board);
      const depRow = current(hub,d.board,parsed.scope ?? "",parsed.id);
      return !depRow || depRow.version !== parsed.v;
    });
    const direct = !pendingBase && !pendingDep && authorized(hub,caller,scope,prior,type,cost);
    const row = insert(hub,type,{ state:direct ? "valid" : "proposed", prior:prior?.version ?? null, person:caller.person ?? caller.name,
      cost:Number.isFinite(cost) ? cost : -1, outputs:options.outputs });
    options.extra?.set(type.board + "/" + type.id, type);
    event(hub,direct ? "added" : "proposed",row,caller.name);
    return answer(row);
  }
  function decide(hub,key,yes,approver) {
    const row = proposal(hub,key);
    if (!row) return;
    open(hub,row.scope);
    check(hub,approver,"lead",row.scope);
    if (row.person === (approver.person ?? approver.name)) refuse("cannot approve your own proposal");
    const deny = why => refused(hub,row,why,approver.name);
    if (!yes) return deny("not approved");
    let candidate;
    try {
      const reviewed = screen(hub,JSON.parse(row.body),row.scope,approver,{ recheck:true });
      if (reviewed.held) return deny("guard review required");
      candidate = prepare(hub,reviewed.file,{ zone:row.scope,pinned:row,outputs:readEvidence(row.evidence) },approver);
    } catch (error) {
      if (!["clash","content","missing","old"].includes(error.code)) throw error;
      return deny("the proposal needs fresh review");
    }
    const {type,cost,same} = candidate;
    if (same || type.digest !== row.digest || type.starts !== row.starts || (Number.isFinite(cost) ? cost : -1) !== row.cost ||
        !isDeepStrictEqual(dependencies(type),JSON.parse(row.dependencies))) return deny("the proposal changed");
    activate(hub,row);
    event(hub,"added",row,approver.name);
    return result(row,"valid");
  }
  function drop(hub,ref,why,caller) {
    const { board, id, scope = caller.zone ?? "", v } = parseName(ref);
    const row = current(hub,board,scope,id);
    if (!row || v && v !== row.version) refuse("unavailable","missing");
    open(hub,scope);
    check(hub,caller,"work",scope);
    if (row.by === "program") refuse("a program type cannot be dropped");
    if (!authorized(hub,caller,scope,row,get(hub,row.board,row.scope + ":" + row.id,row.version),row.cost < 0 ? Infinity : row.cost)) refuse("a lead or the author must drop this type");
    if (typeof why !== "string" || !why.trim()) refuse("a drop needs a reason");
    hub.store.run("UPDATE type SET state='dropped',why=?,ended=? WHERE board=? AND scope=? AND id=? AND version=?",why,hub.now(),...identity(row),row.version);
    event(hub,"dropped",row,caller.name);
    return result(row,"dropped");
  }
  return { add, decide, drop, prepare };
}
