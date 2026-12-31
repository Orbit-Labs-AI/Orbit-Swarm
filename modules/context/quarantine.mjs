import { keeper } from "../../core/guard.mjs";
import { changes } from "./merge.mjs";
import { address } from "./version.mjs";
import { absent, atPlace, recount, where } from "./read.mjs";
import { resume } from "./write.mjs";

function held(hub, key) {
  const loc = address(key);
  const a = atPlace(hub, loc);
  if (!a) return;
  return hub.store.get("SELECT * FROM version WHERE entry=? AND n=? AND cause='guard' AND state='beside'", a.id, loc.n);
}

function quarantine(hub, entry, n, why) {
  const a = hub.tables.artifact.get(entry);
  if (!a) return;
  const v = hub.store.get("SELECT * FROM version WHERE entry=? AND n=?", entry, n);
  if (!v || v.cause === "guard") return;
  const since = v.ended ?? v.at;
  const previous = hub.store.get(`SELECT * FROM version WHERE entry=? AND state='head' AND cause IS NOT 'guard'
    AND (coalesce(ended,at),n)<(?,?) AND digest IS NOT NULL AND erased IS NULL AND thin IS NULL
    ORDER BY coalesce(ended,at) DESC,n DESC LIMIT 1`, entry, since, n);
  hub.store.run(`UPDATE version SET state='beside',cause='guard',said=? WHERE entry=? AND
    (n=? OR state='head' AND (coalesce(ended,at),n)>=(?,?) OR went IN
      (SELECT n FROM version WHERE entry=? AND (coalesce(ended,at),n)>=(?,?)))`, why, entry, n, since, n, entry, since, n);
  const next = previous ? hub.store.value("SELECT max(n)+1 FROM version WHERE entry=?", entry) : 0;
  if (previous) hub.store.run(`INSERT INTO version(entry,n,state,base,kind,v,extension,digest,bytes,data,origin,"by",task,why,at,binary)
    SELECT entry,?,'head',n,kind,v,extension,digest,bytes,data,origin,'hub',task,?,?,binary FROM version WHERE entry=? AND n=?`,
    next, why, hub.now(), entry, previous.n);
  hub.tables.artifact.set(entry, { version: next,
    by: "hub", at: hub.now(), digest: previous?.digest ?? null, bytes: previous?.bytes ?? null, data: JSON.parse(previous?.data ?? "null"),
    body: null, why });
  recount(hub, entry);
  hub.emit("context.changed", { ref: "artifact/" + entry, zone: a.zone, by: "hub",
    data: { path: where(a), type: a.kind, version: next, before: a.version, task: a.task } });
}

export function back(hub, place, n, why) {
  const batch = place.batch;
  if (batch) {
    for (const row of hub.store.all("SELECT entry,min(n) n FROM version WHERE batch=? GROUP BY entry", batch))
      quarantine(hub, row.entry, row.n, n);
  } else {
    const a = atPlace(hub, address(place)) ?? absent();
    const group = hub.store.value("SELECT batch FROM version WHERE entry=? AND n=?", a.id, n);
    if (group) back(hub, { batch: group }, why);
    else quarantine(hub, a.id, n, why);
  }
}

export const guardJobs = {
  "context.release": {
    died: "repeat", limit: 30000, tries: 3,
    async run(hub, { data: { key, digest, judge, remark, holder } }) {
      const v = held(hub, key);
      if (!v || v.digest !== digest) return;
      const a = hub.tables.artifact.get(v.entry), session = hub.tables.session.get(v.by);
      const person = session ? session.person || "user" : v.by;
      const ended = session && (session.ended != null || session.state === "closed");
      const caller = { name: ended ? person : v.by, person, zone: a.zone, trust: "swarm", end: ended ? undefined : session?.end };
      const apply = await resume(hub, { ...v, data: JSON.parse(v.data ?? "{}") }, caller, judge, holder, remark);
      return apply;
    },
    done(hub, { data }, apply) {
      try { return apply?.(); } finally { hub.objects.free(data.holder); }
    },
    failed(hub, { data }) { hub.objects.free(data.holder); }
  }
};

keeper("file", {
  text(hub, key) {
    const loc = address(key), a = atPlace(hub, loc);
    const v = a && hub.store.get("SELECT digest,binary FROM version WHERE entry=? AND n=? AND erased IS NULL AND thin IS NULL", a.id, loc.n);
    return v?.digest && !v.binary ? hub.objects.review(v.digest)?.toString() ?? null : null;
  },
  head(hub, key) {
    const a = atPlace(hub, address(key));
    return a ? a.version : null;
  },
  diff(hub, key) {
    const loc = address(key), a = atPlace(hub, loc);
    if (!a || !loc.n || a.version === loc.n) return null;
    const oldV = hub.store.get("SELECT digest,binary FROM version WHERE entry=? AND n=? AND erased IS NULL AND thin IS NULL", a.id, loc.n);
    const curV = hub.store.get("SELECT digest,binary FROM version WHERE entry=? AND n=? AND erased IS NULL AND thin IS NULL", a.id, a.version);
    if (!oldV?.digest || !curV?.digest || oldV.binary || curV.binary) return `@${loc.n} -> @${a.version}`;
    const before = (hub.objects.review(oldV.digest)?.toString() ?? "").split(/\r?\n/);
    const after = (hub.objects.review(curV.digest)?.toString() ?? "").split(/\r?\n/);
    const delta = changes(before, after);
    if (!delta?.length) return `@${loc.n} -> @${a.version}`;
    return `@${loc.n} -> @${a.version}\n` + delta.slice(0, 6).map(h => [
      `@@ -${h.from + 1} +${h.from + 1} @@`,
      ...before.slice(h.from, h.to).map(l => "- " + l),
      ...h.put.map(l => "+ " + l)
    ].join("\n")).join("\n");
  },
  release(hub, key, judge, remark) {
    const v = held(hub, key) ?? absent(), id = v.entry + "/" + v.n;
    return hub.order("context.release", { key: id, side: String(v.entry), ref: "artifact/" + v.entry,
      data: { key, digest: v.digest, judge, ...(remark ? { remark } : {}), holder: "job/context/" + id } });
  },
  drop(hub, key, judge, why) {
    const v = held(hub, key) ?? absent();
    const rows = v.batch ? hub.store.all("SELECT entry,n FROM version WHERE batch=? AND state='beside'", v.batch) : [v];
    for (const { entry, n } of rows) {
      hub.store.run("UPDATE version SET state='declined',judge=?,ended=?,said=? WHERE entry=? AND n=?", judge, hub.now(), why, entry, n);
      recount(hub, entry);
    }
  },
  back(hub, key, why, { exact = false } = {}) {
    const loc = address(key), { n } = loc;
    if (exact) {
      const a = atPlace(hub, loc);
      const changed = a?.version !== n || hub.store.value(`SELECT 1 FROM version v JOIN artifact a ON a.id=v.entry
        WHERE v.batch=(SELECT batch FROM version WHERE entry=? AND n=?) AND v.state='head' AND a.version!=v.n`, a.id, n);
      if (changed) throw Object.assign(new Error("a newer version needs a human review"), { code: "clash" });
    }
    return back(hub, key, n, why);
  }
});
