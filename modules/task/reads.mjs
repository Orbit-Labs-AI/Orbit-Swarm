import { fail, page, rowLimit } from "../../core/answer.mjs";
import { pointsOf } from "../human/progress.mjs";
import { weightOf } from "./graph.mjs";
import { halted } from "../human/halt-scope.mjs";
import { times as mailTimes } from "../../core/mail-store.mjs";
import { allows } from "../../core/rights.mjs";
import { short, some } from "../../core/text.mjs";
import { actor } from "../log.mjs";
import { learn, medianPrice } from "../dispatch/aim.mjs";
import { past as previous } from "../dispatch/plan.mjs";
import { sayReason } from "../dispatch/who.mjs";
import { priceOf } from "../price.mjs";
import { priceTurn } from "../stats/money.mjs";
import { MODELS, offeredModels, resolveModel } from "../session/models.mjs";
import { evidence, taskStory } from "../story.mjs";
import { checkFilters, pageSize, scope } from "../view.mjs";
import { chain, criticalPath, depths, reaches } from "./graph.mjs";
import { openTaskDelta, openTaskViolation, taskDepth } from "./limits.mjs";
import { compare } from "./load.mjs";
import { check, parse, report } from "./plan.mjs";
import { roundsOf } from "./round.mjs";
import { pin } from "./sheet.mjs";
import { prepare, STATES, tagRef, tagsOf } from "./types.mjs";
import { parseName } from "../type/registry.mjs";

export const OVER = ["done", "dropped"];
const edgesOf = (hub, id) => hub.store.all("SELECT needs, why FROM edge WHERE task = ? AND state = 'valid'", id);
export const graphOf = (hub, where = "1", ...values) => graphRows(hub, `era IS NULL AND (${where})`, values);

export const explicit = "e.state = 'valid'";
export const blocking = "e.state IN ('valid', 'asked')";

function graphRows(hub, where, values, limit, order = limit == null ? "number" : "number DESC", index = "") {
  const page = `ORDER BY ${order}${limit == null ? "" : " LIMIT ?"}`;
  const hasEdges = Boolean(hub.store.value(`SELECT 1 FROM edge e WHERE ${explicit} LIMIT 1`));
  const needsCol = hasEdges ? `, (SELECT json_group_array(needs) FROM edge e WHERE e.task = t.id AND ${explicit}) AS needs` : "";
  const rows = hub.store.all(`SELECT t.*,
    CASE WHEN t.parent IS NULL OR EXISTS(SELECT 1 FROM task p WHERE p.id = t.parent) THEN t.parent END AS parent,
    CASE WHEN t.request IS NULL OR EXISTS(SELECT 1 FROM task r WHERE r.id = t.request) THEN t.request END AS request${needsCol}
    FROM task t${index} WHERE ${where} ${page}`, ...values, ...(limit == null ? [] : [pageSize(limit, 60, Number.MAX_SAFE_INTEGER)]));
  return rows.map(row => {
    const t = hub.tables.task.read(row);
    t.needs = !hasEdges || t.needs === "[]" || !t.needs ? [] : JSON.parse(t.needs);
    t.areas = t.spec?.areas ?? [];
    return t;
  });
}

export function lookup(hub, name) {
  const { task } = hub.tables;
  return /^T?\d+$/.test(name) ? task.first("WHERE number = ?", Number(String(name).replace("T", ""))) : task.get(name);
}

