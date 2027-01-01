/** Provider reports drive account limits and recovery deadlines. No quota request runs in the background. */
import fs from "node:fs";
import { deprecatedWhy } from "../harness/index.mjs";
import path from "node:path";
import { QUOTA as FOLDER } from "../core/paths.mjs";
import { clock } from "../core/text.mjs";
import { width } from "./dispatch/pace.mjs";
import { faultEvents } from "./dispatch/care.mjs";
import { serviceOf } from "./session/models.mjs";

const MINUTE = 60_000, HOUR = 60 * MINUTE, TRAIL = 24;
export const STALE_MS = 30 * MINUTE;
const rowsOf = (hub, account) => hub.store.all("SELECT * FROM allowance WHERE account = ?", account).map(r => ({ ...r, trail: JSON.parse(r.trail ?? "[]") }));

function usageTokensBetween(hub, account, from, to) {
  if (!hub.store || to <= from) return 0;
  if (!(hub.tables?.usage || (hub.store.tableInfo ? hub.store.tableInfo("usage").length : hub.store.value("SELECT 1 FROM sqlite_master WHERE type='table' AND name='usage'")))) return 0;
  const startHour = Math.floor(from / HOUR) * HOUR - HOUR;
  const rows = hub.store.all(
    "SELECT hour, input, output, read, write, samples FROM usage WHERE account = ? AND hour >= ? AND hour <= ?",
    account, startHour, to
  );
  let total = 0;
  for (const row of rows) {
    if (row.samples) {
      let list = null;
      try { list = JSON.parse(row.samples); } catch { list = null; }
      if (Array.isArray(list)) {
        for (const s of list) {
          if (!Array.isArray(s)) continue;
          const ts = row.hour + (s[0] ?? 0);
          if (ts > from && ts <= to) {
            total += (s[1] ?? 0) + (s[2] ?? 0) + (s[3] ?? 0) + (s[4] ?? 0);
          }
        }
        continue;
      }
    }
    const overlap = Math.min(row.hour + HOUR, to) - Math.max(row.hour, from);
    if (overlap > 0) {
      const bucketTokens = (row.input ?? 0) + (row.output ?? 0) + (row.read ?? 0) + (row.write ?? 0);
      total += Math.round(bucketTokens * (overlap / HOUR));
    }
  }
  return total;
}

/** When an allowance reading has not changed for 30 minutes, extrapolate from recorded tokens and mark estimated. */
export function projectWindow(hub, row, now = hub.now()) {
  if (!row || now - row.at < STALE_MS || (row.resets != null && row.resets <= now)) {
    return { ...row, estimated: false };
  }
  const tokens = usageTokensBetween(hub, row.account, row.at, now);
  if (tokens <= 0) return { ...row, estimated: true };
  let slope = null;
  const trail = Array.isArray(row.trail) ? row.trail : [];
  if (trail.length >= 2) {
    for (let i = trail.length - 1; i > 0; i--) {
      const [t1, u1] = trail[i], [t0, u0] = trail[0];
      if (u1 > u0 && t1 > t0) {
        const spanTokens = usageTokensBetween(hub, row.account, t0, t1);
        if (spanTokens > 0) {
          slope = (u1 - u0) / spanTokens;
          break;
        }
      }
    }
  }
  if (slope == null || !Number.isFinite(slope) || slope <= 0) {
    const shortWin = /(?:^|[^a-z])(?:1h|2h|3h|4h|5h|hour)/i.test(row.window ?? "");
    slope = shortWin ? 1 / 2_000_000 : 1 / 10_000_000;
  }
  const used = Math.min(1, Math.max(row.used, row.used + tokens * slope));
  let projectedTrail = trail;
  if (used > row.used) {
    const hasRecent = trail.some(([at]) => now - at < 1.5 * HOUR && now - at > 0.25 * HOUR);
    if (hasRecent) {
      projectedTrail = [...trail, [now, used]];
    } else {
      const anchor = Math.max(row.at, now - (1.5 * HOUR - MINUTE));
      const anchorTokens = anchor > row.at ? usageTokensBetween(hub, row.account, row.at, anchor) : 0;
      const rawAnchorUsed = Math.min(used, Math.max(row.used, row.used + anchorTokens * slope));
      const anchorUsed = rawAnchorUsed < used
        ? rawAnchorUsed
        : row.used + (used - row.used) * ((anchor - row.at) / Math.max(1, now - row.at));
      projectedTrail = [...trail, [anchor, anchorUsed], [now, used]];
    }
  }
  return { ...row, used, observedUsed: row.used, trail: projectedTrail, estimated: true };
}

