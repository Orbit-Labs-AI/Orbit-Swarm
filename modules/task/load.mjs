import { fail } from "../../core/answer.mjs";
import { isDeepStrictEqual } from "node:util";
import { digest } from "../check/sheet.mjs";
import { order } from "./graph.mjs";
import { connectEdges } from "./edges.mjs";
import { storeTags } from "./types.mjs";
import { protect, retain, revise } from "./sheet.mjs";
import { dueAt } from "./fields.mjs";
import { checkOpenLimit, openTaskDelta, subtreeHeight, taskDepth } from "./limits.mjs";
import { MAX_MODULE_DEPTH } from "./plan.mjs";

const has = (o, k) => Object.hasOwn(o, k);
const pick = (t, names) => Object.fromEntries(names.split(" ").filter(key => t[key] !== undefined).map(key => [key, t[key]]));

export function bookRow(t, now) {
  return {
    ...pick(t, "zone title zh priority class model why branch"), kind: t.type, size: t.size ?? "M",
    due: t.due && dueAt(t.due, now),
    spec: {
      ...pick(t, "v data tags goal done sheet note makes areas covers kit of private options recommend silence pass repo"),
      needs: t.things, limits: pick(t, "effort who hands budget when until most else best on has walls env once cores memory"),
      git: pick(t, "into pull merge before issue with")
    }
  };
}

export function consumer(hub, provider, target) {
  const t = hub.modules.task.resolve(hub, target);
  if (t.id === provider.id || t.era || t.zone !== provider.zone || (t.parent ?? null) !== (provider.parent ?? null)
      || (t.spec?.repo ?? "default") === (provider.spec?.repo ?? "default"))
    fail("state", "with needs a sibling task in the same zone and a different repository");
  return t.id;
}

function fields(t, pack) {
  const row = bookRow(t, 0), { limits, git, ...sheet } = row.spec;
  const flat = { ...row, spec: undefined, ...sheet, ...limits, ...git, due: t.due, pack,
    parent: t.parent, after: t.links.after, makers: t.links.needs, sheet: t.sheet?.digest };
  return Object.fromEntries(Object.entries(flat).filter(([, v]) => v !== undefined).map(([k, v]) => [k, digest(v)]));
}

export function compare(hub, request, found) {
  const rows = request ? hub.tables.task.all("WHERE request=? AND key IS NOT NULL AND era IS NULL", request.id) : [];
  const old = new Map(rows.filter(t => t.spec?.book).map(t => [t.key, t]));
  const next = new Map(), diff = { added: [], changed: [], dropped: [], kept: [], removed: [] };
  for (const t of found.tasks) {
    const prior = old.get(t.key), pack = t.pack ?? found.packs.get(t.id);
    const book = fields(t, pack), before = prior?.spec.book;
    next.set(t.key, { t, prior, pack, book });
    if (!prior) diff.added.push(t.key);
    else if (prior.state === "dropped" && !prior.spec.bookDropped)
      found.errors.push("collision: " + t.key + " was manually cancelled");
    else if (prior.spec.bookDropped || !isDeepStrictEqual(book, before)) diff.changed.push(t.key);
    else diff.kept.push(t.key);
  }
  for (const [key, t] of old) if (!next.has(key) && !t.spec.bookDropped) {
    if (!t.started && ["ready", "waiting"].includes(t.state)) diff.dropped.push(key);
    else diff.removed.push(key);
  }
  found.diff = diff;
  return { old, next, diff };
}