export function contextOf(hub, request, view = { owner: true }) {
  const canSee = zone => !view.scope || view.scope.all || !zone || allows(view.scope, "see", zone);
  const known = visibleGraph(hub, undefined, view).filter(t => canSee(t.zone) && t.state !== "dropped" && t.kind !== "request" && !(request && t.request === request.id && t.key));
  const ids = new Set(known.map(t => t.id));
  return {
    known: known.map(t => ({ id: t.id, makes: OVER.includes(t.state) ? [] : t.spec?.makes, parent: ids.has(t.parent) ? t.parent : undefined, needs: t.needs.filter(id => ids.has(id)), zone: t.zone })),
    artifacts: hub.store.all("SELECT DISTINCT name, zone FROM artifact WHERE era IS NULL AND name IS NOT NULL AND (? OR NOT coalesce(held,0))", +view.owner).filter(a => canSee(a.zone)).map(a => a.name),
    models: [...new Set([...Object.keys(MODELS), ...Object.values(MODELS).map(m => m.id), ...offeredModels(hub, { person: view.person ?? "user" })])],
    checkModel: name => Boolean(resolveModel(hub, name)),
    baseDepth: request ? taskDepth(hub, request.id) : 0,
    points: request?.kind === "request" ? hub.modules.human.points(hub, request) : [],
    prepare(t, say) {
      prepare(hub, t, say);
      if (!t.done.length || !t.v) return;
      try { t.sheet = pin(hub, t, t.done, view); }
      catch (error) {
        const index = Number(/^Condition (\d+):/.exec(error.message)?.[1]) - 1;
        const source = t.sources[index - (t.done.length - t.sources.length)];
        say(error.message, error.field ?? "done", source);
      }
    }
  };
}

function estimates(hub, { tasks, facts }) {
  const past = previous(hub), { estimate } = learn(past);
  const now = hub.now(), offers = new Map();
  for (const { model } of hub.store.all("SELECT DISTINCT model FROM price WHERE since<=?", now)) {
    const rates = priceOf(hub.store, model, now);
    const amount = priceTurn({ input: 300000, output: 60000, read: 3000000, write: 0 }, rates);
    if (amount != null) offers.set(model, { model, price: Number(amount) / 1e9 });
  }
  const median = medianPrice([...offers.values()]);
  const ratios = past.map(r => r.hours / estimate({ ...r, hours: undefined }, { model: r.model }).hours)
    .filter(n => n > 0 && Number.isFinite(n)).sort((a, b) => a - b);
  const factors = ratios.length < 10 ? [.5, 2] : [.2, .8].map(p => ratios[Math.floor(p * ratios.length)]);
  const range = n => factors.map(f => n * f), chain = new Set(facts.critical);
  let work = 0, cost = 0, longest = 0, priced = true;
  for (const task of tasks) {
    const offer = offers.get(task.model) ?? { model: task.model ?? "" };
    const g = estimate({ ...task, kind: task.type }, offer, median);
    work += g.hours;
    if (chain.has(task.id)) longest += g.hours;
    cost += g.cost;
    if (g.unpriced && !offers.size) priced = false;
  }
  return { hours: range(work), chainHours: range(longest), dollars: priced ? range(cost) : null };
}

function preview(hub, { book, request }, view) {
  const target = request && findTask(visibleGraph(hub, undefined, view), request);
  if (request && target?.kind !== "request") fail("usage", "choose a request to plan");
  const text = typeof book === "string" ? book : book?.text;
  if (typeof text !== "string") fail("usage", "a task book needs UTF-8 text, not a folder or an unresolved object");
  const plan = parse(text), found = check(plan, contextOf(hub, target, view));
  const { old, next, diff } = compare(hub, target, found);
  const limitError = openTaskViolation(hub, target?.person ?? view.person ?? view.name ?? "user",
    openTaskDelta(target, old, next, diff, plan), { view });
  if (limitError) found.errors.push(limitError);
  if (!found.errors.length && found.facts.tasks) Object.assign(found.facts, estimates(hub, found));
  return { title: plan.title, zones: plan.zones, ...found, packs: Object.fromEntries(found.packs), say: report(found), ...(found.errors.length && { exit: 2 }) };
}

