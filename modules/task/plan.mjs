import { bundle, clashes, criticalPath, depths, lifted, order } from "./graph.mjs";
import { blank, readLine } from "./fields.mjs";

export { CLASSES, SIZES } from "./fields.mjs";
export const MAX_BOOK_TASKS = 300;
export const MAX_MODULE_DEPTH = 8;

const zoneHeading = /^([a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*):\s*(.+)$/;
const heading = /^([a-z][a-z0-9-]{0,40}):\s*(.+)$/;
export const reasoned = part => /^(\S+)(?:\s+\((.+)\))?$/.exec(part)?.slice(1) ?? [part];
const issue = (task, line, text) => "line " + line + ", " + (task?.id ?? "book") + ": " + text;

export function parse(text) {
  const plan = { title: "", words: "", points: [], zones: [], tasks: [], note: "", errors: [] };
  const stack = [];
  let zone, task, section, list;
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim(), at = i + 1;
    const error = text => plan.errors.push(issue(task, at, text));
    if (!line) { list = null; continue; }
    const [, level, head] = /^(#+)\s+(.*)$/.exec(line) ?? [];
    if (level) {
      task = list = null;
      if (level.length < 3) {
        stack.length = 0;
        zone = null;
        if (level === "#") {
          if (plan.title || i > 0 && section) error("the book has one title at the beginning");
          plan.title = head;
          section = "title";
        } else if (/^points$/i.test(head)) section = "points";
        else {
          const [, id, title] = zoneHeading.exec(head) ?? [];
          if (!id) error("write a zone as ## zone: Title");
          else {
            if (plan.zones.some(z => z.id === id)) error("duplicate zone " + id);
            zone = { id, title, at };
            plan.zones.push(zone);
          }
          section = "zone";
        }
        continue;
      }
      const depth = level.length - 3, [, name, title] = heading.exec(head) ?? [];
      if (!name || depth > 3 || depth > stack.length || !zone) {
        error(!zone ? "a task must stand under a zone" : "write ### short-name: Title, one level below its parent (up to ######)");
        section = "invalid";
        continue;
      }
      stack.length = depth;
      const parent = stack.at(-1);
      if (parent) {
        if (parent.type && parent.type !== "module") error(parent.id + " has parts and must be a module");
        parent.type = "module";
      }
      const id = parent ? parent.id + "/" + name : name;
      task = { id, key: id, title, zone: zone.id, parent: parent?.id, at, ...blank() };
      plan.tasks.push(task);
      stack.push(task);
      section = "task";
      continue;
    }
    if (line.startsWith(">") && section === "title") {
      plan.words += (plan.words ? "\n" : "") + line.slice(1).trim();
    } else if (section === "points") {
      const [, n, words] = /^(\d+(?:\.\d+)*)(?:[.)])?\s+(.+)$/.exec(line) ?? [];
      if (!n) { error("write a numbered point"); continue; }
      if (plan.points.some(p => p.n === n)) error("duplicate point " + n);
      const [, text, mark, reason] = /^(.*?)(?:\s+\((later|already|no):\s*(.+)\))?$/i.exec(words);
      plan.points.push({ n, text, at, ...(mark && { mark: mark.toLowerCase(), reason }) });
    } else if (task) {
      try { list = readLine(task, line, at, list); }
      catch (cause) { error(cause.message); list = null; }
    } else if (zone && section === "zone") {
      const [, key, value] = /^(zh|goal|repo|base|checks|isolated):\s*(.*)$/.exec(line) ?? [];
      if (key === "checks") zone.checks = value ? [value] : [];
      else if (key === "isolated" && ["yes", "no"].includes(value)) zone.isolated = value === "yes";
      else if (key && key !== "isolated") zone[key] = value;
      else if (zone.checks && /^[-*]\s+/.test(line)) zone.checks.push(line.slice(2));
      else error("unknown zone line: " + line);
    } else if (section === "title") {
      if (line.startsWith("zh:")) plan.zh = line.slice(3).trim();
      else plan.note += line + "\n";
    } else if (section !== "invalid") error("begin with # Title");
  }
  for (const t of plan.tasks) t.type ??= "build";
  return plan;
}

