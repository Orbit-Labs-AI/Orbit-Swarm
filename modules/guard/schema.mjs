export const sql = `
CREATE TABLE IF NOT EXISTS screening (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, hub TEXT NOT NULL, thing TEXT, place TEXT NOT NULL,
  by TEXT NOT NULL, trust TEXT NOT NULL, origin INTEGER, zone TEXT,
  stage TEXT NOT NULL, action TEXT NOT NULL, score REAL, hits TEXT, ruleset INTEGER NOT NULL, ms REAL, why TEXT,
  hold INTEGER, good INTEGER, judge TEXT, judged INTEGER, era TEXT);
CREATE INDEX IF NOT EXISTS screening_thing ON screening(thing) WHERE thing IS NOT NULL;
CREATE INDEX IF NOT EXISTS screening_at ON screening(at);
CREATE INDEX IF NOT EXISTS screening_hold ON screening(hold,stage) WHERE hold IS NOT NULL;
CREATE TABLE IF NOT EXISTS hold (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, hub TEXT NOT NULL, kind TEXT NOT NULL, thing TEXT, first INTEGER NOT NULL,
  by TEXT NOT NULL, person TEXT, trust TEXT NOT NULL, origin INTEGER, zone TEXT, class TEXT NOT NULL, score REAL, print TEXT, ruleset INTEGER NOT NULL, sources TEXT, incomplete INTEGER NOT NULL DEFAULT 0,
  words TEXT, device TEXT, key TEXT, digest TEXT,
  state TEXT NOT NULL DEFAULT 'held', asked TEXT NOT NULL DEFAULT '[]', wake INTEGER, ends INTEGER NOT NULL,
  judge TEXT, judged INTEGER, why TEXT, used INTEGER, era TEXT,
  scope TEXT, source TEXT, policy TEXT, size INTEGER, revision TEXT, forced TEXT, remark TEXT, say TEXT, zh TEXT, waiting TEXT);
CREATE INDEX IF NOT EXISTS hold_wake ON hold(hub, wake) WHERE wake IS NOT NULL AND (state IN ('asking','held') OR (state = 'passed' AND kind = 'act'));
CREATE INDEX IF NOT EXISTS hold_first ON hold(first);
CREATE INDEX IF NOT EXISTS hold_by ON hold(by, at);
CREATE UNIQUE INDEX IF NOT EXISTS hold_call ON hold(hub, by, device, key) WHERE kind = 'act';
CREATE INDEX IF NOT EXISTS hold_act ON hold(hub, by, device, digest) WHERE kind = 'act' AND state IN ('held','passed');
CREATE TABLE IF NOT EXISTS quarantine (
  who TEXT NOT NULL, hub TEXT NOT NULL, at INTEGER NOT NULL, zone TEXT, by TEXT NOT NULL, why TEXT NOT NULL, ends INTEGER, lifted INTEGER, lifter TEXT,
  PRIMARY KEY (who, hub, at)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS quarantine_ends ON quarantine(hub, ends) WHERE lifted IS NULL AND ends IS NOT NULL;
CREATE TABLE IF NOT EXISTS trail (
  session TEXT NOT NULL, ref TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, how TEXT NOT NULL,
  reader TEXT NOT NULL, at INTEGER NOT NULL, last INTEGER NOT NULL, origin INTEGER, zone TEXT,
  PRIMARY KEY (session, ref, version, how)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS trail_ref ON trail(ref, version);
CREATE INDEX IF NOT EXISTS trail_outside ON trail(session, at) WHERE origin = 0;
CREATE TABLE IF NOT EXISTS ruleset (
  id INTEGER PRIMARY KEY, base TEXT NOT NULL, body TEXT NOT NULL, digest TEXT, by TEXT NOT NULL, at INTEGER NOT NULL, tried TEXT);
CREATE TABLE IF NOT EXISTS rule_use (
  n INTEGER PRIMARY KEY, ruleset INTEGER NOT NULL REFERENCES ruleset(id), by TEXT NOT NULL, at INTEGER NOT NULL, why TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS recall (
  id INTEGER PRIMARY KEY, thing TEXT NOT NULL, since INTEGER NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL, why TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open', scope TEXT NOT NULL, steps TEXT NOT NULL, closed INTEGER, report TEXT);

CREATE TABLE IF NOT EXISTS guard_mark (session TEXT PRIMARY KEY, since INTEGER, sources TEXT NOT NULL, incomplete INTEGER NOT NULL, cleared INTEGER,
  hub TEXT NOT NULL DEFAULT 'here', turn INTEGER NOT NULL DEFAULT 1, reader TEXT, seen TEXT NOT NULL DEFAULT '{}');
CREATE INDEX IF NOT EXISTS guard_reader ON guard_mark(coalesce(reader,session));
CREATE TABLE IF NOT EXISTS guard_print (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, thing TEXT, zone TEXT, scope TEXT NOT NULL, by TEXT NOT NULL,
  readers TEXT, print TEXT NOT NULL, size INTEGER NOT NULL, score REAL, action TEXT, ruleset INTEGER, trust TEXT, copied INTEGER, hub TEXT NOT NULL DEFAULT 'here');
CREATE INDEX IF NOT EXISTS guard_print_writer ON guard_print(hub,seq);
CREATE INDEX IF NOT EXISTS guard_print_scope ON guard_print(scope,at);
CREATE TABLE IF NOT EXISTS guard_count (day INTEGER, zone TEXT, name TEXT, n INTEGER NOT NULL, PRIMARY KEY(day,zone,name)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS guard_effect (key TEXT PRIMARY KEY,at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS guard_pause (ruleset INTEGER,rule TEXT,until INTEGER,PRIMARY KEY(ruleset,rule)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS guard_trial (candidate INTEGER,scope TEXT,answer TEXT NOT NULL,PRIMARY KEY(candidate,scope)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS guard_sample (salt INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS guard_notice (zone TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS guard_withheld (thing TEXT NOT NULL, ruleset INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(thing,ruleset)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS hold_scope ON hold(scope,at);
CREATE UNIQUE INDEX IF NOT EXISTS hold_batch ON hold(hub,thing) WHERE kind='batch';
CREATE INDEX IF NOT EXISTS hold_source ON hold(hub,source,state);
`;

