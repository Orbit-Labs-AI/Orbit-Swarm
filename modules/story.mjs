/** Task and session timelines join recorded state changes with work, messages, checks and evidence. */
import { short } from "../core/text.mjs";
import { bodyOf } from "./context/views.mjs";
import { fileLead } from "./context.mjs";
import { UNSAID } from "./log/told.mjs";
import { runsOf } from "./run.mjs";
import { windowOf } from "./session/models.mjs";

const ordered = (a, b) => a.at - b.at;
const indexed = (hub, name) => "access" in hub ? "" : " INDEXED BY " + name;
const msOf = value => typeof value === "string" ? Date.parse(value) : value;
const person = by => by && !["hub", "engine", "user", "checks", "The hub"].includes(by) ? by : undefined;

/** The right endpoint belongs to the next interval. Preserve instantaneous transitions and isolate time spent waiting for a tester. */
function intervals(events, start, end, initial, final) {
  const spans = [], durations = {};
  const close = at => {
    const last = spans.at(-1);
    if (!last) return;
    last.end = at;
    last.ms = at - last.at;
    durations[last.state] = (durations[last.state] ?? 0) + last.ms;
  };
  const change = (state, at, by, part) => {
    const last = spans.at(-1);
    if (last?.state === state && last.part === part && (state !== "doing" || by === last.by)) return;
    close(at);
    spans.push({ state, at, by, part });
  };
  if (!events.length || events[0].at > start) change(initial, start);
  for (const e of events) change(e.phase, Math.min(end, Math.max(start, e.at)), e.by, e.part);
  if (["done", "dropped", "closed"].includes(final)) change(final, end);
  close(end);
  return { spans, duration: end - start, durations };
}

function spending(hub, key, id, era, { owner }) {
  const usage = [];
  let tokens = 0, cost = 0, unpriced = 0;
  for (const row of hub.store.each(`SELECT hour, model, input, output, read, write, turns, samples, cost, unpriced
    FROM usage WHERE ${key} = ? AND era IS ? ORDER BY hour`, id, era)) {
    const { hour, input, output, read, write, turns } = row;
    tokens += input + output + read + write;
    cost += row.cost;
    unpriced += row.unpriced ?? 0;
    const samples = row.samples && JSON.parse(row.samples), window = key === "session" ? windowOf(row.model) : undefined;
    if (samples?.length === turns) {
      for (const [offset, input, read, write, output, ms, nano] of samples) {
        usage.push({ at: hour + offset, window, input, read, write, output, turns: 1, durationMs: ms ?? undefined, cost: owner ? (nano == null ? null : Number(nano) / 1e9) : undefined });
      }
    } else usage.push({ at: hour, hourly: true, input, read, write, output, turns, cost: owner ? (row.unpriced ? null : row.cost) : undefined });
  }
  return { tokens, usage: usage.sort(ordered), ...(owner && usage.length && { cost: unpriced ? null : cost }) };
}

/** Old messages have no task column. Keep direct exchanges with a participant distinguishable from explicit task messages. */
function correspondence(hub, task, id, era, names, owner) {
  const link = task ? `SELECT id FROM message${indexed(hub, "message_task")} WHERE task = ? AND era IS ? UNION` : "";
  const rows = hub.store.all(`WITH people AS (SELECT value FROM json_each(?)), chosen AS (
    ${link}
    SELECT id FROM message${indexed(hub, "message_sender")} WHERE era IS ? AND sender IN people ${task ? "AND task IS NULL" : ""}
    UNION SELECT m.id FROM receipt r CROSS JOIN message m ON m.id = r.message
      WHERE r.reader IN people AND r.era IS ? AND m.era IS ? ${task ? "AND m.task IS NULL AND m.\"to\" != '[\"all\"]'" : ""}
  ), questions AS (SELECT id FROM message WHERE id IN chosen AND kind = 'question')
  SELECT id, at, kind AS type, sender AS "from", "to", re, thread, answered, task, held, id NOT IN chosen AS indirect, substr(text, 1, 640) AS text
  FROM message NOT INDEXED WHERE era IS ? AND id IN (
    SELECT id FROM chosen UNION SELECT id FROM message WHERE thread IN questions
    UNION SELECT re FROM message WHERE id IN chosen AND re IS NOT NULL
  ) ORDER BY at, id`, JSON.stringify(names), ...(task ? [id, era] : []), era, era, era, era);
  return rows.map(({ held, text, to, indirect, ...m }) => ({
    ...m, to: JSON.parse(to), text: held && !owner ? null : text, ...(task && m.task !== id && { viaSession: true }),
    ...(indirect && { contextOnly: true })
  }));
}

