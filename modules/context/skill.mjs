import { address } from "./version.mjs";
import { keep } from "./capture.mjs";
import { absent, version, boundary } from "./read.mjs";
import { fail } from "../../core/answer.mjs";
import { short } from "../../core/text.mjs";

const choose = (n, k) => {
  if (k < 0 || k > n) return 0;
  let count = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++) count *= (n + 1 - i) / i;
  return count;
};
function sample(rows) {
  const times = rows.map(row => row.seconds).filter(Number.isFinite).sort((a, b) => a - b);
  const mid = times.length >> 1, good = rows.filter(row => row.first).length;
  const seconds = !times.length ? null : (times[mid] + times[(times.length - 1) >> 1]) / 2;
  return { n: rows.length, good, first: rows.length ? good / rows.length : null, seconds };
}
export function compare(current, prior) {
  const a = sample(current.slice(0, 8)), b = sample(prior.slice(0, 50)), result = { ...a, before: b };
  if (a.n < 8 || !b.n) return { ...result, verdict: "early" };
  if (a.first === b.first) return { ...result, verdict: "same", p: 1, tail: "tie" };
  const lower = a.first < b.first, good = a.good + b.good;
  let p = 0;
  for (let i = lower ? 0 : a.good; i <= (lower ? a.good : a.n); i++)
    p += choose(good, i) * choose(a.n + b.n - good, a.n - i);
  p = Math.min(1, p / choose(a.n + b.n, a.n));
  return { ...result, p, tail: lower ? "lower" : "upper", verdict: p > 0.05 ? "same" : lower ? "worse" : "better" };
}

function reference(hub, zone, word) {
  if (typeof word === "string" && /^T\d+$/.test(word)) {
    const task = hub.store.value("SELECT id FROM task WHERE number=? AND zone IS ? AND era IS NULL AND state='done'", +word.slice(1), zone);
    const id = task && hub.store.value("SELECT id FROM artifact WHERE kind='lesson' AND task=? AND era IS NULL", task);
    if (!id) fail("missing", "cite a current lesson of this zone");
    word = "A" + id;
  }
  const { id, n } = typeof word === "string" ? address(word) : { id: word.id, n: word.version };
  const a = id && hub.tables.artifact.get(id);
  if (!a || a.held || a.gone || a.era || boundary(hub, zone) !== boundary(hub, a.zone)
      || a.zone && a.zone !== zone && !hub.modules.zone.chain(zone).includes(a.zone)) absent();
  const v = version(hub, id, n ?? a.version) ?? absent();
  return { entry: a.id, n: v.n, ref: "A" + a.id + "@" + v.n };
}

export function heard(hub, task, { learned, used, wrong }, by = task.owner ?? task.by) {
  const result = {};
  if (learned) {
    const note = learned.replace(/\s+/g, " ").trim();
    if (!note || [...note].length > 220) fail("content", "a lesson takes one line of up to 220 characters");
    const a = keep(hub, { task: task.id, zone: task.zone, title: note, text: note, kind: "lesson" }, by);
    result.lesson = "A" + a.id + "@" + a.version;
    result.learned = note;
  }
  for (const [key, values] of [["used", used], ["wrong", wrong]]) {
    if (values == null || values === "") continue;
    const refs = new Set();
    for (const item of [values].flat()) {
      const { entry, n, ref } = reference(hub, task.zone, item);
      refs.add(ref);
      hub.store.run(`INSERT INTO used VALUES (?,?,?,?,?,?) ON CONFLICT(task,entry) DO UPDATE SET
        n=excluded.n,session=excluded.session,wrong=excluded.wrong,at=excluded.at`,
        task.id, entry, n, by, key === "wrong" ? String(item.why ?? "misleading") : null, hub.now());
    }
    result[key] = [...refs];
  }
  return result;
}
const first = "coalesce(t.tries,0)=0 AND coalesce(t.round,1)<=1";
function history(hub, entry, n) {
  return hub.store.all(`SELECT (${first}) AS first,(t.finished-t.started)/1000.0 AS seconds,t.kind,t.class,t.finished,t.zone
    FROM used u JOIN task t ON u.task=t.id WHERE u.entry=? AND u.n=? AND t.state='done' AND u.wrong IS NULL
    ORDER BY t.finished,t.id LIMIT 50`, entry, n);
}
export function trialResults(hub, entry) {
  const head = hub.tables.artifact.get(entry);
  const v = head && version(hub, entry, head.version);
  if (!v?.previous || v.share >= 100) return;
  const group = n => ({ version: n, ...sample(history(hub, entry, n)) });
  return { now: group(v.n), before: group(v.previous) };
}

export function instructionUsed(hub, { by, at, data: { task, entry, n } }) {
  hub.store.run("INSERT OR IGNORE INTO used(task,entry,n,session,at) VALUES(?,?,?,?,?)", task, entry, n, by, at);
}

