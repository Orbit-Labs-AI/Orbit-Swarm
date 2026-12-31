import { fail } from "../../core/answer.mjs";
import path from "node:path";
import { readCrashFile } from "../../core/crash.mjs";
import { STATE } from "../../core/paths.mjs";
import { MAKERS, sha256 } from "../../core/release.mjs";
import { access, allows } from "../../core/rights.mjs";
import { leaving } from "../../core/leaving.mjs";
import { buildReport, validateReport } from "../../core/scrub.mjs";
import { boundaryOf } from "../zone.mjs";

export const HOUR = 3_600_000;
const DAY = 24 * HOUR, LEASE = 60_000;
export const REPORT_SQL = `
CREATE TABLE IF NOT EXISTS report_preview (
  id INTEGER PRIMARY KEY AUTOINCREMENT, trouble INTEGER NOT NULL, person TEXT NOT NULL,
  evidence_rev TEXT NOT NULL, submission_id TEXT NOT NULL, body TEXT NOT NULL, digest TEXT NOT NULL,
  destination TEXT NOT NULL, created INTEGER NOT NULL, used INTEGER
);
CREATE TABLE IF NOT EXISTS report_delivery (
  submission_id TEXT PRIMARY KEY, trouble INTEGER NOT NULL, preview_id TEXT NOT NULL,
  person TEXT NOT NULL, device TEXT, body TEXT NOT NULL, digest TEXT NOT NULL, destination TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, claimed_at INTEGER, next_at INTEGER, expires_at INTEGER NOT NULL,
  sent_at INTEGER, status TEXT NOT NULL DEFAULT 'queued', answer TEXT
);
CREATE INDEX IF NOT EXISTS report_delivery_due ON report_delivery(next_at) WHERE next_at IS NOT NULL;
`;

function projectCrash(crash, now) {
  const { end, error, database, since, steps } = crash;
  if (typeof end === "string") return { ...crash, id: undefined, at: now };
  const memory = /ENOMEM|out of memory/i.test(error?.code + " " + error?.message);
  const kind = end?.silent ? "silent" : end?.signal ? "signal" : memory ? "memory" : error ? "error" : "fault";
  const template = { signal: "signal.exit", silent: "silent.hang" }[kind] ?? "unknown";
  return {
    ...crash, id: undefined, at: now, end: kind,
    error: error ?? { code: end?.signal, template },
    up: Math.round(crash.up / 3600), hours: Math.round((now - Date.parse(since)) / HOUR),
    steps: steps?.map(s => s.step), after: crash.changed,
    database: database && { ...database, lost: database.last != null && database.last < database.heard }
  };
}

const refused = reason => ({ ok: false, reason });
const stopped = (status, extra) => ({ ok: false, status, ...extra });

function intact(row) {
  if (sha256(row.body) !== row.digest) return false;
  const body = JSON.parse(row.body);
  return body.id === row.submission_id && validateReport(body).ok;
}

export class ReportSender {
  constructor(store) {
    this.store = store;
    store.declare(REPORT_SQL);
  }