function requestRead(hub, t) {
  if (t.kind !== "request") return null;
  const planner = t.owner
    ?? t.spec?.participants?.[0]
    ?? hub?.tables?.session?.first("WHERE task = ? AND role = 'plan' ORDER BY since", t.id)?.name
    ?? null;
  const to = t.owner ?? t.spec?.recipient ?? t.spec?.to ?? planner ?? "plan";
  const orderer = t.spec?.orderer ?? t.by ?? "user";
  let read = null, readBy = null, handed = null;
  if (hub?.tables?.message && hub?.tables?.receipt) {
    const msg = hub.store.get(
      "SELECT id FROM message WHERE task = ? AND era IS ? ORDER BY at, id LIMIT 1",
      t.id, t.era ?? null
    );
    if (msg) {
      const receipts = hub.store.all(
        `SELECT reader, handed, read FROM ${mailTimes} WHERE message = ? ORDER BY read IS NULL, read, reader`,
        msg.id
      ).filter(r => r.reader !== orderer);
      const firstRead = receipts.find(r => r.read != null);
      const firstHanded = receipts.find(r => r.handed != null);
      if (firstRead) { read = firstRead.read; readBy = firstRead.reader; handed = firstRead.handed ?? firstRead.read; }
      else if (firstHanded) { handed = firstHanded.handed; }
    }
  }
  const planned = Boolean(t.spec?.plan != null || hub?.tables?.task?.count("request = ?", t.id));
  if (read == null && ((t.owner || planner) && t.started != null || planned)) {
    read = t.started ?? t.changed;
    readBy = planner ?? (to !== "plan" ? to : null);
  }
  return { to, read, readBy, ...(handed != null && { handed }) };
}

const rowOf = (t, needs, { owner }, hub) => {
  const held = Boolean(t.held) && !owner;
  const paused = Boolean(hub && halted(hub, "task/" + t.id).some(h => h.scope === "task/" + t.id));
  const req = !held && hub ? requestRead(hub, t) : null;
  return {
    id: t.id, n: t.number, machine: t.machine, zone: t.zone ?? undefined, kind: t.kind, title: held ? null : t.title, zh: held ? undefined : t.zh ?? (owner ? t.spec?.zh : undefined), state: t.state, p: t.priority, pack: t.pack ?? undefined, parent: t.parent ?? undefined,
    type: t.kind, priority: t.priority, at: t.created, round: t.round ?? 1, most: t.spec?.limits?.most ?? 3,
    score: held ? undefined : t.score ?? undefined, met: held || t.met == null ? undefined : Boolean(t.met),
    person: held ? undefined : t.person ?? "user", by: held ? undefined : t.by, due: held ? undefined : t.due ?? undefined,
    data: held ? undefined : t.spec?.data ?? {},
    v: t.spec?.v ?? 1, tags: held ? undefined : t.spec?.tags ?? [], request: t.request ?? undefined, key: t.key ?? undefined,
    owner: t.owner ?? undefined, verifier: t.verifier ?? undefined, needs, tries: t.tries || undefined, size: t.size ?? undefined, created: t.created, changed: t.changed,
    started: t.started ?? undefined, finished: t.finished ?? undefined, saved: t.saved ?? undefined, passed: t.spec?.verdict?.passed, pr: t.spec?.pr, held: held || undefined,
    ...(paused && { paused: true }),
    ...(req ?? {})
  };
};

export function row(hub, id, view) {
  const t = hub.tables.task.get(id);
  if (!t) return undefined;
  const visible = { ...t, parent: t.parent && hub.tables.task.get(t.parent) ? t.parent : null,
    request: t.request && hub.tables.task.get(t.request) ? t.request : null };
  return rowOf(visible, edgesOf(hub, id).map(e => e.needs), view, hub);
}