function judge(hub, a, n) {
  const current = history(hub, a.id, n);
  if (current.length < 8 || hub.store.value("SELECT 1 FROM skill_result WHERE entry=? AND n=?", a.id, n)) return;
  const previous = hub.store.value("SELECT max(n) FROM version WHERE entry=? AND n<? AND state='head' AND erased IS NULL", a.id, n);
  const older = previous && history(hub, a.id, previous);
  const v = version(hub, a.id, n);
  if (!v) return;
  const baseline = older?.length >= 8 ? older : hub.store.all(`SELECT (${first}) AS first,(t.finished-t.started)/1000.0 AS seconds
    FROM task t WHERE t.kind=? AND t.class IS ? AND t.zone IS ? AND t.state='done' AND t.finished<? AND t.held IS NOT 1
    ORDER BY t.finished DESC,t.id LIMIT 50`, current[0].kind, current[0].class, current[0].zone, v.at);
  const result = compare(current, baseline);
  result.before.version = older?.length >= 8 ? previous : null;
  hub.store.run("INSERT INTO skill_result VALUES(?,?,?,?)", a.id, n, hub.now(), JSON.stringify(result));
  hub.emit("skill.judged", { ref: "artifact/" + a.id, by: "hub", zone: a.zone, data: { version: n, ...result } });
  const chief = a.zone && hub.tables.zone.get(a.zone)?.chief;
  if (result.verdict === "worse" && chief) hub.modules.message.tell(hub, chief, "Fewer tasks passed at once with A" + a.id + "@" + n +
    (previous ? ". Review it, or restore with swarm write A" + a.id + " --back " + previous : ". Review the skill."));
}
export function completed(hub, task) {
  if (task.state !== "done") return;
  for (const { entry, n } of hub.store.all("SELECT entry,n FROM used WHERE task=? AND wrong IS NULL", task.id)) {
    const a = hub.tables.artifact.get(entry);
    if (!a || a.gone || a.era || a.held || a.stale || !hub.mine("artifact/" + entry)) continue;
    if (a.kind === "skill") judge(hub, a, n);
    if (a.kind !== "lesson" || hub.store.value("SELECT 1 FROM skill_proposal WHERE entry=?", entry)) continue;
    const row = hub.store.get(`SELECT count(*) uses,count(DISTINCT u.session) writers FROM used u JOIN task t ON u.task=t.id
      WHERE u.entry=? AND u.wrong IS NULL AND t.state='done' AND ${first}`, entry);
    if (row.uses < 3 || row.writers < 2) continue;
    const added = hub.modules.task.add(hub, { title: "Write a skill from A" + entry, kind: "docs", zone: a.zone,
      spec: { from: ["A" + entry + "@" + n] } }, "hub");
    hub.store.run("INSERT INTO skill_proposal VALUES(?,?)", entry, added.id);
    hub.emit("skill.proposed", { ref: "artifact/" + entry, by: "hub", zone: a.zone, data: { from: entry, uses: row.uses } });
  }
}

export function lessons(hub, zone) {
  if (!zone) return [];
  const rows = hub.store.all(`SELECT a.id, a.version, a.title, coalesce(sum(CASE WHEN u.task IS NULL OR t.state!='done' THEN 0
      WHEN u.wrong IS NULL THEN 1 ELSE -1 END),0) AS usefulness FROM artifact a JOIN task origin ON origin.id=a.task
    LEFT JOIN used u ON u.entry=a.id LEFT JOIN task t ON t.id=u.task
    WHERE a.kind='lesson' AND a.zone=? AND a.version>0 AND a.gone IS NULL AND a.held IS NOT 1 AND a.stale IS NULL
      AND origin.era IS NULL AND origin.state='done' AND NOT EXISTS (SELECT 1 FROM artifact s,json_each(s.data,'$.from') f
        WHERE s.kind='skill' AND s.zone=a.zone AND s.gone IS NULL AND s.version>0 AND f.value IN ('A'||a.id,'A'||a.id||'@'||a.version))
    GROUP BY a.id HAVING usefulness>=0 ORDER BY usefulness DESC,a.at DESC,a.id DESC LIMIT 8`, zone);
  return rows.map(a => "A" + a.id + "@" + a.version + ": " + short(a.title, 220));
}
export function activeDecisions(hub, zone) {
  const zones = zone ? (hub.modules.zone?.chain?.(zone) ?? [zone]) : null;
  const decisions = zones
    ? hub.store.all(`SELECT id,version,title FROM artifact WHERE kind='decision' AND zone IN (${zones.map(() => "?").join(",")}) AND era IS NULL
      AND gone IS NULL AND version>0 AND stale IS NULL AND held IS NOT 1 ORDER BY at DESC,id DESC LIMIT 8`, ...zones)
    : hub.store.all(`SELECT id,version,title FROM artifact WHERE kind='decision' AND zone IS NULL AND era IS NULL
      AND gone IS NULL AND version>0 AND stale IS NULL AND held IS NOT 1 ORDER BY at DESC,id DESC LIMIT 8`);
  const lines = [];
  for (const row of decisions) {
    const line = "A" + row.id + "@" + row.version + " " + String(row.title).replace(/\s+/g, " ");
    if ([...lines, line].join("\n").length > 2000) break;
    lines.push(line);
  }
  return lines.join("\n");
}

export function knowledge(hub, zone) {
  const notes = lessons(hub, zone);
  const decisions = activeDecisions(hub, zone);
  return [
    decisions ? "Active decisions:\n" + decisions : "",
    notes.length ? ["Lessons from this zone (cite one with --used A…):", ...notes].join("\n") : ""
  ].filter(Boolean).join("\n\n");
}
