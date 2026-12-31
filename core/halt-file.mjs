import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { fail } from "./answer.mjs";
import { local } from "./rights.mjs";
import { mask } from "./scrub.mjs";

function isPerson(caller) {
  if (!caller || caller.agent) return false;
  return caller.role === "user" || Boolean(caller.proof) || Boolean(caller.final);
}

function readLiveShiftsReadOnly(file) {
  if (!file || !fs.existsSync(file)) return [];
  using db = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
  return db.prepare(`SELECT sh.*,s.origin AS origin,s.state AS status,s.ended AS closed
    FROM shift sh JOIN session s ON s.name=sh.session WHERE sh.ended IS NULL AND sh.pid IS NOT NULL`).all()
    .map(shift => ({ shift, session: { origin: shift.origin, state: shift.status, ended: shift.closed } }));
}

export function readEmergencyHalt(dir) {
  if (!dir) return null;
  const file = path.join(dir, "HALT");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}

export function writeEmergencyHalt({
  stateDir,
  dbFile,
  key = randomUUID(),
  person = "user",
  why = "emergency halt",
  caller = local,
  shifts = null,
  freezeFn,
  isManagedShift = () => true
} = {}) {
  if (!stateDir) throw fail("usage", "stateDir is required");
  if (!caller || caller.agent || caller.origin === "program" || caller.proof === "program" || !isPerson(caller)) {
    throw fail("person", "only an authorized local person may trigger the emergency halt");
  }

  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const marker = {
    key: String(key),
    at: Date.now(),
    person: caller.person ?? person,
    why: mask(String(why)),
    scope: "*",
    now: true,
    pid: process.pid
  };

  const file = path.join(stateDir, "HALT");
  const tmp = file + ".tmp." + process.pid + "." + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(marker, null, 2) + "\n", { mode: 0o600, flush: true });
  fs.renameSync(tmp, file);

  const targets = [];
  const skipped = [];
  const candidateShifts = shifts ?? readLiveShiftsReadOnly(dbFile);
  for (const item of candidateShifts) {
    const { shift, session } = item;
    if (!isManagedShift(shift, session)) {
      skipped.push({ session: shift.session, pid: shift.pid });
      continue;
    }
    targets.push(shift.born != null && shift.boot != null && shift.group != null
      ? { pid: shift.pid, born: shift.born, boot: shift.boot, group: shift.group }
      : shift.pid);
  }
  const freezeResult = targets.length && freezeFn ? freezeFn(targets) : { frozen: [], bornBetween: [], roots: [], passes: 0 };

  return { file, marker, frozen: freezeResult.frozen, skipped, bornBetween: freezeResult.bornBetween };
}