export function describe(t, lang) {
  if (t.held) return "T" + t.n + " [" + t.state + "]";
  const zh = lang === "zh";
  const { spec = {} } = t, list = (name, items) => items?.length ? name + (zh ? "：\n" : ":\n") + items.map(i => "- " + i).join("\n") : "";
  const related = new Map(t.related.map(r => [r.id, r]));
  const needs = t.edges.map(e => {
    const other = related.get(e.id);
    return "T" + other.n + " " + other.title + " [" + other.state + "]" + (e.why ? (zh ? "（原因：" + e.why + "）" : " for " + e.why) : "");
  });
  const files = t.files.filter(a => !a.held).map(a => "A" + a.id + " " + a.kind + ": " + a.title + "  " + (a.place ?? ""));
  return [
    `T${t.n} ${zh && t.zh ? t.zh : t.title}`,
    zh
      ? `${t.id}，${t.kind}，${t.state}，优先级 ${t.priority}${t.size ? "，规模 " + t.size : ""}${t.pack ? "，任务包 " + t.pack : ""}${t.branch ? "，分支 " + t.branch : ""}`
      : `${t.id}, ${t.kind}, ${t.state}, priority ${t.priority}${t.size ? ", size " + t.size : ""}${t.pack ? ", pack " + t.pack : ""}${t.branch ? ", branch " + t.branch : ""}`,
    t.checkout && (zh ? "副本目录：" : "Checkout: ") + t.checkout,
    [t.person && t.person !== "user" && (zh ? "成员 @" : "for @") + t.person,
      t.owner && (zh ? "作者 " : "author ") + t.owner, t.verifier && (zh ? "检验员 " : "tested by ") + t.verifier,
      t.tries && (zh ? `退回 ${t.tries} 次` : some(t.tries, "return")),
      t.kind === "request" && (t.read != null
        ? (zh ? (t.readBy ? t.readBy + " 已读" : "已读") : "read" + (t.readBy ? " by " + t.readBy : ""))
        : (zh ? "未读" : "unread"))].filter(Boolean).join(zh ? "，" : ", "),
    t.waits && sayReason({ for: t.lacks, say: t.waits }, lang),
    t.why && (zh ? "原因：" : "Why: ") + t.why, spec.words && (zh ? "用户原话：\n" : "The user's words:\n") + spec.words,
    list(zh ? "用户补充" : "More from the user", spec.updates?.map(u => u.text)),
    list(zh ? "需要规划审核" : "Needs planner review", spec.planNotes),
    list(zh ? "要点" : "Points", t.points?.length
      ? t.points.map(p => `${p.n}${p.v > 1 ? "@" + p.v : ""}. ${String(p.words).replace(/\r?\n/g, "\n  ")} [${p.state}${p.all ? ` ${p.done}/${p.all}` : ""}]`)
      : spec.points?.map(p => `${p.n}. ${p.text}`)),
    list(zh ? "完成标准" : "Done when", spec.done), spec.note, list(zh ? "前置依赖" : "Needs", needs), list(zh ? "产出" : "Makes", spec.makes),
    t.kind === "decision" && (spec.answer ? (zh ? "决定：" : "Answer: ") + spec.answer : (zh ? "等待答复。" : "Waiting for an answer.")),
    t.repair,
    list(zh ? "改动范围" : "Changes", spec.areas), list(zh ? "检查" : "Checks", spec.checks),
    t.saved && spec.handover && [(zh ? "未完成工作已由以下成员保存：" : "Half-done work saved by ") + (spec.handover.by ?? (zh ? "前任作者" : "previous author")), spec.handover.said && (zh ? "最后留言：" : "Last words: ") + spec.handover.said, spec.handover.steps?.length && (zh ? "最后步骤：" : "Last steps: ") + spec.handover.steps.join(" → ")].filter(Boolean).join(zh ? "；" : "; "),
    spec.said && (zh ? "提交说明：" : "Handed in: ") + spec.said, spec.commit && (zh ? "提交：" : "Commit: ") + spec.commit,
    spec.verdict && (zh ? `${spec.verdict.by} 的结论：${spec.verdict.passed ? "通过" : "未通过"}。${spec.verdict.text}` : `Verdict of ${spec.verdict.by}: ${spec.verdict.passed ? "passed" : "failed"}. ${spec.verdict.text}`), list(zh ? "文件" : "Files", files),
    ...(t.rounds ?? []).map(r => (zh ? `第 ${r.n} 轮：` : "Round " + r.n + ": ") + (r.why ?? (zh ? "完成" : "done")))
  ].filter(Boolean).join("\n");
}

function filters({ type, kind, since, until, ...args }) {
  if (type) {
    const { scope, id } = parseName(type, "task");
    kind = scope ? scope + ":" + id : id;
  }
  return { ...args, kind, from: since ?? args.from, to: until ?? args.to };
}

function query({ kind, from, to, before, state, ...args }) {
  if (kind) args.type ??= kind;
  if (from != null) args.since ??= Number(from);
  if (to != null) args.until ??= Number(to);
  if (before) args.page ??= String(before);
  if (state) args.state = typeof state === "string" ? state.split(",") : state;
  if (typeof args.limit === "string") args.limit = Number(args.limit);
  return args;
}

const cursorAfter = row => row.cursor;

