import { fail, localZone } from "./zone.mjs";
import { standIn } from "./zone/chief.mjs";
import { BUILTIN_ROLES, activeRootPlan, baseRole, chiefRoleOf, roleLevel, roleRight, rightFromPosts, postRight, postReach,
  leavingRight, posts, members, lineage, predecessors, sameMain } from "./post/roles.mjs";
import { end, expire, leaveOne, boundTasks, drain, parsePost } from "./post/tenure.mjs";
import { checkZoneCapacity, joinOrMove, leavePost, homeOfZone } from "./post/lifecycle.mjs";
import { reserveSuccession, readySuccession, expireSuccession, opened, resumed } from "./post/succession.mjs";
import { recordSQL } from "./post/facts.mjs";
import { buildRecord, independent } from "./post/record.mjs";

export { BUILTIN_ROLES, activeRootPlan, baseRole, chiefRoleOf, roleLevel, roleRight, rightFromPosts, postRight, postReach, leavingRight,
  posts, members, lineage, predecessors, standIn, end, reserveSuccession, readySuccession, expireSuccession };
export { levels as LEVEL_NAMES } from "../core/rights.mjs";

export { independent };

function listPosts(hub, { agent, zone, role, ended, lineage: whole }) {
  const where = [], args = [];
  if (!ended) {
    where.push("p.ended IS NULL AND (p.until IS NULL OR p.until>?)");
    args.push(hub.now());
  }
  for (const [k,v] of Object.entries({ zone, role })) if (v) {
    where.push("p." + k + "=?");
    args.push(v);
  }
  const rows = agent ? posts(hub, agent, { lineage: whole, ended })
    .filter(p => (!zone || p.zone === zone) && (!role || p.role === role))
    : hub.store.all(`SELECT p.*,s.zone AS home,s.role AS mainRole FROM post p JOIN session s ON s.name=p.session
      ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY p.since,p.session,p.zone,p.role LIMIT 500`, ...args)
      .map(({ home, mainRole, ...p }) => ({ ...hub.tables.post.read(p), main: sameMain({ zone: home, role: mainRole }, p) }));
  return rows.map(p => ({ ...p, hands: boundTasks(hub, p.session, p.zone).length }));
}

const routeByPost = (hub, { post }) => homeOfZone(hub, parsePost(post).zone);
const each = run => ({ at: () => "each", run });

function pendingSuccessor(hub, s) {
  if (!s || s.after || s.held || !s.noted?.target) return null;
  const next = hub.tables.session.get(s.noted.target);
  return next && !next.ended && !next.held && next.before === s.name ? next : null;
}

function retire(hub, field, name) {
  for (const p of hub.tables.post.all(`WHERE ${field}=? AND ended IS NULL`, name)) {
    if (hub.ledger && !hub.ledger.owns("post", p)) continue;
    hub.store.run(`UPDATE post SET state='ended',ended=?,wake=NULL,request=NULL,asks=NULL
      WHERE session=? AND zone=? AND role=?`, hub.now(), p.session, p.zone, p.role);
  }
}

function retireRootPlans(hub, why) {
  for (const p of hub.tables.post.all("WHERE zone='' AND chiefRole IS NULL AND state='held'")) {
    if (p.role === "lead" || baseRole(hub, p.role) !== "plan") continue;
    if (hub.ledger && !hub.ledger.owns("post", p)) continue;
    const s = hub.tables.session.get(p.session);
    if (s && activeRootPlan(hub, s)) continue;
    hub.store.run(`UPDATE post SET state='ended',ended=?,wake=NULL,request=NULL,asks=NULL,why=?
      WHERE session=? AND zone=? AND role=?`, hub.now(), why, p.session, p.zone, p.role);
  }
}

