/** Standing answers (S130) and away delegation with deputies (S133): append-only rules with live issuer fencing. */
import { json } from "../../core/value.mjs";
import { createHash } from "node:crypto";
import { isPerson } from "./point.mjs";
import { fail, NEVER_STANDING, parseSpan } from "./types.mjs";
import { canPersonAct } from "./who.mjs";

const DAY = 86_400_000;
const DEFAULT_STANDING_SPAN = 30 * DAY;
const SHELL_WRAPPERS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "cmd", "cmd.exe", "powershell", "pwsh"]);
const AWAY_FORMS = new Set(["decide", "review", "allow"]);

export const STANDING_SQL = `
CREATE TABLE IF NOT EXISTS standing (
  id INTEGER PRIMARY KEY, hub TEXT NOT NULL, person TEXT NOT NULL, lifts INTEGER,
  type TEXT, match TEXT, place TEXT, answer TEXT, deputy TEXT, may TEXT,
  since INTEGER, until INTEGER, most INTEGER,
  notice INTEGER, end TEXT, proof TEXT, at INTEGER NOT NULL, why TEXT
);
CREATE INDEX IF NOT EXISTS standing_lifts ON standing(lifts) WHERE lifts IS NOT NULL;
CREATE INDEX IF NOT EXISTS standing_person ON standing(person, lifts);
CREATE TABLE IF NOT EXISTS standing_use (
  rule INTEGER NOT NULL, notice INTEGER NOT NULL, rev INTEGER NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (rule, notice, rev)
) WITHOUT ROWID;
`;

function canonicalJson(x) {
  if (Array.isArray(x)) return "[" + x.map(canonicalJson).join(",") + "]";
  if (x && typeof x === "object") {
    return "{" + Object.keys(x).sort().filter(k => x[k] !== undefined)
      .map(k => JSON.stringify(k) + ":" + canonicalJson(x[k])).join(",") + "}";
  }
  return JSON.stringify(x);
}

