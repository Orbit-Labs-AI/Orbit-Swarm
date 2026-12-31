import { addNano, formatNano, parsePricePerMillion, priceTurn } from "./stats/money.mjs";
import { BUILTIN_BOOKS, foldHour, markStale } from "./stats/book.mjs";
import { writeTaskCourses } from "./stats/course.mjs";
import { HOUR, localParts, utcHour } from "./stats/time.mjs";
import { resolveScope } from "./stats/rights.mjs";

export const PRICE_SQL = `
CREATE TABLE IF NOT EXISTS price (
  model TEXT NOT NULL, since INTEGER NOT NULL,
  input INTEGER, read INTEGER, write INTEGER, output INTEGER,
  above TEXT, source TEXT NOT NULL, "by" TEXT, why TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (model, since)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS stats_close (
  month TEXT PRIMARY KEY, tz TEXT NOT NULL, since INTEGER NOT NULL, until INTEGER NOT NULL,
  price_rev INTEGER NOT NULL, closed_at INTEGER NOT NULL, "by" TEXT NOT NULL,
  entry TEXT, revision INTEGER NOT NULL DEFAULT 1, stripped INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS stats_close_pending ON stats_close(until) WHERE stripped=0;
CREATE INDEX IF NOT EXISTS stats_close_since ON stats_close(since);
CREATE INDEX IF NOT EXISTS price_revision ON price(at);
CREATE TABLE IF NOT EXISTS stats_adjustment (
  id INTEGER PRIMARY KEY, month TEXT NOT NULL, hour INTEGER NOT NULL,
  model TEXT NOT NULL, zone TEXT NOT NULL DEFAULT '', nano INTEGER NOT NULL,
  turns INTEGER NOT NULL, at INTEGER NOT NULL, why TEXT
);
`;

