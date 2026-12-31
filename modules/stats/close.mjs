import { local } from "../../core/rights.mjs";
import { boundaryOf, chain } from "../zone.mjs";
import { BUILTIN_BOOKS, appendClosedTurn, checkBookHour, computeSlice, ensureFoldRow, foldHour } from "./book.mjs";
import { addNano, dollarsToNano, formatNano } from "./money.mjs";
import { DAY, HOUR, localDateStartUtc, localParts, monthBoundsUtc, partitionSlot, utcHour } from "./time.mjs";

export const CLOSE_REPORT_SQL = `
CREATE TABLE IF NOT EXISTS stats_report (
  month TEXT NOT NULL, audience TEXT NOT NULL, revision INTEGER NOT NULL,
  zone TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (month, audience, revision)
) WITHOUT ROWID;
`;

const { turns } = BUILTIN_BOOKS;
const audience = zone => zone ? "zone:" + zone : "shared";

function newReport({ month, tz, since, until, price_rev }, zone) {
  return { month, tz, since, until, priceRev: price_rev, ...(zone && { zone }),
    totals: { turns: 0, tokens: 0, cost: formatNano(0n), unpriced: 0 }, adjustments: [] };
}

function publish(store, report, revision, now) {
  store.run("INSERT INTO stats_report(month,audience,revision,zone,body,at) VALUES(?,?,?,?,?,?)",
    report.month, audience(report.zone), revision, report.zone ?? "", JSON.stringify(report), now);
}

function formatReportMarkdown(report, revision) {
  const scope = report.zone ? `Zone ${report.zone}` : "Board (shared)";
  const lines = [
    `# Monthly statistics report — ${report.month} (revision ${revision})`,
    "",
    `- Scope: ${scope}`,
    `- Time zone: ${report.tz}`,
    `- Turns: ${report.totals.turns}`,
    `- Tokens: ${report.totals.tokens}`,
    `- Cost (USD): ${report.totals.cost}`,
    `- Unpriced turns: ${report.totals.unpriced}`,
  ];
  if (report.adjustments?.length) {
    lines.push("", "## Late adjustments", ...report.adjustments.map(a =>
      `- ${a.model} (${a.zone || "board"}): ${a.turns} turn(s), USD ${a.cost} — ${a.why}`));
  }
  lines.push("", "```json", JSON.stringify(report, null, 2), "```", "");
  return lines.join("\n");
}

export async function publishReportArtifacts(hub, month, caller = local) {
  const ctx = hub.modules?.context;
  if (!ctx?.write || hub.closing) return;
  const latest = hub.store.all(
    `SELECT r.month, r.audience, r.revision, r.zone, r.body
     FROM stats_report r
     JOIN (SELECT audience, max(revision) AS rev FROM stats_report WHERE month=? GROUP BY audience) m
       ON m.audience=r.audience AND m.rev=r.revision
     WHERE r.month=?`,
    month, month
  );
  const actor = { ...local, ...(caller?.name ? { name: caller.name, person: caller.person ?? "user" } : {}) };
  for (const row of latest) {
    const report = JSON.parse(row.body);
    const place = "/report/" + row.month;
    const zone = row.zone || null;
    const path = zone ? `${zone}:${place}` : place;
    const existing = hub.store.get(
      "SELECT id, version FROM artifact WHERE zone IS ? AND fold=? AND era IS NULL AND gone IS NULL",
      zone, place.toLowerCase()
    );
    const text = formatReportMarkdown(report, row.revision);
    try {
      await ctx.write(hub, {
        path,
        type: "report",
        title: `Monthly report ${row.month}`,
        text,
        ...(existing ? { base: existing.version } : {})
      }, actor);
    } catch {}
  }
}

function reports(store, row, part, now) {
  const zones = new Map(store.all("SELECT id, isolated FROM zone WHERE isolated").map(z => [z.id, z]));
  const reports = new Map([null, ...zones.keys()].map(zone => [zone, newReport(row, zone)]));
  function add(zone, name, sum) {
    const { totals } = reports.get(boundaryOf(zones, zone));
    if (name === "cost") totals.cost = formatNano(addNano(dollarsToNano(totals.cost), BigInt(sum)));
    else if (name === "turns" || name === "unpriced") totals[name] += Number(sum);
    else if (name.startsWith("tokens.")) totals.tokens += Number(sum);
  }
  for (const r of store.each(`SELECT l.zone, l.name, CAST(sum(h.sum) AS TEXT) AS total
      FROM hour h CROSS JOIN line l ON l.id=h.line
      WHERE h.hour>=? AND h.hour<? AND l.book='turns' AND h.bins IS NULL GROUP BY l.zone,l.name`,
      part.hours[0], part.hours.at(-1) + 1)) add(r.zone, r.name, r.total);
  for (const [start, end] of part.raw) {
    for (const e of computeSlice(store, turns, start, end).entries) add(e.dims.zone, e.name, e.sum);
  }
  for (const report of reports.values()) publish(store, report, 1, now);
}

