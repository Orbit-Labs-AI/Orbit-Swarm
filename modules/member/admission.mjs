import { hash, randomBytes, randomInt } from "node:crypto";
import { taken } from "../../core/address.mjs";
import { invitation } from "./line.mjs";
import { access, allows, fail, levels, may, need, through } from "../../core/rights.mjs";

const day = 86_400_000;
const digest = word => hash("sha256", word, "hex");
const refused = () => fail(403, "this invitation does not work any more; ask for a new one");
const unavailable = () => fail(409, "that name is unavailable");
const levelOf = right => {
  const level = levels.indexOf(right);
  if (level < 1) throw fail(400, "choose see, say, work, lead or admin");
  return level;
};
const who = name => name === "user" ? { person: name, name, trust: "own" } : { person: name, name, trust: name === "guest" ? "outside" : "member" };

export function privatePlace(hub, where) {
  const { task, zone } = typeof where === "string" ? { zone: where } : where ?? {};
  const row = task && hub.tables.task?.get(typeof task === "string" ? task : task.id);
  if (task && (!row || row.private || row.spec?.private)) return true;
  const seen = new Set();
  for (let id of new Set([zone, row?.zone].filter(Boolean))) {
    while (id) {
      if (seen.has(id)) return true;
      seen.add(id);
      const z = hub.tables.zone.get(id);
      if (!z || z.isolated) return true;
      id = z.parent;
    }
    seen.clear();
  }
  return false;
}

function places(hub, args, caller) {
  if (!!args.all === !!args.zone?.length) throw fail(400, "choose --zone or --all");
  const zones = args.all ? ["*"] : [...new Set(args.zone)];
  for (const zone of zones) need(hub, caller, "admin", zone);
  return zones;
}

function announce(hub, kind, person, by, data, zone) {
  if (!zone && data.zones?.length === 1 && data.zones[0] !== "*") zone = data.zones[0];
  hub.emit("member." + kind, { class: "access", ref: "person/" + person, zone, by, data: { who: person, ...data } });
  hub.touch("person/" + person);
}

export function setGrant(hub, person, zone, level, until, by) {
  const old = hub.store.get("SELECT * FROM granted WHERE person=? AND zone=?", person, zone);
  if (level) {
    hub.store.run(`INSERT INTO granted(person,zone,level,until,[by],at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(person,zone) DO UPDATE SET level=excluded.level,until=excluded.until,seen=NULL,[by]=excluded.[by],at=excluded.at`,
      person, zone, level, until ?? null, by, hub.now());
  } else hub.store.run("DELETE FROM granted WHERE person=? AND zone=?", person, zone);
  announce(hub, "changed", person, by, {
    before: old ? { right: levels[old.level], until: old.until } : null,
    after: level ? { right: levels[level], until } : null, zone
  }, zone === "*" ? undefined : zone);
}

export function change(hub, args, caller) {
  const { person, ends } = args, zones = places(hub, args, caller), level = args.right ? levelOf(args.right) : 0;
  if (!["guest", "lead"].includes(person) && hub.tables.person.get(person)?.state !== "open") throw unavailable();
  if (person === "user" || ends != null && ends <= hub.now()) throw fail(400, "choose an active grant with a future deadline");
  let targets = zones;
  if (!level && args.all) {
    const callerScope = access(hub, caller);
    const held = hub.store.all("SELECT zone FROM granted WHERE person=? ORDER BY zone", person)
      .map(row => row.zone)
      .filter(zone => zone === "*" || allows(callerScope, "admin", zone));
    targets = held.length ? held : ["*"];
  }
  for (const zone of targets) {
    if (person === "guest" && level && (level !== 1 || zone !== "*" && privatePlace(hub, zone)))
      throw fail(403, "a guest can see only ordinary zones");
    if (person === "lead" && level && (level !== 4 || !hub.tables.zone.get(zone)?.isolated))
      throw fail(403, "a lead grant discloses only the name of an isolated zone");
    setGrant(hub, person, zone, level, ends, caller.person);
  }
  const sources = new Map(), scope = person !== "lead" && access(hub, who(person), sources);
  return { person, rows: targets.map(zone => {
    const effective = scope ? (zone === "*" ? scope.global : scope.reach.get(zone) ?? 0) : level;
    const via = sources.get(zone);
    return { zone, explicit: levels[level], right: levels[effective], inherited: effective > level,
      ...(effective > level && via && may(hub, caller, "see", via) && { via }) };
  }) };
}

