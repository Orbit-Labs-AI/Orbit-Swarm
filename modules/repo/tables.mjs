export const sql = `
CREATE TABLE IF NOT EXISTS repo (
  id TEXT PRIMARY KEY, zone TEXT NOT NULL, name TEXT NOT NULL, store_id TEXT NOT NULL,
  subpath TEXT, base TEXT NOT NULL DEFAULT 'main', local_into TEXT, remote TEXT, remote_host TEXT,
  protected INTEGER NOT NULL DEFAULT 0, merge TEXT NOT NULL DEFAULT 'merge', pulls TEXT NOT NULL DEFAULT 'none',
  before TEXT, batch INTEGER NOT NULL DEFAULT 8, land_minutes INTEGER NOT NULL DEFAULT 10, on_hosts TEXT,
  author_mode TEXT NOT NULL DEFAULT 'person', coauthor INTEGER NOT NULL DEFAULT 0, show_model INTEGER NOT NULL DEFAULT 0,
  sign_key TEXT, hook_secret TEXT, submodules INTEGER NOT NULL DEFAULT 0, lfs INTEGER NOT NULL DEFAULT 0,
  trunk_state TEXT NOT NULL DEFAULT 'green', trunk_tip TEXT, trunk_why TEXT, health TEXT, auto TEXT, updated INTEGER NOT NULL,
  UNIQUE (zone, name)
);
CREATE INDEX IF NOT EXISTS repo_store ON repo(store_id, base);

CREATE TABLE IF NOT EXISTS branch (
  id TEXT NOT NULL UNIQUE, epoch TEXT, round INTEGER,
  repo TEXT NOT NULL, name TEXT NOT NULL, zone TEXT NOT NULL, task TEXT, base TEXT NOT NULL,
  base_sha TEXT NOT NULL, head TEXT, patch_id TEXT, joined_commit TEXT, joined_tree TEXT,
  conflict TEXT, ahead INTEGER NOT NULL DEFAULT 0, behind INTEGER NOT NULL DEFAULT 0,
  remote_head TEXT, swarm_owned INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL, updated INTEGER NOT NULL,
  PRIMARY KEY (repo, name)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS branch_task ON branch(task) WHERE task IS NOT NULL;
CREATE INDEX IF NOT EXISTS branch_open ON branch(repo, state) WHERE state IN ('open', 'handed', 'landing');

CREATE TABLE IF NOT EXISTS landing (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, zone TEXT NOT NULL, repo TEXT NOT NULL, store_id TEXT NOT NULL,
  journal TEXT, actual TEXT, trunk TEXT NOT NULL, tip TEXT NOT NULL, made TEXT, tree TEXT, state TEXT NOT NULL, proof INTEGER,
  culprit TEXT, pair_with TEXT, files TEXT, why TEXT, bundle TEXT, landed_bundle TEXT, notes_digest TEXT, compensation TEXT, ended INTEGER, machine TEXT, era TEXT
);
CREATE INDEX IF NOT EXISTS landing_open ON landing(store_id, trunk, id) WHERE ended IS NULL;
CREATE INDEX IF NOT EXISTS landing_repo_time ON landing(repo, at DESC);

CREATE TABLE IF NOT EXISTS landing_item (
  id TEXT NOT NULL UNIQUE,
  landing INTEGER NOT NULL, seq INTEGER NOT NULL, task TEXT NOT NULL, zone TEXT NOT NULL,
  round INTEGER, epoch TEXT, proof_digest TEXT, landed_base TEXT,
  branch TEXT NOT NULL, head TEXT NOT NULL, merge_mode TEXT NOT NULL, prefix_commit TEXT, prefix_tree TEXT,
  landed_commit TEXT, files TEXT, state TEXT NOT NULL, why TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (landing, seq)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS landing_item_task ON landing_item(task, landing DESC);

CREATE TABLE IF NOT EXISTS pull (
  id TEXT PRIMARY KEY, repo TEXT NOT NULL, zone TEXT NOT NULL, number INTEGER NOT NULL, task TEXT,
  branch TEXT NOT NULL, base TEXT NOT NULL DEFAULT '', head TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, state TEXT NOT NULL,
  fork INTEGER NOT NULL DEFAULT 0, origin INTEGER, checks TEXT, approved INTEGER NOT NULL DEFAULT 0,
  refused INTEGER NOT NULL DEFAULT 0, body_hash TEXT, comment_head TEXT, etag TEXT, url TEXT NOT NULL,
  at INTEGER NOT NULL, asked INTEGER, held INTEGER, era TEXT
);
CREATE INDEX IF NOT EXISTS pull_task ON pull(task) WHERE task IS NOT NULL;
CREATE INDEX IF NOT EXISTS pull_branch ON pull(repo, branch);
CREATE INDEX IF NOT EXISTS pull_open ON pull(repo, state) WHERE state IN ('draft', 'open');

CREATE TABLE IF NOT EXISTS issue (
  id TEXT PRIMARY KEY, repo TEXT NOT NULL, zone TEXT NOT NULL, number INTEGER NOT NULL, task TEXT,
  title TEXT NOT NULL, body_digest TEXT, author TEXT NOT NULL, origin INTEGER, state TEXT NOT NULL,
  closed_commit TEXT, etag TEXT, url TEXT NOT NULL, at INTEGER NOT NULL, held INTEGER, era TEXT
);
CREATE INDEX IF NOT EXISTS issue_task ON issue(task) WHERE task IS NOT NULL;
CREATE INDEX IF NOT EXISTS issue_open ON issue(repo, state) WHERE state = 'open';

CREATE TABLE IF NOT EXISTS pull_review (
  id TEXT PRIMARY KEY, pull TEXT NOT NULL, repo TEXT NOT NULL, zone TEXT NOT NULL, reviewer TEXT NOT NULL,
  association TEXT NOT NULL, write_access INTEGER NOT NULL, state TEXT NOT NULL, head TEXT NOT NULL,
  origin INTEGER, body_digest TEXT, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pull_review_pull ON pull_review(pull, head);

CREATE TABLE IF NOT EXISTS repo_copy (
  id TEXT PRIMARY KEY, zone TEXT NOT NULL, task TEXT NOT NULL, person TEXT NOT NULL, digest TEXT NOT NULL, bytes INTEGER NOT NULL, until INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS repo_copy_until ON repo_copy(until);
-- Local-only tables (no writer, never replicated)
CREATE TABLE IF NOT EXISTS place (
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, repo TEXT NOT NULL, zone TEXT NOT NULL, task TEXT,
  session TEXT, epoch TEXT, commit_id TEXT, trunk_sha TEXT, recovery TEXT, role TEXT NOT NULL, cwd TEXT NOT NULL, branch TEXT, anchor_ref TEXT NOT NULL,
  sparse TEXT, state TEXT NOT NULL, saved_digest TEXT, bytes INTEGER, created INTEGER NOT NULL, last_used INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS place_task ON place(task) WHERE task IS NOT NULL;
CREATE INDEX IF NOT EXISTS place_idle ON place(state, last_used);

CREATE TABLE IF NOT EXISTS forge_outbox (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, repo TEXT NOT NULL, op TEXT NOT NULL,
  host TEXT, sent INTEGER, payload TEXT NOT NULL, state TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL, result TEXT, at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS forge_outbox_due ON forge_outbox(state, next_at) WHERE state IN ('queued', 'retry');
CREATE TABLE IF NOT EXISTS repo_local (
  id TEXT PRIMARY KEY, user_path TEXT NOT NULL, delivered TEXT, into_state TEXT, replay INTEGER, quiet INTEGER, next INTEGER, packed INTEGER
);`;

const shared = (...json) => ({ writer: "zone", sees: "zone", json });
export const tables = {
  repo_copy: { writer: "zone", sees: "person IN (SELECT name FROM me) AND zone IN (SELECT zone FROM reach) AND task IN (SELECT id FROM task)" },
  repo: shared("health", "on_hosts", "auto"), branch: shared("conflict", "epoch"),
  landing: shared("journal", "files"), landing_item: shared("epoch", "files"),
  pull: shared("checks"), pull_review: shared(), issue: shared(),
  repo_local: { sees: "id IN (SELECT id FROM repo WHERE zone IN (SELECT zone FROM reach WHERE level>=5))" }, place: { json: ["epoch", "recovery", "sparse"], sees: "session = (SELECT principal FROM meta)" }, forge_outbox: { json: ["payload", "result"] },
};