function peopleOf(hub, names, era, owner) {
  const rows = hub.store.all(`SELECT name, model, role, task, since, ended, parent, state, held, title, cost, unpriced
    FROM session WHERE name IN (SELECT value FROM json_each(?)) AND era IS ?`, JSON.stringify([...new Set(names.filter(Boolean))]), era);
  return Object.fromEntries(rows.map(({ name, title, held, cost, unpriced, ...s }) =>
    [name, { ...s, title: owner || !held ? title : null, ...(owner && { cost: unpriced ? null : cost }) }]));
}

function reportsOf(hub, key, ids, era, view) {
  const reports = new Map();
  if (!ids.length) return reports;
  const rows = hub.store.each(`SELECT id, kind, at, title, path, body, held, version, digest, ${key} AS subject FROM artifact${indexed(hub, "artifact_" + key)}
    WHERE era IS ? AND kind = 'report' AND ${key} IN (SELECT value FROM json_each(?)) ORDER BY at DESC, id DESC`, era, JSON.stringify(ids));
  for (const a of rows) {
    if (reports.has(a.subject) || (!view.owner && a.held)) continue;
    const lead = fileLead({ ...a, body: bodyOf(hub, a) }, view);
    if (lead) reports.set(a.subject, { id: a.id, at: a.at, kind: a.kind, title: a.title, lead });
  }
  return reports;
}

function material(hub, key, id, era, view, names) {
  const { owner } = view, task = key === "task", args = { [key]: id, period: era, limit: 300 };
  const files = hub.read("artifacts", args, view).rows.map(({ path, url, ...a }) => a).reverse();
  const runs = runsOf(hub, args, view).map(({ command, ...r }) => ({
    ...r, end: r.seconds == null ? undefined : r.at + Math.round(r.seconds * 1000)
  })).sort(ordered);
  const messages = correspondence(hub, task, id, era, names, owner);
  const helpers = hub.store.all(`SELECT name, parent, role, task, since, ended, state,
      CASE WHEN held AND NOT ? THEN NULL ELSE title END AS title, CASE WHEN held AND NOT ? THEN NULL ELSE note END AS note
    FROM session${indexed(hub, "session_parent")} WHERE era IS ? AND parent IN (SELECT value FROM json_each(?)) ORDER BY since`,
    +owner, +owner, era, JSON.stringify(names));
  const reports = reportsOf(hub, "session", helpers.map(h => h.name), era, view);
  for (const s of helpers) s.report = reports.get(s.name);
  const troubles = hub.store.all(`SELECT id, class, state, first, last, solved, session, task, helper, count, tries, held, title, what, effect, next
    FROM trouble WHERE era IS ? AND ${key} = ? ORDER BY first`, era, id).map(({ held, ...r }) =>
    !owner && held ? { ...r, title: null, what: null, effect: null, next: null } : r);
  const mentioned = [...names, ...helpers.map(s => s.name), ...files.map(a => a.session), ...runs.map(r => r.session),
    ...messages.flatMap(m => [m.from, ...m.to.map(to => to.replace(/^@/, ""))]), ...troubles.map(r => r.session)];
  return { files, runs, messages, helpers, troubles, mentioned, ...spending(hub, key, id, era, view) };
}

function tasksOf(hub, ids, era, owner) {
  if (!ids.length) return [];
  return hub.store.all(`SELECT id, number AS n, kind, state, created, started, finished, owner, verifier,
      CASE WHEN held AND NOT ? THEN NULL ELSE title END AS title,
      CASE WHEN held AND NOT ? THEN NULL ELSE zh END AS zh,
      ${owner ? "json_extract(spec,'$.said')" : "NULL"} AS note
    FROM task WHERE id IN (SELECT value FROM json_each(?)) AND era IS ? ORDER BY created, number`,
  +owner, +owner, JSON.stringify(ids), era);
}

