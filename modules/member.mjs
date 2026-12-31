import { allowSecret, approveUses, checkUse, denySecret, getSecret, useSecret } from "../core/secret.mjs";
import { getKey, validateName } from "../host/key.mjs";
import { programDoors } from "../core/door.mjs";
import { audience, history, joinActivity, scheduleReview, used, who } from "./member/audience.mjs";
import { controls, destination, joinEntrances, reloadPublic, showPublic, startPublic, syncPublicPins } from "./member/public.mjs";
import { joinWrites } from "./member/line.mjs";
import { administersWork, fail, levels } from "../core/rights.mjs";
import { clock } from "../core/text.mjs";
import { allow, change, cut, invite, joinDevice, privatePlace, withdrawPending } from "./member/admission.mjs";

const mine = "person IN (SELECT name FROM me)";
const administer = "zone IN (SELECT zone FROM reach WHERE level >= 5)";

const personal = (_args, caller) => ({ person: caller.person });
const group = { at: "lead", final: true };
const subject = (w, id) => {
  id = String(id).replace(/^@/, "");
  if (["user", "guest", "lead"].includes(id) || administersWork(w, id)) return { id };
  return w.tables.person.get(id) ?? (w.tables.invite.first("WHERE person=? AND revoked IS NULL AND (device IS NOT NULL OR until>?)", id, w.now()) && { id });
};
const summary = ({ id, title, state }) => ({ id, title, state });
const people = hub => hub.tables.person.all("ORDER BY id").map(summary);
const named = item => item?.name ?? item;
function personOf(hub, subject) {
  const name = named(subject);
  if (!name || typeof name !== "string") return;
  if (name === "user" || hub.tables.person.get(name)) return name;
  const row = hub.tables.session.get(name);
  if (row) return row.person || "user";
}
const guest = { id: "guest", title: "guest", state: "open" };
const owner = { id: "user", title: "user", state: "open", role: "owner" };
const isOwnerView = w => !w.access || w.access.all || w.access.caller.person === "user";
const seesDevices = (w, id) => isOwnerView(w) || w.access.caller.person === id || Boolean(w.access.human && w.access.global === 5);
const seesOwner = w => isOwnerView(w) || (w.access.caller.person !== "guest" && (w.access.reach.size > 0 || w.access.global > 0));
const guests = w => w.guests ?? w.live.public?.guests;
const grant = ({ zone, level, until }) => ({ zone, right: levels[level], until });
const grantRow = (r, lang) => !r.inherited ? [r.zone, r.right] : lang === "zh"
  ? [r.zone, `${r.explicit}（仍从 ${r.via ?? "上级授权"} 继承 ${r.right}）`]
  : [r.zone, `${r.explicit} (still ${r.right}, inherited ${r.via ? "via " + r.via : "from a higher grant"})`];

function roster(w) {
  const rows = people(w), ownView = isOwnerView(w);
  if (seesOwner(w) && !rows.some(row => row.id === "user")) rows.unshift({ ...owner });
  if (guests(w)) rows.push({ ...guest });
  const index = new Map(rows.map(r => [r.id, Object.assign(r, { grants: [], deviceCount: null })]));
  for (const row of w.tables.granted.all("ORDER BY zone")) {
    if (row.person === "user" && !ownView) continue;
    index.get(row.person)?.grants.push(grant(row));
  }
  const counts = new Map(w.store.all("SELECT person,count(*) AS n FROM device WHERE state!='cut' AND (until IS NULL OR until>?) GROUP BY person", w.now()).map(row => [row.person, row.n]));
  for (const row of rows) {
    if (row.id === "user" && !ownView) row.deviceCount = 0;
    else if (seesDevices(w, row.id)) row.deviceCount = counts.get(row.id) ?? 0;
  }
  return { rows };
}