export function invite(hub, args, caller, at) {
  const now = hub.now(), { name, title, confirm, ends = now + 2 * day } = args;
  const self = name === caller.person;
  if (ends <= now) throw fail(400, "the invitation must end in the future");
  if (self && (args.all || args.zone?.length)) throw fail(400, "your new device uses your current grants");
  const zones = self ? [] : places(hub, args, caller);
  if (!self) {
    const former = hub.tables.person.get(name);
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(name) || ["user", "guest", "lead"].includes(name) ||
        (former ? former.state !== "cut" : taken(hub, name)) ||
        hub.tables.invite.first("WHERE person=? AND revoked IS NULL AND used IS NULL AND until>?", name, now)) throw unavailable();
    if (former) need(hub, caller, "admin", "*");
  }
  const level = self ? 0 : levelOf(args.right ?? "work");
  const code = randomBytes(16).toString("base64url"), id = digest(code);
  hub.tables.invite.add({ id, person: name, title, zones, level, by: caller.person, at: now, until: ends, confirm: !!confirm });
  announce(hub, "invited", name, caller.person, { zones, right: levels[level] });
  return { id, code: invitation(code, at), until: ends };
}

function permission(hub, row) {
  const { person, by, zones } = row;
  const prior = hub.tables.person.get(person);
  if (by === person) {
    if (person !== "user" && prior?.state !== "open") throw refused();
    return;
  }
  if (prior && prior.state !== "cut" || !prior && taken(hub, person)) throw refused();
  try {
    for (const zone of prior ? ["*", ...zones] : zones) need(hub, who(by), "admin", zone);
  } catch (error) {
    if ([403, 404].includes(error.status)) throw refused();
    throw error;
  }
}

function admit(hub, invite, id) {
  const { person, by, title, zones, level } = invite;
  if (person !== by) {
    const old = hub.tables.person.get(person);
    const fields = { title: title ?? person, state: "open", by, at: hub.now(), cut: null, why: null };
    if (old) hub.tables.person.set(person, fields);
    else hub.tables.person.add({ ...fields, id: person, salt: randomBytes(16).toString("hex") });
    for (const zone of zones) setGrant(hub, person, zone, level, null, by);
  }
  hub.tables.device.set(id, { state: "open", code: null, until: null });
  announce(hub, "joined", person, by, { end: id, zones, right: levels[level] });
  return { id, person, state: "open" };
}

export function joinDevice(hub, { code, device, pin, version, system }) {
  const row = typeof code === "string" && hub.tables.invite.get(digest(code)), now = hub.now();
  if (!row || row.used != null || row.revoked != null || row.until <= now || !pin || !/^[a-z][a-z0-9_-]{0,47}$/.test(device)) throw refused();
  permission(hub, row);
  const { person, by, zones } = row, id = person + "." + device;
  if (hub.tables.device.get(id) || hub.tables.device.first("WHERE pin=?", pin)) throw refused();
  const scope = person === by && access(hub, who(person));
  const isolated = scope ? scope.all ? !!hub.tables.zone.first("WHERE isolated=1")
    : [...scope.reach.keys()].some(zone => privatePlace(hub, zone))
    : zones.some(zone => zone !== "*" && privatePlace(hub, zone));
  const digits = row.confirm || isolated ? String(randomInt(1_000_000)).padStart(6, "0") : null;
  hub.tables.invite.set(row.id, { used: now, device: id });
  hub.tables.device.add({ id, person, kind: "node", pin, state: "waits", at: now, version, system,
    code: digits && digest(id + "/" + digits), until: now + day });
  if (!digits) return admit(hub, row, id);
  announce(hub, "waits", person, by, { end: id, zones, right: levels[row.level] });
  return { id, person, code: digits, state: "waits" };
}

function cutDevice(hub, row) {
  hub.tables.device.set(row.id, { state: "cut", code: null, cut: hub.now(), ...(row.kind !== "node" && { pin: null }) });
}

export function withdrawPending(hub, id, pin) {
  const row = hub.tables.device.get(id);
  if (row?.state !== "waits" || row.kind !== "node" || row.pin !== pin) throw refused();
  cutDevice(hub, row);
  announce(hub, "cut", row.person, id, { end: id, why: "withdrawn before admission" });
}

