/** Completed tasks inform model selection, reusable lessons and warnings about delayed work. */
import { clock, short, span } from "../core/text.mjs";
import { chiefOf } from "../core/address.mjs";
import { history } from "./dispatch/plan.mjs";
import { tell } from "./message.mjs";
import { serviceOf } from "./session/models.mjs";

const DAY = 86_400_000;

function recent(hub, task) {
  const own = hub.tables.zone.get(task.zone)?.isolated;
  return hub.store.all(`SELECT t.id, t.finished-t.started AS ms, s.model, t.tries,
    json_extract(t.spec, '$.verdict.passed') AS passed, json_extract(t.spec,'$.verdicts[0].verdict') AS initial,
    (SELECT sum(cost) FROM usage u WHERE u.task=t.id AND u.session=t.owner) AS cost,
    EXISTS (SELECT 1 FROM run r WHERE r.task=t.id AND r.state='failed' AND r.session='hub') AS red
    FROM task t JOIN session s ON s.name=t.owner LEFT JOIN zone z ON z.id=t.zone
    WHERE t.state='done' AND t.kind=? AND t.class IS ? AND t.finished>t.started
    AND (t.zone=? OR (?=0 AND coalesce(z.isolated,0)=0))
    ORDER BY t.finished DESC, t.number DESC LIMIT 200`, task.kind, task.class ?? null, task.zone, Number(!!own));
}

function lessons(hub, zone) { return hub.modules.context.lessons(hub, zone); }
function brief(hub, zone) { return hub.modules.context.knowledge(hub, zone); }

function propose(hub, kind, ref, zone, key, who, say, data, command) {
  if (!hub.owner || hub.closing) return;
  const unique = "era IS NULL AND kind = ? AND ref = ? AND json_extract(data, '$.key') = ?";
  const name = "advice." + kind;
  if (hub.events.count(unique, name, ref, key)) return;
  const recipient = who ?? chiefOf(hub, zone)?.name ?? "lead";
  hub.tx(() => {
    const event = hub.emit(name, { by: "hub", ref, zone, level: 1, data: { ...data, key, say } });
    const message = tell(hub, recipient, event.text + "\nSuggested action: " + command, { urgent: kind === "question" });
    hub.tables.message.set(message.id, { held: 1 });
  });
}

const address = name => /^[a-zA-Z][\w-]*$/.test(name) ? name : "lead";

function duration(hub, task) {
  const key = "duration " + task.id;
  if (task.state !== "doing" || !task.owner || task.started == null || task.era) return hub.at(key);
  const times = recent(hub, task).map(r => r.ms).sort((a, b) => a - b);
  if (times.length < 3) return;
  const typical = times[Math.floor(times.length / 2)];
  hub.at(key, task.started + 3 * typical, () => {
    const current = hub.tables.task.get(task.id);
    if (current?.state !== "doing" || current.started !== task.started || current.era || !current.owner) return;
    propose(hub, "slow", "task/" + task.id, task.zone, task.started, null,
      "“{title}” has taken three times the usual {time}; check what is holding it up.", { title: task.title, time: span(typical) },
      `swarm ask --to ${address(current.owner)} "What is holding up T${task.number}, and what can another agent take?"`);
  });
}

function bottleneck(hub, zone) {
  if (!zone) return;
  const row = hub.store.get(`SELECT count(DISTINCT t.id) AS n, min(d.owner) AS person, min(d.number) AS first
    FROM task t JOIN edge e ON e.task=t.id JOIN task d ON d.id=e.needs
    WHERE t.zone=? AND t.state='waiting' AND t.era IS NULL AND d.state NOT IN ('done','dropped') AND d.era IS NULL
    HAVING n>1 AND count(DISTINCT d.owner)=1 AND count(d.owner)=count(*) AND min(d.state='doing')=1`, zone);
  if (!row) return;
  propose(hub, "bottleneck", "zone/" + zone, zone, row.first, null,
    "{n} tasks in “{title}” depend on {who} alone; consider dividing the work.",
    { n: row.n, title: hub.tables.zone.get(zone)?.title, who: row.person },
    `swarm ask --to ${address(row.person)} "Which part of T${row.first} can be split off to unblock the waiting tasks?"`);
}