function show(w, { id }) {
  if (id === "user") {
    if (!seesOwner(w)) throw fail(404, "there is no person " + id);
    if (!isOwnerView(w)) return { ...owner, grants: [], devices: [] };
    return { ...owner, grants: w.tables.granted.all("WHERE person=? ORDER BY zone", id).map(grant),
      devices: w.tables.device.all("WHERE person=?", id).map(({ id, state, kind, until, seen, system }) => ({ id, state, kind, until, seen, system })) };
  }
  const item = id === "guest" && guests(w) ? guest : w.tables.person.get(id);
  if (!item) throw fail(404, "there is no person " + id);
  const grants = w.tables.granted.all("WHERE person=? ORDER BY zone", id).map(grant);
  const devices = seesDevices(w, id)
    ? w.tables.device.all("WHERE person=?", id).map(({ id, state, kind, until, seen, system }) => ({ id, state, kind, until, seen, system }))
    : null;
  return { ...summary(item), grants, devices };
}

function invites(w, { zone }) {
  const now = w.now(), rows = [];
  const waiting = new Map(w.store.all("SELECT id,until FROM device WHERE state='waits' AND until>?", now).map(row => [row.id, row.until]));
  for (const { person, zones, level, until, confirm, used, device } of w.tables.invite.all("WHERE revoked IS NULL")) {
    if (zone && !zones.includes(zone)) continue;
    if (used == null ? until <= now : !waiting.has(device)) continue;
    rows.push({ person, zones, right: levels[level], until: waiting.get(device) ?? until, confirm: !!confirm, ...(device && { device }) });
  }
  return { rows };
}

