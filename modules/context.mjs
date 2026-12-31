import { fail } from "../core/answer.mjs";
import { local, may as permitted, placeOf } from "../core/rights.mjs";
import { duration } from "../core/value.mjs";
import { change, drop, follow, landed, notify, overdue, release, undo } from "./context/fresh.mjs";
import { places, erase, exportVault, importVault } from "./context/history.mjs";
import { activeDecisions, heard, completed, instructionUsed, lessons, knowledge } from "./context/skill.mjs";
import { of, refresh, brief, authorize, show, install, kitWords, waitsNote } from "./context/kit.mjs";
import { guardJobs, back } from "./context/quarantine.mjs";
import { sql } from "./context/schema.mjs";
import { register } from "./context/fields.mjs";
import { address } from "./context/version.mjs";
import { absent, atPlace, matchByKind, may, resolve, read, programFile, readRelay, open, file, mark, stale } from "./context/read.mjs";
import { write, writePlan, writeRelay, accept, decline, target, taskInput, isWritableType } from "./context/write.mjs";
import { bind, decide } from "./message.mjs";
import { allowed, approved, checkPreview, consent, preview } from "./context/consent.mjs";
import { join as joinTalk, talk, talks } from "./context/talk.mjs";
import { joinRoom } from "./context/room.mjs";
import { head, joinUploads, upload } from "./context/upload.mjs";
import { keep, capture } from "./context/capture.mjs";
import { list, rows, reads } from "./context/views.mjs";

export { read, open, file, mark, stale, write, accept, decline, keep };
export { textOf } from "./context/capture.mjs";
export { fileLead } from "./context/views.mjs";

function who(caller) {
  return !caller.person && (caller.role === "user" && caller.name === "user" || caller.owner && !caller.name) ? { ...local, ...caller } : caller;
}
export function artifactOf(hub, name, caller = local, options) {
  const key = address(/^\d+$/.test(name) ? "A" + name : String(name), caller.zone);
  return resolve(hub, who(caller), key, options) ?? absent();
}
function input({ where, source, why, set, ...args }) {
  const supplied = args.text != null || args.copy != null || args.back != null;
  if (supplied && typeof source === "string") why = [source, why].filter(Boolean).join(" ");
  else if (source) {
    if (typeof source !== "object" || Array.isArray(source) || Object.keys(source).some(key => !["name","text","digest","bytes","files"].includes(key)))
      fail("usage", "send the local source as bytes, not a path");
    if (supplied) fail("usage", "give exactly one file source");
    const { name, ...data } = source;
    if (typeof data.digest === "string") data.digest = data.digest.replace(/^sha256:/, "");
    Object.assign(args, data, { filename: name });
  }
  if (set != null) {
    const data = { ...args.data };
    for (const pair of [set].flat()) {
      const i = typeof pair === "string" ? pair.indexOf("=") : -1;
      if (i < 1 || !/^[a-zA-Z][\w-]*$/.test(pair.slice(0, i))) fail("usage", "use --set name=value");
      const key = pair.slice(0, i);
      if (Object.hasOwn(data, key)) fail("usage", key + " was given twice");
      data[key] = pair.slice(i + 1);
    }
    args.data = data;
  }
  return { ...args, why, path: where };
}

const talkQuery = {
  right: "work", args: "[words:text...] --agent:agent --harness:text --machine:machine --since:time --limit:int=8",
  row: row => [row.ref, row.agent ?? row.harness, row.title],
  remarks({ missing = [], damaged }, lang) {
    const zh = lang === "zh";
    const notes = missing.map(machine => zh ? "无法联系 " + machine : machine + " could not be asked");
    if (damaged) notes.push(zh ? `${damaged} 行损坏` : `${damaged} damaged ${damaged === 1 ? "line" : "lines"}`);
    return [notes.join(zh ? "；" : "; ")];
  },
  filterHandle(view, name, word) {
    if (name === "machine" && view.store.value("SELECT 1 FROM session WHERE machine=? AND NOT coalesce(held,0)", word)) return { id: word };
  },
  run: (hub, args, caller) => talks(hub, args, who(caller))
};
const callerZone = (hub, caller) => caller?.zone ?? (caller?.name ? hub.tables.session?.get(caller.name)?.zone : null) ?? null;
const zoneHome = (hub, zone) => hub.live.helm?.writer?.(zone ?? "", hub.ledger.vector()) ?? hub.ledger.writer("artifact", { zone: zone ?? null });

