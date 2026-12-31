import { consentSQL } from "./consent.mjs";
import { uploadSQL } from "./upload.mjs";

export const sql = uploadSQL + consentSQL + `
  CREATE TABLE IF NOT EXISTS room_hold (site TEXT, id TEXT, person TEXT, bytes INTEGER NOT NULL,
    digest TEXT, ends INTEGER NOT NULL, PRIMARY KEY(site,id,person)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS room_hold_person ON room_hold(person,ends);
  CREATE TABLE IF NOT EXISTS artifact (
    id INTEGER PRIMARY KEY, name TEXT, kind TEXT NOT NULL, title TEXT, path TEXT, url TEXT, bytes INTEGER,
    zone TEXT, task TEXT, session TEXT, at INTEGER NOT NULL, body TEXT, held INTEGER, machine TEXT NOT NULL DEFAULT 'here', era TEXT,
    digest TEXT, extension TEXT, place TEXT, fold TEXT, v INTEGER, version INTEGER, beside INTEGER NOT NULL DEFAULT 0,
    "by" TEXT, why TEXT, data TEXT, made INTEGER, owner TEXT, due INTEGER, stale TEXT, gone INTEGER);
  CREATE UNIQUE INDEX IF NOT EXISTS artifact_place ON artifact(coalesce(zone,''),fold) WHERE era IS NULL AND gone IS NULL AND fold IS NOT NULL;
  CREATE INDEX IF NOT EXISTS artifact_zone ON artifact(zone,era,at);
  CREATE TABLE IF NOT EXISTS capture_path(entry INTEGER PRIMARY KEY,path TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS capture_location ON capture_path(path);
  CREATE INDEX IF NOT EXISTS artifact_task ON artifact(task);
  CREATE INDEX IF NOT EXISTS artifact_session ON artifact(session);
  CREATE INDEX IF NOT EXISTS artifact_kind ON artifact(kind, at);
  CREATE INDEX IF NOT EXISTS artifact_at ON artifact(at);
  CREATE INDEX IF NOT EXISTS artifact_era ON artifact(era, at, id);
  CREATE INDEX IF NOT EXISTS artifact_name ON artifact(name) WHERE name IS NOT NULL;
  CREATE TABLE IF NOT EXISTS version (
    entry INTEGER NOT NULL, n INTEGER NOT NULL, state TEXT NOT NULL, cause TEXT, base INTEGER, other INTEGER, went INTEGER,
    kind TEXT NOT NULL, v INTEGER NOT NULL, extension TEXT, digest TEXT, bytes INTEGER, data TEXT, origin INTEGER, erased INTEGER,
    "by" TEXT NOT NULL, person TEXT, task TEXT, why TEXT, batch TEXT, at INTEGER NOT NULL, judge TEXT, said TEXT, ended INTEGER, thin INTEGER,
    share INTEGER, previous INTEGER, proposed INTEGER, binary INTEGER,
    PRIMARY KEY(entry,n), CHECK (erased IS NULL OR (digest IS NULL AND bytes IS NULL AND data IS NULL))) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS version_beside ON version(entry) WHERE state='beside';
  CREATE INDEX IF NOT EXISTS version_digest ON version(digest);
  CREATE INDEX IF NOT EXISTS version_batch ON version(batch) WHERE batch IS NOT NULL;
  CREATE INDEX IF NOT EXISTS version_person ON version(person) WHERE person IS NOT NULL;
  CREATE TABLE IF NOT EXISTS used (task TEXT NOT NULL, entry INTEGER NOT NULL, n INTEGER NOT NULL, session TEXT,
    wrong TEXT, at INTEGER NOT NULL, PRIMARY KEY(task,entry)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS used_entry ON used(entry,n);
  CREATE TABLE IF NOT EXISTS skill_proposal (entry INTEGER PRIMARY KEY, task TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS skill_result (entry INTEGER NOT NULL, n INTEGER NOT NULL, at INTEGER NOT NULL, result TEXT NOT NULL,
    PRIMARY KEY(entry,n)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS covered (prefix TEXT NOT NULL,entry INTEGER NOT NULL,pattern TEXT NOT NULL,
    PRIMARY KEY(prefix,entry,pattern)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS covered_entry ON covered(entry);
  CREATE TABLE IF NOT EXISTS named (source TEXT NOT NULL,entry INTEGER NOT NULL,PRIMARY KEY(entry,source)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS named_source ON named(source);
  CREATE TABLE IF NOT EXISTS file_action (id INTEGER PRIMARY KEY,entry INTEGER NOT NULL,zone TEXT,actor TEXT NOT NULL,
    kind TEXT NOT NULL,charged TEXT,at INTEGER NOT NULL,before TEXT,after TEXT,why TEXT);
  CREATE INDEX IF NOT EXISTS file_author ON file_action(actor,charged,at);
  CREATE INDEX IF NOT EXISTS file_history ON file_action(entry,at);
  CREATE TABLE IF NOT EXISTS file_notice (id INTEGER PRIMARY KEY,entry INTEGER NOT NULL,reader TEXT NOT NULL,kind TEXT NOT NULL,
    n INTEGER NOT NULL,due INTEGER NOT NULL,"by" TEXT,wake INTEGER,UNIQUE(reader,entry,kind));
  CREATE TABLE IF NOT EXISTS moved (zone TEXT NOT NULL, fold TEXT NOT NULL, entry INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(zone,fold)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS reading (reader TEXT NOT NULL, entry INTEGER NOT NULL, n INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(reader,entry)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS follow (reader TEXT NOT NULL, what TEXT NOT NULL, wake INTEGER, at INTEGER NOT NULL, PRIMARY KEY(reader,what)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS kit_use (session TEXT NOT NULL,entry INTEGER NOT NULL,n INTEGER NOT NULL,
    PRIMARY KEY(session,entry)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS kit_use_entry ON kit_use(entry,n);
  CREATE TABLE IF NOT EXISTS kit (digest TEXT PRIMARY KEY, parts TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
`;
