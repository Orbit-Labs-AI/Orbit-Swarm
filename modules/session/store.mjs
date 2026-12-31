import { askSQL } from "./ask.mjs";
import { careSQL } from "./care.mjs";
import { harnessSQL } from "../../harness/index.mjs";
import { MODELS } from "./models.mjs";

export const STATES = ["starting", "working", "idle", "waiting", "blocked", "held", "visited", "lost", "closed"];

export const sessionStore = {
  name: "session", skill: "swarm-team",
  models: () => Object.keys(MODELS),
  handles: { agent: {
    find(view, word, caller) {
      const id = word === "me" ? caller?.name : String(word).replace(/^@/, "");
      return id ? view.tables.session.get(id) : undefined;
    },
    id: s => s.name, place: s => s.zone
  } },
  events: Object.fromEntries([...STATES, "opened", "allowed", "refused", "back", "succeeded", "moved", "failed",
    "compacted", "stuck", "free", "asleep", "rescued", "gone", "progress", "still", "ceiling", "stopped", "ended"]
    .map(kind => ["session." + kind, { keep: "ever" }])),
  sql: `CREATE TABLE IF NOT EXISTS session (
    name TEXT PRIMARY KEY, role TEXT NOT NULL, zone TEXT, title TEXT, task TEXT, model TEXT, family TEXT, account TEXT, effort TEXT, state TEXT NOT NULL, note TEXT, step TEXT, stepAt INTEGER,
    context REAL, most REAL, turns INTEGER, since INTEGER NOT NULL, opened INTEGER, moved INTEGER, ended INTEGER, why TEXT, before TEXT, after TEXT,
    pi TEXT, log TEXT, logs TEXT, offset INTEGER, facts TEXT, noted TEXT, told TEXT, block TEXT, pane TEXT, tab TEXT, cwd TEXT, branch TEXT, dir TEXT, key TEXT, web INTEGER,
    input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0, held INTEGER,
    machine TEXT NOT NULL DEFAULT 'here', hub TEXT NOT NULL DEFAULT 'here', turn INTEGER NOT NULL DEFAULT 1, era TEXT, parent TEXT, depth INTEGER NOT NULL DEFAULT 0,
    person TEXT, boundary TEXT, root TEXT, harness TEXT, kit TEXT, origin TEXT, "end" TEXT, trust TEXT, shift INTEGER DEFAULT 0,
    used INTEGER, "window" INTEGER, ask TEXT, lacks TEXT, waits TEXT, ceiling TEXT, reported TEXT, reportedFinal INTEGER DEFAULT 0,
    read INTEGER DEFAULT 0, write INTEGER DEFAULT 0, unpriced INTEGER DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS session_parent ON session(parent) WHERE parent IS NOT NULL;
  CREATE INDEX IF NOT EXISTS session_era ON session(era, since, name);
  CREATE INDEX IF NOT EXISTS session_open ON session(zone) WHERE ended IS NULL;
  CREATE INDEX IF NOT EXISTS session_since ON session(since);
  CREATE INDEX IF NOT EXISTS session_active_lead ON session(since DESC) WHERE role='lead' AND ended IS NULL AND after IS NULL;
  CREATE INDEX IF NOT EXISTS session_task ON session(task);
  CREATE INDEX IF NOT EXISTS session_block ON session(block) WHERE ended IS NULL;
  CREATE TABLE IF NOT EXISTS external (session TEXT PRIMARY KEY,harness TEXT,talk TEXT,writer TEXT UNIQUE,UNIQUE(harness,talk));
  CREATE TABLE IF NOT EXISTS talk_boundary (harness TEXT NOT NULL,talk TEXT NOT NULL,boundary TEXT NOT NULL,session TEXT NOT NULL,PRIMARY KEY(harness,talk));
  CREATE TABLE IF NOT EXISTS session_call (caller TEXT,key TEXT,digest TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(caller,key));
  CREATE TABLE IF NOT EXISTS spoken (id INTEGER PRIMARY KEY,session TEXT,shift INTEGER,zone TEXT,at INTEGER,kind TEXT,text TEXT,ok INTEGER,ms INTEGER);
  CREATE INDEX IF NOT EXISTS spoken_by_session ON spoken(session,at);
  CREATE TABLE IF NOT EXISTS session_body (id INTEGER PRIMARY KEY,session TEXT NOT NULL,n INTEGER NOT NULL,body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS shift (
    session TEXT NOT NULL, n INTEGER NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL, key TEXT, digest TEXT, request TEXT,
    seq INTEGER DEFAULT 0, cwd TEXT, released INTEGER, started INTEGER,
    harness TEXT NOT NULL, version TEXT, account TEXT, model TEXT, effort TEXT, trust TEXT, kit TEXT, talk TEXT,
    writer TEXT NOT NULL, pid INTEGER, born INTEGER, boot TEXT, "group" INTEGER, lease TEXT, task TEXT, slot TEXT, epoch TEXT, wire TEXT, outbox TEXT, read INTEGER NOT NULL DEFAULT 0, seen TEXT, report TEXT, told INTEGER NOT NULL DEFAULT 0,
    by TEXT, via TEXT, began INTEGER NOT NULL, opened INTEGER, ended INTEGER, code INTEGER, why TEXT,
    PRIMARY KEY (session, n)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS shift_order ON shift(session,key) WHERE key IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS shift_open ON shift(session) WHERE ended IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS shift_writer ON shift(writer) WHERE ended IS NULL;
  ${askSQL}
  ${careSQL}
  ${harnessSQL}`,
  tables: {
    session: { key: "name", writer: "agent",
      sees: `zone IN (SELECT zone FROM reach) OR (zone IS NULL AND coalesce(boundary,'')=''
        AND ((role='lead' AND (name=(SELECT principal FROM meta) OR (SELECT admin_all FROM meta)))
          OR (name=(SELECT principal FROM meta) AND (SELECT plan_task FROM meta) IS NOT NULL)))`,
      privateColumns: ["pi", "log", "logs", "offset", "facts", "noted", "told", "block", "pane", "tab", "cwd", "branch", "dir", "key"],
      hides: { cwd: "name = (SELECT principal FROM meta)", dir: "never", branch: "name = (SELECT principal FROM meta)", key: "never", pi: "never", log: "never", logs: "never",
        block: "never", pane: "never", tab: "never", step: "work", facts: "never", noted: "never", told: "never",
        account: "never", cost: "never", end: "never" },
      json: ["facts", "noted", "logs", "ask", "lacks", "waits", "ceiling", "reported"] },
    spoken: { sees: "zone IN (SELECT zone FROM reach WHERE level>=3)" },
    harness: { json: ["good", "proof", "accounts", "models", "about"] }
  },
  settings: {
    helpersTotal: { global: true, value: 24, say: "helpers in the life of a session" },
    startsAtOnce: { value: 4, say: "simultaneous agent launches" },
    trust: { global: true, value: "work", say: "what a new session may do without asking" },
    ceiling: { global: true, value: { cost: 20, turns: 300, hours: 8 }, say: "limits for a session and all its helpers" },
    sleepAfter: { value: 10, say: "minutes of inactivity before closing a shift" },
    streamsFor: { value: 30, say: "days to retain acknowledged output" },
    helpers: { value: 8, say: "helpers one session may have open at once" },
    helperDepth: { global: true, value: 3, say: "levels of helpers below one session" },
    handoverAt: { global: true, value: 80, say: "share of its context at which a session hands over" },
    restFor: { value: 2, say: "minutes that a session stays open after its work is done" },
    stillAfter: { value: 15, say: "minutes without a step after which somebody looks at a session" }
  },
};
