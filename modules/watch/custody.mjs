import fs from "node:fs";
import { once } from "node:events";
import { Worker, workerData, parentPort } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { createHash } from "node:crypto";
import { fail } from "../../core/answer.mjs";
import { readErasureJournal } from "../../core/erasure.mjs";
import { exchange } from "../../core/export.mjs";
import { stateDirOf } from "../../core/move.mjs";
import { atTerminal } from "../../core/rights.mjs";
import { mask } from "../../core/scrub.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const limit = 32 * 1024 * 1024;

function manifest(file) {
  using db = new DatabaseSync(file, { readOnly: true });
  db.exec("BEGIN");
  const gone = new Set(readErasureJournal(path.join(path.dirname(file), "erased.ndjson")).map(row => row.ref));
  const shared = new Set(), zones = [];
  for (const { id, parent, kind } of db.prepare("SELECT id,parent,kind FROM zone WHERE state='open' AND NOT isolated AND NOT coalesce(held,0) ORDER BY id").iterate()) {
    if (gone.has("zone/" + id) || parent && !shared.has(parent)) continue;
    shared.add(id);
    zones.push({ id, kind });
  }
  function records(kind, query) {
    const rows = [];
    for (const row of db.prepare(query + " AND NOT coalesce(held,0) AND NOT EXISTS " +
      "(SELECT 1 FROM guard_withheld WHERE thing=?||':'||" + kind + ".id) ORDER BY id").iterate(kind)) {
      if (!shared.has(row.zone) || gone.has(kind + "/" + row.id) || mask(row.text) !== row.text || mask(row.by) !== row.by) continue;
      rows.push({ ...row, by: "previous/" + row.by });
    }
    return rows;
  }
  const tasks = records("task", `SELECT id,zone,title AS text,by,created AS at,state FROM task WHERE title IS NOT NULL
    AND era IS NULL AND NOT coalesce(private,0) AND NOT coalesce(json_extract(spec,'$.private'),0)`);
  const announcements = records("message", `SELECT id,zone,text,sender AS [by],at,state FROM message
    WHERE kind='announcement' AND era IS NULL AND state IN ('open','done') AND text IS NOT NULL AND NOT coalesce(json_extract(plan,'$.erased'),0)
    AND EXISTS (SELECT 1 FROM json_each(message."to") WHERE value='@'||message.zone||'/*')`);
  return { format: 1, owner: "previous/user", zones, tasks, announcements };
}

function terminal(hub, caller) {
  if (!atTerminal(caller)) fail("right", "Use the owner's local terminal.");
  return exchange(stateDirOf(hub), caller.key);
}

function audit(hub, digest, action) {
  hub.emit("hub.custody", { by: "user", class: "access", level: 1, data: { digest, action, former: "previous/user" } });
}

if (workerData?.custody) parentPort.postMessage(manifest(workerData.custody));

async function handoff(hub, { confirm }, caller) {
  const folder = terminal(hub, caller), zh = caller.lang === "zh";
  const erasure = hub.live.erasure;
  if (hub.live.pendingWipes) fail("state", "Wait for pending erasures to finish.");
  const worker = new Worker(import.meta.filename, { workerData: { custody: hub.store.file }, execArgv: [] });
  let board;
  try { [board] = await once(worker, "message", { signal: AbortSignal.timeout(30000) }); }
  finally { await worker.terminate(); }
  if (!board.zones.length) fail("state", "There are no shared zones to hand over.");
  if (hub.live.pendingWipes || erasure !== hub.live.erasure) fail("clash", "Erasures changed the board. Review again.");
  const bytes = Buffer.from(JSON.stringify(board, null, 2) + "\n");
  if (bytes.length > limit) fail("full", "The handover history exceeds 32 MiB.");
  const digest = sha(bytes);
  if (!confirm) {
    const list = board.zones.map(z => z.id).join(", ") + "\n" + [...board.tasks, ...board.announcements]
      .map(r => [r.zone, r.id, r.by, r.state, JSON.stringify(r.text)].join(" ")).join("\n");
    const warning = zh ? "请逐项核对。以后的抹除传不到这份记录。确认后重跑并加上" :
      "Review these records. Later erasures cannot reach this copy. To confirm, repeat with";
    return { preview: true, digest, say: list + "\n" + warning + " --confirm " + digest };
  }
  if (confirm !== digest) fail("clash", "The records changed. Review the list again.");
  fs.mkdirSync(path.join(folder, "archive"), { mode: 0o700 });
  fs.writeFileSync(path.join(folder, "archive/history.json"), bytes, { flag: "wx", mode: 0o600 });
  audit(hub, digest, "packed");
  return { digest, say: (zh ? "请另行把校验值交给新主人：" : "Give the new owner this digest separately: ") + digest };
}

function inherit(hub, { digest }, caller) {
  const folder = terminal(hub, caller), state = stateDirOf(hub);
  if (hub.live.helm || ["zone", "task", "message", "session", "artifact", "person", "granted", "device", "invite"]
    .some(table => hub.store.value("SELECT 1 FROM " + table + " LIMIT 1")))
    fail("state", "Start with a fresh installation, before inviting anyone.");
  const source = path.join(folder, "history.json");
  if (!fs.lstatSync(source).isFile()) fail("usage", "Choose a handover package.");
  const bytes = fs.readFileSync(source);
  if (bytes.length > limit || sha(bytes) !== digest) fail("clash", "The handover digest does not match.");
  let board;
  try { board = JSON.parse(bytes.toString()); }
  catch { fail("usage", "Choose a handover package."); }
  if (board?.format !== 1 || board.owner !== "previous/user" || !Array.isArray(board.zones) || !board.zones.length)
    fail("usage", "Use a verified handover package.");
  // Only the zone identifiers and their kind become active. No past words become orders or live identities.
  for (const { id, kind } of board.zones) {
    if (typeof id !== "string" || !["zone", "vault"].includes(kind) || hub.tables.zone.get(id)) fail("usage", "Invalid handover zone.");
    hub.modules.zone.openZone(hub, id, { kind, auto: false }, caller.name);
  }
  const history = "previous-" + digest + ".json";
  const file = path.join(state, history);
  if (!fs.existsSync(file)) fs.linkSync(source, file);
  else if (!fs.lstatSync(file).isFile() || sha(fs.readFileSync(file)) !== digest) fail("clash", "History already exists.");
  audit(hub, digest, "received");
  return { history, digest, say: caller.lang === "zh" ? "已建分区，旧记录在 state/" + history + "。请重新邀请成员。" :
    "Zones created. Read the old records in state/" + history + ". Invite members again." };
}

export const custody = {
  "server.handoff": { at: "here", waits: true, right: "own", final: true, preview: false, args: "<directory:local> --confirm:text",
    say: "Review shared zones, tasks and announcements; confirm the digest to pack them",
    eg: ["swarm server handoff /path/to/package"], run: handoff },
  "server.inherit": { at: "here", right: "own", final: true, preview: false, args: "<directory:local> <digest>",
    say: "Take over approved zones and history on a fresh installation",
    eg: ["swarm server inherit /path/to/package DIGEST"], run: inherit }
};