const fields = ["input", "read", "write", "output"];
function priceDay(at, tz) {
  if (!tz) return new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const p = localParts(at, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
const columns = `model,since,${fields.map(k => `CAST(${k} AS TEXT) AS ${k}`)},above,source,"by",why,at`;
const tier = row => row.above && JSON.parse(row.above);
const rates = (row, convert) => Object.fromEntries(fields.map(k => [k, row[k] == null ? null : convert(row[k])]));
const reject = (code, text) => { throw Object.assign(Error(text), { code }); };

function canonicalModel(hub, raw) {
  const model = String(raw ?? "").trim();
  if (!model) return "";
  const lower = model.toLowerCase();
  for (const h of hub?.tables?.harness?.all?.() ?? []) {
    for (const m of h.models ?? []) {
      const id = typeof m === "string" ? m : m?.id;
      if (id && id.toLowerCase() === lower) return id;
    }
  }
  return model;
}

export function priceOf(store, model, at, { maxPriceAt = Number.MAX_SAFE_INTEGER } = {}) {
  const row = (store.store ?? store).get(`SELECT ${columns} FROM price
    WHERE lower(model)=lower(?) AND since<=? AND at<=? ORDER BY (model=?) DESC, since DESC LIMIT 1`, model, at, maxPriceAt, model);
  return row ? { ...row, ...rates(row, BigInt), above: tier(row) } : null;
}

export function closedMonthFor(store, at) {
  const row = store.get("SELECT * FROM stats_close WHERE since<=? ORDER BY since DESC LIMIT 1", at);
  return row && row.until > at ? row : null;
}

function tiers(raw) {
  if (!raw) return null;
  const items = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!Array.isArray(items)) reject("usage", "above must be a list of tiers");
  return JSON.stringify(items.map(t => ({
    context: Number(t.context), ...rates(t, value => String(parsePricePerMillion(value)))
  })));
}

export function setPrice(hub, args, caller) {
  const { store } = hub, model = canonicalModel(hub, args.model), since = Number(args.since);
  if (!model) reject("usage", "model is required");
  if (!Number.isSafeInteger(since)) reject("usage", "--since must be a timestamp");
  let proposed;
  try { proposed = { ...rates(args, parsePricePerMillion), above: tiers(args.above) }; }
  catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) reject("usage", error.message);
    throw error;
  }
  const by = caller?.name ?? "user", zh = caller?.lang === "zh";
  return hub.tx(() => {
    const nextPrice = store.value("SELECT min(since) FROM price WHERE lower(model)=lower(?) AND since>?", model, since);
    const initialUntil = nextPrice ?? Infinity;
    const closedRows = store.all("SELECT * FROM stats_close WHERE until>? AND since<? ORDER BY since", since, initialUntil);
    let effectiveSince = since, dayTz = null, closedPrefix = null, closedPrefixZh = null, skippedClosed = null;
    if (closedRows.length) {
      const firstClosed = closedRows[0], lastClosed = closedRows.at(-1);
      const month = new Date(firstClosed.month + "-01T00:00:00Z").toLocaleString("en", { month: "long", timeZone: "UTC" });
      const sum = rebook(hub, model, Math.max(since, firstClosed.since), Math.min(initialUntil, firstClosed.until), false, proposed, { allowClosed: true });
      const effect = sum.incomplete ? "The retained detail cannot price every affected turn."
        : !sum.turns ? "There are no eligible turns in this period."
        : `${sum.turns} eligible turns would cost USD ${sum.is} instead of ${sum.was ? "USD " + sum.was : "an unknown amount"}.`;
      const openSince = lastClosed.until;
      if (openSince >= initialUntil || store.value("SELECT 1 FROM price WHERE lower(model)=lower(?) AND since=?", model, openSince)) {
        reject("clash", month + " is closed; this change was not booked. " + effect);
      }
      effectiveSince = openSince;
      dayTz = lastClosed.tz;
      skippedClosed = closedRows.map(r => r.month);
      closedPrefix = month + " is closed and was not changed. " + effect + " ";
      closedPrefixZh = skippedClosed.join("、") + " 已封账，未做更改。";
    } else if (store.value("SELECT 1 FROM price WHERE lower(model)=lower(?) AND since=?", model, effectiveSince)) {
      reject("clash", "there is already a price for this model and day");
    }
    const inserted = store.run(`INSERT INTO price(model,since,input,read,write,output,above,source,"by",why,at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(model,since) DO NOTHING`,
      model, effectiveSince, ...fields.map(k => proposed[k]), proposed.above,
      args.source ?? "manual", by, args.why ?? null, hub.now());
    if (!inserted.changes) reject("clash", "there is already a price for this model and day");
    const until = store.value("SELECT min(since) FROM price WHERE lower(model)=lower(?) AND since>?", model, effectiveSince) ?? Infinity;
    const result = rebook(hub, model, effectiveSince, until, !hub.ledger && !hub.localLedger);
    hub.emit("price.set", { ref: "price/" + model, by, level: 1, data: { model, since: effectiveSince, ...result } });
    const day = priceDay(effectiveSince, dayTz);
    const enMain = result.turns
      ? `${model}: ${result.turns} turns since ${day} booked again, ${result.is ?? "unknown"} instead of ${result.was ?? "unknown"}`
      : (skippedClosed ? `${model}: prices saved from ${day}. No previous turns changed.` : `${model}: prices apply from ${day}. No previous turns changed.`);
    const zhMain = result.turns
      ? `${model}：已从 ${day} 起重算 ${result.turns} 轮，${result.is ?? "未知"}（原为 ${result.was ?? "未知"}）。`
      : `${model}：报价已从 ${day} 起生效，此前无轮次变化。`;
    return {
      model, since: effectiveSince,
      ...(skippedClosed && { requestedSince: since, skippedClosed }),
      until: Number.isFinite(until) ? until : null, ...result,
      say: zh ? (closedPrefixZh ?? "") + zhMain : (closedPrefix ?? "") + enMain
    };
  });
}

