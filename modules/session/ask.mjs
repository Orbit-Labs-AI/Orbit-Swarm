import path from "node:path";
import { fail } from "../../core/answer.mjs";
import { local, localOwner } from "../../core/rights.mjs";
import { hash } from "node:crypto";

export const askSQL = `
CREATE TABLE IF NOT EXISTS ask (
  session TEXT NOT NULL, shift INTEGER NOT NULL, id TEXT NOT NULL, native TEXT NOT NULL, expired INTEGER, at INTEGER NOT NULL, what TEXT NOT NULL, tool TEXT, detail TEXT, choices TEXT,
  answer TEXT, by TEXT, answered INTEGER, permit INTEGER, PRIMARY KEY (session, shift, id)
);
CREATE TABLE IF NOT EXISTS permit (
  id INTEGER PRIMARY KEY, zone TEXT NOT NULL, session TEXT, tool TEXT NOT NULL, pattern TEXT NOT NULL, boundary TEXT, by TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER,
  used INTEGER NOT NULL DEFAULT 0, last INTEGER, ended INTEGER
);
CREATE INDEX IF NOT EXISTS ask_live ON ask(session,shift) WHERE expired IS NULL AND answer IS NULL;
CREATE INDEX IF NOT EXISTS permit_live ON permit(zone,tool) WHERE ended IS NULL;`;

function operation({ tool, detail }) {
  if (typeof tool !== "string" || !tool || typeof detail !== "string") return null;
  let value;
  try { value = JSON.parse(detail); } catch { return null; }
  const { executable, workspace, argv, options, shell } = value ?? {};
  if (shell !== false || ![executable, workspace].every(p => typeof p === "string" && path.isAbsolute(p) &&
      path.normalize(p) === p) || !Array.isArray(argv) || !argv.every(s => typeof s === "string") ||
      !options || typeof options !== "object" || Array.isArray(options) ||
      /^(?:[abdcktz]?sh|bash|fish|pwsh|powershell|cmd|env|xargs|sudo)$/i.test(path.basename(executable)) ||
      Object.keys(value).some(k => !["executable", "workspace", "argv", "options", "shell"].includes(k))) return null;
  return { tool, executable, workspace, argv, options, shell };
}

const asLine = words => words.map(w => /\s/.test(w) ? JSON.stringify(w) : w).join(" ");

export function describeAsk({ what, tool, detail, cwd } = {}) {
  let fields = null;
  let plain = typeof detail === "string" ? detail.trim() : null;
  if (plain) {
    try {
      const parsed = JSON.parse(plain);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) fields = parsed;
      else if (typeof parsed === "string") plain = parsed.trim();
    } catch {}
  }
  let command = null;
  let folder = cwd ?? null;
  if (fields) {
    const { tool: _t, executable, argv, shell: _s, command: cmd, workspace, cwd: fieldCwd, options, ...rest } = fields;
    folder = workspace ?? fieldCwd ?? options?.cwd ?? folder;
    if (typeof executable === "string") {
      command = asLine([executable, ...(Array.isArray(argv) ? argv.map(String) : [])]);
    } else if (typeof cmd === "string" && cmd.trim()) {
      command = cmd.trim();
    } else {
      const entries = Object.entries(rest).filter(([, v]) => v != null && v !== "");
      if (entries.length) command = entries.map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(" ");
    }
  } else if (plain) {
    command = plain;
  }
  const action = (what && what !== "permission" ? what : null) ?? command ?? tool ?? null;
  return { action, command, folder, tool: tool ?? null };
}

export function localAsk(hub, session, id) {
  const row = hub.store.get(
    `SELECT a.what, a.tool, a.detail, coalesce(s.cwd, b.cwd) AS cwd
     FROM ask a LEFT JOIN session s ON s.name = a.session
     LEFT JOIN shift b ON b.session = a.session AND b.n = a.shift
     WHERE a.session = ? AND a.id = ? ORDER BY a.rowid DESC LIMIT 1`,
    session, id
  );
  return row ? describeAsk(row) : null;
}

const active = "expired IS NULL AND answer IS NULL";
const publicAsk = ({ id, at, choices }) => ({ id, at, what: "permission", choices: JSON.parse(choices) });