export function allow(hub, { who, code }, caller) {
  const waiting = through(hub, caller).tables.device.all("WHERE (person=? OR id=?) AND state='waits'", who, who);
  if (waiting.length !== 1) throw fail(400, "name one waiting device");
  const row = hub.tables.device.get(waiting[0].id);
  const invitation = hub.tables.invite.first("WHERE device=? AND revoked IS NULL", row.id);
  if (!invitation || caller.end === row.id) throw refused();
  if (invitation.by === invitation.person) {
    const issuer = hub.tables.device.get(caller.end ?? "");
    if (caller.person !== row.person || !(issuer?.kind === "node" && issuer.state === "open" ||
          caller.person === "user" && caller.proof === "terminal")) throw refused();
  } else {
    if (hub.tables.person.get(row.person)?.state === "cut" && !may(hub, caller, "admin", "*")) throw refused();
    for (const zone of invitation.zones) need(hub, caller, "admin", zone);
  }
  permission(hub, invitation);
  const clean = String(code ?? "").replace(/\s+/g, "");
  const expired = row.until <= hub.now();
  if (expired || digest(row.id + "/" + clean) !== row.code) {
    hub.tables.device.set(row.id, { failures: row.failures + 1 });
    const ended = expired || row.failures >= 2;
    if (ended) {
      cutDevice(hub, row);
      announce(hub, "cut", row.person, caller.person, { end: row.id, why: "Device confirmation ended." });
    }
    const remaining = Math.max(0, 2 - row.failures);
    const zh = caller.lang === "zh";
    return {
      allowed: false,
      exit: 4,
      say: expired
        ? (zh ? "此确认码已过期，请重新邀请该设备。" : "This confirmation code has expired. Invite the device again.")
        : ended
          ? (zh ? "确认码错误。连续三次错误后该设备已断开，请重新邀请。" : "Wrong confirmation code. After three wrong tries the device was cut off; invite it again.")
          : (zh
            ? `确认码错误（还剩 ${remaining} 次机会）。请核对另一台设备上显示的六位数字。`
            : `Wrong confirmation code (${remaining} ${remaining === 1 ? "try" : "tries"} left). Check the six digits on the other device.`)
    };
  }
  admit(hub, invitation, row.id);
  return { allowed: true, id: row.id, say: caller.lang === "zh" ? `已放行 ${row.id}。` : `Allowed ${row.id}.` };
}

export function cut(hub, { who, why }, caller) {
  const device = hub.tables.device.get(who), person = device?.person ?? who;
  const prior = !device && hub.tables.person.get(person);
  if (!device && prior?.state !== "open") {
    const pending = hub.tables.invite.first("WHERE person=? AND used IS NULL AND revoked IS NULL AND until>?", person, hub.now());
    if (pending) {
      if (pending.person === pending.by && caller.person !== pending.by) throw refused();
      if (prior || !pending.zones.length) need(hub, caller, "admin", "*");
      for (const zone of pending.zones) need(hub, caller, "admin", zone);
      hub.tables.invite.set(pending.id, { revoked: hub.now() });
      announce(hub, "cut", person, caller.person, { invitation: true, why });
      return { person, revoked: true };
    }
  }
  const pending = device?.state === "waits" && hub.tables.invite.first("WHERE device=? AND revoked IS NULL", who);
  if (pending && pending.by === caller.person && pending.zones.length) {
    for (const zone of pending.zones) need(hub, caller, "admin", zone);
  } else if (!device || person !== caller.person) need(hub, caller, "admin", "*");
  if (!device && (["user", "guest"].includes(person) || !prior)) throw unavailable();
  const rows = hub.tables.device.all("WHERE person=? AND state!='cut'", person);
  const removed = new Set(device ? [device.id] : rows.map(row => row.id));
  for (const row of rows) if (removed.has(row.id) || removed.has(row.via)) cutDevice(hub, row);
  if (!device) {
    hub.tables.person.set(person, { state: "cut", cut: hub.now(), why });
    hub.store.run("DELETE FROM granted WHERE person=?", person);
    hub.store.run("UPDATE invite SET revoked=? WHERE revoked IS NULL AND (person=? OR [by]=?)", hub.now(), person, person);
    if (hub.tables.program) hub.store.run("UPDATE program SET dropped=? WHERE person=? AND dropped IS NULL", hub.now(), person);
  }
  announce(hub, "cut", person, caller.person, { end: device?.id, why });
  return { person, end: device?.id };
}
