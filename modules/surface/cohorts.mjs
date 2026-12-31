import { hash } from "node:crypto";
import { digest } from "../../core/call.mjs";
import { fail } from "../../core/answer.mjs";
import { guide, skills } from "../../surface/guides.mjs";
import { wilson } from "../stats/quality.mjs";

export const cohortSQL = `CREATE TABLE IF NOT EXISTS skill_call (
  zone TEXT, skill TEXT, version TEXT, actor TEXT, day TEXT, opened INTEGER, n INTEGER, good INTEGER,
  PRIMARY KEY(zone,skill,version,actor,day)
) WITHOUT ROWID;`;

let versions;
function versionOf(skill) {
  versions ??= new Map(skills().map(({ name }) => [name, hash("sha256", guide(name))]));
  return versions.get(skill);
}

function group(hub, name) {
  const reads = hub.live.skillReads ??= new Map([...hub.reads.values()].map(f => [f.command, f]));
  const fn = hub.verbs.get(name) ?? reads.get(name);
  return fn?.skill ?? hub.modules[fn?.module ?? name.split(".")[0]]?.skill;
}

function record(hub, session, skill, { day, opened = 0, n = 0, good = 0 }) {
  const version = versionOf(skill);
  if (!version || !session?.zone || session.ended) return;
  const actor = digest([session.name, session.since]);
  const key = [session.zone, skill, version, actor];
  if (opened) hub.store.run("UPDATE skill_call SET opened=1 WHERE zone=? AND skill=? AND version=? AND actor=? AND opened=0", ...key);
  hub.store.run(`INSERT INTO skill_call VALUES(?,?,?,?,?,coalesce(
    (SELECT max(opened) FROM skill_call WHERE zone=? AND skill=? AND version=? AND actor=?),?),?,?)
    ON CONFLICT DO UPDATE SET opened=max(opened,excluded.opened),n=n+excluded.n,good=good+excluded.good`,
    ...key, day, ...key, opened, n, good);
}

export function openedSkills(hub, session, names) {
  const day = new Date(hub.now()).toISOString().slice(0, 10);
  for (const name of names) record(hub, session, name, { day, opened: 1 });
}

export function skillCall(hub, session, name, day, code) {
  const skill = group(hub, name);
  if (skill) record(hub, session, skill, { day, n: 1, good: Number(!code) });
}

export function comparison(hub, { skill, code }, filters, params) {
  if (!versionOf(skill)) fail("missing", "Choose a bundled skill from swarm guide.");
  if (code) fail("usage", "Compare all first attempts without --code.");
  const counts = hub.store.all(`SELECT version,opened,sum(n) AS n,sum(good) AS good,count(DISTINCT actor) AS sessions
    FROM skill_call WHERE skill=? AND ${filters.join(" AND ")} GROUP BY version,opened ORDER BY max(day) DESC`, skill, ...params);
  const rows = [];
  for (const version of new Set(counts.map(c => c.version))) {
    const pair = [1, 0].map(open => counts.find(c => c.version === version && c.opened === open) ?? { n: 0, good: 0, sessions: 0 });
    const ready = pair.every(c => c.n >= 30);
    const [opened, unopened] = pair.map(c => ({ sessions: c.sessions, ...wilson(c.good, c.n, { minN: ready ? 30 : Infinity }) }));
    rows.push({ skill, version, opened, unopened, ready });
  }
  return { skill, rows };
}

export function comparisonRow(row, lang) {
  const percent = n => (100 * n).toFixed(1) + "%";
  const show = g => g.n + (g.value == null ? "" : " " + percent(g.value) + " (95%: " + percent(g.low) + "–" + percent(g.high) + ")");
  return [row.skill, row.version.slice(0, 10), lang === "zh" ? "已读" : "Opened", show(row.opened),
    lang === "zh" ? "未读" : "Not opened", show(row.unopened)];
}