function verify(store, hours) {
  ensureFoldRow(store, turns);
  const first = hours[0], end = hours.at(-1) + 1;
  const existing = new Set(store.all(`SELECT DISTINCT h.hour FROM hour h CROSS JOIN line l ON l.id=h.line
    WHERE h.hour>=? AND h.hour<? AND l.book='turns'`, first, end).map(r => r.hour));
  const source = store.all("SELECT DISTINCT CAST(hour / ? AS INTEGER) AS h FROM usage WHERE hour>=? AND hour<?",
    HOUR, first * HOUR, end * HOUR);
  let repaired = 0;
  for (const { h } of source) {
    if (!existing.has(h) && foldHour(store, turns, h).capped) throw Error("too many lines to close this month");
    existing.add(h);
  }
  for (const h of existing) {
    const check = checkBookHour(store, turns, h);
    if (check.skipped || store.value("SELECT 1 FROM fold_skip WHERE book='turns' AND hour=?", h)) {
      throw Error("cannot verify hour " + h);
    }
    if (check.repaired) repaired++;
  }
  store.run("DELETE FROM stale WHERE book='turns' AND hour>=? AND hour<?",first,end);
  store.run("UPDATE fold SET until=max(until,?) WHERE book='turns'",end*HOUR);
  return repaired;
}

export function closeMonth(hub, { month, tz = "UTC", detailDays = 35, now = hub.now(), stripSlice = 200 }, caller) {
  const { store } = hub, by = caller?.name ?? "user";
  const { since, until } = monthBoundsUtc(month, tz);
  if (until > now) throw Object.assign(Error(`${month} has not ended yet in ${tz}`), { code: "usage" });
  return hub.tx(() => {
    const existing = store.get("SELECT * FROM stats_close WHERE month=?", month);
    let verifiedHours = 0, repairedHours = 0;
    const row = existing ?? { month, tz, since, until, price_rev: store.value("SELECT coalesce(max(at),0) FROM price"),
      revision: 1, entry: "/report/" + month };
    if (!existing) {
      const part = partitionSlot(since, until);
      repairedHours = verify(store, part.hours);
      verifiedHours = part.hours.length;
      store.run(`INSERT INTO stats_close(month,tz,since,until,price_rev,closed_at,"by",entry)
        VALUES(?,?,?,?,?,?,?,?)`, month, tz, since, until, row.price_rev, now, by, row.entry);
      reports(store, row, part, now);
      hub.emit("stats.closed", { ref: row.entry, by, level: 0, data: { month, entry: row.entry } });
    }
    const strippedRows = hub.ledger || hub.localLedger ? 0 : stripClosedMonthSamples(hub, row, { detailDays, now, limit: stripSlice });
    if (!existing && hub.modules?.context?.write) {
      hub.after(() => publishReportArtifacts(hub, month, caller));
    }
    return { month, alreadyClosed: !!existing, revision: row.revision, entry: row.entry, verifiedHours, repairedHours, strippedRows };
  });
}

export function sealLocalHours(hub, { data: { month } }) {
  if (!hub.ledger && !hub.localLedger) return;
  const row = hub.store.get("SELECT * FROM stats_close WHERE month=?", month);
  if (!hub.store.value("SELECT 1 FROM stats_report WHERE month=?", month)) {
    const part = partitionSlot(row.since, row.until);
    verify(hub.store, part.hours);
    reports(hub.store, row, part, row.closed_at);
  }
  const stripped = stripClosedMonthSamples(hub, row, { detailDays: hub.setting("detailDays") });
  if (stripped > 0) (hub.live.closeStripped ??= new Map()).set(month, (hub.live.closeStripped.get(month) ?? 0) + stripped);
}