/** When a window will be used up if it goes on like in the last hour and a half; nothing when it is renewed before. */
export function forecast({ used, resets, trail = [] }, now) {
  const recent = trail.filter(([at]) => now - at < 1.5 * HOUR), [first] = recent, hours = first ? (now - first[0]) / HOUR : 0;
  const pace = hours > 0.25 ? (used - first[1]) / hours : 0, at = pace > 0 ? now + (1 - used) / pace * HOUR : undefined;
  return at && (!resets || at < resets) ? at : undefined;
}

export function noted(hub, account, windows, at = hub.now()) {
  if (!Number.isFinite(at)) throw Error("invalid quota observation time");
  hub.tx(() => {
    for (const { window, used, resets } of windows) {
      const known = rowsOf(hub, account).find(r => r.window === window), renewed = known?.resets !== resets && used < (known?.used ?? 0), steps = hub.setting("tellAt");
      if (known && known.at >= at) continue;
      const trail = [...(renewed ? [] : known?.trail ?? []), [at, used]].filter(([, u], i, all) => i === all.length - 1 || u !== all[i + 1][1]).slice(-TRAIL);
      const step = steps.findLast(s => used >= s) ?? 0, told = renewed ? 0 : known?.told ?? 0;
      hub.store.run("INSERT INTO allowance (account, window, used, resets, at, trail, told) VALUES (?,?,?,?,?,?,?) ON CONFLICT(account, window) DO UPDATE SET used = excluded.used, resets = excluded.resets, at = excluded.at, trail = excluded.trail, told = excluded.told",
        account, window, used, resets ?? null, at, JSON.stringify(trail), Math.max(step, told));
      if (step > told && used < 1) hub.emit("limit.low", {
        ref: "account/" + account, by: "hub", level: resets && step === steps.at(-1) ? 2 : 1,
        data: { service: serviceOf(account), until: resets, percent: Math.round(used * 100), window }
      });
      if (used < 1) {
        const projected = forecast({ used, resets, trail }, at);
        hub.modules.learn.shortage(hub, account, resets, projected);
        if (projected && resets && projected < resets - 30 * MINUTE) {
          checkAllowanceBurn(hub, account, { used, resets, projected, window }, at);
        }
      }
      if (used >= 1) empty(hub, account, resets);
      else if (renewed || (known?.used ?? 0) >= 1) back(hub, account);
    }
  });
  hub.emit("limit.observed", { ref: "account/" + account, by: "hub" });
  hub.touch("account/" + account);
}