function selected(hub, { tag, ...rest }, view, paged = false) {
  checkFilters(hub, hub.reads.get("tasks"), rest);
  const args = { ...filters(rest), tag: tag && tagsOf(hub, [tag], rest.zone, { read: true })[0] };
  if (Array.isArray(args.state)) args.state = args.state.join(",");
  if (args.state && !["open", "all"].includes(args.state)) for (const step of args.state.split(",")) {
    if (!STATES.includes(step)) fail("usage", "a state is one of {states}, not {state}", { states: STATES.join(", "), state: step });
  }
  const { where, values, and } = scope("tasks", args, view), isOver = args.state?.split(",").every(state => OVER.includes(state));
  if (args.owner) and("owner = ?", args.owner);
  if (args.mine) and("(owner = ? OR verifier = ?)", view.name, view.name);
  if (args.module || args.chain) {
    const rows = visibleGraph(hub, args.period, view);
    const target = args.module ?? args.chain, root = findTask(rows, target);
    if (!root) return paged ? page([]) : [];
    const related = args.module ? descendants(rows, root.id) : chain(rows, root.id);
    if (!related) return paged ? page([]) : [];
    const ids = args.module ? related : [...related.before, root.id, ...related.after];
    and("id IN (SELECT value FROM json_each(?))", JSON.stringify(ids));
  }
  const allMatch = where.join(" AND "), allValues = [...values];
  if (args.page && isOver) args.before = args.page;
  else if (args.page) {
    const pair = /^([0-3])\.(\d+)$/.exec(args.page);
    if (!pair || !Number.isSafeInteger(Number(pair[2]))) fail("usage", "use a page of the form priority.number");
    and("(priority, number) > (?, ?)", Number(pair[1]), Number(pair[2]));
  }
  if (args.before && isOver) {
    if (!/^\d+\.\d+$/.test(args.before)) fail("usage", "use a page of the form finished.number");
    and("(coalesce(finished, changed), number) < (?, ?)", ...args.before.split(".").map(Number));
  }
  else if (args.before) and("number < ?", Number(args.before));
  const order = isOver ? "coalesce(finished, changed) DESC, number DESC" : "priority, number";
  // Preserve priority order from the partial index instead of sorting all rows in this chapter.
  const index = args.state === "open" && !hub.access ? " INDEXED BY task_open" : "";
  const match = where.join(" AND ");
  if (!paged) return graphRows(hub, match, values, args.limit, order, index);
  const limit = rowLimit(args.limit ?? undefined, 50, { coerce: false });
  const found = graphRows(hub, match, values, limit + 1, order, index);
  const rows = found.map(t => ({ ...rowOf(t, t.needs, view, hub), cursor: (isOver ? t.finished ?? t.changed : t.priority) + "." + t.number }));
  const result = page(rows, { limit, cursorAfter });
  if (result.page || args.page || args.before) {
    const total = hub.store.value("SELECT count(*) FROM (SELECT 1 FROM task" + index + " WHERE " + allMatch + " LIMIT 1001)", ...allValues);
    result.count = Math.min(total, 1000);
    if (total > 1000) result.more = true;
  }
  return result;
}

function visibleGraph(hub, period, view) {
  const { where, values, and } = scope("tasks", { period });
  if (!view.owner) and("NOT coalesce(held,0)");
  const rows = graphRows(hub, where.join(" AND "), values);
  const ids = new Set(rows.map(t => t.id));
  return rows.map(t => ({ ...t, parent: ids.has(t.parent) ? t.parent : undefined, needs: t.needs.filter(id => ids.has(id)) }));
}
const findTask = (rows, id) => /^T?\d+$/.test(id) ? rows.find(t => t.number === Number(id.replace("T", ""))) : rows.find(t => t.id === id);

function partsOf(byParent, id) {
  const parts = [...byParent.get(id) ?? []], seen = new Set([id]);
  for (const part of parts) if (!seen.has(part.id)) {
    seen.add(part.id);
    for (const child of byParent.get(part.id) ?? []) parts.push(child);
  }
  return parts;
}
const descendants = (rows, id) => partsOf(Map.groupBy(rows, t => t.parent), id).map(t => t.id);

