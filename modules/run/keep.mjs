import fs from "node:fs/promises";
import path from "node:path";
import { STATE } from "../../core/paths.mjs";

const day = 86400000;
const saved = path.join(STATE, "failed-runs");

function removeAt(hub, name, until) {
  const key = "retained/" + name;
  if (!hub.dueAt(key)) hub.at(key, until, () => fs.rm(path.join(saved, name), { recursive: true, force: true }));
}

export async function retain(hub, run, cwd) {
  const until = hub.now() + day, name = "R" + run + "-" + until;
  await fs.mkdir(saved, { recursive: true, mode: 0o700 });
  await fs.rename(cwd, path.join(saved, name));
  removeAt(hub, name, until);
}

export async function retained(hub) {
  const rows = [];
  let files;
  try { files = await fs.readdir(saved, { withFileTypes: true }); }
  catch (error) { if (error.code === "ENOENT") return rows; throw error; }
  for (const file of files) {
    const m = /^R(\d+)-(\d+)$/.exec(file.name);
    if (!file.isDirectory() || !m) continue;
    const until = Number(m[2]);
    removeAt(hub, file.name, until);
    if (until > hub.now()) rows.push({ id: Number(m[1]), path: path.join(saved, file.name), until });
  }
  return rows;
}

export function expiry(state, now) {
  return now + day * (state === "passed" ? 14 : 365);
}

function scope(hub) {
  if (!hub.ledger) return ["", []];
  return [" AND coalesce(home,?)=?", [hub.ledger.seed, hub.ledger.id]];
}

export function schedule(hub) {
  const [where, args] = scope(hub);
  const due = hub.store.value("SELECT min(expires) FROM run WHERE expires IS NOT NULL" + where, ...args);
  if (due != null && (hub.dueAt("run expiry") ?? Infinity) > due) {
    hub.at("run expiry", due, () => expire(hub, hub.now()));
  }
}

export function expire(hub, now) {
  hub.tx(() => {
    const table = hub.tables.run;
    const [where, args] = scope(hub);
    for (const row of table.all("WHERE expires<=?" + where + " ORDER BY expires LIMIT 100", now, ...args)) {
      const check = row.check && hub.tables.checks?.get(row.check);
      if (row.state === "passed" && check?.state === "on" && now < row.ended + 365 * day &&
        !table.first('WHERE "check"=? AND state=\'passed\' AND ended>?', row.check, row.ended)) {
        table.set(row.id, { expires: row.ended + 365 * day });
      } else table.set(row.id, { expires: null, log: null, kept: null });
    }
  });
  schedule(hub);
}
