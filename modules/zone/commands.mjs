import { access, allows, may, personCaller } from "../../core/rights.mjs";
import { some } from "../../core/text.mjs";
import { below, limits } from "./tree.mjs";
import { applyShape, exportShape, readShape } from "./shape.mjs";
import { retainAdmin, toggleIsolation } from "./isolation.mjs";
import { checkName, closeZone, fail, home, homeOfRow, openZone, retentionOf, zoneOf } from "../zone.mjs";

function validateRetention(given, current, caller, hub, id) {
  if (!given || typeof given !== "object" || Array.isArray(given))
    throw fail("usage", "retention must be a JSON object with events, details, runs or messages");
  const next = {};
  let shortens = false;
  for (const [k, v] of Object.entries(given)) {
    if (!Object.hasOwn(current, k))
      throw fail("unknown", `unknown retention class ${k}: ${Object.keys(current).join(", ")}`);
    if (v !== null && (!Number.isSafeInteger(v) || v < 1))
      throw fail("usage", `retention.${k} must be a positive integer number of days or null`);
    const prev = current[k];
    if (prev === null && v !== null || prev !== null && v !== null && v < prev) shortens = true;
    next[k] = v;
  }
  if (shortens) {
    if (caller.person !== caller.name) throw fail("person", `only a human administrator can shorten retention on ${id}`);
    if (!may(hub, caller, "admin", id)) throw fail("right", `only an administrator can shorten retention on ${id}`);
  }
  return next;
}

const parentPlace = ({ id }) => id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : "*";

function vaultFields(hub, { types, quota, old }) {
  if (quota != null && quota < 1) throw fail("usage", "--quota must be a positive number of MB");
  if (old != null && old < 1) throw fail("usage", "--old must be a positive number of days");
  const accepted = types?.map(name => {
    const type = hub.modules.type.get(hub, "context", name);
    if (type.board !== "context") throw fail("usage", "a vault needs file types");
    return type.id;
  });
  return { types: accepted, room: quota, old };
}

function admission(vault) {
  return {
    right: vault ? "lead" : "work",
    rightFor: args => vault || parentPlace(args) === "*" ? "lead" : "work",
    place: parentPlace, waits: true,
    at: (hub, args) => args.home ?? home(hub, args),
    async run(hub, args, caller) {
      const { id, title, zh, goal, isolated, keep, most, joins, home: target } = args;
      const helm = hub.live.helm, above = parentPlace(args), sources = new Map(), scope = access(hub, caller, sources);
      const uniform = !scope.human || !allows(scope, "admin", above);
      const existing = hub.tables.zone.get(id);
      const needed = vault || above === "*" ? "lead" : "work";
      if (!allows(scope, needed, above)) throw fail("right", `${needed} on ${above} is required to open a zone`);
      if (existing && !allows(scope, "see", id)) throw fail("clash", "This name is unavailable; choose another.", { next: ["swarm zone list"] });
      if (existing && !allows(scope, "lead", id)) throw fail("right", `only a lead can reopen ${id}`);
      const parent = checkName(hub, id, { uniform, caller });
      if (existing && (existing.kind === "vault") !== vault) throw fail("clash", id + " is already a " + existing.kind);
      if (target && (!helm || target !== helm.id || uniform))
        throw fail(scope.human ? "right" : "person", "only an administrator can choose a zone home");
      if ((isolated || parent && limits(hub, parent.id).isolated) && uniform)
        throw fail(scope.human ? "right" : "person", `only an administrator can open isolated zone ${id}`);
      if (most != null && most < 1) throw fail("usage", "--most must be a positive integer");
      const fields = vault ? { kind: "vault", auto: false, ...vaultFields(hub, args) }
        : { zh, goal, joins, most, auto: keep === undefined ? undefined : !keep };
      const placement = helm && !existing ? await helm.place(id, target) : {};
      return caller.commit(() => {
        if (!existing && hub.tables.zone.get(id)) throw fail("clash", "This name is unavailable; choose another.", { next: ["swarm zone list"] });
        if (!existing && (isolated || parent?.isolated)) retainAdmin(hub, id, caller, sources.get(above));
        const row = openZone(hub, id, { title, isolated, ...fields, ...placement }, caller.name, { uniform, caller });
        return `${vault ? "vault " : ""}${id} is open: ${row.title}`;
      });
    }
  };
}

