import { amount, money, oneOf, some } from "../core/text.mjs";
import { pageSize, rangeOf, scope } from "./view.mjs";
import { accountOf, MODELS, keyOf } from "./session/models.mjs";
import { dollarsToNano, priceTurn } from "./stats/money.mjs";
import { markStale } from "./stats/book.mjs";
import { priceOf, closedMonthFor } from "./price.mjs";
import { recordClosedAdjustment } from "./stats/close.mjs";
import { HOUR, utcHour } from "./stats/time.mjs";

const SUMS = "sum(input) AS input, sum(output) AS output, sum(read) AS read, sum(write) AS write, sum(cost) AS cost, sum(turns) AS turns, sum(unpriced) AS unpriced, sum(uncounted) AS uncounted";
const BY = { zone: "zone", model: "model", session: "session", task: "task", role: "role", account: "account" };

export const USAGE_SQL = `
CREATE TABLE IF NOT EXISTS usage (
  hour INTEGER NOT NULL, session TEXT NOT NULL, account TEXT NOT NULL, model TEXT NOT NULL,
  zone TEXT NOT NULL DEFAULT '', task TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT '',
  harness TEXT, machine TEXT, person TEXT, era TEXT,
  hub TEXT NOT NULL DEFAULT 'here', turn INTEGER NOT NULL DEFAULT 1,
  input INTEGER NOT NULL, read INTEGER NOT NULL, write INTEGER NOT NULL, output INTEGER NOT NULL,
  cost REAL NOT NULL DEFAULT 0, turns INTEGER NOT NULL, samples TEXT,
  nano INTEGER NOT NULL DEFAULT 0 CHECK(typeof(nano)='integer'), unpriced INTEGER NOT NULL DEFAULT 0,
  uncounted INTEGER NOT NULL DEFAULT 0, listed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, session, account, model, zone, task, role)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS usage_session ON usage(session, hour);
CREATE INDEX IF NOT EXISTS usage_task ON usage(task, hour);
CREATE INDEX IF NOT EXISTS usage_zone ON usage(zone, hour);
CREATE INDEX IF NOT EXISTS usage_model ON usage(model, hour);
CREATE INDEX IF NOT EXISTS usage_archived ON usage(hour) WHERE era IS NOT NULL;
CREATE INDEX IF NOT EXISTS usage_detail ON usage(hour, machine) WHERE samples IS NOT NULL;
CREATE INDEX IF NOT EXISTS usage_totals ON usage(era, hour, zone, session, model, account, role, task, input, output, read, write, cost, turns);
CREATE TABLE IF NOT EXISTS usage_scope (
  model TEXT NOT NULL, zone TEXT NOT NULL, person TEXT NOT NULL, machine TEXT NOT NULL, account TEXT NOT NULL,
  n INTEGER NOT NULL, tokens INTEGER NOT NULL, nano INTEGER NOT NULL CHECK(typeof(nano)='integer'), unpriced INTEGER NOT NULL,
  PRIMARY KEY(model,zone,person,machine,account)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS usage_scope_zone ON usage_scope(zone, person);
CREATE TABLE IF NOT EXISTS usage_label (
  model TEXT, zone TEXT, n INTEGER NOT NULL, PRIMARY KEY(model,zone)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS usage_seen (
  session TEXT NOT NULL, item TEXT NOT NULL, at INTEGER NOT NULL,
  hub TEXT NOT NULL DEFAULT 'here', turn INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (session, item)
) WITHOUT ROWID;
`;

function charge(store, item, model, closed) {
  if (item.cost != null && item.source !== "none" && (!closed || item.source !== "list")) {
    return { nano: dollarsToNano(item.cost), source: item.source === "list" ? 1 : 2 };
  }
  const price = priceOf(store, model, item.at, { maxPriceAt: closed?.price_rev });
  const nano = priceTurn(item, price);
  return { nano, source: nano == null ? 0 : 1 };
}

