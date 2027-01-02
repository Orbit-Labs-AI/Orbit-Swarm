import { randomUUID } from "node:crypto";
import { digest } from "../../core/call.mjs";

export const sql = `
  CREATE TABLE IF NOT EXISTS history_control (
    id INTEGER PRIMARY KEY CHECK(id=1), board TEXT NOT NULL, epoch INTEGER NOT NULL,
    active INTEGER NOT NULL, boundaries TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS history_batch (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, n INTEGER NOT NULL, lineage TEXT NOT NULL,
    seen TEXT NOT NULL, stamp INTEGER NOT NULL, receipt TEXT, epoch INTEGER NOT NULL,
    UNIQUE(lineage,source,n)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS history_once ON history_batch(receipt) WHERE receipt IS NOT NULL;
  CREATE TABLE IF NOT EXISTS history_entry (
    id TEXT PRIMARY KEY, batch TEXT NOT NULL, source TEXT NOT NULL, n INTEGER NOT NULL,
    ordinal INTEGER NOT NULL, sourceSeq INTEGER, lineage TEXT NOT NULL, zone TEXT, ref TEXT NOT NULL,
    task TEXT, thread INTEGER, actor TEXT NOT NULL, kind TEXT NOT NULL, version INTEGER, payload TEXT, evidence TEXT,
    UNIQUE(lineage,source,sourceSeq), UNIQUE(batch,ordinal)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS history_object ON history_entry(ref,version);
  CREATE INDEX IF NOT EXISTS history_task ON history_entry(task,kind);
  CREATE INDEX IF NOT EXISTS history_thread ON history_entry(thread) WHERE thread IS NOT NULL;
  CREATE INDEX IF NOT EXISTS history_actor ON history_entry(actor,task,kind);
  CREATE INDEX IF NOT EXISTS history_evidence ON history_entry(evidence) WHERE evidence IS NOT NULL;
  CREATE TABLE IF NOT EXISTS history_remote (
    id TEXT PRIMARY KEY, actor TEXT NOT NULL, lease TEXT NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS history_outbox (
    n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, actor TEXT NOT NULL, lease TEXT NOT NULL,
    shift INTEGER NOT NULL, request TEXT NOT NULL, facts TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS history_pending ON history_outbox(lease,actor,n);
`;

export const tables = {
  history_control: { writer: "group", sees: "0", json: ["boundaries"] },
  history_batch: { writer: "archive", sees: "0" },
  history_entry: { writer: "archive", sees: "0" },
  history_remote: { sees: "0" },
  history_outbox: { sees: "0" }
};

export const control = hub => hub.tables.history_control?.get(1);
export function lateArtifact(hub, id, task, actor, epoch, round) {
  if (!id || !control(hub)?.active) return;
  // Only the task hand-in path can mark an artifact as late. A filename has no authority.
  hub.contribute({ kind: "assignment.late", ref: "artifact/" + id, task, actor, epoch, round });
}

function markLate(store, item, { actor, task, epoch, round }) {
  if (!item || item.task !== task) return;
  item.data.late = true;
  item.data.state = "late";
  item.data.slot = "work";
  const attempts = new Map();
  for (const row of store.each(`SELECT e.id,e.payload FROM history_entry e JOIN history_batch b ON b.id=e.batch
      WHERE e.task=? AND (e.kind LIKE 'task.%' OR e.kind='baseline.task') AND e.payload IS NOT NULL
        AND json_extract(e.payload,'$.data.owner')=? ORDER BY b.stamp DESC,e.ordinal DESC`, task, actor)) {
    const { data } = JSON.parse(row.payload);
    if (!data.workEpoch || epoch && digest(epoch) !== digest(data.workEpoch) || round && round !== data.round) continue;
    const key = digest([data.round, data.workEpoch]);
    if (!attempts.has(key)) attempts.set(key, { id: row.id, ...data });
    if (attempts.size > 1) break;
  }
  const prior = attempts.size === 1 && attempts.values().next().value;
  if (prior) item.links.push({ kind: "reports", target: prior.id });
  item.data.epoch = epoch ?? prior?.workEpoch ?? null;
  item.data.round = round ?? prior?.round ?? null;
}

