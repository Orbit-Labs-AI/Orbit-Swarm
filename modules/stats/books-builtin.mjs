/** Built-in hourly book definitions (§3.6): turns, sent, letters, delivery, answers, time, log, runs. */
import { HOUR, DAY } from "./time.mjs";

const tokens = ["input", "read", "write", "output"];

function addTokens(acc, dims, values, n) {
  acc.addCount("turns", dims, n);
  for (const key of tokens) if (values[key] != null) acc.addSum("tokens." + key, dims, values[key], n);
}

export function addTurn(acc, dims, sample) {
  const [, input, read, write, output, ms, nano, , context, window, n = 1] = sample;
  addTokens(acc, dims, { input, read, write, output }, n);
  if (nano == null) acc.addCount("unpriced", dims, n);
  else acc.addSum("cost", dims, BigInt(nano), n);
  if (ms != null) acc.addMsBin("turn.ms", dims, ms);
  if (context != null && window > 0) acc.addFillBin("fill", dims, context, window);
}

export const BUILTIN_BOOKS = {
  turns: {
    name: "turns", table: "usage", at: "hour",
    by: { zone: "zone", person: "person", machine: "machine", harness: "harness", account: "account", model: "model" },
    scalarFields: ["turns", ...tokens.map(k => "tokens." + k), "cost", "unpriced"],
    binFields: ["turn.ms", "fill"],
    fold(store, since, until, acc, period, { matches } = {}) {
      let stripped = false;
      const rows = store.each(`SELECT hour, account, model, zone, role, person, harness, machine,
        input, read, write, output, turns, samples, unpriced, CAST(nano AS TEXT) AS nano
        FROM usage WHERE hour>=? AND hour<? ${period === undefined ? "" : "AND era IS ?"}`,
        Math.floor(since/HOUR)*HOUR, until, ...(period === undefined ? [] : [period]));
      for (const row of rows) {
        if (matches && !matches(row)) continue;
        const samples = row.samples && JSON.parse(row.samples);
        if (samples && samples.reduce((n, sample) => n + (sample[10] ?? 1), 0) === row.turns) {
          for (const sample of samples) {
            const at = row.hour + sample[0];
            if (at >= since && at < until) addTurn(acc, row, sample);
          }
        } else {
          stripped = true;
          if (row.hour < since || row.hour + HOUR > until) continue;
          addTokens(acc, row, row, row.turns);
          const priced = row.turns - row.unpriced;
          if (priced) acc.addSum("cost", row, BigInt(row.nano), priced);
          acc.addCount("unpriced", row, row.unpriced);
        }
      }
      return { rebuildable: stripped ? this.scalarFields : [...this.scalarFields, ...this.binFields] };
    }
  },
  sent: {
    name: "sent",
    table: "message",
    at: "at",
    by: { zone: "zone", person: "sender", machine: "machine", kind: "kind" },
    scalarFields: ["sent", "read.tokens"],
    binFields: [],
    fold(store, since, until, acc, period, options) {
      const byPerson = !options || options.by === "person" || options.filters.person;
      const model = !options || ["role","model"].includes(options.by) || options.filters.model || options.filters.role;
      const rows = store.each(`SELECT m.zone,m.machine,m.kind,${byPerson ? "m.sender" : "''"} person,
          ${model ? "s.role,s.model" : "'' role,'' model"}, count(*) n, sum((length(m.text)+3)/4) tokens
        FROM message m ${model ? "LEFT JOIN session s ON s.name=m.sender" : ""}
        WHERE m.at>=? AND m.at<? ${period === undefined ? "" : "AND +m.era IS ?"}
        GROUP BY 1,2,3,4,5,6`,since,until,...(period === undefined ? [] : [period]));
      for (const row of rows) {
        acc.addCount("sent",row,row.n);
        if (row.tokens) acc.addSum("read.tokens",row,row.tokens,row.n);
      }
    }
  },
  letters: {
    name: "letters",
    table: "receipt",
    deps: ["message"],
    at: "sent",
    by: { zone: "zone", kind: "kind", machine: "machine" },
    scalarFields: ["letters"],
    binFields: [],
    fold(store, since, until, acc, period) {
      const extra = period === undefined ? "" : " AND +m.era IS ?";
      const args = [since,until,...(period === undefined ? [] : [period])];
      const rows = store.each(`SELECT zone,kind,machine,count(*) n FROM (
        SELECT m.zone,m.kind,m.machine FROM receipt r CROSS JOIN message m ON m.id=r.message
          WHERE r.sent>=? AND r.sent<? ${extra}
        UNION ALL
        SELECT m.zone,m.kind,m.machine FROM message m CROSS JOIN receipt r ON r.message=m.id
          WHERE m.at>=? AND m.at<? AND r.sent IS NULL ${extra}
        ) GROUP BY zone,kind,machine`, ...args,...args);
      for (const row of rows) acc.addCount("letters",row,row.n);
    }
  },
  delivery: {
    name: "delivery",
    table: "receipt",
    deps: ["message", "seen"],
    at: "handed",
    by: { zone: "zone", kind: "kind", machine: "machine" },
    scalarFields: ["clocks"],
    binFields: ["handed.ms", "read.ms"],
    fold(store, since, until, acc, period) {
      // Only deliveries with a candidate timestamp in the interval need an earliest-device check.
      const sources = ["receipt","seen"].flatMap(t => ["handed","read"].map(k =>
        `SELECT message,reader FROM ${t} WHERE ${k}>=? AND ${k}<?`));
      const rows = store.each(`WITH chosen AS (${sources.join(" UNION ")})
        SELECT m.zone,m.kind,m.machine,coalesce(r.sent,m.at) sent,
          coalesce(min(s.handed),r.handed) handed, coalesce(min(s.read),r.read) read
        FROM chosen c CROSS JOIN receipt r ON r.message=c.message AND r.reader=c.reader
        CROSS JOIN message m ON m.id=c.message LEFT JOIN seen s ON s.message=c.message AND s.reader=c.reader
        ${period === undefined ? "" : "WHERE m.era IS ?"} GROUP BY c.message,c.reader`,
        ...sources.flatMap(() => [since,until]),...(period === undefined ? [] : [period]));
      for (const row of rows) for (const k of ["handed","read"]) {
        if (row[k] == null || row[k]<since || row[k]>=until) continue;
        const delay = row[k]-row.sent;
        if (delay<0) acc.addCount("clocks",row,1);
        acc.addMsBin(k+".ms",row,Math.max(0,delay));
      }
    }
  },
  answers: {
    name: "answers",
    table: "message",
    at: "answered",
    by: { zone: "zone", kind: "kind", machine: "machine" },
    scalarFields: ["answers.good", "answers.closed", "clocks"],
    binFields: ["answers.ms"],
    fold(store, since, until, acc, period) {
      const kinds = new Set(["question"]);
      if (store.tableInfo ? store.tableInfo("type").length : store.value("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='type'")) {
        const own = store.all(`WITH RECURSIVE q(key, full) AS (
          SELECT coalesce(scope,'')||':'||id, ltrim(coalesce(scope,'')||':'||id,':') FROM type
            WHERE board='message' AND ltrim(base,':')='question' AND id NOT IN ('vote','approval','relay')
          UNION
          SELECT coalesce(t.scope,'')||':'||t.id, ltrim(coalesce(t.scope,'')||':'||t.id,':') FROM type t
            JOIN q ON t.board='message' AND t.base IN (q.key, ltrim(q.key,':'))
        ) SELECT DISTINCT full FROM q`);
        for (const row of own) kinds.add(row.full);
      }
      const list = [...kinds], marks = list.map(() => "?").join(",");
      const rows = store.all(
        `SELECT at, zone, kind, machine, answered, state, closed
         FROM message WHERE kind IN (${marks}) AND coalesce(closed,answered) IS NOT NULL AND coalesce(closed,answered) >= ? AND coalesce(closed,answered) < ? ${period === undefined ? "" : " AND era IS ?"}`,
        ...list, since, until, ...(period === undefined ? [] : [period])
      );
      for (const m of rows) {
        if (m.state === "withdrawn" || m.state === "dropped") continue;
        const dims = { zone: m.zone ?? "", kind: m.kind ?? "question", machine: m.machine ?? "here" };
        acc.addCount("answers.closed", dims, 1);
        if (m.answered != null && m.state !== "expired") {
          acc.addCount("answers.good", dims, 1);
          const delta = m.answered - m.at;
          if (delta < 0) acc.addCount("clocks", dims, 1);
          acc.addMsBin("answers.ms", dims, Math.max(0, delta));
        }
      }
      return { rebuildable: ["answers.good", "answers.closed", "clocks", "answers.ms"] };
    }
  },

  time: {
    name: "time",
    table: "event",
    deps: ["session"],
    at: "at",
    by: { zone: "zone", person: "person", machine: "machine", harness: "harness", model: "model", role: "role" },
    scalarFields: ["time.working", "time.waiting", "time.blocked", "time.idle", "time.away"],
    binFields: [],
    fold(store, since, until, acc, period) {
      // Prefer the end index: a recent slot overlaps few sessions but nearly every session started before it.
      const sessions = store.all(
        `SELECT name, zone, machine, model, role, since, ended, state, person, harness
         FROM session WHERE (ended IS NULL OR ended>?) AND +since<? ${period === undefined ? "" : "AND +era IS ?"}`,
        since, until, ...(period === undefined ? [] : [period])
      );
      const awayIntervals = [];
      for (const ev of store.all("SELECT at, data FROM event WHERE kind = 'hub.started' AND at > ? AND at <= ?", since, until + DAY)) {
        const data = ev.data ? JSON.parse(ev.data) : {};
        const away = Number(data.awayMs ?? data.away ?? 0);
        if (away > 0) {
          const a0 = Math.max(since, ev.at - away), a1 = Math.min(until, ev.at);
          if (a1 > a0) awayIntervals.push([a0, a1]);
        }
      }
      awayIntervals.sort((a, b) => a[0] - b[0]);
      const mergedAway = [];
      for (const iv of awayIntervals) {
        if (!mergedAway.length || iv[0] > mergedAway.at(-1)[1]) mergedAway.push([...iv]);
        else mergedAway.at(-1)[1] = Math.max(mergedAway.at(-1)[1], iv[1]);
      }
      let totalAway = 0;
      for (const [a0, a1] of mergedAway) totalAway += a1 - a0;
      if (totalAway > 0) acc.addSum("time.away", {}, Math.round(totalAway), 1);

      const STATE_MAP = {
        "session.working": "working", "session.starting": "working",
        "session.waiting": "waiting", "session.blocked": "blocked",
        "session.lost": "blocked", "session.idle": "idle",
        "session.opened": "idle", "session.closed": null
      };
      const subtractAway = (t0, t1) => {
        let ms = t1 - t0;
        for (const [a0, a1] of mergedAway) {
          const ov = Math.min(t1, a1) - Math.max(t0, a0);
          if (ov > 0) ms -= ov;
        }
        return Math.max(0, Math.round(ms));
      };

      for (const s of sessions) {
        const dims = {
          zone: s.zone ?? "", person: s.person ?? "", machine: s.machine ?? "here",
          harness: s.harness ?? "", model: s.model ?? "", role: s.role ?? ""
        };
        const evs = store.all(
          "SELECT at, kind FROM event WHERE ref = ? AND kind LIKE 'session.%' AND at < ? ORDER BY at, seq",
          "session/" + s.name, until
        );
        let curState = s.since <= since ? "idle" : null;
        let curAt = Math.max(since, s.since);
        const endAt = s.ended != null ? Math.min(until, s.ended) : until;
        for (const e of evs) {
          if (!Object.hasOwn(STATE_MAP, e.kind)) continue;
          const nextState = STATE_MAP[e.kind];
          if (e.at <= since) { curState = nextState; continue; }
          const t = Math.min(e.at, endAt);
          if (curState && t > curAt) {
            const dt = subtractAway(curAt, t);
            if (dt > 0) acc.addSum("time." + curState, dims, dt, 1);
          }
          curState = nextState;
          curAt = Math.max(curAt, t);
          if (curAt >= endAt) break;
        }
        if (curState && endAt > curAt) {
          const dt = subtractAway(curAt, endAt);
          if (dt > 0) acc.addSum("time." + curState, dims, dt, 1);
        }
      }
      return { rebuildable: this.scalarFields };
    }
  },

  log: {
    name: "log",
    table: "event",
    at: "at",
    by: { zone: "zone", machine: "machine", kind: "kind", word: "class" },
    scalarFields: ["log.0", "log.1", "log.2", "log.3"],
    binFields: [],
    fold(store, since, until, acc) {
      for (const e of store.all("SELECT zone, machine, kind, class, level FROM event WHERE at >= ? AND at < ?", since, until)) {
        const lvl = Math.max(0, Math.min(3, Number(e.level ?? 0)));
        acc.addCount(`log.${lvl}`, { zone: e.zone ?? "", machine: e.machine ?? "here", kind: e.kind ?? "", word: e.class ?? "" }, 1);
      }
      return { rebuildable: this.scalarFields };
    }
  },

  runs: {
    name: "runs",
    table: "run",
    at: "at",
    by: { zone: "zone", machine: "machine", kind: "label" },
    scalarFields: ["runs.passed", "runs.failed", "runs.lost"],
    binFields: ["run.ms"],
    fold(store, since, until, acc) {
      for (const r of store.all("SELECT at, zone, machine, label, state, seconds FROM run WHERE at >= ? AND at < ?", since, until)) {
        if (r.state === "running") continue;
        const dims = { zone: r.zone ?? "", machine: r.machine ?? "here", kind: r.label ?? "" };
        if (r.state === "passed") acc.addCount("runs.passed", dims, 1);
        else if (r.state === "lost") acc.addCount("runs.lost", dims, 1);
        else acc.addCount("runs.failed", dims, 1);
        if (r.seconds != null && r.seconds >= 0) acc.addMsBin("run.ms", dims, Math.round(r.seconds * 1000));
      }
      return { rebuildable: ["runs.passed", "runs.failed", "runs.lost", "run.ms"] };
    }
  }
};