function overlap(hub, { ref }) {
  const s = hub.tables.session.get(ref.slice(8));
  if (!s?.task || s.ended || s.era || s.after || s.parent || s.role === "verify") return;
  const other = hub.tables.session.first(`WHERE task=? AND zone IS ? AND name!=? AND role=? AND era IS NULL
    AND ended IS NULL AND after IS NULL AND parent IS NULL AND state IN ('working','starting') AND title IS ?
    ORDER BY since`, s.task, s.zone, s.name, s.role, s.title);
  if (!other) return;
  const task = hub.tables.task.get(s.task);
  if (!task || task.era || task.state !== "doing") return;
  const pair = [s.name, other.name].sort();
  propose(hub, "overlap", "task/" + task.id, task.zone, pair.join(" "), null,
    "{who} and {other} are both working on “{title}”; agree on separate parts.",
    { who: s.name, other: other.name, title: task.title },
    `swarm say --to ${pair.map(address).join(",")} "Agree on separate parts of T${task.number} before continuing."`);
}


function shortage(hub, account, resets, at) {
  const now = hub.now(), morning = new Date(now);
  if (morning.getHours() >= 8) morning.setDate(morning.getDate() + 1);
  morning.setHours(8, 0, 0, 0);
  if (!at || at <= now || at >= morning.getTime() || hub.setting("offAccounts").includes(account)) return;
  const off = JSON.stringify([...hub.setting("offAccounts"), account]).replaceAll("'", "'\\''");
  propose(hub, "allowance", "account/" + account, null, resets ?? morning.getTime(), null,
    "At this pace the {service} allowance will run out at {at}; consider pausing new assignments until it renews.",
    { service: serviceOf(account).replace(/^The /, ""), at: clock(at, now) }, "swarm set offAccounts '" + off + "'");
}

function modelAlarms(hub, alarms) {
  if (!hub.owner || hub.closing) return;
  const list = alarms ?? history(hub).alarms;
  if (!list?.length) return;
  const unique = "era IS NULL AND kind = ? AND ref = ? AND json_extract(data, '$.key') = ?";
  for (const alarm of list) {
    if (!alarm?.model || alarm.at == null) continue;
    const ref = "model/" + alarm.model, key = alarm.model + "@" + alarm.at;
    if (hub.events.count(unique, "advice.model", ref, key)) continue;
    const before = Math.round(alarm.before * 100);
    const data = { model: alarm.model, now: alarm.now, n: alarm.n, before };
    const say = "{model} passed first time in only {now} of the last {n} tasks, down from {before}%.";
    propose(hub, "model", ref, null, key, null, say, data, "swarm model list");
    hub.emit("model.degraded", { by: "hub", ref, level: 2, data: { ...data, key, say } });
  }
}

export const learn = {
  name: "learn", recent, lessons, brief, shortage, modelAlarms,
  events: {
    "advice.model": { keep: "year" },
    "model.degraded": { keep: "year" }
  },
  on: {
    "session.opened": overlap,
    "session.working": overlap,
    "task.*"(hub, { ref, kind, zone }) {
      if (!ref || !hub.owner) return;
      const task = hub.tables.task.get(ref.slice(5));
      if (!task || task.era) return;
      if (kind === "task.done") {
        hub.modules.context.completed(hub, task);
        modelAlarms(hub);
      }
      if (kind !== "task.changed") duration(hub, task);
      if (["task.added", "task.waiting", "task.doing", "task.changed", "task.done"].includes(kind)) bottleneck(hub, zone);
    }
  },
  start(hub) {
    if (!hub.owner) return;
    for (const t of hub.tables.task.all("WHERE era IS NULL AND state='doing' AND owner IS NOT NULL")) duration(hub, t);
    for (const s of hub.store.all("SELECT name FROM session WHERE era IS NULL AND state='working' AND ended IS NULL")) {
      overlap(hub, { ref: "session/" + s.name });
    }
    for (const z of hub.store.all("SELECT id FROM zone WHERE state='open'")) bottleneck(hub, z.id);
  },
  settings: {
    lessonDays: { value: 30, say: "days to keep a lesson until another completed task confirms it" }
  }
};