  preview({ hub, trouble, crash, person, destination, evidenceRev, now = Date.now() }) {
    if (trouble.isolated || trouble.scope !== "zone")
      throw Error("reports cannot be generated from private, isolated or unverifiable scope");
    const scrub = value => {
      if (!hub) return value;
      if (Array.isArray(value)) return value.map(scrub);
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)]));
      if (typeof value !== "string" || !value) return value;
      const ans = leaving(hub, { text: value, to: "report", zone: trouble.zone, task: trouble.task });
      if (ans.action === "refuse") throw Error(ans.say || "reports cannot be generated from private, isolated or unverifiable scope");
      return ans.text;
    };
    const projected = scrub(projectCrash(crash, now));
    const report = buildReport(projected);
    if (hub) {
      const check = leaving(hub, { text: JSON.stringify(report), to: "report", zone: trouble.zone, task: trouble.task });
      if (check.action === "refuse") throw Error(check.say || "reports cannot be generated from private, isolated or unverifiable scope");
    }
    const body = JSON.stringify(report), digest = sha256(body);
    if (!destination) return { localDraftOnly: true, report, body, digest, destination: null, receipt: null };
    const url = URL.parse(destination);
    if (url?.protocol !== "https:" || url.pathname !== "/report" || url.username || url.password || url.search || url.hash)
      throw Error("report destination must be an HTTPS /report release receiver");
    if (!person) throw Error("preview requires an authenticated person");
    const result = this.store.run(`INSERT INTO report_preview
        (trouble, person, evidence_rev, submission_id, body, digest, destination, created)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, trouble.id, person, String(evidenceRev), report.id, body, digest, destination, now);
    return { localDraftOnly: false, report, body, digest, destination, receipt: "P" + result.lastInsertRowid };
  }

  receipt(id) {
    if (/^P[1-9]\d*$/.test(id)) return this.store.get("SELECT * FROM report_preview WHERE id=?", id.slice(1));
  }

  confirm({ troubleId, previewId, person, device, currentEvidenceRev, currentDestination,
    accessOk = true, consentOk = true, erased, now = Date.now() }) {
    const row = this.receipt(previewId);
    if (!row) return refused("preview receipt not found; create a fresh preview");
    if (row.trouble !== troubleId) return refused("preview receipt belongs to another trouble");
    if (row.person !== person) return refused("preview receipt belongs to another person");
    if (row.used != null) return refused("preview receipt was already consumed");
    if (erased) return refused("evidence was erased; send cancelled");
    if (!accessOk) return refused("caller access was revoked; send cancelled");
    if (!consentOk) return refused("crash report consent is disabled; send cancelled");
    if (String(currentEvidenceRev) !== row.evidence_rev) return refused("evidence changed since preview; create a fresh preview");
    if (currentDestination !== row.destination) return refused("destination changed since preview; create a fresh preview");
    if (!intact(row)) return refused("captured payload failed validation");
    return this.store.tx(() => {
      if (!this.store.run("UPDATE report_preview SET used=? WHERE id=? AND used IS NULL", now, row.id).changes)
        return refused("preview receipt was already consumed");
      const delivery = this.store.get(`INSERT INTO report_delivery
        (submission_id, trouble, preview_id, person, device, body, digest, destination, next_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        row.submission_id, troubleId, previewId, person, device ?? null, row.body, row.digest, row.destination, now, now + 14 * DAY);
      return { ok: true, delivery };
    });
  }

  claim(id, now, accessOk, consentOk) {
    const row = this.store.get("SELECT * FROM report_delivery WHERE submission_id=?", id);
    if (!row) return stopped("missing");
    if (row.status === "sending") {
      if (row.claimed_at + LEASE > now) return stopped("sending", { nextAt: row.claimed_at + LEASE });
      this.store.run("UPDATE report_delivery SET status='queued', claimed_at=NULL WHERE submission_id=?", id);
    } else if (row.status !== "queued") return stopped(row.status);
    const cancel = status => {
      this.store.run("UPDATE report_delivery SET status=?, next_at=NULL WHERE submission_id=?", status, id);
      return stopped(status);
    };
    if (Math.max(now, row.next_at) > row.expires_at) return cancel("expired");
    if (now < row.next_at) return stopped("queued", { notDue: true, nextAt: row.next_at });
    const preview = this.receipt(row.preview_id);
    if (preview?.used == null || preview.person !== row.person || preview.trouble !== row.trouble ||
        preview.submission_id !== id || preview.destination !== row.destination || preview.digest !== row.digest ||
        !intact(row) || !consentOk(row) || !accessOk(row, preview)) return cancel("cancelled");
    // A crash after the POST must respect the same backoff as a lost reply.
    const next = now + ([HOUR, 6 * HOUR][row.attempts] ?? DAY);
    return this.store.get(`UPDATE report_delivery SET status='sending', claimed_at=?, attempts=attempts+1, next_at=?
      WHERE submission_id=? RETURNING *`, now, next, id);
  }

  async attempt(id, { sendHttp, accessOk = () => true, consentOk = () => true, now = Date.now(), onSent }) {
    const row = this.store.tx(() => this.claim(id, now, accessOk, consentOk));
    if (!row.submission_id) return row;
    let result;
    try {
      const response = await sendHttp({ url: row.destination, method: "POST", redirect: "error", body: row.body,
        headers: { "content-type": "application/json", "idempotency-key": id } });
      if (response.status >= 200 && response.status < 300) {
        const body = typeof response.body === "string" ? JSON.parse(response.body || "{}") : response.body ?? {};
        const advisory = { advisory: true, sign: typeof body.sign === "string" ? body.sign : null,
          known: Boolean(body.known), fixed: typeof body.fixed === "string" ? body.fixed : null };
        result = { ok: true, status: "sent", advisory };
      } else if (response.status >= 400 && response.status < 500 && response.status !== 429)
        result = stopped("refused", { httpStatus: response.status });
    } catch (error) {
      result = stopped("queued", { reason: error.message });
    }
    if (!result || result.status === "queued") result = row.next_at > row.expires_at
      ? stopped("expired") : stopped("queued", { nextAt: row.next_at });
    const finish = () => {
      const updated = this.store.run(`UPDATE report_delivery SET status=?, sent_at=?, answer=?, claimed_at=NULL, next_at=?
        WHERE submission_id=? AND status='sending' AND claimed_at=?`, result.status, result.ok ? now : null,
        result.ok ? JSON.stringify(result.advisory) : null, result.nextAt ?? null, id, row.claimed_at);
      if (!updated.changes) return stopped("superseded");
      if (result.ok) onSent?.(row);
      return result;
    };
    return this.store.tx(finish);
  }
}