function decisions(hub, key, id, era, owner) {
  if (!owner) return [];
  const matches = key === "task" ? "(parent = ? OR json_extract(spec, '$.about') = ?)" : "by = ?";
  return hub.store.all(`SELECT id, number AS n, title, created, finished, state, by, json_extract(spec, '$.answer') AS answer
    FROM task WHERE kind = 'decision' AND era IS ? AND ${matches} ORDER BY created`, era, id, ...(key === "task" ? [id] : []));
}

function taskSummaries(hub, session, media, owner) {
  const { name, era, task } = session;
  const moved = hub.store.all(`SELECT substr(ref,6) AS id, at, kind, held, text FROM event
    WHERE by = ? AND ref LIKE 'task/%' AND era IS ? ORDER BY at, seq`, name, era);
  const events = Map.groupBy(moved, e => e.id);
  const ids = [task, ...events.keys(), ...media.files.map(a => a.task), ...media.runs.map(r => r.task)];
  for (const r of hub.store.all("SELECT id FROM task WHERE (owner = ? OR verifier = ?) AND era IS ?", name, name, era)) ids.push(r.id);
  return tasksOf(hub, ids.filter(Boolean), era, owner).map(t => {
    const steps = events.get(t.id) ?? [], report = media.files.findLast(a => a.task === t.id && a.kind === "report");
    const verdict = media.files.findLast(a => a.task === t.id && a.kind === "verdict");
    const author = t.owner === name || (task === t.id && ["build", "design", "fix", "docs"].includes(session.role));
    const tester = t.verifier === name || (task === t.id && ["verify", "review", "test"].includes(session.role));
    const part = author ? "build" : tester ? "test" : "lead";
    const at = steps[0]?.at ?? report?.at ?? Math.max(session.since, t.started ?? t.created);
    const end = Math.max(at, steps.at(-1)?.at ?? (task === t.id ? session.ended : null) ?? t.finished ?? at);
    const evidence = steps.findLast(e => e.text && (!e.held || owner) && !/^(?:handed in|judges it|passed)$/.test(e.text));
    return { ...t, part, at, end, report, verdict: verdict?.lead || verdict?.title,
      note: (author && t.note) || report?.lead || evidence?.text, moves: steps.map(e => ({ at: e.at, kind: e.kind, text: owner || !e.held ? e.text : null })) };
  }).sort(ordered);
}

export function sessionStory(hub, s, history, states, view) {
  const end = s.ended ?? hub.now(), start = s.since;
  const events = history.map(e => ({ ...e, phase: e.kind.slice(8) })).filter(e => states.includes(e.phase)).sort(ordered);
  const { mentioned, ...media } = material(hub, "session", s.name, s.era, view, [s.name]);
  const tasks = taskSummaries(hub, s, media, view.owner);
  const contexts = history.filter(e => Number.isFinite(e.context)).map(({ at, context }) => ({ at, context }));
  if (s.context != null && s.context !== contexts.at(-1)?.context) contexts.push({ at: s.moved ?? end, context: s.context });
  const spoken = media.messages.findLast(m => m.from === s.name && m.text);
  const report = media.files.findLast(a => a.kind === "report" && a.lead);
  const last = view.owner && s.facts?.said ? { at: s.facts.moved ?? s.moved ?? end, text: s.facts.said } :
    report && (!spoken || report.at > spoken.at) ? { at: report.at, text: report.lead } : spoken && { at: spoken.at, text: spoken.text };
  const people = peopleOf(hub, [...mentioned, s.parent, s.before, s.after, ...tasks.flatMap(t => [t.owner, t.verifier])], s.era, view.owner);
  return { ...intervals(events, start, Math.max(start, end), "starting", s.state), ...media, people, tasks, last,
    contexts: contexts.sort(ordered), decisions: decisions(hub, "session", s.name, s.era, view.owner) };
}

function taskEvents(history, states, assigned, people) {
  const events = [];
  for (const e of history) {
    const state = e.kind.slice(5);
    if (!e.kind.startsWith("task.") || !states.includes(state)) continue;
    const hold = (e.state === "changes" || state === "waiting") && /\b(?:HOLD|BLOCKED)\b/.test(e.text);
    const returned = !hold && (e.state === "changes" || (e.from === "verify" && ["doing", "ready", "held"].includes(state)));
    const phase = hold ? "held" : state === "verify" && e.text !== "judges it" ? "handed" : e.state === "changes" ? "changes" : state;
    const role = people[e.by]?.role;
    const lead = role ? ["lead", "coord"].includes(role) : /^(?:coord|lead)(?:-|$)/.test(e.by);
    events.push({ ...e, phase, returned, part: lead ? "lead" : undefined });
  }
  for (const s of assigned) {
    if (!["review", "verify", "test"].includes(s.role) || events.some(e => e.phase === "verify" && e.by === s.name)) continue;
    const before = events.findLast(e => e.at <= s.since);
    if (before?.phase === "handed") events.push({ at: s.since, by: s.name, phase: "verify" });
  }
  return events.sort(ordered);
}