function artifactZone(hub, word, defaultZone, caller, { dropped = false, allowNew = false } = {}) {
  if (typeof word !== "string" || !word) return defaultZone ?? null;
  let key;
  try { key = address(word, defaultZone ?? null); } catch { return undefined; }
  const visible = a => a && !a.held && (a.version !== 0 || a.beside > 0) && (!a.gone || dropped);
  const canSee = item => !caller?.trust || permitted(hub, who(caller), "see", placeOf(item));
  if (key.id) {
    const a = hub.tables.artifact.get(key.id);
    return visible(a) && canSee(a) ? a.zone ?? null : undefined;
  }
  if (allowNew && key.name && isWritableType(hub, key.name, defaultZone ?? null))
    return canSee({ zone: defaultZone ?? null }) ? defaultZone ?? null : undefined;
  if (allowNew && (key.place || key.type)) return canSee(key) ? key.zone ?? null : undefined;
  if (key.place) {
    if (!canSee(key)) return undefined;
    if (key.place.endsWith("/")) return key.zone ?? null;
    const a = atPlace(hub, key) ?? (() => {
      const id = hub.store.value("SELECT entry FROM moved WHERE zone=? AND fold=?", key.zone ?? "", key.fold);
      return id ? hub.tables.artifact.get(id) : null;
    })();
    return visible(a) && canSee(a) ? a.zone ?? null : undefined;
  }
  const found = matchByKind(hub, key, defaultZone ?? null).find(a => visible(a) && canSee(a));
  return found ? found.zone ?? null : undefined;
}
function writeHome(hub, args, caller) {
  const zone = artifactZone(hub, args.where, args.zone ?? callerZone(hub, caller), caller, { dropped: args.back != null, allowNew: true });
  return zone === undefined ? hub.ledger.name : zoneHome(hub, zone);
}
function fileHome(hub, args, caller) {
  const zone = artifactZone(hub, args.what, callerZone(hub, caller), caller);
  return zone === undefined ? hub.ledger.name : zoneHome(hub, zone);
}
function releaseHome(hub, args, caller) {
  const zone = artifactZone(hub, args.to, callerZone(hub, caller), caller, { allowNew: true });
  return zone === undefined ? hub.ledger.name : zoneHome(hub, zone);
}
function explicitHome(hub, { zone }, caller) {
  return zone != null && (!caller.trust || may(hub, who(caller), "see", zone)) ? zoneHome(hub, zone) : hub.ledger.name;
}
function undoHome(hub, args, caller) {
  if (args.zone != null) return explicitHome(hub, args, caller);
  if (typeof args.who !== "string" || args.since == null) return hub.ledger.name;
  const raw = args.since, ms = typeof raw === "string" ? duration(raw) : NaN;
  const since = Number.isSafeInteger(raw) ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw)
    : Number.isFinite(ms) ? hub.now() - ms : Date.parse(String(raw));
  if (!Number.isSafeInteger(since)) return hub.ledger.name;
  const by = args.who.replace(/^@/, ""), canSee = z => !caller?.trust || may(hub, who(caller), "see", z);
  const zones = hub.store.all(`SELECT DISTINCT a.zone FROM version h
    JOIN artifact a ON a.id=h.entry LEFT JOIN version t ON t.entry=h.entry AND t.n=h.other AND t.state='taken' AND t.went=h.n
    WHERE h.state='head' AND coalesce(h.ended,h.at)>=? AND (h."by"=? OR (h."by"='hub' AND t."by"=?))
      AND a.era IS NULL AND a.gone IS NULL`, since, by, by).map(r => r.zone).filter(canSee);
  const homes = new Set(zones.map(z => zoneHome(hub, z)).filter(Boolean));
  return homes.size === 1 ? [...homes][0] : hub.ledger.name;
}
function readBase(hub, args, caller) {
  if (args.base != null || args.back != null || args.source?.files != null) return {};
  const zone = args.zone ?? callerZone(hub, caller), actor = { ...who(caller), zone };
  let key;
  try { key = args.where ? address(args.where, zone) : null; } catch { return {}; }
  if (!key || key.n || key.part || key.place?.endsWith("/")) return {};
  const entry = key.type || (key.name && isWritableType(hub, key.name, zone)) ? target(hub, actor, taskInput(hub, input(args))).entry
    : key.place ? atPlace(hub, key) : resolve(hub, actor, key);
  if (!entry) return {};
  const n = hub.store.value("SELECT n FROM reading WHERE reader=? AND entry=?", actor.name, entry.id);
  return n != null ? { entry: entry.id, n } : {};
}

