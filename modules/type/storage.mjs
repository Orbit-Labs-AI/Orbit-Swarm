import { refuse } from "./fields.mjs";
import { snapshot, restore } from "../../core/rule-facts.mjs";

export const sql = `
CREATE TABLE IF NOT EXISTS type (
  board TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '', id TEXT NOT NULL, version INTEGER NOT NULL,
  base TEXT, based INTEGER, prior INTEGER, state TEXT NOT NULL, body TEXT NOT NULL, digest TEXT NOT NULL, starts TEXT,
  "by" TEXT NOT NULL, person TEXT, at INTEGER NOT NULL, origin TEXT, asked INTEGER, trial TEXT, why TEXT, ended INTEGER,
  dependencies TEXT, evidence TEXT, cost INTEGER, parentDigest TEXT,
  PRIMARY KEY (board,scope,id,version)
) WITHOUT ROWID;
CREATE UNIQUE INDEX IF NOT EXISTS type_now ON type(board,scope,id) WHERE state='valid';
CREATE INDEX IF NOT EXISTS type_asked ON type(asked) WHERE state='proposed';
CREATE TABLE IF NOT EXISTS type_held (
  id INTEGER PRIMARY KEY, scope TEXT NOT NULL, body TEXT NOT NULL, caller TEXT NOT NULL, at INTEGER NOT NULL, options TEXT
);`;

const published = "state IN ('valid','replaced','dropped')";
const direct = "EXISTS (SELECT 1 FROM reach WHERE zone=scope)";
export const tables = {
  type: { writer: "group", key: "json_array(board,scope,id,version)", ref:row => refOf(row) + "@" + row.version, json: ["body","trial","dependencies","evidence"],
    sees: published + " AND (scope='' OR EXISTS (SELECT 1 FROM reach WHERE zone=scope OR substr(zone,1,length(scope)+1)=scope||'.'))",
    hides: { asked:"never", trial:"never", person:"never", why:"never", by:"[by]='program' OR " + direct, origin:direct } },
  type_held: { sees: "0", json: ["body","caller","options"] }
};

export function paired(hub) {
  if (hub.ledger) return true;
  if (hub.localLedger) return false;
  return Boolean((hub.store?.tableInfo ? hub.store.tableInfo("identity").length : hub.store?.value?.("SELECT 1 FROM sqlite_schema WHERE name='identity'"))
    && hub.store.value("SELECT 1 FROM identity WHERE id=1"));
}
export function leading(hub) {
  if (hub.ledger) return hub.live?.helm?.lead() === hub.ledger.id;
  return !paired(hub);
}
export const identity = row => [row.board,row.scope,row.id];
export const refOf = row => "type/" + row.board + "/" + row.scope + ":" + row.id;
export const keyOf = row => row.board + "/" + row.scope + ":" + row.id + "@" + (row.version ?? row.v);
export const proposal = (hub, key) => hub.store.get(
  "SELECT * FROM type WHERE state='proposed' AND board=? AND scope=? AND id=? AND version=?", ...identity(key),key.version ?? key.v);
export const proposals = hub => hub.store.all("SELECT * FROM type WHERE state='proposed'");
export const home = type => type.scope + ":" + type.id;
export function scopes(zone = "") {
  const path = [];
  for (let z = zone; z; z = z.includes(".") ? z.slice(0,z.lastIndexOf(".")) : "") path.push(z);
  return [...path,""];
}
export function current(hub, board, scope, id, v) {
  const query = "SELECT * FROM type WHERE board=? AND scope=? AND id=? AND ";
  if (v !== undefined) return hub.store.get(query + "version=? AND " + published, board,scope,id,v);
  return hub.store.get(query + "state='valid'", board,scope,id);
}
export function allocate(hub,board,scope,id) {
  return hub.store.value("SELECT coalesce(max(version),0)+1 FROM type WHERE board=? AND scope=? AND id=?",board,scope,id);
}
export function dependencies(type) {
  return Object.values(type.rules).filter(d => d.kin && d.pin).map(d => ({ board: d.kin, name: d.value, pin: d.pin, digest: d.digest }));
}
export function activate(hub, row) {
  const prior = current(hub,...identity(row))?.version ?? null;
  if (row.prior !== prior) refuse("the active version changed; submit it again","clash");
  if (prior !== null) hub.store.run("UPDATE type SET state='replaced',ended=? WHERE board=? AND scope=? AND id=? AND version=?",hub.now(),...identity(row),prior);
  hub.store.run("UPDATE type SET state='valid' WHERE board=? AND scope=? AND id=? AND version=?",...identity(row),row.version);
  hub.touch(refOf(row));
  hub.touch(refOf(row) + "@" + row.version);
}
export function readEvidence(evidence) {
  return new Map(evidence == null ? [] : restore(JSON.parse(evidence)));
}

export function insert(hub,type,{ state, prior = null, person, asked, cost, outputs, origin } = {}) {
  const base = type.parent;
  const row = { board:type.board, scope:type.scope, id:type.id, version:type.v, prior, state,
    base:base && home(base), based:base?.v, parentDigest:base?.digest, by:type.by, person, at:hub.now(), origin, asked, cost,
    body:JSON.stringify(type.body), digest:type.digest, starts:type.starts, dependencies:JSON.stringify(dependencies(type)),
    evidence:outputs?.size ? JSON.stringify(snapshot([...outputs])) : null };
  const columns = Object.keys(row);
  hub.store.run("INSERT INTO type (" + columns.map(k => '"' + k + '"').join(",") + ") VALUES (" + columns.map(() => "?").join(",") + ")",
    ...Object.entries(row).map(([key,x]) => key === "state" && state === "valid" ? "pending" : x ?? null));
  if (state === "valid") activate(hub,row);
  return row;
}