/** A reviewer can amend the same verdict before the author resumes. Use its last version, not an extra return. */
function reviewsFor(events, spec) {
  const verdicts = spec.verdicts?.length ? spec.verdicts : spec.verdict ? [spec.verdict] : [];
  for (const v of verdicts) {
    const end = msOf(v.at), by = v.session ?? v.by;
    const start = events.findLast(e => e.phase === "verify" && e.at <= end && e.by === by)
      ?? events.findLast(e => e.phase === "handed" && e.at <= end);
    if (!start) continue;
    const at = start.phase === "verify" ? start.at : end;
    const points = (v.objections ?? []).map(o => ({ severity: o.severity, text: o.problem, remedy: o.proposal }));
    start.review = { by, at, end, ms: end - at, passed: v.passed ?? v.verdict === "pass",
      text: v.public || v.text || points[0]?.text, zh: v.publicZh, points };
  }
}

function landings(attempts, history) {
  let landed;
  for (const e of history) {
    if (!["repo.conflict", "repo.failed", "repo.landed"].includes(e.kind)) continue;
    if (e.kind === "repo.landed") landed = { at: e.at, ms: e.ms, by: e.by };
    const a = attempts.findLast(a => a.at <= e.at);
    if (!a) continue;
    if (e.kind === "repo.conflict") {
      const conflicts = a.conflicts ??= { n: 0, files: [] };
      conflicts.n++;
      conflicts.files = [...new Set([...conflicts.files, ...(e.conflicts ?? [])])];
    }
    if (e.failed) a.failed = [...new Set([...(a.failed ?? []), ...e.failed])];
    if ((a.landing?.at ?? a.handed) <= e.at) {
      const at = a.landing?.at ?? Math.max(a.handed, e.at - (e.ms ?? 0));
      a.landing = { at, end: e.at, ok: e.kind === "repo.landed", failed: e.failed };
    }
  }
  return landed;
}