function rebook(hub, model, since, until, apply, schedule = priceOf(hub.store, model, since), { allowClosed = false } = {}) {
  const { store } = hub;
  const tasks = new Set(), hours = new Set(), sessions = new Set();
  const closedRanges = allowClosed ? [] : store.all("SELECT since, until FROM stats_close WHERE until>? AND since<?", since, until);
  const isClosed = at => closedRanges.some(c => at >= c.since && at < c.until);
  let was = null, now = null, turns = 0, incomplete = false;
  const writer = apply ? hub.ledger?.name ?? null : null;
  const rows = store.each(`SELECT hour,session,account,model,zone,task,role,samples,turns,input,read,write,output,
    unpriced,uncounted,listed,CAST(nano AS TEXT) nano FROM usage
    WHERE lower(model)=lower(?) AND hour>=? AND hour<? AND (listed>0 OR unpriced>0)
    AND (? IS NULL OR hub=?)`, model, utcHour(since) * HOUR, until, writer, writer);
  for (const row of rows) {
    if (row.samples == null) {
      if (!allowClosed && closedRanges.some(c => c.until > row.hour && c.since < row.hour + HOUR)) continue;
      // A sealed total is sufficient only for a complete hour charged at one linear rate.
      if (row.hour < since || row.hour + HOUR > until || row.uncounted || schedule.above ||
          row.listed + row.unpriced !== row.turns) {
        incomplete = true;
        continue;
      }
      const next = priceTurn(row, schedule);
      if (next == null) continue;
      now = addNano(now ?? 0n, next);
      if (!row.unpriced) was = addNano(was ?? 0n, BigInt(row.nano));
      turns += row.turns;
      if (apply) {
        store.run(`UPDATE usage SET cost=?, nano=?, unpriced=0, listed=?
          WHERE hour=? AND session=? AND account=? AND model=? AND zone=? AND task=? AND role=?`,
          Number(next) / 1e9, next, row.turns,
          row.hour, row.session, row.account, row.model, row.zone, row.task, row.role);
        hours.add(utcHour(row.hour));
        if (row.task) tasks.add(row.task);
        if (row.session) sessions.add(row.session);
      }
      continue;
    }
    const samples = JSON.parse(row.samples);
    let nano = 0n, unpriced = 0, listed = 0, changed = false;
    for (const sample of samples) {
      const [offset, input, read, write, output, , cost, source, context, , n = 1] = sample;
      const at = row.hour + offset;
      if (at >= since && at < until && source !== 2 && !isClosed(at)) {
        const next = priceTurn({ input, read, write, output, context }, schedule);
        if (next != null) {
          if (cost != null) was = addNano(was ?? 0n, BigInt(cost));
          now = addNano(now ?? 0n, next);
          turns += n;
          sample[6] = String(next);
          sample[7] = 1;
          changed = true;
        }
      }
      if (sample[6] == null) unpriced += n;
      else nano = addNano(nano, BigInt(sample[6]));
      if (sample[7] === 1) listed += n;
    }
    if (!apply || !changed) continue;
    store.run(`UPDATE usage SET samples=?, cost=?, nano=?, unpriced=?, listed=?
      WHERE hour=? AND session=? AND account=? AND model=? AND zone=? AND task=? AND role=?`,
      JSON.stringify(samples), Number(nano) / 1e9, nano, unpriced, listed,
      row.hour, row.session, row.account, row.model, row.zone, row.task, row.role);
    hours.add(utcHour(row.hour));
    if (row.task) tasks.add(row.task);
    if (row.session) sessions.add(row.session);
  }
  if (apply) {
    for (const name of sessions) {
      store.run(`UPDATE session SET
        cost = coalesce((SELECT sum(nano) / 1e9 FROM usage WHERE session=?), 0),
        unpriced = coalesce((SELECT sum(unpriced) FROM usage WHERE session=?), 0)
        WHERE name=?`, name, name, name);
    }
    for (const hour of hours) {
      markStale(store, "turns", hour);
      if (store.value("SELECT 1 FROM fold WHERE book='turns' AND ? >= since AND ? < until", hour * HOUR, hour * HOUR)) {
        foldHour(store, BUILTIN_BOOKS.turns, hour);
      }
    }
    for (const task of tasks) writeTaskCourses(store, task);
  }
  return { turns, was: formatNano(was), is: formatNano(now), ...(incomplete && { incomplete }) };
}

