import { addNano, chargeBetween } from "./money.mjs";
import { initialLifeState, cut, cutComposite } from "./life.mjs";

export const COURSE_SQL = `
CREATE TABLE IF NOT EXISTS course (
  task TEXT NOT NULL, life INTEGER NOT NULL, zone TEXT NOT NULL, begun INTEGER NOT NULL, ended INTEGER NOT NULL, how TEXT NOT NULL,
  parts TEXT NOT NULL,
  rounds INTEGER NOT NULL, planned INTEGER NOT NULL, judged INTEGER NOT NULL, author TEXT, model TEXT, harness TEXT, judge TEXT,
  nano INTEGER, unpriced INTEGER NOT NULL, tokens INTEGER NOT NULL, unknown INTEGER NOT NULL,
  PRIMARY KEY (task, life)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS course_ended ON course(ended);
CREATE INDEX IF NOT EXISTS course_zone ON course(zone, ended);
`;

const CAUSAL_ORDER = {
  "task.created": 0,
  "task.added": 0,
  "task.reopen": 1,
  "task.waiting": 2,
  "task.ready": 3,
  "task.waits": 4,
  "task.held": 5,
  "task.doing": 6,
  "task.verify": 7,
  "task.landing": 8,
  "task.done": 9,
  "task.dropped": 9
};

function parseData(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  return JSON.parse(raw);
}

/**
 * Computes all finished lives for one task directly from committed source rows.
 * Reopened tasks yield separate lives (1, 2, ...). Returns an array of course rows.
 */