const globalAdmin = "(SELECT admin_all FROM meta)";
const lead = `zone IN (SELECT zone FROM reach WHERE level >= 4) OR (zone IS NULL AND ${globalAdmin})`;
const myRecall = `json_array_length(steps)>0 AND NOT EXISTS (SELECT 1 FROM json_each(steps) AS step
  WHERE CASE WHEN json_extract(step.value,'$.target.zone') IS NULL THEN NOT ${globalAdmin}
  ELSE json_extract(step.value,'$.target.zone') NOT IN (SELECT zone FROM reach WHERE level >= 4) END)`;
export const tables = {
  screening: { writer: "here", json: ["hits"], sees: lead, hides: { why: "admin" } },
  hold: { writer: "here", json: ["asked", "sources", "waiting"], sees: lead, hides: { key: "admin", device: "admin", digest: "admin" } },
  quarantine: { writer: "here", sees: lead, key: "who" },
  trail: { key: "session", sees: `(${lead}) OR reader IN (SELECT name FROM me)` },
  guard_print: { key: "seq", writer: "here", sees: lead },
  guard_sample: { local: true, key: "salt", sees: `EXISTS (SELECT 1 FROM reach WHERE level>=4) OR ${globalAdmin}` },
  guard_count: { local: true, key: "json_array(day,zone,name)",
    sees: `zone IN (SELECT zone FROM reach WHERE level>=4) OR (zone='*' AND ${globalAdmin})` },
  guard_mark: { key: "session", writer: "here", json: ["sources", "seen"], sees: "coalesce(reader,session) IN (SELECT name FROM me)" },
  guard_trial: { key: "candidate", sees: "scope IN (SELECT name FROM me) OR (scope='*' AND (SELECT admin_all FROM meta))" },
  ruleset: { writer: "group", sees: `EXISTS (SELECT 1 FROM reach WHERE level>=4) OR ${globalAdmin}`, json: ["base", "body", "tried"] },
  rule_use: { writer: "group", key: "n", sees: `EXISTS (SELECT 1 FROM reach WHERE level>=4) OR ${globalAdmin}` },
  recall: { writer: "group", sees: myRecall, json: ["scope", "steps"] }
};