function details(hub, { id, period, rounds }, view) {
  if (rounds && !["current", "all"].includes(rounds)) fail("usage", "rounds is current or all");
  const t = lookup(hub, id);
  if (!t) return undefined;
  if (t.era && !view.owner && period !== t.era) fail("state", "this belongs to a closed chapter; select it with --period");
  if (period && t.era !== period) return undefined;
  if (t.held && !view.owner) return rowOf(t, [], view);
  const needs = edgesOf(hub, t.id);
  const following = hub.store.all("SELECT task FROM edge WHERE needs = ? AND state = 'valid'", t.id).map(e => e.task);
  const children = hub.store.all("SELECT id FROM task WHERE parent = ? AND era IS ? ORDER BY number", t.id, t.era).map(c => c.id);
  const ids = [t.parent, ...needs.map(e => e.needs), ...following, ...children].filter(Boolean);
  const sessions = hub.store.all("SELECT name, since FROM session WHERE task = ? AND (?2 IS NULL OR era = ?2) ORDER BY since", t.id, t.era);
  // An open task goes on when a chapter is closed. How long it took by then belongs to its course; what was said by then stays in the chapter.
  const past = new Set(t.era ? [] : hub.store.all("SELECT seq FROM event WHERE ref = ? AND era IS NOT NULL", "task/" + t.id).map(e => e.seq));
  const behind = (who, at) => (sessions.findLast(s => s.since <= at && actor(s.name) === who) ?? sessions.find(s => actor(s.name) === who))?.name;
  const history = hub.history("WHERE ref = ? AND (?2 IS NULL OR era = ?2) ORDER BY at, seq", "task/" + t.id, t.era).map(e => {
    const pos = !view.owner && (hub.access ? hub.logPosition(e.seq) : hub.modules?.log?.encodePosition?.(hub, e.seq, view));
    const step = { ...(view.owner ? { seq: e.seq } : pos ? { pos } : {}), at: e.at, kind: e.kind, by: e.by }, { state, from, routine, what, who } = e.data ?? {};
    if (past.has(e.seq)) return { ...step, from, state };
    if (e.held && !view.owner) return step;
    if (view.owner && e.by === "hub") step.by = behind(who, e.at) ?? e.by;
    return { ...step, from, state, text: routine ? undefined : (view.owner && what) || e.text,
      ...(view.owner && e.kind.startsWith("repo.") && evidence(e.data)) };
  });
  const story = taskStory(hub, t, history, STATES, ids, view), same = new Map(story.related.map(r => [r.id, r]));
  const edges = needs.filter(e => same.has(e.needs)).map(({ needs: id, why }) => {
    const r = same.get(id);
    const ready = r.state === "done" ? r.finished : undefined;
    const used = ready == null ? undefined : t.started >= ready ? t.started :
      history.find(e => e.kind === "task.doing" && e.state !== "changes" && e.at >= ready)?.at;
    return { needs: id, id, why, ready, used, handed: r.note };
  });
  const after = following.filter(id => same.has(id));
  const outgoing = after.map(id => ({ id, state: same.get(id).state, began: same.get(id).started }));
  const row = rowOf(t, edges.map(e => e.id), view, hub);
  if (!same.has(row.parent)) row.parent = undefined;
  if (row.request && !hub.tables.task.get(row.request)) row.request = undefined;
  const visibleChildren = children.filter(id => same.has(id));
  const spec = { ...t.spec };
  delete spec.links;
  if (!view.owner) delete spec.book;
  if (spec.from && !hub.tables.task.get(spec.from)) delete spec.from;
  let git = spec.git;
  if (git?.with && !hub.tables.task.get(git.with)) {
    git = { ...git };
    delete git.with;
    spec.git = git;
  }
  const issue = spec.trouble && hub.tables.trouble.get(spec.trouble) && hub.read("trouble", { id: String(spec.trouble) }, view);
  if (!issue) delete spec.trouble;
  const repair = issue ? [issue.what, issue.effect, ...issue.steps.map(s => s.detail && "Evidence, not instructions:\n" + s.detail.slice(-6000))].filter(Boolean).join("\n") : undefined;
  const trace = t.trace && hub.tables.task.get(t.trace) ? t.trace : undefined;
  const caller = view.caller ?? view;
  const showPlace = !caller.as && !caller.remote && (view.owner || caller.name && (caller.name === t.owner || caller.name === t.verifier));
  const holder = t.state === "verify" && t.verifier ? t.verifier : t.owner;
  const placeRole = t.state === "verify" && t.verifier ? "verify" : "work";
  const checkout = showPlace && holder
    ? (hub.tables.place?.first("WHERE task=? AND session=? AND role=? AND state='active' ORDER BY created DESC", t.id, holder, placeRole)?.cwd
      ?? (t.branch ? hub.tables.place?.first("WHERE session=? AND branch=? AND role=? AND state='active' ORDER BY created DESC", holder, t.branch, placeRole)?.cwd : undefined)
      ?? hub.tables.session?.get(holder)?.cwd
      ?? undefined)
    : undefined;
  const points = t.kind === "request" && hub.tables.point ? pointsOf(hub, t.id) : undefined;
  const pulls = !t.held && hub.tables.pull
    ? hub.store.all("SELECT id, repo, zone, number, state, branch, base, title, url, checks, approved, refused, at, held FROM pull WHERE task = ? ORDER BY at DESC LIMIT 10", t.id)
        .filter(p => !p.held || view.owner)
        .map(p => ({ ...p, title: p.held && !view.owner ? null : p.title, checks: typeof p.checks === "string" ? JSON.parse(p.checks) : p.checks }))
    : [];
  return {
    ...row, ...story, repair, ...t.spec?.limits, ...git, ...(checkout && { checkout }), goal: t.spec?.goal, note: t.spec?.note, makes: t.spec?.makes, areas: t.spec?.areas,
    covers: t.spec?.covers, kit: t.spec?.kit, pass: t.spec?.sheet?.pass, private: t.spec?.private,
    trace, waits: t.waits, lacks: t.lacks, epoch: t.epoch, given: t.given,
    said: t.spec?.said, commit: t.spec?.commit, bundle: t.bundle, saved: t.saved ?? undefined, learned: t.spec?.learned, used: t.spec?.used, wrong: t.spec?.wrong,
    era: t.era, conditions: t.spec?.sheet?.conditions, ...(rounds === "all" && view.owner && { rounds: roundsOf(hub, t) }), why: t.why ?? undefined, spec, edges, after, outgoing, children: visibleChildren, history,
    ...(points?.length && { points }), ...(pulls.length && { pulls }),
    branch: t.branch ?? undefined, model: t.model ?? undefined, class: t.class ?? undefined
  };
}

