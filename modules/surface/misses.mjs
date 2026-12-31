import { comparison, comparisonRow, openedSkills, skillCall } from "./cohorts.mjs";
import { digest } from "../../core/call.mjs";
import { revision } from "../../core/revision.mjs";
import { access, allows } from "../../core/rights.mjs";

export const missSQL = "CREATE TABLE IF NOT EXISTS miss(day TEXT, zone TEXT NOT NULL, code TEXT, said TEXT, meant TEXT," +
  "harness TEXT NOT NULL, role TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(day,zone,code,said,meant,harness,role)) WITHOUT ROWID;";

const guesses = new Set(["finish", "done", "complete", "list", "show", "get", "create", "close", "send", "delete"]);
// Never send command arguments, paths or unrecognized words as observations.
export function rejectedName(modules, words) {
  const names = new Set(modules.flatMap(m => [...Object.keys(m.verbs ?? {}), ...Object.values(m.reads ?? {}).map(r => r.command)]).filter(Boolean));
  const [first, second] = words.slice(0, 2).map(word => word.toLowerCase());
  const pair = first + "." + second;
  if (names.has(pair)) return pair;
  if (names.has(first)) return first;
  const vocabulary = new Set([...names].flatMap(n => n.split(".")));
  if (!second) return vocabulary.has(first) || guesses.has(first) ? first : "other";
  return vocabulary.has(first) && (guesses.has(second) || vocabulary.has(second)) ? pair : "other";
}

function safeName(hub, name) {
  const parts = name.split(".");
  if (parts.length > 2) return "other";
  const builtins = hub.live.vocabulary ??= new Set([...hub.verbs.keys(), ...[...hub.reads.values()].map(r => r.command)]
    .filter(Boolean).flatMap(n => n.split(".")));
  return parts.every(part => guesses.has(part) || builtins.has(part)) ? parts.join(" ") : "other";
}

function add(hub, record, n = 1) {
  hub.store.run("INSERT INTO miss(day,zone,code,said,meant,harness,role,n) VALUES(?,?,?,?,?,?,?,?) " +
    "ON CONFLICT DO UPDATE SET n=miss.n+excluded.n", record.day, record.zone, record.code, record.said, record.meant, record.harness, record.role, n);
}

export function observe(hub, who, { code, key, name, dry, opened }) {
  const fn = hub.verbs.get(name);
  if (!key || dry || fn?.issues || fn?.secret || code && !["unknown", "usage", "content"].includes(code)) return;
  const a = access(hub, who);
  const session = who.name !== who.person && hub.tables.session.get(who.name);
  const zone = session?.zone ?? who.zone ?? "";
  if (zone && !allows(a, "see", zone)) return;
  const scope = digest([who.end, who.name, who.person, revision(hub).n, zone]);
  const seen = hub.live.observed ??= new Set(), id = digest([scope, key]);
  if (seen.has(id)) return;
  const attempts = hub.live.guesses ??= new Map();
  const day = new Date(hub.now()).toISOString().slice(0, 10), safe = safeName(hub, name);
  const record = { day, zone, role: session?.role ?? "", harness: session?.harness ?? "", said: "", meant: "", code: "total" };
  const prune = hub.live.lastMissDay !== day;
  const recent = attempts.get(scope) ?? [];
  hub.store.tx(() => {
    if (prune) {
      const cutoff = new Date(hub.now() - hub.setting("missDays") * 86400000).toISOString().slice(0, 10);
      hub.store.run("DELETE FROM miss WHERE day<? OR n<=0", cutoff);
      hub.store.run("DELETE FROM skill_call WHERE day<?", cutoff);
    }
    if (session) {
      if (opened && !code) openedSkills(hub, session, [opened]);
      skillCall(hub, session, name, day, code);
    }
    add(hub, record);
    if (code) add(hub, { ...record, code, said: safe });
    else for (const guess of recent) {
      add(hub, guess, -1);
      add(hub, { ...guess, meant: safe });
    }
  });
  hub.live.lastMissDay = day;
  seen.add(id);
  if (seen.size > 16384) seen.delete(seen.values().next().value);
  if (code) attempts.set(scope, [...recent, { ...record, code, said: safe }].slice(-2));
  else attempts.delete(scope);
  if (attempts.size > 2048) attempts.delete(attempts.keys().next().value);
}

function list(hub, args) {
  const filters = ["n>0"], params = [];
  for (const key of ["zone", "since", "until"]) {
    if (args[key] === undefined) continue;
    filters.push(key === "zone" ? "zone=?" : key === "since" ? "day>=?" : "day<=?");
    params.push(key === "zone" ? args.zone : new Date(args[key]).toISOString().slice(0, 10));
  }
  if (args.skill) return comparison(hub, args, filters, params);
  const where = " FROM miss WHERE " + filters.join(" AND ");
  const total = hub.store.value("SELECT coalesce(sum(n),0)" + where + " AND code='total'", ...params);
  const select = args.code ? " AND code=?" : " AND code<>'total'";
  if (args.code) params.push(args.code);
  const rows = hub.store.all("SELECT said,code,meant,sum(n) AS n" + where + select +
    " GROUP BY said,code,meant ORDER BY n DESC,said,code,meant", ...params);
  return { rows, total, ...(total && { rate: rows.reduce((n, r) => n + r.n, 0) / total }) };
}

export const misses = {
  command: "miss.list", right: "lead", args: "FILTERS --code:(usage,unknown,content) --skill:text",
  about: { skill: "Compare first attempts by sessions that opened this skill and those that did not" },
  say: "Commands people guessed and the next successful command", eg: ["swarm miss list --since 7d", "swarm miss list --skill swarm-task"],
  remarks: (r, lang) => r.skill ? [lang === "zh" ? "每组满 30 次才比较。差异不能证明因果。" : "Compare after 30 calls per group. Differences do not establish cause."] : [],
  row: (m, lang) => m.skill ? comparisonRow(m, lang) : [m.said, m.code, m.meant, m.n], run: list
};