function changedRow(prior, row, book) {
  const before = prior.spec.book;
  const patch = (old, value, exclude = []) => {
    const out = { ...old };
    for (const key of new Set([...Object.keys(old), ...Object.keys(value)])) {
      if (exclude.includes(key) || before[key] === book[key]) continue;
      if (has(value, key)) out[key] = value[key];
      else delete out[key];
    }
    return out;
  };
  const clean = patch(prior.spec, row.spec, ["limits", "git", "book", "bookDropped"]);
  clean.limits = patch(prior.spec.limits ?? {}, row.spec.limits);
  clean.git = patch(prior.spec.git ?? {}, row.spec.git);
  const change = { spec: { ...clean, book, bookDropped: false } };
  for (const key of ["zone", "title", "zh", "priority", "class", "model", "why", "branch", "kind", "size", "due", "parent", "pack"])
    if (before[key] !== book[key]) change[key] = row[key] ?? (key === "priority" ? 2 : null);
  return change;
}

export function replaceLinks(hub, task, changed) {
  const links = { ...task.spec?.links };
  for (const [key, edges] of Object.entries(changed)) {
    for (const prior of links[key] ?? [])
      hub.store.run("DELETE FROM edge WHERE task=? AND needs=? AND why IS ?", task.id, prior.needs, prior.why);
    links[key] = edges;
  }
  return links;
}

export function apply(hub, request, found, caller, { splitting, version, graph, weigh, notify, deferZones, openedZones = [], pendingZones = [] }) {
  const by = caller.name;
  const { add, move, reopen } = hub.modules.task;
  const { old, next, diff } = compare(hub, splitting ? null : request, found);
  if (found.errors.length) fail("usage", found.errors.join("\n"));
  checkOpenLimit(hub, request.person ?? caller.person ?? caller.name, openTaskDelta(request, old, next, diff, null));
  const ids = new Map([...old].map(([key, t]) => [key, t.id]));
  const reparented = [];
  for (const key of diff.dropped) {
    const t = old.get(key);
    move(hub, t.id, "dropped", by, { spec: { ...t.spec, bookDropped: true }, text: "removed from the task book" });
  }
  for (const [key, { t, prior, pack, book }] of next) {
    const row = { ...bookRow(t, hub.now()), id: t.id, key: splitting ? request.id + "/" + key : key,
      parent: ids.get(t.parent) ?? request.id, pack: pack ? "T" + request.number + "-" + pack : undefined };
    if (!prior) {
      if (!splitting) row.spec.book = book;
      const pause = request.spec?.look;
      const added = add(hub, { ...row, state: pause ? "held" : "waiting", lacks: pause ? "plan" : null, deferZone: Boolean(pause && deferZones?.has(row.zone)) }, by);
      ids.set(key, added.id);
      continue;
    }
    if (!diff.changed.includes(key)) continue;
    const change = changedRow(prior, row, book);
    if ((prior.owner || prior.started || prior.spec.participants?.length) && !isDeepStrictEqual(prior.spec.areas, change.spec.areas))
      protect(hub, prior, caller);
    if (prior.spec.book.sheet !== book.sheet && change.spec.sheet)
      change.spec.sheet = retain(change.spec.sheet, prior.spec.sheet);
    if (prior.started && (change.kind || change.zone)) fail("state", "cannot move or retype live work: " + key);
    if (prior.spec.bookDropped) reopen(hub, prior.id, by, "returned to the task book");
    const unholdPoint = prior.state === "held" && !prior.held && prior.spec?.heldBy === "hub"
      && /^point /.test(prior.spec?.heldReason ?? "") && prior.spec.book.covers !== book.covers;
    if (unholdPoint) {
      delete change.spec.heldBy;
      delete change.spec.heldReason;
    }
    hub.tables.task.set(prior.id, { ...change, changed: hub.now() });
    if (unholdPoint) move(hub, prior.id, "waiting", by);
    if (has(change, "parent")) reparented.push(prior.id);
    if (has(change, "zone") || prior.spec.book.tags !== book.tags)
      storeTags(hub, { id: prior.id, zone: row.zone }, change.spec.tags);
    if (prior.spec.book.sheet !== book.sheet && prior.state !== "held" && change.spec.sheet)
      revise(hub, hub.tables.task.get(prior.id), change.spec.sheet, by);
    if (prior.started) notify(hub, prior, by, "changed the task book for");
    hub.emit("task.changed", { ref: "task/" + prior.id, by, zone: row.zone, data: { title: row.title, what: "task book" } });
  }
  for (const id of reparented) {
    const total = taskDepth(hub, id) + subtreeHeight(hub, id);
    if (total > MAX_MODULE_DEPTH) fail("usage", `nesting exceeds ${MAX_MODULE_DEPTH} levels of modules (level ${total})`);
  }
  const links = [];
  for (const [key, { t, prior, book }] of next) {
    const id = ids.get(key);
    if (t.with && prior?.spec.book.with !== book.with) {
      const provider = hub.tables.task.get(id);
      const other = consumer(hub, provider, ids.get(t.with) ?? t.with);
      hub.tables.task.set(id, { spec: { ...provider.spec, git: { ...provider.spec.git, with: other } } });
    }
    const changed = ["needs", "after"].filter(key => {
      const field = key === "needs" ? "makers" : key;
      return prior?.spec.book[field] !== book[field];
    });
    if (!changed.length) continue;
    const current = hub.tables.task.get(id);
    const desired = Object.fromEntries(changed.map(key => [key, t.links[key].map(e => ({ ...e, needs: ids.get(e.needs) ?? e.needs }))]));
    const spec = { ...current.spec, links: replaceLinks(hub, current, desired) };
    for (const edge of Object.values(spec.links).flat()) links.push({ ...edge, task: id });
    hub.tables.task.set(id, { spec });
  }
  connectEdges(hub, links);
  const { circle } = order(graph(hub));
  if (circle) fail("state", "these wait for each other: " + circle.join(" → "));
  for (const key of next.keys()) weigh(hub, ids.get(key));
  if (!splitting) {
    hub.modules.human.importBookPoints(hub, request.id, found.points.map(({ n, v, text, mark, reason }) => ({ n, v, words: text, mark, reason })), by);
    hub.emit("plan.loaded", { ref: "task/" + request.id, by, zone: request.zone, data: {
      ...diff, version: version?.version,
      ...(openedZones.length && { zones: openedZones.map(z => z.id) }),
      ...(pendingZones.length && { pendingZones: pendingZones.map(z => z.id) })
    } });
  }
  return { request, found, children: [...next.keys()].map(k => ids.get(k)) };
}