function empty(hub, account, until, s) {
  const previous = hub.tables.resource?.get((hub.ledger?.id ?? "here") + "/" + account)?.width;
  until ??= width(previous, hub.now(), { empty: true }).until;
  const known = hub.store.get("SELECT until FROM outage WHERE account = ?", account);
  if (known?.until === until) return;
  hub.store.run("INSERT INTO outage (account, since, until) VALUES (?,?,?) ON CONFLICT(account) DO UPDATE SET until = excluded.until", account, hub.now(), until);
  hub.emit("limit.empty", { ref: "account/" + account, by: "hub", level: 2, zone: s?.zone,
    class: "allowance", code: "empty",
    data: { service: serviceOf(account), at: clock(until, hub.now()), until, session: s?.name, task: s?.task, code: "empty" } });
}
export function checkAllowanceBurn(hub, account, { used, resets, projected, window } = {}, now = hub.now()) {
  if (!hub.store || !(hub.tables?.usage || (hub.store.tableInfo ? hub.store.tableInfo("usage").length : hub.store.value("SELECT 1 FROM sqlite_master WHERE type='table' AND name='usage'")))) return null;
  const from = now - 90 * MINUTE;
  const startHour = Math.floor(from / HOUR) * HOUR;
  const rows = hub.store.all(
    `SELECT session, zone, sum(coalesce(input,0) + coalesce(output,0) + coalesce(read,0) + coalesce(write,0)) AS tokens
     FROM usage WHERE account = ? AND hour >= ? AND session IS NOT NULL AND session != ''
     GROUP BY session ORDER BY tokens DESC`,
    account, startHour
  );
  const total = rows.reduce((sum, r) => sum + (r.tokens ?? 0), 0);
  if (total <= 0 || !rows.length) return null;
  const top = rows[0];
  const share = top.tokens / total;
  if (share <= 0.5) return null;
  const thing = "account/" + account;
  const recent = hub.store.value(
    "SELECT 1 FROM event WHERE kind='limit.low' AND code='burning' AND thing=? AND at>? LIMIT 1",
    thing, now - 30 * MINUTE
  );
  if (recent) return null;
  return hub.emit("limit.low", {
    ref: thing, zone: top.zone ?? null, by: "hub", level: 2,
    class: "allowance", code: "burning", thing,
    text: `Account ${account} is burning allowance quickly: ${top.session} accounts for ${Math.round(share * 100)}% of recent usage.`,
    data: { account, session: top.session, share: Number(share.toFixed(2)), used, projected, resets, window, code: "burning" }
  });
}

function back(hub, account) {
  const changed = hub.store.run("DELETE FROM outage WHERE account = ?", account).changes;
  hub.emit("limit.back", { ref: "account/" + account, by: "hub", level: 1, data: { service: serviceOf(account), renewed: !!changed } });
}

export const isEmpty = (hub, account) => (hub.store.get("SELECT until FROM outage WHERE account = ?", account)?.until ?? 0) > hub.now();

function read(hub, file) {
  try {
    const { account, okAt, at, windows } = JSON.parse(fs.readFileSync(path.join(FOLDER, file), "utf8"));
    if (typeof account === "string" && account) noted(hub, account, windows.map(w => ({ window: w.window, used: w.used, resets: Date.parse(w.resetAt) || undefined })), Date.parse(at ?? okAt));
  } catch (error) {
    if (error.code !== "ENOENT") hub.fault("reading an allowance", error instanceof SyntaxError ? Error("invalid JSON in a quota file") : error);
  }
}

/** A forecast before reset gives the fraction of the current pace that the remaining allowance can carry. */
export function pace(hub) {
  const now = hub.now(), rate = {};
  for (const raw of hub.store.all("SELECT * FROM allowance WHERE resets IS NULL OR resets > ?", now)) {
    const row = projectWindow(hub, { ...raw, trail: JSON.parse(raw.trail ?? "[]") }, now);
    const empty = forecast(row, now);
    if (row.used >= 1 || row.used >= hub.setting("stopAt") && ["7d", "weekly"].includes(row.window)) rate[row.account] = 0;
    else if (empty && row.resets) rate[row.account] = Math.min(rate[row.account] ?? 1, (empty - now) / (row.resets - now));
  }
  for (const { account } of hub.store.all("SELECT account FROM outage WHERE until > ?", now)) rate[account] = 0;
  return rate;
}