function subtree(hub, { id, anyway }, caller) {
  zoneOf(hub, id);
  const { sql, values } = below("id", id);
  const rows = hub.tables.zone.all(`WHERE state='open' AND ${sql}`, ...values);
  const scope = access(hub, caller);
  if (rows.some(z => !allows(scope, "lead", z.id))) throw fail("right", "closing requires leadership of the whole subtree");
  if (!anyway) {
    const tasks = rows.reduce((n, z) => n + hub.store.value("SELECT coalesce(sum(open),0) FROM zone_total WHERE era='' AND zone=?", z.id), 0);
    const children = rows.filter(z => z.id !== id).length;
    const parts = [tasks && some(tasks, "open task"), children && some(children, "open child zone")].filter(Boolean);
    if (parts.length) throw fail("state", `${id} has ${parts.join(" and ")}: finish them or say --anyway`, { next: [`swarm task list --zone ${id}`] });
  }
  return rows;
}

async function closeOtherHomes(hub, args, caller) {
  if (!hub.live.helm || caller.dry) return;
  const away = subtree(hub, args, caller).filter(z => homeOfRow(hub, z) !== hub.ledger.id);
  const live = new Set(hub.peer.ids());
  for (const z of away) if (!live.has(homeOfRow(hub, z)))
    throw fail("away", `The home of ${z.id} is unreachable. Reconnect and repeat the close to continue.`);
  // Each home closes its remote children first. A retry visits only still-open parts.
  const ids = new Set(away.map(z => z.id));
  for (const z of away) if (!ids.has(z.parent) && hub.tables.zone.get(z.id).state === "open")
    await hub.do("zone.close", { args: { ...args, id: z.id } }, caller);
}

function closeSubtreeLocal(hub, ids, { why, anyway, name, pane }) {
  // Deepest first so children close before parents.
  const ordered = [...ids].sort((a, b) => b.split(".").length - a.split(".").length || b.localeCompare(a));
  for (const zid of ordered) {
    if (anyway) {
      for (const t of hub.tables.task.all("WHERE zone = ? AND era IS NULL AND state NOT IN ('done','dropped')", zid))
        hub.modules.task.move(hub, t.id, "dropped", name, { level: 1, text: why });
      hub.store.run("UPDATE post SET state='ended',ended=?,wake=NULL,asks=NULL,request=NULL WHERE zone=? AND ended IS NULL", hub.now(), zid);
      for (const s of hub.tables.session.all("WHERE zone = ? AND ended IS NULL AND role != 'lead'", zid))
        if (s.name !== name && (!s.block || s.block !== pane?.block)) hub.modules.session.close(hub, s.name, why, name);
    }
    closeZone(hub, zid, why, name, { auto: false });
  }
  return ordered;
}

function appoint(hub, zone, name, caller) {
  const { id, chief } = zone;
  if (name !== "none") return hub.modules.post.appoint(hub, { agent: name.replace(/^@/, ""), post: id + "/coord" }, caller);
  if (chief) hub.modules.post.end(hub, chief, { post: id + "/coord", why: "coordinator removed" }, caller.name);
  return { session: null };
}