// Context prepares bytes before the transaction. Its commit and activation share the caller's commit boundary.
export async function versioned(hub, target, text, base, caller, activate) {
  const context = hub.modules.context;
  const path = target.spec?.plan?.path ?? (target.zone ?? "swarm") + ":/plans/T" + target.number + ".md";
  function head() {
    try { return context.read(hub, path, caller); }
    catch (error) { if (error.code !== "missing") throw error; }
  }
  const current = head();
  const readVersion = current && hub.store.value("SELECT n FROM reading WHERE reader=? AND entry=?", caller.name, current.id);
  const expected = base ?? (current ? (readVersion ?? (current.by === caller.name ? current.version : null)) : null);
  const exact = row => {
    if ((row?.version ?? null) !== (expected ?? null))
      fail("state", row?.version != null ? `the task book has a newer head (@${row.version}); run swarm file log ${path} and supply --base ${row.version}` : `the task book has a newer head; run swarm file log ${path} and supply its version with --base`);
    if (row && row.type !== "plan") {
      const artifact = hub.tables.artifact.get(row.id);
      if (row.type === "doc" && !artifact?.beside) return;
      fail("state", `${path} is a ${row.type}, not a plan; change it with swarm file set ${path} --type plan`);
    }
  };
  exact(current);
  const commit = save => caller.commit(() => {
    exact(head());
    const result = save();
    if (result.state === "beside" || result.version !== result.head) fail("usage", "only an approved task book can become active");
    const active = { path, version: result.version };
    return activate(active);
  });
  const savePlan = current?.type === "doc" && context.writePlan ? context.writePlan : context.write;
  return savePlan(hub, { path, type: "plan", text, base: expected, task: target.id }, { ...caller, commit });
}