const entryHome = (hub, row) => hub.tables.artifact.get(row.entry)?.zone ?? "";
const contextType = Object.assign((window, word) => { register(window); return word.includes("/") ? word : "context/" + word; }, { board: "context" });
const verbs = {
  decide: decide(file, write),
  write: {
    say: "write a new entry or a version at an address", right: "say", at: writeHome, bind: readBase, holds: true, waits: true, ownScreen: ["text"], boards: { type: contextType },
    eg: ['swarm write core:/plan.md --text "A first draft"'],
    about: { type: "Entry type", propose: "Write as a proposal for review instead of updating head" },
    args: "<where:place> [source:local|--text|--copy|--back] [why:text...] --text:text --copy:file --back:int --base:int, --type:type --title:text --name:text --zone:zone --task:task --tell:address, --replaces:file --set* --propose?",
    filterHandle(view, name, word, caller, args) {
      if (name !== "where" || !args?.zone) return;
      const key = address(word, args.zone);
      if (key.id) return;
      const zone = Object.hasOwn(key, "zone") ? key.zone : args.zone;
      return { kind: "place", id: word, place: zone ?? "*", row: { word, zone } };
    },
    run: async (hub, args, caller) => write(hub, input(args), who(caller))
  },
  "file.accept": {
    say: "accept a version that waits beside the head", right: "work", at: fileHome, waits: true, eg: ['swarm file accept A12@2 "checked"'],
    args: "<what:file> [why:text...] --share:int",
    run: async (hub, { what, why, share }, caller) => accept(hub, what, why, who(caller), share)
  },
  "file.decline": {
    say: "decline or withdraw a proposed version", right: "say", at: fileHome, eg: ['swarm file decline A13@2 "superseded"'], args: "<what:file> <why:text...>",
    run: (hub, { what, why }, caller) => decline(hub, what, why, who(caller))
  },
  "file.release": {
    right: "lead", at: releaseHome, waits: true, say: "release clean text to a different boundary after personal review",
    about: { to: "Destination zone and path" },
    args: "<what:file> --to!:place <why:text...>", eg: ['swarm file release A12 --to core:/summary.md "for review"'],
    run: async (hub, args, caller) => release(hub, args, who(caller))
  },
  "file.set": {
    say: "move an entry or record its scope, owner and last review", right: "work", at: fileHome, waits: true, boards: { type: contextType },
    about: { to: "New address or zone to move the entry to", type: "Entry type", checked: "Note confirming the entry was reviewed and is current" },
    args: "<what:file> --to:place --title:text --type:type --name:text --owner:address --covers:text* --due:time --checked:text",
    eg: ["swarm file set A12 --covers src/parser/**"], run: async (hub, args, caller) => change(hub, args, who(caller))
  },
  "file.drop": {
    say: "remove an entry from current lists and kits", right: "work", at: fileHome, args: "<what:file> <why:text...> --anyway?",
    eg: ["swarm file drop A12 superseded"], run: (hub, args, caller) => drop(hub, args, who(caller))
  },
  "file.follow": {
    say: "combine changes to an entry or folder in one notice", right: "see", at: fileHome, args: "<what:place> --wake? --stop?",
    eg: ["swarm file follow core:/plans/"], run: (hub, args, caller) => follow(hub, args, who(caller))
  },
  "file.undo": {
    say: "undo one author's changes without reversing later work", right: "lead", at: undoHome, waits: true, preview: true,
    args: "<who:agent> --since!:time --zone:zone", eg: ["swarm file undo ada --since 2h"],
    run: async (hub, args, caller) => undo(hub, args.who, args.since, "Reverse edits by " + args.who, who(caller), { zone: args.zone, dry: caller.dry })
  },
  "vault.export": {
    say: "export the visible version history to a new local folder", right: "see", at: "here", waits: true,
    args: "<zone:zone> <to:local>", eg: ["swarm vault export core backup"],
    run: async (hub, { zone }, caller) => exportVault(hub, zone, who(caller))
  },
  "vault.import": {
    say: "import a checked version history into a vault", right: "lead", at: explicitHome, waits: true,
    args: "<from:local> --zone!:zone", eg: ["swarm vault import backup --zone archive"],
    run: async (hub, { zone, from }, caller) => importVault(hub, zone, from, who(caller))
  },
  "kit.allow": {
    say: "review or revoke a local executable part", right: "own", at: "here", place: (_, caller) => ({ person: caller.person }), args: "<part:text> --no? --ticket --confirmed --zone:zone --role:text",
    eg: ["swarm kit allow server/docs"], run(hub, { part, zone, role, ...reply }, caller) {
      const user = who(caller);
      if (zone && !may(hub, user, "see", zone)) absent();
      return authorize(hub, { name: user.name, person: user.person, zone: zone ?? user.zone, role: role ?? "build" }, part, user, reply);
    }
  },

};