function record(hub, s, item) {
  const { store } = hub, { at, id } = item;
  const n = Math.max(1, item.n ?? 1), writer = s.hub ?? hub.ledger?.name ?? "here", turn = s.turn ?? 1;
  if (id != null && !store.run(
    "INSERT INTO usage_seen(session,item,at,hub,turn) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING", s.name, String(id), at, writer, turn
  ).changes) return;

  const model = item.model ?? item.account?.split("/").at(-1) ?? s.model ?? "unknown";
  const account = accountOf(item.account ?? s.account) || "none";
  const zone = item.zone ?? s.zone ?? "", task = item.task ?? s.task ?? "", role = item.role ?? s.role ?? "";
  const harness = item.harness ?? s.harness ?? null;
  const person = s.person ?? item.person ?? (task ? hub.tables.task?.get(task)?.person : null) ?? "user";
  const machine = item.machine ?? s.machine ?? hub.ledger?.id ?? "here", era = item.era ?? s.era ?? null;
  const { input = null, read = null, write = null, output = null, context = null, window = null } = item;
  const ms = item.ms ?? item.durationMs;
  const closed = closedMonthFor(store, at);
  const { nano, source } = charge(store, item, model, closed);
  const cost = Number(nano ?? 0n) / 1e9, unpriced = nano === null ? n : 0;
  const start = utcHour(at) * HOUR;
  const cut = era ? store.value("SELECT start FROM period WHERE name=? AND start<=?", era, at)
    : hub.modules.board && store.value("SELECT max(end) FROM period WHERE end>? AND end<=?", start, at);
  const hour = Math.max(start, cut ?? start);
  const sample = [at - hour, input, read, write, output, ms >= 0 && ms != null ? Math.trunc(ms) : null,
    nano === null ? null : String(nano), source, context, window];
  if (n !== 1) sample.push(n);
  store.run(`INSERT INTO usage
    (hour,session,account,model,zone,task,role,harness,machine,person,era,
     input,read,write,output,cost,turns,samples,nano,unpriced,uncounted,listed,hub,turn)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,json_array(json(?)),?,?,?,?,?,?)
    ON CONFLICT(hour,session,account,model,zone,task,role) DO UPDATE SET hub=excluded.hub,turn=excluded.turn,
      person=coalesce(usage.person,excluded.person),
      input=input+excluded.input, read=read+excluded.read, write=write+excluded.write, output=output+excluded.output,
      nano=nano+excluded.nano, cost=(nano+excluded.nano)/1e9, turns=turns+excluded.turns,
      unpriced=unpriced+excluded.unpriced, uncounted=uncounted+excluded.uncounted, listed=listed+excluded.listed,
      samples=json_insert(samples, '$[#]', json_extract(excluded.samples, '$[0]'))`,
    hour, s.name, account, model, zone, task, role, harness, machine, person, era,
    input ?? 0, read ?? 0, write ?? 0, output ?? 0, cost, n, JSON.stringify(sample), nano ?? 0n, unpriced,
    [input, read, write, output].includes(null) ? n : 0, source === 1 ? n : 0, writer, turn);
  store.run(`UPDATE session SET input=input+?, read=read+?, write=write+?, output=output+?,
    cached=cached+?, unpriced=unpriced+?, cost=cost+? WHERE name=?`,
    input ?? 0, read ?? 0, write ?? 0, output ?? 0, read ?? 0, unpriced, cost, s.name);
  const taskRow = task && hub.tables.task?.get(task);
  const scope = { zone: zone || undefined, private: Boolean(taskRow && (taskRow.private || taskRow.spec?.private)) };
  if (unpriced) hub.count("price.unknown", n, scope);
  for (const [kind, value] of [["input", input], ["output", output], ["read", read], ["write", write]])
    if (Number.isFinite(value) && value > 0) hub.count("tokens." + kind, value, scope);
  const modelKey = keyOf(model);
  const modelFamily = ["astra", "claude", "codex", "deepseek", "gemini", "gpt", "haiku", "helium", "kimi", "minimax", "neon", "opus", "other", "sonnet"];
  const modelName = modelFamily.includes(modelKey) ? modelKey
    : modelFamily.includes(MODELS[modelKey]?.family) ? MODELS[modelKey].family : "other";
  hub.count("model.turns." + modelName, n, scope);
  if (closed) recordClosedAdjustment(hub, closed, sample, { zone, person, machine, harness, account, model, role }, at);
  else markStale(store, "turns", utcHour(at));
  return { task, era, result: { id: id == null ? null : String(id), at, model, turns: n, nano, source, unpriced: !!unpriced } };
}