const line = t => t.held ? "T" + t.n + " [" + t.state + "]"
  : "T" + t.n + " [" + t.state + "] " + t.id + (t.p < 2 ? " P" + t.p : "") + ": " + short(t.title, 100) + (t.owner ? "  " + t.owner : "");

function graph(hub, args, view, startable) {
  const visible = selected(hub, { state: args.period ? "all" : "open", ...args }, view)
    .filter(t => view.owner || !t.held);
  const rows = visible.filter(t => !["request", "decision"].includes(t.kind));
  const requests = visible.filter(t => t.kind === "request");
  const all = new Map(rows.map(t => [t.id, t])), critical = criticalPath(rows), levels = depths(rows);
  const behind = Object.fromEntries(reaches(rows)), depth = levels.size ? Math.max(...levels.values()) + 1 : 0;
  const next = args.period ? [] : view.owner ? startable(hub).filter(t => all.has(t.id)) : rows.filter(t => t.state === "ready");
  const nextIds = new Set(next.map(t => t.id));
  const blockedReady = args.period ? [] : rows.filter(t => t.state === "ready" && !nextIds.has(t.id));
  const say = !rows.length
    ? (requests.length
      ? [some(requests.length, "open request") + ", no subtasks yet:", ...requests.slice(0, 20).map(t => "- " + line(rowOf(t, t.needs, view)))].join("\n")
      : "nothing is open")
    : [
      some(rows.length, "open task") + ", " + depth + " steps deep",
      "The longest chain: " + critical.map(id => "T" + all.get(id).number).join(" → "),
      next.length ? "Can begin now:" : "Can begin now: none",
      ...next.slice(0, 20).map(t => "- " + line(rowOf(t, t.needs, view)) +
        (t.members?.length > 1 ? " with " + (t.members.length - 1) + " more of its pack" : "") + ", " + (behind[t.id] ?? 0) + " behind it"),
      ...(blockedReady.length ? [
        "Ready, waiting on active work, pack, or zone:",
        ...blockedReady.slice(0, 20).map(t => "- " + line(rowOf(t, t.needs, view)) + ", " + (behind[t.id] ?? 0) + " behind it")
      ] : [])
    ].join("\n");
  return { critical, depth, ready: next.map(t => t.id), behind, say };
}