export function connect(plan, { known = [], artifacts = [] } = {}) {
  const makers = new Map(), faults = [], there = new Set(artifacts);
  const all = [...known, ...plan.tasks], ids = new Set(all.map(t => t.id));
  for (const task of all) for (const thing of task.makes ?? []) {
    if (makers.has(thing) && task.at) faults.push(issue(task, task.lines.makes,
      thing + " is made twice, by " + makers.get(thing) + " and " + task.id));
    makers.set(thing, task.id);
  }
  const tasks = plan.tasks.map(task => {
    const edges = new Map();
    for (const thing of task.needs) {
      const maker = makers.get(thing);
      if (maker) edges.set(maker, thing);
      else if (ids.has(thing)) edges.set(thing, "");
      else if (!there.has(thing)) faults.push(issue(task, task.lines.needs, task.id + " needs " + thing + ", and nobody makes it"));
    }
    const links = { needs: [...edges].map(([needs, why]) => ({ needs, why })), after: [] };
    for (const part of task.after) {
      const [id, why = ""] = reasoned(part);
      const relative = task.parent + "/" + id;
      const target = task.parent && ids.has(relative) ? relative : id;
      if (!ids.has(target)) faults.push(issue(task, task.lines.after, task.id + " comes after " + id + ", and there is no such task"));
      else {
        links.after.push({ needs: target, why });
        edges.set(target, why || edges.get(target) || "");
      }
    }
    return { ...task, links, edges: [...edges].map(([needs, why]) => ({ needs, why })), needs: [...edges.keys()], things: task.needs };
  });
  return { tasks, faults };
}

function coverage(plan, live, tasks, errors) {
  const byN = new Map(plan.points.map(p => [p.n, { ...p, line: p.at, v: 1 }]));
  for (const p of live) {
    const n = String(p.n), written = byN.get(n);
    byN.set(n, { ...written, ...p, n, line: written?.at, text: p.words ?? p.text ?? written?.text,
      mark: p.mark ?? written?.mark, reason: p.reason ?? written?.reason });
  }
  const covered = new Set();
  for (const task of tasks) {
    task.covers = task.covers.map(ref => {
      const [, n, v] = /^(\d+(?:\.\d+)*)(?:@([1-9]\d*))?$/.exec(ref) ?? [];
      const point = byN.get(n);
      if (!point || v && Number(v) !== point.v) {
        errors.push(issue(task, task.lines.covers, point ? "cover " + ref + " is not current; use " + n + "@" + point.v : "point " + ref + " is not in the list"));
        return ref;
      }
      covered.add(n);
      return n + "@" + point.v;
    });
  }
  for (const p of byN.values()) {
    if (p.accepted == null && !covered.has(p.n) && !p.mark)
      errors.push((p.line ? "line " + p.line + ", " : "") + "no task covers point " + p.n + ": " + p.text + ". Cover it or say why not: (later: …)");
  }
  return [...byN.values()];
}

const listed = (items, most = 6) => items.slice(0, most).join(", ") + (items.length > most ? ` and ${items.length - most} more` : "");