export const destinationOf = hub => hub?.live?.reportReceiver ?? (MAKERS && MAKERS + "/report");

export const reportsOf = hub => hub.live.reportSender ??= new ReportSender(hub.store);

function evidence(hub, row, who) {
  const rights = access(hub, who);
  if (!rights.human || !allows(rights, "admin", "*") || !row?.log || row.scope !== "zone") return;
  if (row.zone && (!hub.tables.zone.get(row.zone) || boundaryOf(hub, row.zone) || !allows(rights, "work", row.zone))) return;
  if (row.task) {
    const task = hub.tables.task.get(row.task);
    if (!task || task.private || task.spec?.private || task.zone !== row.zone) return;
  }
  const event = hub.events.get(row.log);
  const id = event?.data?.report;
  if (!id || !/^[\d.T-]+$/.test(id) || (event.zone ?? null) !== row.zone) return;
  if (event.kind !== "hub.crash" && !(event.kind === "hub.started" && event.data.after === "crash")) return;
  const crash = readCrashFile(path.join(hub.live.stateDir ?? STATE, "crash", id + ".json"));
  if (crash.id === id) return { crash, evidenceRev: sha256(JSON.stringify([row.log, crash])) };
}

export const reportSource = {
  still(hub, n) {
    const row = reportsOf(hub).receipt(n.source?.slice(7));
    return !!row && row.used == null && row.destination === destinationOf(hub) && (!n.person || row.person === n.person);
  },
  answers: {
    default(hub, n, a, caller) {
      const preview = n.source.slice(7), row = reportsOf(hub).receipt(preview);
      if (a.how !== "silence" && (row.person !== a.by || caller.name !== row.person)) fail("right", "Only the person who previewed this report can decide.");
      if (a.choice !== "yes" || a.how === "silence") {
        hub.store.run("UPDATE report_preview SET used=? WHERE id=? AND used IS NULL", hub.now(), row.id);
        return { action: "send.refuse" };
      }
      confirmReport(hub, row.trouble, preview, caller);
      return { action: "send.allow" };
    }
  }
};