export function pending(hub, name, shift) {
  return hub.store.all(`SELECT * FROM ask WHERE session=? AND shift=? AND ${active} ORDER BY rowid`, name, shift).map(publicAsk);
}

export function expire(hub, name, n, why = "permission timed out; command did not run") {
  for (const { id } of pending(hub, name, n)) retirePermission(hub, name, id, why);
  hub.store.run(`UPDATE ask SET expired=? WHERE session=? AND shift=? AND ${active}`, hub.now(), name, n);
}

export function ask(hub, s, fact) {
  const { store } = hub, name = s.name, n = s.shift, native = JSON.stringify(fact.id), at = hub.now();
  const op = operation(fact);
  const choices = fact.choices.filter(c => c === "once" || c === "no");
  if (op && choices.includes("once") && s.zone) choices.splice(choices.indexOf("once") + 1, 0, "session", "zone");
  const id = n + ":" + (1 + store.value("SELECT count(*) FROM ask WHERE session=? AND shift=?", name, n));
  const previous = store.get(`SELECT id FROM ask WHERE session=? AND shift=? AND native=? AND ${active}`, name, n, native);
  if (previous) {
    retirePermission(hub, name, previous.id);
    store.run("UPDATE ask SET expired=? WHERE session=? AND shift=? AND id=?", at, name, n, previous.id);
  }
  store.run("INSERT INTO ask(session,shift,id,native,at,what,tool,detail,choices) VALUES(?,?,?,?,?,?,?,?,?)",
    name, n, id, native, at, fact.what ?? "permission", fact.tool ?? null, fact.detail ?? null, JSON.stringify(choices));
  return { id, at, what: "permission", choices };
}

function digest(hub, row) {
  const op = operation(row);
  return op ? hub.modules.human.permissionDigest({ ...op, options: { workspace: op.workspace, options: op.options } }) :
    "sha256:" + hash("sha256", JSON.stringify([row.tool, row.what, row.detail]));
}

function current(hub, name, id) {
  const s = hub.tables.session.get(name);
  if (s?.state !== "blocked" || s.ended) return;
  return hub.store.get(`SELECT * FROM ask WHERE session=? AND shift=? AND id=? AND ${active}`, name, s.shift, id);
}

export function raisePermission(hub, s, id, reply) {
  const row = current(hub, s.name, id);
  if (!row) return;
  const choices = JSON.parse(row.choices), permit = permitted(hub, s, { ...row, choices });
  if (permit != null) return reply(hub, { name: s.name, ask: id, choice: "once", permit }, local);
  // The ledger gets a handle and a digest, never the executable, arguments or workspace; EXACT says that it is one complete command, which may be allowed for the whole session.
  const data = { agent: s.name, ask: id, digest: digest(hub, row), ...(choices.includes("session") && { exact: true }) };
  hub.modules.human.raise(hub, { type: "permission", source: "session/" + s.name, zone: s.zone,
    cause: "permission:" + s.name + ":" + id + ":" + data.digest,
    about: s.task ? ["task/" + s.task] : [], data });
}

export function permissionSource(hub, reply) {
  const still = (hub, { data }) => {
    const row = current(hub, data.agent, data.ask);
    return row && data.digest === digest(hub, row);
  };
  hub.modules.human.registerSource(hub, "permission", {
    still,
    timeout(hub, notice) {
      const { agent: name, ask } = notice.data;
      if (hub.live.shifts && still(hub, notice)) reply(hub, { name, ask, choice: "no", why: "timeout", fromNotice: true }, local);
    },
    revoke(hub, { data }, caller) {
      const shift = Number(data.ask.split(":")[0]);
      const permit = hub.store.value("SELECT permit FROM ask WHERE session=? AND shift=? AND id=?", data.agent, shift, data.ask);
      return permit != null && drop(hub, permit, caller);
    },
    answers: {
      default(hub, notice, decision, caller) {
        if (!still(hub, notice)) fail("state", "check the current permission requests");
        if (decision.by !== "user") fail("person", "only the local owner may answer");
        const { agent: name, ask } = notice.data;
        const choice = decision.choice;
        reply(hub, { name, ask, choice, fromNotice: true }, caller);
        return { action: choice === "no" ? "agent.refuse" : "agent.allow" };
      }
    }
  });
}