function attemptsOf(task, events, files, end, owner, people) {
  const spec = owner && task.spec || {}, attempts = [];
  reviewsFor(events, spec);
  let active, builder;
  const complete = at => {
    if (!active || active.end != null) return;
    active.end = Math.max(active.at, at);
    active.ms = active.end - active.at;
  };
  const begin = at => {
    const start = Math.max(at, active?.review?.end ?? 0);
    complete(start);
    active = { at: start, sessions: [] };
    attempts.push(active);
  };
  const author = (name, at) => {
    if (!name) return;
    builder = active.by = name;
    if (active.sessions.at(-1)?.name !== name) active.sessions.push({ name, at });
  };
  const submit = e => {
    if (!active) {
      if (task.started == null || task.started > e.at) return;
      begin(task.started);
    }
    if (!active.by || e.text === "handed in" || e.from === "doing") author(person(e.by) || builder || task.owner, active.at);
    active.handed = e.at;
    active.end = e.at;
    active.ms = e.at - active.at;
    if (e.text && e.text !== "handed in") active.note = e.text;
  };
  const reviewBy = r => {
    (active.reviews ??= []).push(r);
    active.review = r;
    return r;
  };
  const verdict = (e, passed) => {
    if (active.review?.end == null) {
      const review = active.review ?? reviewBy({ at: e.at, by: person(e.by) });
      Object.assign(review, { end: e.at, ms: e.at - review.at, passed, text: ["passed", UNSAID].includes(e.text) ? undefined : e.text });
    }
    if (active.review.passed === false) {
      active.returned = active.review.end;
      active.reason = active.review.text || e.text;
    }
  };
  for (const e of events) {
    const { at, phase, by } = e;
    const coordinator = e.part === "lead";
    if (e.returned && active?.handed != null) verdict(e, false);
    if (phase === "doing" && !coordinator) {
      // A new author can take over mid-attempt. Only a review, integration or completion separates attempts.
      if (!active || active.review || active.landing || active.closed) begin(at);
      author(e.returned ? builder || task.owner : person(by) || task.owner, at);
    } else if (phase === "handed") {
      if (coordinator && active?.handed != null) continue;
      if (active?.returned != null && active.returned < at) begin(active.returned);
      submit(e);
    } else if (phase === "verify" && active) {
      complete(at);
      reviewBy(e.review ?? { at, by });
    } else if (active && ["landing", "done", "dropped", "held", "waiting", "ready"].includes(phase)) {
      if (e.from === "doing" && ["landing", "done"].includes(phase)) submit(e);
      if (!e.returned && (e.from === "verify" || (active.review && e.text === "passed"))) verdict(e, true);
      if (phase === "landing") active.landing ??= { at };
      if (phase === "done" || phase === "dropped") active.closed = true;
      if (phase === "landing" || active.closed) complete(at);
    }
    if (e.review && active) {
      if (e.review !== active.review) reviewBy(e.review);
      verdict(e, e.review.passed);
    }
  }
  if (!active && task.started != null) { begin(task.started); author(task.owner, task.started); }
  complete(end);
  const last = attempts.findLast(a => a.handed != null);
  if (last && spec.said) last.note = spec.said;
  const reports = files.filter(a => a.kind === "report");
  for (const [i, a] of attempts.entries()) {
    delete a.closed;
    for (const r of a.reviews ?? []) {
      if (r.end != null) continue;
      const stop = events.find(e => e.at > r.at && !["verify", "handed"].includes(e.phase));
      const closed = [people[r.by]?.ended, stop?.at, task.finished].filter(t => t != null && t >= r.at);
      if (closed.length) r.end = Math.min(...closed);
      r.ms = Math.max(0, (r.end ?? end) - r.at);
    }
    const names = new Set(a.sessions.map(s => s.name)), until = attempts[i + 1]?.at ?? Infinity;
    const report = reports.findLast(r => names.has(r.session) && r.at >= a.at && r.at <= until && r.lead)
      ?? reports.findLast(r => r.session === a.by && r.at >= a.at && r.at <= until);
    if (report) { a.report = report; a.note ||= report.lead; }
  }
  return attempts;
}

export function evidence(data) {
  const conflicts = data?.meets?.filter(f => typeof f === "string").map(f => f.split("/").at(-1));
  const failed = data?.red?.filter(f => typeof f === "string").map(f => {
    const line = f.split("\n", 1)[0].split(/[✖×]/).at(-1).replace(/\s*\([\d.]+ms\)$/, "").trim();
    return short(line.includes("/") ? line.split("/").at(-1) : line, 180);
  });
  return { conflicts, failed, ms: Number.isFinite(data?.seconds) ? data.seconds * 1000 : undefined };
}

export function taskStory(hub, task, history, states, ids, view) {
  const { id, era, created } = task, end = Math.max(created, task.finished ?? hub.now());
  const assigned = hub.store.all(`SELECT name, role, since FROM session${indexed(hub, "session_task")} WHERE task = ? AND era IS ? ORDER BY since`, id, era);
  const participants = [...new Set([task.owner, task.verifier, ...assigned.map(s => s.name)].filter(Boolean))];
  const { mentioned, ...media } = material(hub, "task", id, era, view, participants);
  const related = tasksOf(hub, ids, era, view.owner);
  const choices = decisions(hub, "task", id, era, view.owner);
  const people = peopleOf(hub, [...mentioned, ...history.map(e => e.by), ...related.flatMap(t => [t.owner, t.verifier]),
    ...choices.map(t => t.by)], era, view.owner);
  const events = taskEvents(history, states, assigned, people);
  const first = events[0]?.from ?? (task.started === created ? "doing" : events.length ? "waiting" : task.state);
  const timing = intervals(events, created, end, first, task.state);
  const attempts = attemptsOf(task, events, media.files, end, view.owner, people);
  const landed = landings(attempts, history);
  const holds = timing.spans.filter(s => s.state === "held").map(s => ({ ...s, text: events.find(e => e.phase === "held" && e.at === s.at)?.text }));
  const handovers = reportsOf(hub, "task", related.filter(t => !t.note).map(t => t.id), era, view);
  for (const t of related) t.note ||= handovers.get(t.id)?.lead;
  return { ...media, ...timing, people, related, attempts, holds, landed, decisions: choices };
}