/** Deterministic SHA-256 digest of a structured permission operation (tool, executable, argv, options). */
export function permissionDigest(op = {}) {
  const payload = {
    tool: op.tool ?? "",
    executable: op.executable ?? "",
    argv: Array.isArray(op.argv) ? op.argv.map(String) : [],
    options: typeof op.options === "string" ? json(op.options, "execution options") : op.options ?? {}
  };
  return "sha256:" + createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

/**
 * S130 / S/human.md §4.5: Standing permissions require a complete, non-shell-evaluated structured operation.
 * Program-name-only, shell-evaluated (sh -c, bash -c, eval, shell: true) or incomplete requests are refused for standing.
 */
export function isCompleteStructuredPermission(data = {}) {
  if (!data || typeof data !== "object") return false;
  if (data.shell === true || data.complete === false) return false;
  if (typeof data.tool !== "string" || !data.tool.trim()) return false;
  if (typeof data.executable !== "string" || !data.executable.trim()) return false;
  if (!Array.isArray(data.argv)) return false;
  if (!data.argv.every(a => typeof a === "string")) return false;
  if (data.options === undefined || data.options === null) return false;
  if (typeof data.workspace !== "string" || !data.workspace.trim()) return false;
  const baseExe = data.executable.trim().split(/[\/]/).at(-1).toLowerCase();
  if (SHELL_WRAPPERS.has(baseExe)) return false;
  if (typeof data.options === "object" && data.options.shell === true) return false;
  if (typeof data.options === "string" && /"shell"\s*:\s*true/i.test(data.options)) return false;
  return true;
}

// The hub of a real harness keeps the command to itself and hands out its digest; `exact` says that it stands for one complete command.
function digestOf(data) {
  if (data.exact === true && !data.executable && /^sha256:[0-9a-f]{64}$/.test(data.digest)) return data.digest;
  return isCompleteStructuredPermission(data) ? permissionDigest(data) : undefined;
}
const telling = fields => Object.values(fields ?? {}).some(value => value != null && String(value).trim());

export function localHubId(hub) {
  return hub.ledger?.id ?? "here";
}

function parseRow(row) {
  if (!row) return null;
  return {
    ...row,
    match: row.match ? JSON.parse(row.match) : null,
    may: row.may ? JSON.parse(row.may) : null
  };
}

export function isStandingLifted(hub, id) {
  return Boolean(hub.store.value("SELECT 1 FROM standing WHERE lifts = ? LIMIT 1", id));
}

export function standingUsedCount(hub, ruleId) {
  return hub.store.value("SELECT count(*) FROM standing_use WHERE rule = ?", ruleId) ?? 0;
}

/** Return active (unlifted, unexpired) standing rules for person. */
export function listStanding(hub, personName, { includeLifted = false, deputiesOnly = false } = {}) {
  const now = hub.now();
  const rows = hub.store.all(`
    SELECT s.*, EXISTS(SELECT 1 FROM standing WHERE lifts=s.id) AS lifted,
           (SELECT count(*) FROM standing_use WHERE rule=s.id) AS used
    FROM standing s WHERE person=? AND lifts IS NULL
      ${deputiesOnly ? "AND deputy IS NOT NULL" : ""}
      ${includeLifted ? "" : "AND NOT lifted AND (until IS NULL OR until>?)"}
    ORDER BY id DESC`, personName, ...includeLifted ? [] : [now]);
  return rows.map(row => ({
    ...parseRow(row), lifted: Boolean(row.lifted), expired: row.until != null && row.until <= now
  }));
}

/** Create a standing answer rule from a settled notice (S130). */
export function createStanding(hub, {
  person, type, mode = "exact", place, answer, data = {}, noticeId, most, ends, end, proof, why
}, caller) {
  if (!isPerson(caller)) throw fail("person", "only a person can create a standing answer");
  const rootId = type.rootType ?? type.id;
  if (NEVER_STANDING.has(rootId) || NEVER_STANDING.has(type.id)) {
    throw fail("usage", `${type.id} notices can never have a standing answer`);
  }
  const maxKeep = type.take("keep") ?? "no";
  if (maxKeep === "no") throw fail("usage", `${type.id} does not allow standing answers`);
  if (mode === "alike" && maxKeep === "exact") {
    throw fail("usage", `${type.id} allows only exact standing answers`);
  }

  let match;
  if (rootId === "permission") {
    const digest = digestOf(data);
    if (!digest) throw fail("usage", "standing permission requires a complete, non-shell structured operation");
    match = mode === "exact"
      ? { mode: "exact", digest, agent: data.agent, workspace: data.workspace }
      : { mode: "alike", digest, zone: place };
    if (mode === "alike" && !place) {
      throw fail("usage", "standing 'alike' permission requires --in naming a zone");
    }
  } else {
    const alikeFields = Array.isArray(type.rules?.alike) ? type.rules.alike : Object.keys(data);
    match = mode === "exact"
      ? { mode: "exact", fields: data }
      : { mode: "alike", fields: Object.fromEntries(alikeFields.map(k => [k, data[k]])) };
    if (!telling(match.fields)) throw fail("usage", "nothing in this question tells it from others, so its answer cannot stand for the next one");
  }

  if (most !== undefined && most !== null && (!Number.isInteger(most) || most < 1)) {
    throw fail("usage", "--most must be a positive integer");
  }

  const now = hub.now();
  const until = ends != null ? (ends > now ? ends : now + parseSpan(ends)) : now + DEFAULT_STANDING_SPAN;

  return hub.tx(() => {
    const id = hub.tables.standing.add({ hub: localHubId(hub), person, type: type.id, match: JSON.stringify(match),
      place, answer: String(answer), since: now, until, most, notice: noticeId, end: end ?? caller.end,
      proof: proof ?? caller.proof ?? "terminal", at: now, why });
    hub.emit("standing.made", {
      ref: "standing/" + id, by: person,
      data: { id, type: type.id, place: place ?? null, until, most: most ?? null }
    });
    return parseRow(hub.store.get("SELECT * FROM standing WHERE id = ?", id));
  });
}

function liftRule(hub, row, actor, why) {
  hub.tables.standing.add({ hub: localHubId(hub), person: row.person, lifts: row.id, at: hub.now(), why });
  const used = standingUsedCount(hub, row.id);
  hub.emit("standing.ended", { ref: "standing/" + row.id, by: actor, data: { id: row.id, used, why } });
  if (row.deputy) hub.at("human/away/" + row.id, null);
  return { id: row.id, lifted: true, used, why };
}

export function endStanding(hub, person, by) {
  for (const row of hub.store.all(`SELECT id,person,deputy FROM standing s WHERE hub=? AND (person=? OR deputy=?) AND lifts IS NULL
      AND NOT EXISTS (SELECT 1 FROM standing WHERE lifts=s.id)`, localHubId(hub), person, person)) liftRule(hub, row, by, "member cut");
}

/** Append-only lift of a standing answer or away delegation (works on any hub). */
export function dropStanding(hub, { id, why = "dropped by owner" }, caller) {
  if (!isPerson(caller)) throw fail("person", "only a person can drop a standing answer");
  return hub.tx(() => {
    const row = parseRow(hub.store.get("SELECT * FROM standing WHERE id = ? AND lifts IS NULL", Number(id)));
    if (!row) throw fail("usage", `there is no standing rule #${id}`);
    const actor = caller.person ?? caller.name;
    if (caller.role !== "user" && row.person !== actor) {
      throw fail("right", "you can only drop your own standing answers");
    }
    if (isStandingLifted(hub, row.id)) return { id: row.id, lifted: true, already: true };
    return liftRule(hub, row, actor, why);
  });
}

function matchesRule(rule, { type, zone, data, hub }) {
  if (rule.type !== type.id) return false;
  const m = rule.match;
  if (!m) return false;
  const rootId = type.rootType ?? type.id;
  const targetZone = zone ?? data.zone;
  if (rule.place && (!targetZone || targetZone !== rule.place && !targetZone.startsWith(rule.place + "."))) return false;
  if (hub.modules.zone.boundaryOf(hub, rule.place) !== hub.modules.zone.boundaryOf(hub, targetZone)) return false;

  if (rootId === "permission") {
    if (!m.digest || m.digest !== digestOf(data)) return false;
    if (m.mode === "exact") {
      return m.agent === data.agent && (m.workspace ?? null) === (data.workspace ?? null);
    }
    return m.mode === "alike" && !!rule.place;
  }
  if (!telling(m.fields)) return false;
  if (m.mode === "exact") return canonicalJson(m.fields) === canonicalJson(data);
  for (const [k, v] of Object.entries(m.fields)) {
    if (canonicalJson(data[k]) !== canonicalJson(v)) return false;
  }
  return true;
}

/**
 * Evaluate and atomically consume a standing answer if live issuer authority confirms (S130).
 * Never grants from a stale copy when the issuer hub is offline.
 */
export function evaluateStanding(hub, {
  type, person, zone, data = {}, noticeId, rev = 1, options, requiredRight = "work",
  issuerCheck, only
}) {
  const rootId = type.rootType ?? type.id;
  if (NEVER_STANDING.has(rootId) || NEVER_STANDING.has(type.id)) return { matched: false };

  const now = hub.now();
  const candidates = listStanding(hub, person).filter(r => (!only || only === r.id) && !r.deputy &&
    (!options?.length || options.some(o => o.key === r.answer)) && matchesRule(r, { type, zone, data, hub }));
  if (!candidates.length) return { matched: false };

  let offlineSaw = false;
  for (const rule of candidates) {
    // Revalidate current rights of person and absence of visible lift.
    if (isStandingLifted(hub, rule.id)) continue;
    if (rule.until != null && rule.until <= now) continue;
    if (!canPersonAct(hub, person, { zone, right: requiredRight })) continue;

    // Live issuer check when the rule lives on another hub (or custom issuerCheck provided).
    const isLocalIssuer = rule.hub === localHubId(hub) && !issuerCheck;
    if (!isLocalIssuer) {
      if (!issuerCheck && hub.peer?.links.has(rule.hub) && hub.live.helm.lead()) return { ask: rule };
      const remote = issuerCheck?.(rule, { noticeId, rev, person, zone, data });
      if (!remote?.online) {
        offlineSaw = true;
        continue;
      }
      if (!remote.granted) continue;
      return { matched: true, rule, answer: rule.answer, remote: true };
    }

    // Local issuer: atomically check bounded uses and record standing.used once per (rule, notice, rev).
    const claim = hub.tx(() => {
      if (isStandingLifted(hub, rule.id)) return { granted: false };
      const existing = hub.store.get(
        "SELECT 1 FROM standing_use WHERE rule = ? AND notice = ? AND rev = ?",
        rule.id, noticeId, rev
      );
      if (existing) return { granted: true, replay: true };
      if (rule.most != null) {
        const used = standingUsedCount(hub, rule.id);
        if (used >= rule.most) return { granted: false, exhausted: true };
      }
      hub.store.run(
        "INSERT INTO standing_use (rule, notice, rev, at) VALUES (?, ?, ?, ?)",
        rule.id, noticeId, rev, now
      );
      hub.emit("standing.used", {
        ref: "standing/" + rule.id, zone: zone ?? null, by: person,
        data: { rule: rule.id, notice: noticeId, rev }
      });
      return { granted: true };
    });

    if (claim.granted) return { matched: true, rule, answer: rule.answer, replay: Boolean(claim.replay) };
  }

  if (offlineSaw) {
    return {
      matched: false,
      offline: true,
      note: "The machine keeping your standing answer is offline. Please confirm this one."
    };
  }
  return { matched: false };
}

/** Check whether person has answered 10 equal matters in a row that a standing rule would cover. */
export function shouldOfferStanding(hub, { person, type, data = {} }) {
  const rootId = type.rootType ?? type.id;
  if (NEVER_STANDING.has(rootId) || NEVER_STANDING.has(type.id)) return false;
  if ((type.take("keep") ?? "no") === "no") return false;
  const targetDigest = rootId === "permission" ? digestOf(data) : null;
  if (rootId === "permission" && !targetDigest) return false;

  const recent = hub.store.all(
    `SELECT data, answers, how FROM notice
     WHERE type = ? AND state = 'settled' AND how IN ('chosen', 'words') AND answers IS NOT NULL
     ORDER BY settled DESC LIMIT 20`,
    type.id
  );

  let streak = 0, lastChoice = null;
  for (const row of recent) {
    const answers = JSON.parse(row.answers);
    const ans = answers.at(-1);
    if (!ans || ans.by !== person || !ans.choice || ans.choice === "no") break;
    if (rootId === "permission") {
      const d = JSON.parse(row.data || "{}");
      const dDigest = digestOf(d);
      if (!dDigest) break;
      if (dDigest !== targetDigest) continue;
    }
    if (lastChoice === null) lastChoice = ans.choice;
    else if (ans.choice !== lastChoice) break;
    streak++;
    if (streak >= 10) return true;
  }
  return false;
}

/** S133: Activate away delegation to a deputy for eligible forms. */
export function awayOn(hub, { ends, to, may = ["decide", "review"] }, caller) {
  if (!isPerson(caller)) throw fail("person", "only a person can turn away mode on");
  const person = caller.person ?? caller.name;
  const deputy = String(to ?? "").trim().replace(/^@/, "");
  if (!deputy || deputy === person) throw fail("usage", "choose another person as your deputy");
  const forms = (Array.isArray(may) ? may : String(may).split(",")).map(s => s.trim()).filter(Boolean);
  if (!forms.length || forms.some(f => !AWAY_FORMS.has(f))) {
    throw fail("usage", "--may accepts decide, review and allow");
  }
  const now = hub.now();
  const until = typeof ends === "number" && ends > now ? ends : now + parseSpan(ends);
  if (!Number.isSafeInteger(until) || until <= now) throw fail("usage", "--ends must be in the future");

  const rule = hub.tx(() => {
    const id = hub.tables.standing.add({ hub: localHubId(hub), person, deputy, may: JSON.stringify(forms),
      since: now, until, end: caller.end, proof: caller.proof ?? "terminal", at: now, why: "away" });
    hub.emit("standing.made", {
      ref: "standing/" + id, by: person,
      data: { id, type: "away", deputy, may: forms, until }
    });
    return parseRow(hub.store.get("SELECT * FROM standing WHERE id = ?", id));
  });

  return rule;
}

/** S133: End active away delegation early and return open notices to owner. */
export function awayOff(hub, caller, { onReturn } = {}) {
  if (!isPerson(caller)) throw fail("person", "only a person can turn away mode off");
  const person = caller.person ?? caller.name;
  const active = listStanding(hub, person, { deputiesOnly: true });
  const ended = hub.tx(() => active.map(rule => liftRule(hub, rule, person, "away ended").id));
  const returned = onReturn ? onReturn(hub, person) : 0;
  return { ended, returned };
}

/** Look up an active, authorized deputy for (person, form, zone). Owner-only & admin never delegate. */
export function activeDeputy(hub, person, form, { zone, ownerOnly = false, adminOnly = false, requiredRight = "work" } = {}) {
  if (ownerOnly || adminOnly) return null;
  if (!AWAY_FORMS.has(form)) return null;
  const active = listStanding(hub, person, { deputiesOnly: true });
  for (const rule of active) {
    if (!Array.isArray(rule.may) || !rule.may.includes(form)) continue;
    if (rule.hub !== localHubId(hub) && (!hub.peer?.links.has(rule.hub) || !hub.live.helm.lead())) continue;
    if (!canPersonAct(hub, person, { zone, right: requiredRight })) continue;
    if (!canPersonAct(hub, rule.deputy, { zone, right: requiredRight })) continue;
    return rule.deputy;
  }
  return null;
}