export const receiptKey = (end, actor, key) => digest(["history-v1", end, actor, key]);
export const latest = (store, ref, kind, version) => store.value(`SELECT e.id FROM history_entry e
  JOIN history_batch b ON e.batch=b.id WHERE e.ref=? AND e.payload IS NOT NULL
  AND (? IS NULL OR e.kind=? OR ?='task' AND (e.kind LIKE 'task.%' OR e.kind='baseline.task'))
  AND (? IS NULL OR e.version=?)
  ORDER BY b.stamp DESC,e.source DESC,e.n DESC,e.ordinal DESC LIMIT 1`, ref, kind ?? null, kind ?? null,
  kind ?? null, version ?? null, version ?? null);

function* baseline(hub) {
  for (const [table, actor] of [["task", "by"], ["message", "sender"], ["artifact", "by"]]) {
    for (const row of hub.store.each(`SELECT id,[${actor}] AS actor,zone FROM ${table} WHERE era IS NULL ORDER BY id`))
      yield { kind: "baseline." + table, by: row.actor, zone: row.zone, ref: table + "/" + row.id };
  }
}

// 只收录许可字段。消息正文仍由 message 的实时授权视图提供。
function business(hub, event, find) {
  if (event.held || !event.ref) return;
  const { kind, by, zone } = event, ref = event.ref.replace(/^check\//, "checks/"), [table, word] = ref.split("/");
  const item = { kind, ref, zone: zone ?? null, actor: by || "hub", links: [], data: {} };
  const link = (kind, target) => { if (target) item.links.push({ kind, target }); };
  if (table === "message") {
    const m = hub.tables.message.get(Number(word));
    if (!m || m.held || !["open", "done"].includes(m.state)) return;
    item.task = m.task;
    item.thread = m.thread ?? m.id;
    item.zone = m.zone;
    item.data = { type: m.kind, state: m.state };
    if (m.re) link("replies_to", find("message/" + m.re, "message.sent") ?? find("message/" + m.re, "baseline.message"));
    if (m.replaces) link("supersedes", find("message/" + m.replaces, "message.sent"));
    if (kind === "message.closed") {
      link("previous", find(ref, "message.sent") ?? find(ref, "baseline.message"));
      for (const id of m.plan?.accepted ?? [])
        link("reports", find("message/" + id, "message.sent") ?? find("message/" + id, "baseline.message"));
    }
  } else if (table === "task") {
    const t = hub.tables.task.get(word);
    if (!t || t.held) return;
    item.task = t.id;
    item.zone = t.zone;
    item.version = t.round;
    item.summary = t.title ?? "";
    item.data = { state: t.state, epoch: t.epoch, round: t.round };
    if (t.given?.work) item.data.workEpoch = t.given.work;
    if (t.given?.verify) item.data.verifyEpoch = t.given.verify;
    if (t.owner) item.data.owner = t.owner;
    if (t.verifier) item.data.verifier = t.verifier;
    if (t.spec?.sheet?.digest) item.data.sheet = t.spec.sheet.digest;
    if (t.proof) item.data.proofMode = t.proof;
    link("previous", find(ref, "task"));
    if (kind === "task.round" && event.data) {
      const { n, epoch, met, score, facts } = event.data;
      item.version = n;
      Object.assign(item.data, { round: n, epoch, met, score });
      if (facts?.proof) link("verifies", find("proof/" + facts.proof));
    }
    if (["task.landing", "task.done"].includes(kind) && t.spec?.selected) {
      item.data.selected = t.spec.selected;
      link("reports", find(ref, "task.round", t.spec.selected));
    }
  } else if (table === "artifact") {
    const a = hub.tables.artifact.get(Number(word));
    if (!a || a.held || a.gone || !a.version) return;
    item.version = event.data?.version ?? a.version;
    item.task = a.task;
    item.zone = a.zone;
    item.summary = a.title ?? a.name ?? "";
    item.data = { type: a.kind };
    const v = hub.tables.version.first("WHERE entry=? AND n=?", a.id, item.version);
    if (!v || v.erased || v.cause === "guard") return;
    if (v.digest) item.data.digest = v.digest;
    if (v.base) link("supersedes", find(ref, null, v.base));
  } else if (["run", "proof", "checks", "verdict"].includes(table)) {
    const row = hub.tables[table]?.get(Number(word));
    if (!row || row.held) return;
    const proof = table === "proof" ? row : row.proof && hub.tables.proof.get(row.proof);
    const about = proof?.about ?? row.about;
    const task = row.task ?? event.data?.task ?? (about?.startsWith("task/") ? about.slice(5) : null);
    item.task = task ? hub.handles.get("task")?.find(hub, task)?.id : null;
    item.zone = row.zone ?? item.zone;
    item.data = { state: row.state ?? null, ok: row.ok ?? null };
    if (row.round != null) item.data.round = row.round;
    if (row.epoch) item.data.epoch = row.epoch;
    if (table === "checks") item.version = row.version;
    if (table === "verdict" && proof) {
      Object.assign(item.data, { condition: row.name, how: row.how, result: row.result, void: !!row.void });
      link("verifies", find("proof/" + row.proof));
      if (row.run) link("reports", find("run/" + row.run));
    }
    if (table === "proof" && ["proof.met", "proof.unmet", "proof.undecided"].includes(kind)) {
      if (row.sheet?.digest) item.data.sheet = row.sheet.digest;
      for (const { id } of hub.store.each("SELECT id FROM verdict WHERE proof=? AND void IS NULL AND held IS NOT 1 ORDER BY id", row.id))
        link("reports", find("verdict/" + id));
    }
    if (item.task) link("verifies", find("task/" + item.task, "task"));
  } else return;
  return item;
}

export function capture(ledger, line, contributions = [], call) {
  const { hub, store } = ledger, state = control(hub);
  if (!state?.active) return;
  const generation = hub.peer?.own?.generation ?? store.get("SELECT life,incarnation FROM board ORDER BY life DESC LIMIT 1");
  const lineage = JSON.stringify([state.board, generation?.life ?? 1, generation?.incarnation ?? state.board]);
  const source = line.from, n = line.n, batch = randomUUID(), entries = [], recent = new Map();
  const find = (ref, kind, version) => recent.get(ref)?.findLast(e =>
    (!kind || e.kind === kind || kind === "task" && (e.kind.startsWith("task.") || e.kind === "baseline.task")) &&
    (version == null || e.version === version))?.id ?? latest(store, ref, kind, version);
  const append = (entry, seq = null) => {
    if (!entry) return;
    const item = { ...entry, id: entry.id ?? randomUUID(), seq };
    if (!recent.has(item.ref)) recent.set(item.ref, []);
    recent.get(item.ref).push(item);
    entries.push(item);
  };
  if (line.rows.some(([name]) => name === "history_control"))
    for (const event of baseline(hub)) append(business(hub, event, find));
  // A verdict may close its proof and the task in this very commit. Put the evidence first.
  const verdicts = line.rows.filter(([name, op]) => name === "verdict" && op !== "drop");
  for (const event of line.events) {
    if (event.ref?.startsWith("proof/")) {
      for (const [, , key] of verdicts) {
        const ref = "verdict/" + key.id;
        if (recent.has(ref)) continue;
        const row = hub.tables.verdict.get(key.id);
        if (row && event.ref === "proof/" + row.proof)
          append(business(hub, { kind: "verdict.changed", ref, by: row.by }, find));
      }
    }
    const item = business(hub, event, find);
    if (item && call?.citations && event.by === call.who) item.links.push(...call.citations);
    append(item, event.sourceSeq);
  }
  // 状态行和消息回执可能随无事件的提交到达。
  for (const [table, op, key, fields = {}] of line.rows) {
    if (table === "seen" || table === "receipt") {
      if (fields.read == null && fields.handed == null) continue;
      const ref = "message/" + key.message, m = hub.tables.message.get(key.message);
      if (!m || m.held) continue;
      const target = find(ref, "message.sent") ?? find(ref, "baseline.message");
      append({ kind: fields.read != null ? "message.read" : "message.handed", actor: key.reader,
        ref, task: m.task, thread: m.thread ?? m.id, zone: m.zone, links: target ? [{ kind: "received", target }] : [] });
    } else if (table === "edge") {
      const task = hub.tables.task.get(key.task);
      if (!task || task.held) continue;
      const target = find("task/" + key.needs, "task");
      append({ kind: "dependency." + op, ref: "task/" + key.task, task: key.task, zone: task.zone,
        actor: call?.who ?? "hub", links: target ? [{ kind: "requires", target }] : [] });
    } else if (["task", "artifact", "message", "verdict"].includes(table) && op !== "drop") {
      const ref = table + "/" + key.id;
      if (!recent.has(ref)) append(business(hub, { kind: table + ".changed", ref,
        by: table === "verdict" ? fields.by ?? "hub" : call?.who }, find));
    }
  }
  const evidence = new Set();
  for (const contribution of contributions) {
    if (contribution.kind === "assignment.late") {
      markLate(store, recent.get(contribution.ref)?.at(-1), contribution);
      continue;
    }
    if (contribution.evidence && (evidence.has(contribution.evidence) ||
      store.value("SELECT 1 FROM history_entry WHERE evidence=?", contribution.evidence))) continue;
    evidence.add(contribution.evidence);
    if (["execution.result", "execution.failed", "execution.interrupted", "execution.unknown"].includes(contribution.kind) &&
        contribution.data.local) {
      const { actor, task, binding, ref, data: { local: callId } } = contribution;
      const tool = recent.get(ref)?.findLast(e => e.kind === "execution.tool" && e.data.local === callId &&
        e.binding.stream === binding.stream && e.binding.shift === binding.shift)?.id ??
        store.value(`SELECT e.id FROM history_entry e JOIN history_batch b ON b.id=e.batch
          WHERE e.actor=? AND e.task IS ? AND e.kind='execution.tool' AND e.payload IS NOT NULL
            AND e.payload->'data'->>'local'=? AND e.payload->'binding'->>'stream'=?
            AND e.payload->'binding'->>'shift'=?
          ORDER BY b.stamp DESC,e.ordinal DESC LIMIT 1`, actor, task ?? null, callId, binding.stream, binding.shift);
      if (tool) contribution.links = [{ kind: "reports", target: tool }];
    }
    append(contribution);
  }
  if (!entries.length && !call?.history) return;
  // LedgerRows 已经结束采集，显式附加到同一笔交易，快照、后缀回放共用原有表协议。
  const add = (name, id, fields) => {
    const change = [name, "add", { id }, { source, n, lineage, ...fields }];
    ledger.rows.apply(change, line);
    line.rows.push(change);
  };
  add("history_batch", batch, { seen: JSON.stringify(line.seen), stamp: line.at,
    receipt: line.call?.key ? receiptKey(line.call.end, line.call.who, line.call.key) : null, epoch: state.epoch });
  for (const [ordinal, item] of entries.entries()) {
    const { id, seq, evidence, actor, kind, task, thread, ref, zone, version, ...payload } = item;
    add("history_entry", id, { batch, ordinal, sourceSeq: seq, zone: zone ?? null, ref,
      task: task ?? null, thread: thread ?? null, actor, kind, version: version ?? null, payload: JSON.stringify(payload),
      evidence: evidence ?? null });
  }
}
