/** The first answer of a window: what stands there now, never more than a fixed number of rows, and the totals of all the rest. */
import pkg from "../../package.json" with { type: "json" };
import { troubleFilter } from "../trouble/views.mjs";
import { access, local } from "../../core/rights.mjs";
import { periods } from "../period.mjs";
import { testsOf } from "../run.mjs";
import { rangeOf, remember, scope } from "../view.mjs";
import { boardCounts } from "../stats/board.mjs";
import { namesFor } from "./names.mjs";
import { homeOfRow } from "../zone.mjs";

/** Whatever is more has its number in `counts` and comes page by page from the lists. */
const MOST = { tasks: 1000, sessions: 400, messages: 30, events: 40 };
/** The unfinished tasks, the most pressing first, as the stream sends them too. The plus before the chapter lets SQLite follow the index that lies in this order, instead of sorting all tasks of the chapter. */
function pressing(hub, args, view) {
  const { where: [chapter, ...more], values } = scope("tasks", { ...args, state: "open" }, view);
  return hub.store.all(`SELECT id FROM task WHERE +${[chapter, ...more].join(" AND ")} ORDER BY priority, number LIMIT ${MOST.tasks}`, ...values).map(({ id }) => hub.row("task/" + id, view));
}

/** What a window holds when one opens it. That of a closed chapter is put together once. */
const opening = remember(function opening(hub, args, view) {
  const { zone, machine, period } = args, past = Boolean(period), zones = hub.read("zones", { period, machine }, view);
  const notices = view.owner || view.person ? hub.read("notices", { period, zone, limit: 100 }, view) : null;
  const rows = {
    tasks: pressing(hub, args, view), sessions: past ? [] : hub.read("sessions", { ...args, open: true, limit: MOST.sessions }, view).rows,
    messages: hub.read("messages", { ...args, limit: MOST.messages }, view).rows, events: hub.read("log", { ...args, limit: MOST.events }, view),
    notices: notices?.rows
  };
  const { names, tasks } = namesFor(hub, rows, view);
  const trouble = troubleFilter(hub, { period, zone, machine }, view);
  const counts = boardCounts(hub, args, view);
  counts.troubles = hub.store.value(`SELECT count(*) FROM trouble WHERE ${trouble.where.join(" AND ")}`, ...trouble.values);
  counts.notices = notices?.total ?? notices?.rows.length ?? 0;
  counts.joining = past ? 0 : hub.tables.post.count("state='asked'" + (zone ? " AND zone=?" : ""), ...zone ? [zone] : []);
  return {
    names: { ...Object.fromEntries(zones.map(({ id, title, zh, parent }) => ["zone/" + id, { title, zh, parent }])), ...names },
    zones: zones.filter(z => !zone || z.id === zone || z.id.startsWith(zone + ".")), ...rows, tasks,
    counts, talk: hub.modules.message.talk(hub, args, view), tests: testsOf(hub, args)
  };
});

export function links(hub, visible) {
  if (!hub.peer || !hub.ledger) return [];
  const online = new Set([hub.ledger.id, ...hub.peer.ids()]);
  return (visible ?? hub.peer.copies()).map(id => {
    const at = hub.store.value("SELECT at FROM head WHERE name=?", id);
    return { id, online: online.has(id), at: at && Math.floor(at / 1000) };
  });
}

function machinesOf(hub, args, view, links) {
  if (args.period) return hub.modules.machine.samples(hub, args);
  // What a device last said of itself stays with its record after it was cut off; it is no machine of this board any more.
  const isCut = id => hub.tables.device?.get(id)?.state === "cut";
  const rows = new Map(links.filter(m => !isCut(m.id)).map(m => [m.id, m]));
  for (const { id, kind, seen, have, free } of hub.read("resources", { machine: args.machine }, view).rows) {
    if (kind !== "machine" || !have?.cores || isCut(id)) continue;
    const taken = have.cores - (free?.cores ?? have.cores);
    rows.set(id, { ...rows.get(id), id, at: seen, cores: have.cores, cpu: 100 * taken / have.cores, load: taken,
      memory: have.memory, free: free?.memory ?? have.memory, disk: free?.disk });
  }
  return [...rows.values()].filter(m => !args.machine || m.id === args.machine).slice(0, 60);
}

/** Who looks, and what he may do in which zone, so that the page offers nobody a button that would be refused. */
function whoOf(hub, view) {
  if (!view.owner && !view.person) return undefined;
  const { all, global, reach } = access(hub, view.owner ? local : view);
  return { person: view.as ?? view.person ?? "user", ...(view.as && { as: view.as }), rights: all ? { "*": 5 } : { "*": global, ...Object.fromEntries(reach) } };
}

function first(hub, args, view) {
  const past = Boolean(args.period);
  const boardTitle = hub.setting("boardTitle"), boardDescription = hub.setting("boardDescription");
  const snapshot = opening(hub, args, view);
  const halts = past ? [] : hub.read("halts", {}, view);
  const copies = past ? [] : hub.access ? hub.visibleLinks() : links(hub);
  const away = new Map(copies.filter(m => !m.online).map(m => [m.id, m.at]));
  const zones = snapshot.zones.map(z => {
    const home = hub.live?.helm || hub.zoneHome?.(z.id) || z.home ? homeOfRow(hub, z) : z.home;
    const row = home && home !== z.home ? { ...z, home } : z;
    return away.has(row.home) ? { ...row, asOf: away.get(row.home) } : row;
  });
  const collect = Boolean(hub.settings?.has("collect") && hub.setting("collect") && (view.owner || access(hub, view).global >= 5));
  return {
    ...(!past && view.owner && hub.modules.watch?.operationStatus(hub)),
    ...(boardTitle && { boardTitle }), ...(boardDescription && { boardDescription }), ...(collect && { collect }),
    v: 2, version: pkg.version, seq: hub.seq, now: hub.now(), heard: hub.heard?.(), owner: view.owner || undefined, machine: hub.ledger?.id ?? "here", board: hub.peer?.own?.generation?.board ?? (hub.ledger ?? hub.localLedger)?.name, who: whoOf(hub, view),
    range: rangeOf(hub, args), zone: args.zone, ...snapshot, zones,
    halts: halts.slice(0, 60), counts: { ...snapshot.counts, halts: halts.length },
    away: !past && !view.as && (view.owner || (view.person && view.name === view.person && view.trust !== "outside")) ? hub.modules.human.awayBounds(hub, view.person ?? "user") : null,
    machines: machinesOf(hub, args, view, copies), accounts: past ? undefined : hub.modules.allowance.accounts(hub, view),
    queue: past ? [] : hub.modules.dispatch.queue(hub), periods: periods(hub, view.owner)
  };
}

export const boot = {
  command: "page.boot", right: "see", say: "a bounded snapshot of this window and its stream position",
  about: { after: "Stream event cursor to start after", before: "Upper event sequence bound" },
  args: "--zone:zone --machine:machine --period --after --before:int", eg: ["swarm page boot --zone core"], run: first
};