export function retirePermission(hub, name, id, why) {
  const row = hub.store.get("SELECT * FROM ask WHERE session=? AND id=?", name, id);
  if (row) hub.modules.human.settle(hub, "permission:" + name + ":" + id + ":" + digest(hub, row), why);
}


export function permitted(hub, s, fact) {
  const op = operation(fact);
  if (!op || !s.zone || s.ended || s.held || !fact.choices.includes("once") || hub.modules.human?.halted?.(hub, s)?.length) return null;
  const zones = new Set();
  let zone = s.zone;
  while (zone && !zones.has(zone)) {
    zones.add(zone);
    if (zone === s.boundary) break;
    zone = hub.tables.zone.get(zone)?.parent;
  }
  for (const here of zones) {
    const row = hub.store.get(`SELECT id FROM permit WHERE zone=? AND boundary IS ? AND (session IS NULL OR session=? AND zone=?)
      AND tool=? AND pattern=? AND ended IS NULL AND (until IS NULL OR until>?) ORDER BY id DESC LIMIT 1`,
    here, s.boundary ?? null, s.name, s.zone, op.tool, JSON.stringify(op), hub.now());
    if (row) return row.id;
  }
  return null;
}

export function answer(hub, name, id, choice, caller, send, { why, permit } = {}) {
  return hub.tx(() => {
    localOwner(caller);
    const s = hub.tables.session.get(name), { store } = hub, at = hub.now();
    const row = s && store.get(`SELECT a.* FROM ask a JOIN shift b ON b.session=a.session AND b.n=a.shift
      WHERE a.session=? AND a.shift=? AND a.id=? AND a.expired IS NULL AND a.answer IS NULL
      AND b.kind='program' AND b.state='running' AND b.ended IS NULL`, name, s.shift, id);
    if (!row || s.ended || s.state !== "blocked") fail("missing", "check the current permission requests");
    const choices = JSON.parse(row.choices);
    if (!choices.includes(choice)) fail("usage", "this choice was not offered");
    if (choice !== "no" && (s.held || hub.modules.human?.halted?.(hub, s)?.length)) fail("state", "session is held");
    const op = operation(row);
    if (permit != null) {
      if (choice !== "once" || permitted(hub, s, { ...row, choices }) !== permit) fail("state", "permit no longer applies");
      store.run("UPDATE permit SET used=coalesce(used,0)+1,last=? WHERE id=?", at, permit);
    } else if (choice === "session" || choice === "zone") {
      if (!op) fail("content", "incomplete operation");
      store.run(`INSERT INTO permit(zone,session,tool,pattern,boundary,by,at,used) VALUES(?,?,?,?,?,?,?,0)`,
        s.zone, choice === "session" ? name : null, op.tool, JSON.stringify(op), s.boundary ?? null, caller.name, at);
      permit = store.value("SELECT last_insert_rowid()");
    }
    store.run("UPDATE ask SET answer=?,by=?,answered=?,permit=? WHERE session=? AND shift=? AND id=?",
      choice, caller.name, at, permit ?? null, name, s.shift, id);
    send({ do: "answer", id: JSON.parse(row.native), choice: choice === "no" ? "no" : "once", why });
    const next = pending(hub, name, s.shift)[0] ?? null;
    if (choice === "no") {
      const now = hub.now();
      const prior = hub.store.value(
        "SELECT count(*) FROM event WHERE kind='session.refused' AND ref=? AND at>=?",
        "session/" + name, now - 600_000
      ) ?? 0;
      const hitDenied = prior + 1 >= 5;
      hub.emit("session.refused", {
        ref: "session/" + name, zone: s.zone, by: caller.name,
        ...(hitDenied && { level: 2, class: "refusal", code: "denied", thing: "session/" + name,
          text: `Session ${name} was denied permissions ${prior + 1} times within 10 minutes.` }),
        data: { who: name, ask: id, what: "permission", for: choice, permit, ...(hitDenied && { count: prior + 1, code: "denied" }) }
      });
    } else {
      hub.emit("session.allowed", { ref: "session/" + name, zone: s.zone,
        by: caller.name, data: { who: name, ask: id, what: "permission", for: choice, permit } });
    }
    return { id, permit, next };
  });
}

export function drop(hub, id, caller) {
  localOwner(caller);
  return hub.store.run("UPDATE permit SET ended=? WHERE id=? AND ended IS NULL", hub.now(), id).changes > 0;
}
