import { randomUUID } from "node:crypto";
import { fail } from "../../core/answer.mjs";
import { order, reviewEdges } from "./graph.mjs";

function snapshot(hub, site) {
  const rows = hub.store.all(`SELECT t.id, t.parent, t.zone, (SELECT json_group_array(e.needs) FROM edge e
    LEFT JOIN edge_ok o ON o.task=e.task AND o.needs=e.needs AND o.request=e.request
    WHERE e.task=t.id AND o.decided IS NOT 'no') AS refs
    FROM task t WHERE t.era IS NULL ORDER BY t.number`);
  return rows.map(({ refs, ...t }) => ({ ...t, needs: JSON.parse(refs), home: site?.homeOf("zone/" + t.zone) }));
}

function emit(hub, kind, row, zone) {
  hub.emit("edge." + kind, { by: "hub", zone, ref: "task/" + row.task, data: { request: row.request } });
}

export function connectEdges(hub, list) {
  const site = hub.live.helm;
  if (!list.length) return;
  const before = snapshot(hub, site), grouped = Map.groupBy(list, e => e.task);
  const after = before.map(t => ({ ...t, needs: [...new Set([...t.needs, ...(grouped.get(t.id) ?? []).map(e => e.needs)])] }));
  const incoming = hub.store.all("SELECT needs FROM edge_need").map(e => e.needs);
  const { lead, circle } = reviewEdges(before, after, incoming);
  if (circle) fail("state", "these would wait for each other: " + circle.join(" → "));
  const byId = new Map(after.map(t => [t.id, t]));
  for (const { task, needs, why = "" } of list) {
    const wait = byId.get(task);
    if (!wait || !byId.has(needs) && !/^N\d+$/.test(needs)) fail("missing", "there is no such task in this chapter");
    if (site && wait.home !== site.id) fail("usage", "only the home of the waiting task can add a dependency");
    const request = lead && site ? randomUUID() : null;
    const inserted = hub.store.run(`INSERT INTO edge(task,needs,why,state,request) VALUES(?,?,?,?,?)
      ON CONFLICT(task,needs) DO NOTHING`, task, needs, why, request ? "asked" : "valid", request);
    if (!inserted.changes) hub.store.run("UPDATE edge SET why=? WHERE task=? AND needs=?", why, task, needs);
    else if (request) emit(hub, "asked", { task, request }, wait.zone);
  }
}

const pending = `SELECT e.task,e.needs,e.request,a.zone AS waiting,b.zone AS prerequisite,
  m.request AS marked,o.decided,o.request AS inspected FROM edge e
  JOIN task a ON a.id=e.task JOIN task b ON b.id=e.needs
  LEFT JOIN edge_need m ON m.task=e.task AND m.needs=e.needs
  LEFT JOIN edge_ok o ON o.task=e.task AND o.needs=e.needs
  WHERE e.state='asked' AND e.request IS NOT NULL`;

const splitValid = `SELECT e.task,e.needs,e.request,a.zone AS waiting,b.zone AS prerequisite,
  m.request AS marked,m.zone AS markZone,o.decided,o.request AS inspected FROM edge e
  JOIN task a ON a.id=e.task JOIN task b ON b.id=e.needs
  LEFT JOIN edge_need m ON m.task=e.task AND m.needs=e.needs
  LEFT JOIN edge_ok o ON o.task=e.task AND o.needs=e.needs
  WHERE e.state='valid' AND a.era IS NULL AND b.era IS NULL`;

const inSubtree = (zone, moved) => Boolean(zone && moved && (zone === moved || zone.startsWith(moved + ".")));

export function reapplySplitEdges(hub, { movedZone } = {}) {
  const site = hub.live.helm;
  if (!site || hub.closing) return 0;
  const owns = zone => site.homeOf("zone/" + zone) === site.id;
  let reapplied = 0;
  for (const row of hub.store.all(splitValid)) {
    const waitHome = site.homeOf("zone/" + row.waiting), needHome = site.homeOf("zone/" + row.prerequisite);
    if (!waitHome || !needHome || waitHome === needHome) continue;
    const touched = movedZone && (inSubtree(row.waiting, movedZone) || inSubtree(row.prerequisite, movedZone));
    const confirmed = Boolean(row.request && row.marked === row.request && row.markZone === row.prerequisite
      && row.inspected === row.request && row.decided === "yes");
    if (confirmed && !touched) continue;
    if (!owns(row.waiting)) continue;
    const request = randomUUID();
    hub.store.run("UPDATE edge SET state='asked', request=? WHERE task=? AND needs=?", request, row.task, row.needs);
    emit(hub, "asked", { task: row.task, request }, row.waiting);
    reapplied++;
  }
  return reapplied;
}

export async function reconcile(hub, options = {}) {
  const site = hub.live.helm;
  if (!site || hub.closing) return;
  const owns = zone => site.homeOf("zone/" + zone) === site.id;
  const inspect = [];
  hub.tx(() => {
    reapplySplitEdges(hub, options);
    for (const mark of hub.store.all(`SELECT m.* FROM edge_need m WHERE NOT EXISTS
      (SELECT 1 FROM edge e WHERE e.needs=m.needs AND e.task=m.task AND e.request=m.request)`))
      if (owns(mark.zone)) hub.store.run("DELETE FROM edge_need WHERE task=? AND needs=?", mark.task, mark.needs);
    for (const row of hub.store.all(pending)) {
      const { task, needs, request, prerequisite, waiting } = row;
      if (row.marked !== request && owns(prerequisite)) {
        hub.store.run(`INSERT INTO edge_need(task,needs,zone,at,request) VALUES(?,?,?,?,?)
          ON CONFLICT(task,needs) DO UPDATE SET at=excluded.at, zone=excluded.zone, request=excluded.request`,
          task, needs, prerequisite ?? "", hub.now(), request);
        emit(hub, "marked", row, prerequisite);
      }
      if (row.inspected === request) {
        if (!owns(waiting)) continue;
        if (row.decided === "yes") hub.store.run("UPDATE edge SET state='valid' WHERE task=? AND needs=? AND request=?", task, needs, request);
        else hub.store.run("DELETE FROM edge WHERE task=? AND needs=? AND request=?", task, needs, request);
        emit(hub, row.decided === "yes" ? "valid" : "refused", row, waiting);
      } else if (site.id === site.lead() && row.marked === request) inspect.push(request);
    }
  });
  for (const request of inspect) {
    const started = hub.clock.steady();
    try {
      await site.propose(() => {
        const row = hub.store.get(pending + " AND e.request=?", request);
        if (!row || row.marked !== request || row.inspected === request) return;
        if (hub.clock.steady() - started >= 30000) fail("away", "the dependency review expired");
        const decision = order(snapshot(hub, site)).circle ? "no" : "yes";
        hub.store.run(`INSERT INTO edge_ok(task,needs,decided,at,request) VALUES(?,?,?,?,?)
          ON CONFLICT(task,needs) DO UPDATE SET decided=excluded.decided, at=excluded.at, request=excluded.request`,
          row.task, row.needs, decision, hub.now(), request);
        emit(hub, "decided", row, row.waiting);
      });
    } catch (error) {
      if (error?.code !== "away") throw error;
    }
  }
}