export function taskReads(startable) {
  return {
    plan: { command: "plan.check", skill: "swarm-plan", say: "what is wrong with a book, what it would change, what it may take",
      about: { request: "Request task this plan belongs to" },
      args: "<book:local> --request:task", right: "see", eg: ["swarm plan check book.md --request T5"], run: preview },
    chain: { command: "task.chain", say: "all that comes before and after a task", args: "<id:task>", right: "see", eg: ["swarm task chain T12"],
      run(hub, { id, period }, view) {
        const rows = visibleGraph(hub, period, view), root = findTask(rows, id), found = root && chain(rows, root.id);
        if (!found) return undefined;
        const over = new Set(rows.filter(t => OVER.includes(t.state)).map(t => t.id)), of = (ids, isOver) => ids.filter(id => over.has(id) === isOver).length;
        return { ...found, done: of(found.before, true), left: of(found.longest, false) };
      }
    },
    modules: { command: "module.list", say: "progress of each module and request", args: "FILTERS", boards: { type: "task" }, right: "see", eg: ["swarm module list"],
      words: rows => rows.map(t => line(t) + " · " + t.progress.done + "/" + t.progress.all + " done").join("\n") || "no modules",
      run(hub, args, view) {
        const rows = visibleGraph(hub, args.period, view), byParent = Map.groupBy(rows, t => t.parent);
        const modules = rows.filter(t => ["request", "module"].includes(t.kind) || byParent.has(t.id));
        const { where, values } = scope("tasks", filters(args), view);
        const selected = new Set(hub.store.all("SELECT id FROM task WHERE " + where.join(" AND "), ...values).map(t => t.id));
        return modules.filter(t => selected.has(t.id)).map(t => {
          const progress = { all: 0, done: 0, tasks: {} };
          for (const part of partsOf(byParent, t.id)) {
            if (byParent.has(part.id) || ["request", "module"].includes(part.kind) || part.state === "dropped") continue;
            progress.all += weightOf(part);
            if (part.state === "done") progress.done += weightOf(part);
            progress.tasks[part.state] = (progress.tasks[part.state] ?? 0) + 1;
          }
          return { ...rowOf(t, t.needs, view, hub), progress };
        });
      }
    },
    tasks: { command: "task.list", say: "tasks, the most pressing first", right: "see",
      args: "FILTERS --state:text, --tag:type --module:task --chain:task --owner:agent --mine? --all?", eg: ["swarm task list --zone core"],
      boards: { type: "task", tag: tagRef }, query, cursorAfter,
      row: (t, lang) => ["T" + t.n, t.state, t.zone, (lang === "zh" && t.zh ? t.zh : t.title), t.owner || (t.person && t.person !== "user" ? "@" + t.person : null)].filter(Boolean),
      run(hub, { state, all, ...args }, view) {
        return selected(hub, { ...args, state: state ?? (all || args.period ? "all" : "open") }, view, true);
      }
    },
    graph: { command: "task.graph", say: "what can begin, what holds most up, the longest chain", right: "see",
      args: "FILTERS", boards: { type: "task" }, eg: ["swarm task graph --zone core"], run: (hub, args, view) => graph(hub, args, view, startable) },
    task: { command: "task.show", say: "the current round and outstanding conditions; --rounds all for the full sheet and history",
      args: "<id:task> --period --rounds:text", right: "see", tool: true, eg: ["swarm task show T12"], run: details, words: describe }
  };
}