export function book(hub, session, used, { cursor } = {}) {
  const s = typeof session === "string" ? hub.tables.session.get(session) ?? { name: session } : session;
  return hub.tx(() => {
    const touched = new Set(), booked = [];
    for (const item of used) {
      const row = record(hub, s, item);
      if (!row) continue;
      if (row.task && !row.era) touched.add(row.task);
      booked.push(row.result);
    }
    if (cursor != null) hub.store.run("UPDATE session SET offset=? WHERE name=?", cursor, s.name);
    if (hub.modules.task) for (const id of touched) hub.after(() => hub.modules.task.booked(hub, id));
    return booked;
  });
}

const nameOfModel = id => MODELS[keyOf(id)]?.name ?? id;
const nameFor = (hub, by, key) => key === null || key === "" ? "none" : by === "model" ? nameOfModel(key) : by === "zone" ? hub.tables.zone.get(key)?.title ?? key : by === "task" ? `T${hub.tables.task.get(key)?.number ?? "?"} ${hub.tables.task.get(key)?.title ?? key}` : key;

function filters({ zone, model, session, role, task, machine, period, from, to, outside }) {
  const { where, values, and } = scope("usage", { zone, period, outside });
  if (machine) and("usage.machine = ?", machine);
  for (const [key, value] of Object.entries({ model, session, role, task })) if (value) and(`${key} = ?`, value);
  if (from) and("hour >= ?", Math.floor(Number(from) / HOUR) * HOUR);
  if (to) and("hour < ?", Number(to));
  return { where: where.join(" AND "), values };
}

const COLUMNS = 60, MANY = 8;
export function usage(hub, { by = "zone", hours, last, limit = last ?? 200, ...asked }, { owner }) {
  if (hours) {
    asked.from = hub.now() - hours * HOUR;
    asked.to ??= (utcHour(hub.now()) + 1) * HOUR;
  }
  oneOf(by, Object.keys(BY), "a split");
  if (by === "account" && !owner) throw Object.assign(Error("only the owner sees the accounts"), { code: "right" });
  if (asked.period) rangeOf(hub, asked);
  const { where, values } = filters(asked), hide = row => {
    if (!owner) { delete row.cost; return row; }
    if (row && row.unpriced > 0 && row.unpriced >= row.turns) row.cost = null;
    return row;
  };
  const total = hide(hub.store.get(`SELECT ${SUMS}, count(DISTINCT session) AS sessions, min(hour) AS from_, max(hour) AS to_ FROM usage WHERE ${where}`, ...values));
  const rows = hub.store.all(`SELECT ${BY[by]} AS key, ${SUMS}, count(DISTINCT session) AS sessions FROM usage WHERE ${where} GROUP BY key ORDER BY sum(cost) DESC, sum(output) DESC LIMIT ?`, ...values, pageSize(limit, 200))
    .map(row => hide({ ...row, name: owner || by !== "task" || !hub.tables.task.get(row.key)?.held ? nameFor(hub, by, row.key) : "held back" }));
  const from = Number(asked.from) || total.from_, to = Number(asked.to) || (total.to_ ? total.to_ + HOUR : 0);
  if (!from || rows.length === 0) return { by, total, rows: [], series: null };
  const step = Math.max(1, Math.ceil((to - from) / HOUR / COLUMNS)) * HOUR, start = Math.floor(from / step) * step, keys = rows.slice(0, MANY).map(r => r.key);
  const points = hub.store.all(`SELECT (hour - ?) / ? AS i, ${BY[by]} AS key, sum(input + output + read + write) AS tokens, sum(output) AS output, sum(cost) AS cost, sum(turns) AS turns FROM usage WHERE ${where} GROUP BY i, key`,
    start, step, ...values)
    .map(p => { const k = keys.indexOf(p.key); return [Math.floor(p.i), k < 0 ? MANY : k, p.tokens, p.output, owner ? Math.round(p.cost * 100) / 100 : 0, p.turns]; });
  return { by, total, rows, series: { start, step, columns: Math.ceil((to - start) / step), keys, points } };
}