export function check(plan, context = {}) {
  const { known = [], models = [], checkModel, points: live = [], prepare, baseDepth = 0 } = context;
  const { tasks, faults } = connect(plan, context), errors = [...plan.errors, ...faults], advice = [];
  if (!plan.title) errors.push("the first line has to be a title: # What this is about");
  if (!plan.tasks.length) errors.push("there are no tasks: ### name: Title");
  if (plan.tasks.length > MAX_BOOK_TASKS)
    errors.push(`a task book can have at most ${MAX_BOOK_TASKS} tasks (${plan.tasks.length} given)`);
  const byId = new Map(tasks.map(t => [t.id, t])), bookDepth = new Map();
  const localDepth = id => {
    if (bookDepth.has(id)) return bookDepth.get(id);
    const t = byId.get(id);
    if (!t) return 0;
    bookDepth.set(id, 1);
    const d = (t.parent && byId.has(t.parent) ? localDepth(t.parent) : 0) + 1;
    bookDepth.set(id, d);
    return d;
  };
  const ids = new Set();
  for (const task of tasks) {
    const say = (text, key, source) => errors.push(issue(task, source ?? task.lines[key] ?? task.at, text));
    if (ids.has(task.id)) say("this name is taken");
    ids.add(task.id);
    const deepest = baseDepth + localDepth(task.id) + (task.hands?.count > 1 ? 1 : 0);
    if (deepest > MAX_MODULE_DEPTH)
      say(`nesting exceeds ${MAX_MODULE_DEPTH} levels of modules (level ${deepest})`);
    if (prepare) prepare(task, say);
    else for (const key of Object.keys(task.data)) say("unknown field " + key, key);
    if (!task.done.length && task.type !== "decision") say('it doesn\'t say when it is done ("done when:" and lines that somebody else can check)');
    if (!task.why) advice.push(issue(task, task.at, "say why it is needed; whoever does it decides better"));
    if (task.model && (checkModel ? !checkModel(task.model) : models.length && !models.includes(task.model))) say("there is no model " + task.model, "model");
    if (task.size === "L") advice.push(issue(task, task.lines.size ?? task.at, "is large: split it where somebody could take over"));
    if (task.done.length > 7) advice.push(issue(task, task.lines.done ?? task.at, "has " + task.done.length + " conditions: these are several tasks"));
    if (task.done.some(c => /^(?:works|as discussed|looks good|done|it works)[.!]?$/i.test(c)))
      advice.push(issue(task, task.lines.done ?? task.at, "say how somebody else can check this result"));
    for (const name of ["who", "on", "has", "walls", "tags", "after", "needs", "makes", "covers", "kit", "areas", "options"])
      if (task.lines[name] && !task[name].length) say(name + " needs a value", name);
  }
  const points = coverage(plan, live, tasks, errors);
  if (!points.length) advice.push("list all that the user asks for under ## Points, so that nothing gets lost");
  const others = known.filter(t => !ids.has(t.id)).map(t => ({ needs: [], ...t }));
  const { circle } = order([...tasks, ...others]);
  if (circle) errors.push(`these wait for each other: ${circle.join(" → ")}`);
  const packs = circle ? new Map() : bundle(tasks), facts = {};
  const key = t => t.pack ?? packs.get(t.id) ?? t.id;
  const keys = new Map(tasks.map(t => [t.id, key(t)])), groups = [];
  for (const [id, members] of Map.groupBy(lifted(tasks), key)) {
    if (new Set(members.map(t => t.zone)).size > 1) errors.push(`pack ${id} spans more than one zone`);
    if (new Set(members.map(t => t.model).filter(Boolean)).size > 1) errors.push(`pack ${id} asks for different models`);
    groups.push({ id, needs: members.flatMap(t => t.needs.map(n => keys.get(n))).filter(n => n && n !== id) });
  }
  const cycle = !circle && order(groups).circle;
  if (cycle) errors.push(`these packs wait for each other: ${cycle.join(" → ")}`);
  if (!circle && tasks.length) {
    const depth = depths(tasks), wide = new Map();
    for (const d of depth.values()) wide.set(d, (wide.get(d) ?? 0) + 1);
    const named = new Set(tasks.map(t => t.pack ?? packs.get(t.id)).filter(Boolean));
    Object.assign(facts, {
      tasks: tasks.length, edges: tasks.reduce((n, t) => n + t.needs.length, 0), steps: Math.max(...depth.values()) + 1,
      atOnce: Math.max(...wide.values()), critical: criticalPath(tasks), packs: named.size, zones: new Set(tasks.map(t => t.zone)).size
    });
    const byId = new Map(tasks.map(t => [t.id, t]));
    for (const { a, b, area } of clashes(tasks.map(t => ({ ...t, pack: t.pack ?? packs.get(t.id) }))).slice(0, 12)) {
      const ta = byId.get(a);
      advice.push(`line ${ta?.lines.areas ?? ta?.at ?? 1}, ${a} and ${b} both change ${area}: they will run one after the other. Split the files, or give them one pack`);
    }
    const serial = tasks.filter(t => t.after.some(a => !reasoned(a)[1]));
    if (serial.length > 1 && facts.steps > 2)
      advice.push(`line ${serial[0].lines.after ?? serial[0].at}, ${listed(serial.map(t => t.id))}: each waits for a task without saying why; look for what can begin at once`);
  }
  return { errors, advice, facts, tasks, packs, points };
}

export function report({ errors, advice, facts }) {
  const lines = [];
  if (errors.length) lines.push(`${errors.length} to correct:`, ...errors.map(e => "- " + e));
  if (advice.length) lines.push("Worth a thought:", ...advice.map(a => "- " + a));
  if (facts.tasks) {
    lines.push(`${facts.tasks} tasks in ${facts.zones} zones, ${facts.edges} dependencies, ${facts.packs} packs; ${facts.steps} steps deep, up to ${facts.atOnce} at once.`,
      `The longest chain: ${listed(facts.critical, 12)}.`);
  }
  if (facts.hours) {
    const range = pair => pair.map(n => +n.toFixed(2)).join("–");
    lines.push("Estimate: " + range(facts.hours) + " hours of work, " + range(facts.chainHours) + " hours on the longest chain, " +
      (facts.dollars ? range(facts.dollars) + " dollars." : "cost unknown until a price is set."));
  }
  return lines.join("\n");
}