export const zoneCommands = {
  "zone.open": {
    ...admission(false), say: "open a zone or a part; --home chooses its hub and --isolated keeps its work private",
    about: { keep: "Keep this zone open after all tasks finish (disable auto-close)", most: "Maximum concurrent agents in this zone", home: "Machine ID that hosts this zone" },
    args: "<id:text> [title:text...] --zh:text --goal:text --isolated? --keep? --most:int --joins:(near,free,ask)=near --home",
    eg: ["swarm zone open core.parser \"Parser\" --most 6"]
  },
  "vault.open": {
    ...admission(true), say: "open a standalone vault for entries (never an assignment target)",
    args: "<id:text> [title:text...] --types:type, --quota:int --old:int --isolated? --home",
    eg: ["swarm vault open core.archive \"Archive\" --quota 512"]
  },
  "vault.set": {
    right: "lead", at: home, say: "set allowed entry types, storage quota (MB) and thinning age (days) on a vault",
    args: "<id:zone> --types:type, --quota:int --old:int", eg: ["swarm vault set core.archive --quota 1024"],
    run(hub, args, { name }) {
      if (zoneOf(hub, args.id).kind !== "vault") throw fail("state", args.id + " is not a vault");
      openZone(hub, args.id, vaultFields(hub, args), name);
      return `vault ${args.id} updated`;
    }
  },
  "zone.close": {
    right: "lead", at: home, validate: closeOtherHomes,
    say: "closes a zone; with --anyway also drops open tasks and closes child zones",
    args: "<id:zone> [why:text...] --anyway?",
    eg: ["swarm zone close core.parser \"done\""],
    run(hub, args, caller) {
      const parts = subtree(hub, args, caller);
      const local = parts.filter(z => !hub.live.helm || homeOfRow(hub, z) === hub.ledger.id);
      if (local.length !== parts.length && !caller.dry)
        throw fail("away", "A child zone is still open on another machine. Refresh and repeat the close to continue.");
      closeSubtreeLocal(hub, local.map(z => z.id), { why: args.why ?? "closed by hand", anyway: args.anyway, name: caller.name, pane: caller.pane });
    }
  },
  "zone.set": {
    right: "lead",
    at: home,
    say: "changes a zone",
    about: { keep: "Keep this zone open after all tasks finish (disable auto-close)", most: "Maximum concurrent agents in this zone (or auto)" },
    args: "<id:zone> --title:text --zh:text --goal:text --most --isolated:flag --keep:flag --joins:(near,free,ask) --chief --retention:json --yes?",
    eg: ["swarm zone set core --most 6"],
    run(hub, { id, isolated, keep, joins, chief: nextChief, retention, yes: confirm, ...plain }, caller) {
      const { name } = caller;
      const known = zoneOf(hub, id);
      if (plain.most !== undefined) {
        if (plain.most !== "auto" && plain.most !== "0" && (!Number.isSafeInteger(Number(plain.most)) || Number(plain.most) < 1))
          throw fail("usage", "give a positive size, 0 or auto");
        plain.most = plain.most === "auto" || plain.most === "0" ? null : Number(plain.most);
      }
      let nextKeep;
      if (retention !== undefined) {
        const patch = validateRetention(retention, retentionOf(hub, id), caller, hub, id);
        nextKeep = { ...(known.keep ?? {}), ...patch };
      }
      const nextIso = isolated;
      let toggle;
      if (nextIso !== undefined && nextIso !== Boolean(known.isolated)) {
        toggle = toggleIsolation(hub, id, nextIso, { confirm: Boolean(confirm) }, caller);
        if (toggle.preview) return toggle;
      }
      const appointment = nextChief === undefined ? null : appoint(hub, known, nextChief, caller);
      if (appointment?.state === "asked") return appointment;
      const auto = keep === undefined ? undefined : !keep;
      openZone(hub, id, {
        ...plain, joins, auto,
        ...(nextKeep && { keep: nextKeep }),
        ...(appointment && { chief: appointment.session })
      }, name);
      if (auto === false) {
        hub.tables.zone.set(id, { idleSince: null, wake: null });
      }
      if (toggle?.changed) return toggle;
    }
  },
  "zone.shape": {
    at(hub, { id, apply, under, to }, caller) {
      const target = apply ? under ?? id : to?.includes(":") ? to.split(":")[0] : id;
      const who = caller.trust ? caller : personCaller(hub, caller.person ?? caller.name, caller.end, caller.name);
      return may(hub, who, "see", target) ? home(hub, { id: target }) : hub.ledger.name;
    },
    waits: true, preview: true,
    right: "see", say: "export a zone tree without sessions or secrets, or apply a saved shape under --under",
    about: { to: "Library file address to export to or apply from" },
    args: "<id:zone> --to:place --apply? --under:zone",
    eg: ["swarm zone shape core --to core:shape.json", "swarm zone shape core --to core:shape.json --apply --under v2 --dry"],
    async run(hub, { id, to, apply, under }, caller) {
      if (!apply) return exportShape(hub, id, { to, dry: caller.dry }, caller);
      const prepared = await readShape(hub, { id, to }, caller);
      return caller.commit(() => applyShape(hub, prepared, { under, dry: caller.dry }, caller));
    }
  },
};