const add = `INSERT INTO usage_label VALUES(new.model,new.zone,1) ON CONFLICT DO UPDATE SET n=n+1;
  INSERT INTO usage_scope VALUES(new.model,new.zone,coalesce(new.person,''),coalesce(new.machine,'here'),
  new.account,1,new.input+new.output+new.read+new.write,new.nano,new.unpriced)
  ON CONFLICT DO UPDATE SET n=n+1, tokens=tokens+excluded.tokens, nano=nano+excluded.nano,
    unpriced=unpriced+excluded.unpriced;`;
const prior = `model=old.model AND zone=old.zone AND person=coalesce(old.person,'')
  AND machine=coalesce(old.machine,'here') AND account=old.account`;
const remove = `UPDATE usage_label SET n=n-1 WHERE model=old.model AND zone=old.zone;
  DELETE FROM usage_label WHERE model=old.model AND zone=old.zone AND n=0;
  UPDATE usage_scope SET n=n-1, tokens=tokens-old.input-old.output-old.read-old.write,
  nano=nano-old.nano, unpriced=unpriced-old.unpriced WHERE ${prior};
  DELETE FROM usage_scope WHERE ${prior} AND n=0;`;
const usageScope = {
  made: 2,
  triggers: `CREATE TRIGGER usage_added AFTER INSERT ON usage BEGIN ${add} END;
    CREATE TRIGGER usage_removed AFTER DELETE ON usage BEGIN ${remove} END;
    CREATE TRIGGER usage_changed AFTER UPDATE OF model,zone,person,machine,account,input,output,read,write,nano,unpriced
      ON usage BEGIN ${remove} ${add} END;`,
  fill: `DELETE FROM usage_label;
    INSERT INTO usage_label SELECT model,zone,count(*) FROM usage GROUP BY model,zone;
    INSERT INTO usage_scope SELECT model,zone,coalesce(person,''),coalesce(machine,'here'),account,
    count(*),sum(input+read+write+output),sum(nano),sum(unpriced) FROM usage GROUP BY 1,2,3,4,5`
};
const work = { sees: "zone IN (SELECT zone FROM reach WHERE level>=3)", hides: { account: "person IN (SELECT name FROM me)" } };

const formatCost = n => n > 0 && n < 0.01 ? "$" + n.toFixed(6).replace(/0+$/, "").replace(/\.$/, "") : money(n);

export function usageWords({ total, rows }, lang) {
  const zh = lang === "zh";
  function line(name, row) {
    if (zh) {
      const price = !("cost" in row) ? "" : row.cost == null ? (row.unpriced ? "价格未知，" : "")
        : row.unpriced && row.unpriced === row.turns ? "价格未知，"
        : formatCost(row.cost) + (row.unpriced ? "（另有 " + row.unpriced + " 次未计价）" : "") + "，";
      return `${name}：${price}输出 ${amount(row.output ?? 0)}，输入 ${amount(row.input ?? 0)}，` +
        `缓存读取 ${amount(row.read ?? 0)}，缓存写入 ${amount(row.write ?? 0)}，` +
        `${row.turns ?? 0} 轮，${row.sessions ?? 0} 个会话`;
    }
    const price = !("cost" in row) ? "" : row.cost == null ? (row.unpriced ? "price unknown, " : "")
      : row.unpriced && row.unpriced === row.turns ? "price unknown, "
      : formatCost(row.cost) + (row.unpriced ? " and " + some(row.unpriced, "answer") + " without a price" : "") + ", ";
    return `${name}: ${price}${amount(row.output ?? 0)} out, ${amount(row.input ?? 0)} in, ` +
      `${amount(row.read ?? 0)} from cache, ${amount(row.write ?? 0)} written, ` +
      `${some(row.turns ?? 0, "turn")}, ${some(row.sessions, "session")}`;
  }
  return [line(zh ? "全部" : "all", total), ...rows.map(row => line(row.name, row))].join("\n");
}

export const usageModule = {
  name: "usage", skill: "swarm-resource",
  book,
  sql: USAGE_SQL,
  tables: {
    usage: { ...work, writer: "agent", key: "json_array(hour,session,account,model,zone,task,role)" },
    usage_label: { key: "json_array(model,zone)", sees: "zone", hides: { n: "never" } },
    usage_scope: { ...work, key: "json_array(model,zone,person,machine,account)" },
    usage_seen: { writer: "agent", key: "json_array(session,item)", sees: "0" }
  },
  derived: { usage_scope: usageScope },
  events: {}
};