export const sendReport = {
  right: "admin", place: "*", final: true, looks: true,
  say: "previews or confirms sending a scrubbed crash report to the makers",
  args: "<id:trouble> --preview --yes?", eg: ["swarm trouble send 7"],
  run(hub, { id, preview, yes }, caller) {
    id = Number(id);
    const trouble = hub.tables.trouble.get(id), sender = reportsOf(hub);
    const source = evidence(hub, trouble, caller);
    if (!source) fail("missing", `no crash evidence recorded for trouble ${id}; cannot build a crash report`);
    const person = caller.name, destination = destinationOf(hub), now = hub.now();
    if (!yes) {
      const out = sender.preview({ hub, trouble, person, destination, now, ...source });
      if (out.receipt) {
        hub.modules.human.registerSource(hub, "send", reportSource);
        hub.modules.human.raise(hub, { type: "send", orderer: person, zone: trouble.zone, source: "report/" + out.receipt,
          cause: "report/" + out.receipt, data: { what: "report " + out.receipt, target: destination },
          detail: destination + " · " + out.digest });
      }
      if (caller.json) return out;
      const header = out.receipt ? `Preview for ${destination}. To send this report, run swarm trouble send ${id} --yes --preview ${out.receipt}.`
        : "This build has no receiver. The draft stays on this machine.";
      return header + "\n" + out.body;
    }
    const delivery = confirmReport(hub, id, preview, caller, source);
    hub.modules.human.settle(hub, "report/" + preview);
    return caller.json ? delivery : "queued crash report " + delivery.submission_id;
  }
};

function confirmReport(hub, id, preview, caller, source = evidence(hub, hub.tables.trouble.get(id), caller)) {
  if (!source) fail("missing", "The report evidence is no longer available.");
  const res = reportsOf(hub).confirm({ troubleId: id, previewId: preview, person: caller.name, device: caller.end, now: hub.now(),
    currentEvidenceRev: source.evidenceRev, currentDestination: destinationOf(hub), consentOk: hub.live.crashReportConsent !== false });
  if (!res.ok) fail("state", res.reason);
  hub.tables.trouble.set(id, { report: res.delivery.submission_id });
  hub.after(() => armReports(hub));
  return res.delivery;
}

function authorized(hub, row, preview) {
  if (row.destination !== destinationOf(hub)) return false;
  const who = { name: row.person, end: row.device, trust: row.person === "user" ? "own" : "member" };
  try {
    return evidence(hub, hub.tables.trouble.get(row.trouble), who)?.evidenceRev === preview.evidence_rev;
  } catch (err) {
    if (err.status === 403 || err.code === "ENOENT" || err instanceof SyntaxError) return false;
    throw err;
  }
}

async function post({ url, ...request }) {
  const res = await fetch(url, { ...request, signal: AbortSignal.timeout(30_000) });
  return { status: res.status, body: await res.text() };
}

export function armReports(hub) {
  if (hub.closing) return;
  const next = hub.store.get(`SELECT submission_id, next_at FROM report_delivery
    WHERE next_at IS NOT NULL ORDER BY next_at LIMIT 1`);
  if (next) hub.at("report", next.next_at, () => deliverReport(hub, next.submission_id));
}

export async function deliverReport(hub, id) {
  if (hub.closing) return;
  const res = await reportsOf(hub).attempt(id, {
    now: hub.now(), sendHttp: hub.live.sendReportHttp ?? post,
    accessOk: (row, preview) => authorized(hub, row, preview),
    consentOk: () => hub.live.crashReportConsent !== false,
    onSent: row => hub.tx(() => hub.tables.trouble.set(row.trouble, { sent: hub.now(), report: id }))
  });
  armReports(hub);
  return res;
}