// Keep both edges of a non-integral UTC month until the adjacent month is verified too.
export function stripClosedMonthSamples(hub, row, { detailDays = 35, now = hub.now(), limit = 200 } = {}) {
  if (row.until > now - detailDays * DAY) return 0;
  const { store } = hub;
  const args = [Math.ceil(row.since / HOUR) * HOUR, Math.floor(row.until / HOUR) * HOUR];
  const filter = "samples IS NOT NULL AND hour>=? AND hour<?" + (hub.ledger ? " AND hub=?" : "");
  if (hub.ledger) args.push(hub.ledger.id);
  return store.tx(() => {
    const key = "hour, session, account, model, zone, task, role";
    const { changes } = store.run(`UPDATE usage SET samples=NULL WHERE (${key}) IN
      (SELECT ${key} FROM usage WHERE ${filter} ORDER BY hour LIMIT ?)`, ...args, limit);
    if (store.value(`SELECT 1 FROM usage WHERE ${filter} LIMIT 1`, ...args)) return changes;
    store.run("UPDATE stats_close SET stripped=1 WHERE month=?", row.month);
    let edge = store.value("SELECT samples_since FROM fold WHERE book='turns'");
    if (!edge) edge = store.value("SELECT min(hour) FROM usage") ?? args[0];
    for (const m of store.each("SELECT since,until FROM stats_close WHERE stripped=1 AND until>? ORDER BY since", edge)) {
      if (Math.ceil(m.since / HOUR) * HOUR > edge) break;
      edge = Math.floor(m.until / HOUR) * HOUR;
    }
    store.run("UPDATE fold SET samples_since=max(samples_since,?) WHERE book='turns'", edge);
    return changes;
  });
}

export function recordClosedAdjustment(hub, row, sample, dims, at) {
  const { store } = hub, { model, zone } = dims, { month } = row;
  const [, input, read, write, output, , nano, , , , n = 1] = sample;
  const hour = utcHour(at), now = hub.now(), amount = BigInt(nano ?? 0);
  if (hour * HOUR >= row.since && (hour + 1) * HOUR <= row.until) appendClosedTurn(store, hour, dims, sample);
  else foldHour(store, turns, hour);

  const why = "late turn in closed month";
  const { lastInsertRowid: id } = store.run(`INSERT INTO stats_adjustment(month,hour,model,zone,nano,turns,at,why)
    VALUES(?,?,?,?,?,?,?,?)`, month, hour, model, zone, amount, n, now, why);
  store.run("UPDATE stats_close SET revision=revision+1 WHERE month=?", month);

  const isolated = store.value(`SELECT id FROM zone WHERE id IN (SELECT value FROM json_each(?))
    AND isolated ORDER BY length(id) DESC LIMIT 1`, JSON.stringify(chain(zone)));
  const prior = store.get(`SELECT revision,body FROM stats_report WHERE month=? AND audience=?
    ORDER BY revision DESC LIMIT 1`, month, audience(isolated));
  const report = prior ? JSON.parse(prior.body) : newReport(row, isolated);
  const { totals } = report;
  totals.turns += n;
  totals.tokens += input + read + write + output;
  totals.cost = formatNano(addNano(dollarsToNano(totals.cost), amount));
  if (nano == null) totals.unpriced += n;
  report.adjustments.push({ id, hour, model, zone, nano: String(amount), turns: n, at: now, why, cost: formatNano(amount) });
  publish(store, report, (prior?.revision ?? 0) + 1, now);
  if (hub.modules?.context?.write) hub.after(() => publishReportArtifacts(hub, month));
}

export function autoCloseDueMonth(now, tz = "UTC") {
  const p = localParts(now, tz);
  if (p.day < 5) return null;
  const prevYear = p.month === 1 ? p.year - 1 : p.year;
  const prevMonth = p.month === 1 ? 12 : p.month - 1;
  return `${String(prevYear).padStart(4, "0")}-${String(prevMonth).padStart(2, "0")}`;
}

export function scheduleClose(hub) {
  if (!hub.setting("autoClose")) return hub.at("stats close");
  const now = hub.now(), tz = hub.setting("tz"), month = autoCloseDueMonth(now,tz);
  const p = localParts(now,tz);
  const next = new Date(Date.UTC(p.year,p.month - 1 + Number(p.day >= 5),5));
  const fifth = localDateStartUtc(next.getUTCFullYear(),next.getUTCMonth()+1,5,tz);
  let wake = fifth;
  if (!hub.ledger || hub.live.helm?.lead() === hub.ledger.id) {
    const detailDays = hub.setting("detailDays");
    if (month && !hub.store.value("SELECT 1 FROM stats_close WHERE month=?",month)) {
      closeMonth(hub,{ month,tz,now,detailDays },{ name:"hub" });
    }
    const pending = hub.store.get("SELECT * FROM stats_close WHERE stripped=0 ORDER BY until LIMIT 1");
    if (pending) {
      stripClosedMonthSamples(hub,pending,{ detailDays,now });
      const oldest = hub.store.value("SELECT min(until) FROM stats_close WHERE stripped=0");
      if (oldest != null) wake = Math.min(fifth,Math.max(now+1000,oldest+detailDays*DAY));
    }
  }
  hub.at("stats close",wake,() => scheduleClose(hub));
}