export function computeTaskCourses(store, taskId) {
  const task = store.get("SELECT id,number,zone,owner,kind,state,model,verifier,tries,created,started,finished,spec FROM task WHERE id = ?", taskId);
  if (!task) return [];
  const children = store.all("SELECT id, created, finished, state FROM task WHERE parent = ?", taskId);
  const events = store.all(
    "SELECT seq, at, kind, by, data FROM event WHERE ref = ? ORDER BY at, seq",
    "task/" + taskId
  ).map(e => ({ ...e, data: parseData(e.data) }));

  // Partition events into lives: each done/dropped closes a life; subsequent activity starts the next life.
  const boundaries = [];
  let lifeStart = task.created;
  let lifeEvents = [];
  let closed = false;
  for (const e of events) {
    if (closed) {
      if (["task.reopen", "task.ready", "task.waiting", "task.doing", "task.held"].includes(e.kind)) {
        lifeStart = e.at;
        lifeEvents = [e];
        closed = false;
      }
      continue;
    }
    lifeEvents.push(e);
    if (e.kind === "task.done" || e.kind === "task.dropped") {
      boundaries.push({ begun: lifeStart, ended: e.at, how: e.kind === "task.done" ? "done" : "dropped", events: lifeEvents });
      lifeEvents = [];
      closed = true;
    }
  }
  if (!closed && (task.state === "done" || task.state === "dropped") && task.finished != null) {
    boundaries.push({ begun: lifeStart, ended: task.finished, how: task.state, events: lifeEvents });
  }
  if (!boundaries.length) return [];

  const needRows = store.all(`SELECT t.finished FROM edge e LEFT JOIN task t ON t.id=e.needs WHERE e.task=?`, taskId);
  const runs = store.all("SELECT at,seconds FROM run WHERE task=? ORDER BY at", taskId);
  const verdicts = store.all(`SELECT v.at,v.[by],v.result,v.why,v.own FROM proof p JOIN verdict v ON v.proof=p.id
    WHERE p.about=? AND v.void IS NULL AND v.result IN ('pass','fail') ORDER BY v.at`, "task/T" + task.number);
  const usageRows = store.all(`SELECT hour,model,harness,input,read,write,output,turns,samples,unpriced,
    CAST(nano AS TEXT) AS nano FROM usage WHERE task=? ORDER BY hour`, taskId);
  const sessions = store.all("SELECT name,model FROM session WHERE task=?", taskId);
  const sessionNames = new Set(sessions.map(s => s.name));
  if (task.owner) sessionNames.add(task.owner);
  const sessionEvents = sessionNames.size
    ? store.all(`SELECT at,kind,data FROM event WHERE ref IN (${[...sessionNames].map(() => "?")})
      AND kind LIKE 'session.%' ORDER BY at,seq`, ...[...sessionNames].map(name => "session/" + name))
    : [];
  const questions = store.all("SELECT at, coalesce(answered, closed) answered FROM message WHERE task=? AND kind='question' AND state IN ('open','done') ORDER BY at", taskId);
  const isComposite = children.length > 0 || ["module", "request"].includes(task.kind);
  const childCourses = children.length
    ? children.flatMap(c => computeTaskCourses(store, c.id).map(cr => ({ ...cr, id: c.id })))
    : [];
  const internalEdges = children.length
    ? store.all(`SELECT task, needs FROM edge WHERE task IN (${children.map(() => "?").join(",")})`, ...children.map(c => c.id))
    : [];

  const out = [];
  for (let idx = 0; idx < boundaries.length; idx++) {
    const life = idx + 1;
    const { begun, ended, how, events: lEvents } = boundaries[idx];
    const prevEnded = idx > 0 ? boundaries[idx - 1].ended : -Infinity;

    // Build causal change stream for this life.
    const changes = [];
    let unmetAtStart = 0;
    for (const dep of needRows) {
      if (dep.finished == null || dep.finished > begun) {
        unmetAtStart++;
        if (dep.finished != null && dep.finished < ended) {
          changes.push({ at: dep.finished, order: 1, set: s => { s.unmetNeeds = Math.max(0, s.unmetNeeds - 1); } });
        }
      }
    }
    if (isComposite && children.length) {
      const firstChild = Math.min(...children.map(c => c.created));
      if (firstChild > begun && firstChild < ended) {
        changes.push({ at: firstChild, order: 1, set: s => { s.hasParts = true; } });
      }
    }

    let rounds = 0, planned = 0, judged = 0, sawVerify = false, inFaultRepair = false, pendingRound = false;
    let judge = task.verifier && task.verifier !== task.owner ? task.verifier : null;
    for (const e of lEvents) {
      const order = CAUSAL_ORDER[e.kind] ?? 5;
      if (e.kind === "task.held") {
        changes.push({ at: e.at, order, set: s => { s.held = true; s.authorActive = false; s.testerActive = false; s.landingActive = false; } });
      } else if (e.kind === "task.added" && e.data?.for) {
        const reason = e.data.for;
        changes.push({ at: life === 1 ? Math.min(begun, e.at) : e.at, order, set: s => { s.lacks = reason; s.waitsKnown = true; } });
      } else if (e.kind === "task.waiting" || e.kind === "task.ready" || e.kind === "task.reopen") {
        const reason = e.data?.for ?? null;
        changes.push({ at: e.at, order, set: s => {
          s.held = false; s.authorActive = false; s.testerActive = false; s.landingActive = false;
          if (reason != null) { s.lacks = reason; s.waitsKnown = true; }
        } });
      } else if (e.kind === "task.waits") {
        const reason = e.data?.for ?? null;
        changes.push({
          at: e.at, order,
          set: s => {
            s.lacks = reason;
            s.waitsKnown = reason != null;
          }
        });
      } else if (e.kind === "task.doing") {
        const isPlannedReturn = e.data?.why === "planned";
        const isFaultReturn = !isPlannedReturn && (sawVerify || e.data?.why === "fault");
        if (!pendingRound) {
          if (isPlannedReturn) planned++;
          else if (isFaultReturn) { rounds++; inFaultRepair = true; }
        }
        pendingRound = false;
        const repairFlag = inFaultRepair;
        changes.push({
          at: e.at, order,
          set: s => {
            s.held = false; s.begun = true; s.lacks = null; s.waitsKnown = false;
            s.authorActive = true; s.testerActive = false; s.landingActive = false;
            s.inRepair = repairFlag;
          }
        });
      } else if (e.kind === "task.round.fault") {
        rounds++;
        inFaultRepair = true;
        pendingRound = true;
      } else if (e.kind === "task.round.planned") {
        planned++;
        pendingRound = true;
      } else if (e.kind === "task.verify") {
        sawVerify = true;
        inFaultRepair = false;
        pendingRound = false;
        // Author self-checks do not count as independent judgement.
        if (e.by == null) {
          if (!verdicts.length) judged = 1;
        } else if (e.by !== task.owner) {
          judged = 1;
          judge = judge ?? e.by;
        }
        changes.push({
          at: e.at, order,
          set: s => {
            s.held = false; s.begun = true; s.lacks = null; s.waitsKnown = false;
            s.authorActive = false; s.testerActive = true; s.landingActive = false; s.inRepair = false;
          }
        });
      } else if (e.kind === "task.landing") {
        inFaultRepair = false;
        if (sawVerify && e.by && e.by !== task.owner && e.by !== "hub") {
          judged = 1;
          judge = e.by;
        }
        changes.push({
          at: e.at, order,
          set: s => {
            s.held = false; s.begun = true; s.lacks = null; s.waitsKnown = false;
            s.authorActive = false; s.testerActive = false; s.landingActive = true; s.inRepair = false;
          }
        });
      } else if (e.kind === "task.done" || e.kind === "task.dropped") {
        if (e.kind === "task.done" && sawVerify && e.by && e.by !== task.owner && e.by !== "hub") {
          judged = 1;
          judge = e.by;
        }
      }
    }

    // Add runs overlapping this life.
    for (const r of runs) {
      if (r.at < begun || r.at >= ended) continue;
      const dur = r.seconds != null ? Math.max(0, Math.round(r.seconds * 1000)) : 0;
      changes.push({ at: r.at, order: 6, set: s => { s.runActive = true; s.begun = true; } });
      if (dur > 0) changes.push({ at: Math.min(ended, r.at + dur), order: 7, set: s => { s.runActive = false; } });
    }

    // Add session allowance/provider waiting intervals.
    for (const se of sessionEvents) {
      if (se.at < begun || se.at >= ended) continue;
      const d = parseData(se.data);
      if (se.kind === "session.waiting" && (d.why === "allowance" || d.why === "provider" || d.category === "allowance" || d.category === "refusal")) {
        changes.push({ at: se.at, order: 4, set: s => { s.agentWaitingProvider = true; } });
      } else if (["session.working", "session.idle", "session.closed"].includes(se.kind)) {
        changes.push({ at: se.at, order: 5, set: s => { s.agentWaitingProvider = false; } });
      }
    }

    // Add open questions waiting for a person.
    for (const q of questions) {
      if (q.at >= ended || (q.answered != null && q.answered <= begun)) continue;
      changes.push({ at: Math.max(begun, q.at), order: 2, set: s => { s.personOpen = true; } });
      if (q.answered != null && q.answered < ended) {
        changes.push({ at: q.answered, order: 3, set: s => { s.personOpen = false; } });
      }
    }

    // Check verdicts in this life.
    for (const v of verdicts) {
      if (v.at < begun || v.at > ended || v.own || v.by === task.owner) continue;
      judged = 1;
      judge = v.by ?? judge;
      if (v.result === "fail") {
        if (v.why === "planned") planned = Math.max(planned, 1);
        else rounds = Math.max(rounds, 1);
      }
    }
    if (life === boundaries.length) {
      if (task.tries != null) rounds = Math.max(rounds, Math.max(0, task.tries - planned));
      const vBy = parseData(task.spec)?.verdict?.by;
      if (sawVerify && !judged && how === "done") {
        const indJudge = vBy && vBy !== task.owner && vBy !== "hub" ? vBy : judge;
        if (indJudge && indJudge !== task.owner && indJudge !== "hub") {
          judged = 1;
          judge = indJudge;
        }
      }
    }

    // Cut either composite (if children have courses) or single task life.
    let cutResult;
    if (children.length && childCourses.length) {
      const scopedChildren = childCourses
        .filter(c => c.begun < ended && c.ended > begun)
        .map(c => ({ id: c.id, begun: c.begun, ended: c.ended, segments: c._segments ?? [] }));
      cutResult = cutComposite(begun, ended, scopedChildren, internalEdges);
    } else {
      const seed = initialLifeState({
        isComposite,
        hasParts: children.length > 0 && Math.min(...children.map(c => c.created)) <= begun,
        unmetNeeds: unmetAtStart,
        begun: Boolean(task.started != null && task.started <= begun && life === 1)
      });
      if (task.started != null && task.started > begun && task.started < ended && !lEvents.some(e => e.kind === "task.doing")) {
        changes.push({ at: task.started, order: 6, set: s => { s.begun = true; s.authorActive = true; } });
      }
      cutResult = cut(begun, ended, changes, seed);
    }

    let nanoTotal = 0n, hasPriced = false, unpriced = 0, tokens = 0;
    let model = task.model ?? null, harness = null;
    for (const u of usageRows) {
      if (!harness && u.harness) harness = u.harness;
      if (!model && u.model) model = u.model;
      const delta = chargeBetween(u, prevEnded + 1, ended + 1);
      tokens += delta.tokens;
      unpriced += delta.unpriced;
      nanoTotal = addNano(nanoTotal, delta.nano);
      if (delta.turns > delta.unpriced) hasPriced = true;
    }
    const authorSession = sessions.find(s => s.name === task.owner) ?? sessions[0];
    if (!model && authorSession?.model) model = authorSession.model;

    out.push({
      task: task.id,
      life,
      zone: task.zone ?? "",
      begun,
      ended,
      how,
      parts: cutResult.parts,
      rounds,
      planned,
      judged,
      author: task.owner ?? null,
      model,
      harness,
      judge,
      nano: hasPriced ? nanoTotal : (unpriced > 0 ? null : 0n),
      unpriced,
      tokens,
      unknown: cutResult.unknown,
      _clockError: Boolean(cutResult.clockError),
      _segments: cutResult.segments
    });
  }
  return out;
}

/** Replaces all course rows for one task inside a transaction. */
export function writeTaskCourses(store, taskId, { onClockError } = {}) {
  const rows = computeTaskCourses(store, taskId);
  let skew = 0;
  store.tx(() => {
    store.run("DELETE FROM course WHERE task = ?", taskId);
    for (const r of rows) {
      if (r._clockError) skew++;
      store.run(
        `INSERT INTO course (task, life, zone, begun, ended, how, parts, rounds, planned, judged, author, model, harness, judge, nano, unpriced, tokens, unknown)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        r.task, r.life, r.zone, r.begun, r.ended, r.how, JSON.stringify(r.parts),
        r.rounds, r.planned, r.judged, r.author, r.model, r.harness, r.judge,
        r.nano === null ? null : r.nano, r.unpriced, r.tokens, r.unknown
      );
    }
  });
  if (skew > 0) onClockError?.(skew);
  return rows;
}