export const allowance = {
  name: "allowance", back, noted, needs: ["learn"],
  events: {
    ...faultEvents("allowance"),
    "limit.observed": { keep: "day", local: true }, "limit.low": { keep: "month" }, "limit.empty": { keep: "month" },
    "limit.back": { keep: "month" }, "limit.hit": { keep: "month" }
  },
  sql: `CREATE TABLE IF NOT EXISTS allowance (account TEXT NOT NULL, window TEXT NOT NULL, used REAL NOT NULL, resets INTEGER, at INTEGER NOT NULL, trail TEXT, told REAL, PRIMARY KEY (account, window)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS outage (account TEXT PRIMARY KEY, since INTEGER NOT NULL, until INTEGER NOT NULL);`,
  settings: {
    headStart: { value: .2, say: "share of long allowances usable immediately" },
    keepBack: { value: .05, say: "share reserved for urgent work" },
    tellAt: { value: [0.6, 0.8, 0.95], say: "shares of an allowance at which the lead hears of it" },
    stopAt: { value: 0.97, say: "share of an account's week at which no new session opens with it" },
    offAccounts: { global: true, value: [], say: "accounts that nobody uses" }
  },
  /** A session was refused because nothing is left. Until when stands in its windows, if the provider has told them. */
  emptied(hub, account, text, s) {
    const until = rowsOf(hub, account).filter(r => r.used >= 0.99 && r.resets > hub.now()).map(r => r.resets);
    hub.emit("limit.hit", { ref: "account/" + account, by: "hub", level: 1, detail: text, data: { service: serviceOf(account) } });
    empty(hub, account, until.length ? Math.max(...until) : undefined, s);
  },
  /** Antigravity reports in the conversation itself. */
  heard(hub, quota) {
    if (!quota?.provider || !Array.isArray(quota.groups)) return;
    const windows = quota.groups.flatMap(g => g.buckets).filter(b => b.remainingFraction !== null && b.id.startsWith("gemini-")).map(b => ({ window: b.window ?? b.id.slice(7), used: 1 - b.remainingFraction, resets: Date.parse(b.resetAt) || undefined }));
    if (windows.length) noted(hub, quota.provider, windows, Date.parse(quota.observedAt));
  },
  accounts(hub, { owner }) {
    if (!owner) return;
    const off = hub.setting("offAccounts");
    const observed = hub.store.all("SELECT DISTINCT account FROM allowance").map(r => r.account);
    const found = hub.tables.harness.all("WHERE use=1 AND version IS NOT NULL AND state NOT IN ('bad','gone')")
      .filter(h => h.about || !deprecatedWhy(h.id))
      .flatMap(h => (h.accounts ?? []).map(a => typeof a === "string" ? a : a.id)).filter(Boolean);
    return [...new Set([...found, ...observed])].map(account => ({ account, off: off.includes(account) || undefined,
      until: hub.store.get("SELECT until FROM outage WHERE account = ?", account)?.until,
      windows: rowsOf(hub, account).map(raw => {
        const now = hub.now(), r = projectWindow(hub, raw, now);
        return { window: r.window, used: r.used, resets: r.resets ?? undefined,
          at: r.at, ...(r.estimated && { estimated: true }), emptyAt: forecast(r, now) };
      }) }));
  },
  rows: { account: (hub, id, view) => allowance.accounts(hub, view)?.find(a => a.account === id) },
  start(hub) {
    fs.mkdirSync(FOLDER, { recursive: true });
    for (const file of fs.readdirSync(FOLDER)) if (file.endsWith(".json")) read(hub, file);
    hub.live.allowance?.close();
    hub.live.allowance = fs.watch(FOLDER, (_kind, file) => file?.endsWith(".json") && read(hub, file)).on("error", error => hub.fault("watching the allowances", error));
    for (const { account, until } of hub.store.all("SELECT * FROM outage")) {
      if (!hub.store.value("SELECT 1 FROM event WHERE kind='limit.empty' AND ref=? AND json_extract(data,'$.until')=? LIMIT 1", "account/" + account, until)) {
        hub.emit("limit.empty", { ref: "account/" + account, by: "hub", level: 2,
          data: { service: serviceOf(account), at: clock(until, hub.now()), until } });
      }
    }
  },
  stop: hub => hub.live.allowance?.close()
};