export function listPrices(hub, { model } = {}, view) {
  const scope = resolveScope(hub, view);
  const filter = model ? " WHERE lower(model)=lower(?)" : "";
  const args = model ? [model] : [];
  const known = hub.store.all(`SELECT ${columns} FROM price${filter} ORDER BY model, since DESC`, ...args)
    .map(row => ({ ...row, known: true, above: tier(row) }));
  const priced = new Set(known.map(r => r.model.toLowerCase())), unknown = new Map();
  for (const row of hub.store.each("SELECT model,zone FROM usage_label" + filter, ...args)) {
    const key = row.model.toLowerCase();
    if (!priced.has(key) && scope.rowVisible("progress", row.zone) && !unknown.has(key))
      unknown.set(key, canonicalModel(hub, row.model));
  }
  const rows = [...unknown.values()].sort().map(model => ({ model, known: false, since: null,
    input: null, read: null, write: null, output: null, above: null, source: "none" }));
  return { rows: rows.concat(known) };
}

export const price = {
  name: "price", skill: "swarm-resource",
  sql: PRICE_SQL,
  tables: {
    price: { key: "json_array(model,since)", sees: "1", writer: "group" },
    stats_close: { key: "month", privateColumns: ["revision", "stripped"], sees: "(SELECT admin_all FROM meta)", writer: "group" },
    stats_adjustment: { key: "id", sees: "zone IN (SELECT zone FROM reach WHERE level>=3)" }
  },
  events: {
    "price.set": { keep: "ever", data: "model:text" }
  },
  on: {
    "price.set": {
      at: () => "each",
      run(hub, { data: { model, since } }) {
        if (!hub.ledger && !hub.localLedger) return;
        const until = hub.store.value("SELECT min(since) FROM price WHERE lower(model)=lower(?) AND since>?", model, since);
        rebook(hub, model, since, until ?? Infinity, true);
      }
    }
  },
  of: priceOf,
  setPrice,
  listPrices,
  verbs: {
    "price.set": {
      right: "admin", place: "*", at: "lead",
      say: "sets each price in USD per million tokens starting on the given day",
      about: { input: "USD per million input tokens", read: "USD per million cached-read tokens", write: "USD per million cache-write tokens", output: "USD per million output tokens" },
      args: "<model:text> --input!:num --read!:num --write!:num --output!:num --since!:time [why:text...]",
      eg: ["swarm price set gpt-5.6-luna --input 0.2 --read 0.02 --write 0.25 --output 1.2 --since 2026-12-01 \"list of the provider\""],
      run: setPrice
    }
  },
  reads: {
    prices: {
      command: "price.list",
      right: "see",
      say: "effective dates and sources; unknown prices first for visible models",
      args: "--model:text",
      eg: ["swarm price list"],
      row(p, lang) {
        const zh = lang === "zh";
        if (!p.known) return [p.model, zh ? "尚无报价。" : "No price has been recorded."];
        const labels = zh ? ["输入", "读缓存", "写缓存", "输出"] : fields;
        return [p.model, priceDay(p.since), zh ? "每百万词元（美元）" : "USD per million tokens:",
          ...fields.map((k, i) => labels[i] + " " + formatNano(BigInt(p[k]) * 1_000_000n).replace(/\.?0+$/, "")), p.source];
      },
      run: listPrices
    }
  }
};
