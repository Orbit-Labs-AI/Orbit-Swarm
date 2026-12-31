/** What is spoken of on a page without being at hand: its title and its state. */

/** So many names travel with one answer. */
const MOST = 200;
const SYSTEM = new Set(["user", "hub", "system", "engine", "checks"]);
const REF_KIND = /^(?:task|session|message|zone)\//;

function compact(row) {
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined));
}

/** What something that is only spoken of is called, within the caller's visible window. */
function nameOf(hub, ref, view) {
  if (typeof ref !== "string") return undefined;
  if (ref.startsWith("task/")) {
    const id = ref.slice(5);
    const row = hub.row(ref, view) ?? (/^T\d+$/.test(id) && hub.row("task/" + hub.store.value("SELECT id FROM task WHERE number = ?", Number(id.slice(1))), view));
    return row ? { id: row.id, n: row.n, title: row.title, zh: row.zh, state: row.state, held: row.held } : undefined;
  }
  if (ref.startsWith("session/")) {
    const name = ref.slice(8);
    if (!name || SYSTEM.has(name)) return undefined;
    const row = hub.row(ref, view);
    return row ? compact({ name: row.name, title: row.title, role: row.role, state: row.state, model: row.model, zone: row.zone }) : undefined;
  }
  if (ref.startsWith("zone/")) {
    const z = hub.tables.zone?.get(ref.slice(5));
    return z ? { title: z.title, zh: z.zh, parent: z.parent } : undefined;
  }
  if (ref.startsWith("message/")) {
    const id = ref.slice(8);
    const row = /^\d+$/.test(id) && hub.row(ref, view);
    return row ? compact({ id: row.id, type: row.type, state: row.state, from: row.from, zone: row.zone }) : undefined;
  }
  return undefined;
}

function refsOf(kind, row) {
  const out = [];
  if (kind === "event") {
    if (row.ref && REF_KIND.test(row.ref)) out.push(row.ref);
  } else if (kind === "message") {
    if (row.task) out.push("task/" + row.task);
    for (const to of row.to ?? []) {
      const bare = String(to).replace(/^@/, "");
      if (/^(?:task:|T\d+$)/.test(bare)) out.push("task/" + bare.replace(/^task:/, ""));
    }
    if (row.from && !SYSTEM.has(row.from)) out.push("session/" + row.from);
  } else if (kind === "notice") {
    if (row.by && !SYSTEM.has(row.by)) out.push("session/" + row.by);
    const about = Array.isArray(row.about) ? row.about : row.about ? [row.about] : [];
    for (const ref of about) if (REF_KIND.test(ref)) out.push(ref);
    for (const id of row.blocks?.tasks ?? []) out.push("task/" + id);
  } else if (kind === "session") {
    if (row.task) out.push("task/" + row.task);
  } else if (kind === "task") {
    if (row.parent) out.push("task/" + row.parent);
    if (row.owner && !SYSTEM.has(row.owner)) out.push("session/" + row.owner);
    if (row.verifier && !SYSTEM.has(row.verifier)) out.push("session/" + row.verifier);
  }
  return out;
}

/**
 * Every visible reference that the first-screen rows speak of without bringing it stands here, within the 200-name cap.
 * Rows whose required references would exceed the budget are deferred (counts still hold the full totals).
 * Finished task needs beyond the remaining budget are counted in `met`.
 */
export function namesFor(hub, rows, view, { zones = [], visibleZones = zones } = {}) {
  const cache = new Map();
  const resolve = ref => {
    if (!cache.has(ref)) cache.set(ref, nameOf(hub, ref, view) ?? null);
    return cache.get(ref);
  };
  const visibleZoneIds = new Set(visibleZones.map(z => z.id));
  const outsideZones = zones.filter(z => !visibleZoneIds.has(z.id));
  let kept = {
    events: rows.events ?? [],
    messages: rows.messages ?? [],
    notices: rows.notices ?? [],
    tasks: rows.tasks ?? [],
    sessions: rows.sessions ?? []
  };

  let names = {};
  let left = MOST;
  // Converge kept rows against the 200-name budget so no kept row holds a dangling visible reference.
  for (let pass = 0; pass < 8; pass++) {
    const present = new Set();
    for (const z of visibleZones) present.add("zone/" + z.id);
    for (const t of kept.tasks) { present.add("task/" + t.id); if (t.n != null) present.add("task/T" + t.n); }
    for (const s of kept.sessions) present.add("session/" + s.name);
    for (const m of kept.messages) if (m.id != null) present.add("message/" + m.id);
    for (const n of kept.notices) if (n.id != null) present.add("notice/" + n.id);

    names = {};
    left = MOST;
    for (const z of outsideZones) {
      if (left <= 0) break;
      names["zone/" + z.id] = { title: z.title, zh: z.zh, parent: z.parent };
      left--;
    }

    const next = { events: [], messages: [], notices: [], tasks: [], sessions: [] };
    let dropped = false;
    for (const [kind, bucket] of [["event", "events"], ["message", "messages"], ["notice", "notices"], ["task", "tasks"], ["session", "sessions"]]) {
      for (const row of kept[bucket]) {
        const need = [];
        const seen = new Set();
        for (const ref of refsOf(kind, row)) {
          if (present.has(ref) || ref in names || seen.has(ref)) continue;
          const entry = resolve(ref);
          if (!entry) continue;
          seen.add(ref);
          need.push([ref, entry]);
        }
        if (need.length > left) {
          dropped = true;
          continue;
        }
        for (const [ref, entry] of need) {
          names[ref] = entry;
          left--;
        }
        next[bucket].push(row);
      }
    }
    kept = next;
    if (!dropped) break;
  }

  const taskPresent = new Set(kept.tasks.flatMap(t => ["task/" + t.id, ...(t.n != null ? ["task/T" + t.n] : [])]));
  const knowsTask = id => {
    const ref = "task/" + id;
    if (taskPresent.has(ref) || ref in names) return true;
    if (left <= 0) return false;
    const entry = resolve(ref);
    if (!entry) return false;
    names[ref] = entry;
    left--;
    return true;
  };
  const tasks = kept.tasks.map(t => {
    const needs = (t.needs ?? []).filter(knowsTask);
    const met = needs.length < (t.needs ?? []).length
      ? t.needs.filter(id => !needs.includes(id) && resolve("task/" + id)?.state === "done").length
      : 0;
    return needs.length === (t.needs ?? []).length ? t : { ...t, needs, met };
  });

  // Fill remaining slots with visible zone labels so callers such as zoneAt and small boards have them at hand.
  for (const z of visibleZones) {
    if (left <= 0) break;
    const ref = "zone/" + z.id;
    if (ref in names) continue;
    names[ref] = { title: z.title, zh: z.zh, parent: z.parent };
    left--;
  }

  return {
    names,
    tasks,
    sessions: kept.sessions,
    messages: kept.messages,
    events: kept.events,
    notices: rows.notices ? kept.notices : undefined
  };
}

/** REFS with commas between them. What one may not see is left out like what does not exist. */
export const names = {
  command: "page.names", right: "see", say: "title and state of everything that a page speaks of, 200 at most",
  args: "--refs:text", about: { refs: "Comma-separated references to name" }, eg: ["swarm page names --refs task/T9,zone/core"],
  run: (hub, { refs = "" }, view) => Object.fromEntries(refs.split(",").slice(0, MOST).map(ref => [ref, nameOf(hub, ref, view)]).filter(([, row]) => row))
};