export const post = {
  name: "post", skill: "swarm-team", needs: ["type"],
  opened, resumed, pendingSuccessor,
  join(hub) {
    if (!hub.peer) return;
    hub.peer.handle("post.succession", async (msg, from) => {
      if (!hub.peer.copies().includes(from)) throw fail("right", "a full copy is required");
      if (msg.seen) await hub.ledger.reached(msg.seen, { ms: 3000 });
      const { op, key, predecessor, targetHome, targetZone, targetRole, targetSession, ttlMs, caller } = msg;
      if (op === "reserve") {
        if (targetHome !== from) throw fail("right", "only the target home can reserve succession");
        const row = reserveSuccession(hub, { key, predecessor, targetHome, targetZone, targetRole, targetSession, ttlMs, caller });
        hub.modules.session?.quiesce?.(hub, predecessor);
        return row;
      }
      if (op === "ready") {
        const res = readySuccession(hub, { key, predecessor, targetSession });
        return { ...res, at: [hub.ledger.id, hub.ledger.seq(hub.ledger.id)] };
      }
      if (op === "expire") return expireSuccession(hub, { key, predecessor });
      throw fail("usage", "unknown succession operation");
    });
  },
  appoint: (hub, args, caller) => joinOrMove(hub, "join", args, caller),
  counters: ["post.asked", "post.held", "post.moved", "post.ended", "post.refused", "post.expired"],
  events: Object.fromEntries(["post.asked","post.held","post.leaving","post.ended"].map(k => [k, { keep: "ever" }])),
  BUILTIN_ROLES, activeRootPlan, baseRole, chiefRoleOf, roleLevel, roleRight, rightFromPosts, postRight, postReach, leavingRight,
  posts, members, lineage, predecessors, independent, standIn, end, checkZoneCapacity, reserveSuccession, readySuccession, expireSuccession, parsePost,
  handles: {
    post: { find: (_window, raw) => parsePost(raw), id: p => p.zone + "/" + p.role, place: p => p.zone || "*" }
  },
  sql: `${recordSQL}
  CREATE TABLE IF NOT EXISTS post (
    session TEXT NOT NULL, zone TEXT NOT NULL, role TEXT NOT NULL,
    state TEXT NOT NULL, asks TEXT, request TEXT, since INTEGER NOT NULL, chiefRole TEXT,
    until INTEGER, ended INTEGER, refused INTEGER, "by" TEXT, why TEXT, wake INTEGER,
    PRIMARY KEY (session, zone, role)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS post_zone ON post(zone, state, role) WHERE state IN ('held', 'leaving');
  CREATE INDEX IF NOT EXISTS post_role ON post(role, zone) WHERE state = 'held';
  CREATE UNIQUE INDEX IF NOT EXISTS post_one_chief ON post(zone) WHERE chiefRole IN ('lead', 'coord') AND state = 'held';
  CREATE INDEX IF NOT EXISTS post_held ON post(zone,session,role) WHERE state='held';
  CREATE INDEX IF NOT EXISTS post_leaving ON post(zone) WHERE state='leaving';
  CREATE INDEX IF NOT EXISTS post_pending ON post(zone,session) WHERE state IN ('asked','held','leaving');
  CREATE TABLE IF NOT EXISTS handover (
    req_key TEXT PRIMARY KEY, predecessor TEXT NOT NULL,
    target_home TEXT NOT NULL, target_zone TEXT NOT NULL, target_role TEXT NOT NULL,
    target_session TEXT, state TEXT NOT NULL, payload TEXT NOT NULL,
    expires INTEGER NOT NULL, decided INTEGER
  ) WITHOUT ROWID;
  CREATE UNIQUE INDEX IF NOT EXISTS handover_active_pred ON handover(predecessor) WHERE state IN ('reserved', 'confirmed');
  CREATE INDEX IF NOT EXISTS handover_stage ON handover(target_session) WHERE state='reserved';`,
  tables: {
    post: { key: "json_array(session,zone,role)", ref: row => "session/" + row.session,
      sees: "zone IN (SELECT zone FROM reach) OR (zone='' AND chiefRole='lead' AND session IN (SELECT name FROM session)) OR session IN (SELECT name FROM me)", writer: "zone", json: ["request"] },
    post_fact: { key: "task", sees: "zone" },
    handover: { key: "req_key", json: ["payload"] }
  },
  settings: {
    postsMost: { global: true, value: 4, say: "maximum concurrent posts per agent" },
    askExpiry: { global: true, value: 24, say: "hours before an unanswered post request expires" },
    askCooldown: { global: true, value: 60, say: "minutes before re-requesting a declined post" }
  },
  types(hub) {
    if (hub.modules.type.board(hub, "role")) return;
    hub.modules.type.board(hub, "role", {
      folder: new URL("../types/role/", import.meta.url),
      keys: {},
      facts: {}
    });
  },
  verbs: {
    "agent.join": {
      right: "see",
      at: routeByPost,
      say: "add a post, request approval, or approve a pending request",
      args: "<agent:agent> <post:post> [why:text...] --ends:time --approve:text",
      eg: ["swarm agent join me core.parser/verify \"two parsers wait\" --ends 2h"],
      run: (hub, args, caller) => joinOrMove(hub, "join", args, caller)
    },
    "agent.move": {
      right: "see",
      at: routeByPost,
      say: "move a post to a new zone/role; drains bound work by default, or use --now or --with",
      about: { from: "Current zone/role post to move from", with: "Task to carry along to the new post" },
      args: "<agent:agent> <post:post> [why:text...] --from:post --now? --with:task",
      eg: ["swarm agent move @ada docs/docs \"parser done\" --from core/build"],
      run: (hub, args, caller) => joinOrMove(hub, "move", args, caller)
    },
    "agent.leave": {
      right: "see",
      at: routeByPost,
      say: "leave a post (draining bound tasks unless --now) or decline/withdraw a pending request",
      args: "<agent:agent> <post:post> [why:text...] --now? --decline:text",
      eg: ["swarm agent leave @ada core.parser/verify \"done\" --now"],
      run: (hub, args, caller) => leavePost(hub, args, caller)
    },
  },
  reads: {
    posts: {
      command: "agent.posts", right: "see", say: "active or historical posts of an agent, lineage, zone or role",
      args: "[agent:agent] --zone:zone --role --ended? --lineage?",
      eg: ["swarm agent posts @ada", "swarm agent posts --zone core"],
      row: p => ["@" + p.session, p.zone + "/" + p.role, p.state, p.main ? "main" : "", p.hands],
      run: listPosts
    },
    record: {
      command: "agent.record", right: "see", say: "visible lineage track record grouped by assignment zone and role",
      args: "<agent:agent> --zone:zone --since:time", eg: ["swarm agent record @ada", "swarm agent record @ada --zone core"],
      words: ({ root, current, totals: t }) => {
        const rate = t.firstRate == null ? "n/a" : Math.round(t.firstRate * 100) + "%";
        return `@${root}${current ? " (tip @" + current + ")" : ""}: ${t.done} done, first-pass ${rate}, ${t.rework} rework, ${t.verdicts} verdicts`;
      },
      run: buildRecord
    }
  },
  due: {
    "post.expire": { table: "post", at: "wake", open: "wake IS NOT NULL", run: expire },
    "post.succession": { table: "handover", at: "expires", open: "state='reserved'",
      run: (hub, row) => expireSuccession(hub, { key: row.req_key }) }
  },
  on: {
    "session.opened": each(opened),
    "session.starting": each((hub, e) => {
      if (e.data?.from === "closed") resumed(hub, e);
    }),
    "session.closed": each((hub, e) => {
      const name = e.ref.slice(8);
      if (!pendingSuccessor(hub, hub.tables.session.get(name))) retire(hub, "session", name);
    }),
    "zone.closed": (hub, e) => retire(hub, "zone", e.zone),
    "task.*": (hub, e) => {
      drain(hub, e);
      if (["task.done", "task.dropped", "task.doing", "task.changed"].includes(e.kind)) retireRootPlans(hub, "request ended or moved");
    },
    "member.handed": each(hub => retireRootPlans(hub, "request handed on")),
    "member.cut": each((hub, { data: { who, end: device } }) => {
      if (device) return;
      for (const { name } of hub.store.all("SELECT name FROM session WHERE person=? AND ended IS NULL", who))
        end(hub, name, { now: true, why: "member cut" });
      retireRootPlans(hub, "member cut");
    }),
    "zone.moved": each((hub, { zone, data }) => {
      if (!data.gone || !localZone(hub, zone)) return;
      for (const p of hub.tables.post.all("WHERE zone=? AND state!='ended'", zone))
        if (hub.tables.session.get(p.session)?.hub !== data.to) leaveOne(hub, p, { now: true, why: "zone home moved (--gone)" });
    })
  }
};