export const member = {
  name: "member", skill: "swarm-team", audience, join(hub) { joinActivity(hub); joinEntrances(hub); joinWrites(hub); }, used, joinDevice, withdrawPending, reloadPublic, syncPublicPins, private: privatePlace, people, personOf, useSecret, checkUse,
  getSecret: (hub, input) => getSecret(hub, input, getKey),
  events: {
    ...Object.fromEntries(["invited", "joined", "waits", "changed", "cut", "handed", "erased"].map(kind => ["member." + kind, { keep: "ever" }])),
    "access.refused": { keep: "ever", local: true },
    "access.flood": { keep: "year", local: true },
    "access.secret": { keep: "ever", local: true },
    "secret.allowed": { keep: "year", local: true },
    "secret.used": { keep: "year", local: true }
  },
  handles: {
    person: { find: subject, id: row => row.id },
    end: { find: (w, id) => w.tables.device.get(id), id: row => row.id }
  },
  verbs: {
    ...controls,
    "secret.allow": { at: "here", right: "own", final: true, place: "*", say: "Allow a specific use of a secret on its owner's machine",
      about: { for: "Allowed check, tool, or command target (for example check/C4)" },
      args: "<name> --zone!:zone* --for! --ends:time", eg: ["swarm secret allow DEPLOY --zone docs --for check/C4"],
      filterHandle(w, name, id) { if (name === "zone" && w.live?.node) return { id }; },
      validate(hub, args, caller) {
        validateName(args.name);
        return approveUses(hub, args, caller);
      }, run: allowSecret },
    "secret.deny": { at: "here", right: "own", final: true, place: "*", say: "Withdraw permission to use a secret on this machine",
      args: "<name>", eg: ["swarm secret deny DEPLOY"], run: denySecret },
    "member.invite": { ...group, right: "own", place: personal, issues: true, say: "Invite a new member or another device of your own",
      args: "<name> --zone:zone* --right:(see,say,work,lead,admin)=work --all? --ends:time=2d --confirm? --title:text",
      about: {
        zone: "Zone to grant access to (repeat for multiple zones)",
        right: "Access level to grant in those zones (default work)",
        all: "Grant access to the whole board instead of named zones",
        ends: "How long the one-time invitation remains valid (default 2d)",
        confirm: "Require comparing a six-digit code with swarm member allow before the device connects",
        title: "display name shown for this colleague on the board"
      },
      eg: ["swarm member invite alice --zone core --right work"], validate: destination, run: invite,
      words: ({ code }) => "swarm join " + code },
    "member.allow": { ...group, right: "own", place: personal, say: "Confirm a waiting device by its six-digit code",
      args: "<who:person|end> <code>", eg: ["swarm member allow alice 384116"], run: allow },
    "member.grant": { ...group, right: "admin", place: args => args.all ? "*" : args.zone, say: "Set a right on each named zone",
      about: { all: "Apply across all zones (*)" },
      args: "<person:person> <right> --zone:zone* --all? --ends:time", eg: ["swarm member grant alice work --zone core"], row: grantRow, run: change },
    "member.deny": { ...group, right: "admin", place: args => args.all ? "*" : args.zone, say: "Withdraw grants and show any remaining inherited right",
      about: { all: "Apply across all zones (*)" },
      args: "<person:person> --zone:zone* --all?", eg: ["swarm member deny alice --zone core"], row: grantRow, run: change },
    "member.cut": { ...group, right: "own", place: personal, say: "Cut a device or, with server-wide authority, a person; the person sees the reason",
      args: "<who:person|end> [why:text...]",
      about: { why: "reason shown to the person when their device is cut off" },
      eg: ["swarm member cut alice.laptop lost"], run: cut }
  },
  reads: {
    who: { command: "member.who", right: "lead", args: "<what:zone|file|task>", say: "Who can see this (and, for administrators, who granted access)",
      eg: ["swarm member who core"], row: r => [r.person, r.right, r.via, r.by, r.at].filter(v => v != null), run: who },
    access: { command: "member.access", right: "admin", place: "*", args: "FILTERS", say: "Access changes visible to the administrator",
      eg: ["swarm member access --limit 10"], row: r => [r.at, r.kind, r.by, r.ref], run: history },
    public: { command: "public.show", right: "own", place: "*", say: "Show this installation's entrance and expiry",
      args: "", eg: ["swarm public show"],
      words(p, lang) {
        const zh = lang === "zh";
        if (!p?.open) return zh ? "公网入口未开启。" : "Public entrance is closed.";
        const urls = (p.at ?? []).map(a => a.url).filter(Boolean);
        const lines = [zh ? "公网入口已开启。" : "Public entrance is open."];
        if (p.url) lines.push((zh ? "页面地址：" : "Pages: ") + p.url);
        if (urls.length) lines.push((zh ? "连接地址：" : "Address: ") + [...new Set(urls)].join(", "));
        const flags = [
          p.pages ? (zh ? "已开启网页" : "pages on") : (zh ? "未开启网页" : "pages off"),
          p.guests ? (zh ? "允许访客" : "guests on") : (zh ? "禁止访客" : "guests off"),
          p.until ? (zh ? "截止于 " : "until ") + clock(p.until) : null
        ].filter(Boolean);
        if (flags.length) lines.push(flags.join(" · "));
        return lines.join("\n");
      },
      run: showPublic },
    secrets: { right: "own", command: "secret.list", place: "*", args: "", say: "List approved uses and expiry times without showing values",
      eg: ["swarm secret list"], run: w => ({ rows: w.tables.secret.all("ORDER BY name") }) },
    people: { right: "see", command: "member.list", args: "FILTERS", say: "List people sharing a zone you can see",
      eg: ["swarm member list"],
      row: r => [r.id, r.role ?? r.state, r.title, r.grants?.length ? r.grants.map(g => g.zone + ":" + g.right).join(", ") : null].filter(Boolean),
      run: roster },
    person: { right: "see", command: "member.show", args: "<id:person>", say: "Show a person and their visible grants and devices",
      eg: ["swarm member show alice"], run: show },
    invites: { right: "admin", command: "member.invites", args: "FILTERS", say: "List open invitations without the sign-in codes",
      eg: ["swarm member invites"],
      row: r => [r.person, r.device ? "waits:" + r.device : "invited", r.zones?.length ? r.zones.join(",") : "new device", r.right, r.confirm ? "confirm" : null, r.until].filter(Boolean),
      run: invites }
  },
  settings: {
    callRate: { global: true, value: 20, say: "calls per second for each device or door" },
    deviceRest: { global: true, value: 90, say: "cut a member device after this many days without use" },
    memberDisk: { global: true, value: 5, say: "gigabytes of logical file versions per member" }
  },
  async start(hub) {
    if (hub.store.readOnly) return;
    if (hub.tables.program) hub.live.programDoors = await programDoors(hub);
    await startPublic(hub);
    scheduleReview(hub);
  },
  stop(hub) { return Promise.all([hub.live.programDoors?.stop(), hub.live.closePublic?.()]); },
  sql: `CREATE TABLE IF NOT EXISTS front (id INTEGER PRIMARY KEY CHECK(id=1), board TEXT, incarnation TEXT, life INTEGER, own TEXT, policy TEXT);
    CREATE TABLE IF NOT EXISTS local_page (id TEXT PRIMARY KEY, person TEXT NOT NULL, issuer TEXT NOT NULL, pin TEXT NOT NULL, until INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS secret (name TEXT PRIMARY KEY, person TEXT NOT NULL, uses TEXT NOT NULL, at INTEGER NOT NULL, last INTEGER);
    CREATE TABLE IF NOT EXISTS person (
      id TEXT PRIMARY KEY, title TEXT, state TEXT NOT NULL DEFAULT 'open', by TEXT, at INTEGER NOT NULL, cut INTEGER, why TEXT, salt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS granted (
      person TEXT NOT NULL, zone TEXT NOT NULL, level INTEGER NOT NULL CHECK(level BETWEEN 1 AND 5),
      until INTEGER, seen TEXT, by TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(person, zone)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS granted_until ON granted(until) WHERE until IS NOT NULL;
    CREATE TABLE IF NOT EXISTS device (
      id TEXT PRIMARY KEY, person TEXT NOT NULL, kind TEXT NOT NULL, pin TEXT UNIQUE, via TEXT, session TEXT, state TEXT NOT NULL,
      code TEXT, failures INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, until INTEGER, seen TEXT, cut INTEGER, version TEXT, system TEXT,
      CHECK(pin IS NOT NULL OR (kind IN ('page','program') AND state = 'cut')));
    CREATE INDEX IF NOT EXISTS device_until ON device(until) WHERE until IS NOT NULL;
    CREATE TABLE IF NOT EXISTS invite (
      id TEXT PRIMARY KEY, person TEXT NOT NULL, title TEXT, zones TEXT NOT NULL, level INTEGER NOT NULL, confirm INTEGER NOT NULL,
      by TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER NOT NULL, used INTEGER, device TEXT, revoked INTEGER);`,
  tables: {
    front: { json: ["own", "policy"] },
    local_page: { json: ["issuer"] },
    secret: { key: "name", json: ["uses"] },
    person: { writer: "group", hides: { salt: "never" },
      sees: "id IN (SELECT name FROM me) OR id IN (SELECT person FROM common_people) OR (SELECT admin_all FROM meta)" },
    granted: { writer: "group", key: "person", sees: `((${mine} OR person IN (SELECT person FROM common_people)) AND (zone = '*' OR zone IN (SELECT zone FROM reach)))
      OR ${administer} OR (zone = '*' AND (SELECT admin_all FROM meta))` },
    device: { writer: "group", sees: `${mine} OR (SELECT admin_all FROM meta)
      OR (state='waits' AND id IN (SELECT device FROM invite))`, hides: { pin: "never", code: "never" } },
    invite: { writer: "group", json: ["zones"], hides: { id: "never" },
      sees: `json_array_length(zones) > 0 AND NOT EXISTS (SELECT 1 FROM json_each(invite.zones) z
        WHERE NOT (CASE WHEN z.value = '*' THEN (SELECT admin_all FROM meta)
          ELSE EXISTS (SELECT 1 FROM reach WHERE zone = z.value AND level >= 5) END))` }
  }
};