const fileHandle = {
  find(hub, name, caller) {
    const key = address(name, caller.zone);
    if (programFile(key)) return { word: name, zone: caller.zone };
    if (key.place?.endsWith("/")) return { ...key, word: name };
    const a = resolve(hub, caller, key);
    if (!a && readRelay(hub, caller, key.id, key.n, key.part)) return { word: name, zone: caller.zone };
    return a && { ...a, word: "A" + a.id + (key.n ? "@" + key.n : "") + (key.part ? "#" + key.part : "") };
  },
  id: a => a.word, place: placeOf
};
export const context = {
  name: "context", head, upload, skill: "swarm-context", sql, undo, places, erase, exportVault, importVault, of, refresh, brief, waitsNote, authorize, show, heard, completed, lessons, knowledge, activeDecisions, jobs: { ...guardJobs, "context.capture": capture, "message.bind": bind }, back, read, readRelay, open, file, mark, stale, write, writePlan, writeRelay, accept, decline, allowed, approved, checkPreview, consent, preview, keep, resolve: artifactOf,
  needs: ["zone", "post", "type", "guard", "message"], types: register, start: install, talk, talks, verbs, rows,
  join(hub) {
    if (!hub.peer) return;
    joinTalk(hub);
    joinUploads(hub, zoneHome);
    joinRoom(hub);
  },
  reads: { ...reads,
    talks: { ...talkQuery, command: "talk.find", say: "find a conversation by its words", eg: ['swarm talk find "importer"'] },
    recentTalks: { ...talkQuery, command: "talk.list", say: "list the newest conversations", eg: ["swarm talk list"] },
    recording: { command: "talk.read", remarks: talkQuery.remarks, right: "work", say: "read an authorized conversation on the machine that keeps it",
      args: "<id:text> --page:text --limit:int=20", eg: ["swarm talk read main/pi/abc"],
      row: row => [row.n, row.who, row.text], run: (hub, args, caller) => talk(hub, args, who(caller)) },
    skills: { command: "skill.list", right: "see",
      words: rows => rows.map(r => "A" + r.id + "@" + r.version + "  " + r.title + "  " + (r.verdict ?? "not compared yet")).join("\n") || "No skills match.",
      say: "show current skills and their observed results",
      args: "FILTERS", eg: ["swarm skill list --zone core"], run(hub, args, caller) {
        return list(hub, { ...args, kind: "skill" }, caller).rows.map(row => {
          const result = hub.store.value("SELECT result FROM skill_result WHERE entry=? AND n=?", row.id, row.version);
          const uses = hub.store.value("SELECT count(*) FROM used WHERE entry=? AND wrong IS NULL", row.id);
          const { name, description } = hub.tables.artifact.get(row.id).data ?? {};
          return { ...row, name: name ?? row.name, description, uses, ...(result && JSON.parse(result)) };
        });
      } },
    kit: { command: "kit.show", words: kitWords, say: "show a session's kit with its sources and restrictions", right: "see",
    about: { "why": "Explain why each part was included or skipped", behind: "List sessions running an older kit" },
    args: "[agent:agent] --zone:zone --role:text --task:task --part:text --why? --behind?", eg: ["swarm kit show --zone core --role build --why"],
    run: (hub, args, caller) => hub.access ? hub.kit(args) : show(hub, args, who(caller)) } },
  events: Object.fromEntries(["context.changed", "context.beside", "context.settled", "context.moved", "context.dropped",
    "context.stale", "context.checked", "context.undone", "context.released", "context.missing", "kit.changed", "kit.allowed", "kit.tried",
    "skill.proposed", "skill.judged"].map(kind => [kind, { keep: "year" }])),
  handles: { file: fileHandle, place: {
    find: (hub, name, caller) => {
      const key = address(name, caller.zone);
      return { word: name, zone: key.id ? artifactOf(hub, name, caller, { dropped: true }).zone : Object.hasOwn(key, "zone") ? key.zone : caller.zone };
    },
    id: a => a.word, place: a => a.zone ?? "*"
  } },
  on: { "repo.landed": landed, "kit.tried": instructionUsed },
  due: {
    "context.due": { table: "artifact", at: "due", open: "due IS NOT NULL AND stale IS NULL AND gone IS NULL AND era IS NULL", run: overdue },
    "context.notify": { table: "file_notice", at: "due", open: "due IS NOT NULL", run: notify }
  },
  tables: {
    room_hold: { writer: "group", key: "id", sees: "0" },
    covered: { key: "entry", writer: "zone", home: entryHome, sees: "entry IN (SELECT id FROM artifact)" },
    named: { key: "entry", writer: "zone", home: (h, v) => entryHome(h, { entry: Number(v.source.slice("artifact/".length)) }),
      sees: "entry IN (SELECT id FROM artifact) AND source IN (SELECT 'artifact/'||id FROM artifact)" },
    file_action: { writer: "zone", home: (_hub, a) => a.zone ?? "", sees: "entry IN (SELECT id FROM artifact)" },
    file_notice: { writer: "zone", home: entryHome, sees: "reader IN (SELECT name FROM me)" },
    artifact: { writer: "zone", home: (_hub, a) => a.zone ?? "", json: ["data"], hides: { path: "never", body: "never" },
      sees: "(zone IN (SELECT zone FROM reach) OR (zone IS NULL AND ((SELECT admin_all FROM meta) OR (SELECT shelf FROM meta) AND fold LIKE '/attached/%'))) AND held IS NOT 1 AND (version IS NOT 0 OR beside>0 OR EXISTS (SELECT 1 FROM main.version v WHERE v.entry=main.artifact.id AND v.state='beside' AND v.cause='guard' AND v.erased IS NULL AND (v.\"by\" IN (SELECT name FROM me) OR main.artifact.zone IN (SELECT zone FROM reach WHERE level>=4) OR (main.artifact.zone IS NULL AND (SELECT admin_all FROM meta)))))" },
    version: { writer: "zone", key: "entry", home: entryHome, json: ["data"],
      sees: "entry IN (SELECT id FROM artifact) AND (cause IS NOT 'guard' OR \"by\" IN (SELECT name FROM me) OR entry IN (SELECT id FROM main.artifact WHERE zone IN (SELECT zone FROM reach WHERE level>=4) OR (zone IS NULL AND (SELECT admin_all FROM meta))))" },
    moved: { writer: "zone", key: "fold", sees: "entry IN (SELECT id FROM artifact) AND (zone IN (SELECT zone FROM reach) OR (zone='' AND (SELECT admin_all FROM meta)))" },
    used: { writer: "zone", key: "task", home: entryHome,
      sees: "entry IN (SELECT id FROM artifact) AND task IN (SELECT id FROM task)" },
    skill_proposal: { writer: "zone", key: "entry", home: entryHome, sees: "entry IN (SELECT id FROM artifact)" },
    skill_result: { writer: "zone", key: "entry", home: entryHome, sees: "entry IN (SELECT id FROM artifact)" },
    reading: { key: "reader", sees: "reader IN (SELECT name FROM me)" },
    follow: { key: "reader", sees: "reader IN (SELECT name FROM me)" }
  },
  digests: ["version.digest"]
};
