/** What is spoken of on a page without being at hand: its title and its state. */

/** So many names travel with one answer. */
const MOST = 200;

/** What a task that is only spoken of is called, by its id or as T12. */
function nameOf(hub, ref, view) {
  const id = ref.slice(5), row = ref.startsWith("task/") && (hub.row(ref, view) ?? (/^T\d+$/.test(id) && hub.row("task/" + hub.store.value("SELECT id FROM task WHERE number = ?", Number(id.slice(1))), view)));
  return row ? { id: row.id, n: row.n, title: row.title, zh: row.zh, state: row.state, held: row.held } : undefined;
}

/**
 * Every task that the ROWS speak of without bringing it has its name here, those first that one reads at once. A finished need of a task for which there is no room any more
 * is only counted (`met`), so that no reference stays without a name.
 */
export function namesFor(hub, { tasks, sessions, messages, events, notices = [] }, view) {
  const names = {}, rows = new Set(tasks.flatMap(t => ["task/" + t.id, "task/T" + t.n]));
  let left = MOST;
  const knows = id => {
    const ref = "task/" + id;
    if (rows.has(ref) || ref in names) return true;
    const row = left > 0 && nameOf(hub, ref, view);
    if (!row) return false;
    left--;
    names[ref] = row;
    return true;
  };
  for (const e of events) if (e.ref?.startsWith("task/")) knows(e.ref.slice(5));
  for (const m of messages) for (const to of [m.task, ...m.to.filter(to => /^(?:task:|T\d+$)/.test(to))]) if (to) knows(to.replace("task:", ""));
  for (const n of notices) {
    for (const ref of n.about) if (ref.startsWith("task/")) knows(ref.slice(5));
    for (const id of n.blocks.tasks) knows(id);
  }
  for (const s of sessions) if (s.task) knows(s.task);
  for (const t of tasks) if (t.parent) knows(t.parent);
  return { names, tasks: tasks.map(t => {
    const needs = t.needs.filter(knows), left = needs.length < t.needs.length ? t.needs.filter(id => !needs.includes(id) && hub.row("task/" + id, view)?.state === "done").length : 0;
    return needs.length === t.needs.length ? t : { ...t, needs, met: left };
  }) };
}

/** REFS with commas between them. What one may not see is left out like what does not exist. */
export const names = {
  command: "page.names", right: "see", say: "title and state of everything that a page speaks of, 200 at most",
  args: "--refs:text", about: { refs: "Comma-separated references to name" }, eg: ["swarm page names --refs task/T9,zone/core"],
  run: (hub, { refs = "" }, view) => Object.fromEntries(refs.split(",").slice(0, MOST).map(ref => [ref, nameOf(hub, ref, view)]).filter(([, row]) => row))
};
