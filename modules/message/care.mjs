import { chiefOf, leadOf } from "../../core/address.mjs";
import { issue, voice, atHome } from "../../core/mail.mjs";
import { lookup, scopeOfMessage } from "./types.mjs";

const hour = 3600000;
const letters = (hub, names, body, zone) => {
  for (const n of new Set(names)) if (n && n !== "hub" && n !== "@lead")
    hub.modules.message.tell(hub, n, body, { zone });
};

export const contextTokens = s => s?.used != null ? Number(s.used)
  : (s?.window && s?.context != null ? Math.round(Number(s.window) * Number(s.context) / 100) : 0);

export function leadersFor(hub, zone) {
  const out = [], seen = new Set();
  const add = name => { if (name && !seen.has(name)) { seen.add(name); out.push(name); } };
  for (let id = zone; id; id = id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : "") {
    add(chiefOf(hub, id)?.name);
  }
  add(leadOf(hub)?.name);
  add("user");
  return out;
}

export function escalateHuman(hub, m, reason) {
  if (!hub.modules.human?.raise) return;
  const zh = hub.settings?.has("userLanguage") && hub.setting("userLanguage") === "zh";
  hub.modules.human.raise(hub, {
    type: "news", source: "message/" + m.id, cause: "message.unanswered:" + m.id, zone: m.zone,
    title: zh ? `消息 #${m.id} 尚未收到答复` : `Message #${m.id} has no answer yet`,
    why: reason
  });
}

export function quiet(hub, row, readers) {
  if (!row.wakes || row.sender === "hub") return;
  const { sender, thread, zone, task } = row;
  const speaker = hub.tables.session.get(sender);
  if (!speaker || ["coord", "lead"].includes(speaker.role)) return;
  const db = hub.store;
  const parent = row.re && hub.tables.message.get(row.re);
  if (parent?.kind === "dialogue") {
    const last = db.value("SELECT sender FROM message WHERE re=? AND kind='answer' AND state='done' ORDER BY at DESC,id DESC LIMIT 1", parent.id);
    if (last === sender) row.wakes = null;
    return;
  }
  if (row.kind === "dialogue") return;
  const since = hub.now() - hour;
  const changed = task ? db.value("SELECT changed FROM task WHERE id=?", task) : 0;
  const reset = thread ? db.value(`SELECT max(m.at) FROM message m LEFT JOIN session s ON m.sender=s.name
    WHERE m.thread=? AND m.at>=? AND m.sender<>'hub' AND (s.name IS NULL OR s.role IN ('lead','coord'))`, thread, since) : 0;
  const from = Math.max(since, reset ?? 0, changed ?? 0);
  const wakes = "m.wakes IN ('true','1','\"working\"') AND m.kind<>'dialogue' AND NOT EXISTS (SELECT 1 FROM message p WHERE p.id IN (m.re, m.thread) AND p.kind='dialogue') AND m.state IN ('open','done') AND m.at>?";
  const n = (thread && db.value("SELECT count(*) FROM message m WHERE m.thread=? AND " + wakes, thread, from)) || 0;
  let pairCount = 0;
  for (const r of readers) {
    if (!hub.tables.session.get(r.name)) continue;
    const count = db.value(`SELECT count(*) FROM message m JOIN receipt r ON r.message=m.id
      WHERE ((m.sender=? AND r.reader=?) OR (m.sender=? AND r.reader=?)) AND ${wakes}`, sender, r.name, r.name, sender, from) ?? 0;
    if (count > pairCount) pairCount = count;
  }
  if (n < 12 && pairCount < 20) return;
  row.wakes = null;
  hub.count("message.quieted", 1, scopeOfMessage(hub, row));
  if (db.value("SELECT 1 FROM event WHERE kind='message.chatter' AND zone IS ? AND at>=?", zone, since)) return;
  const count = n >= 12 ? n : pairCount;
  const tokens = readers.reduce((sum, r) => sum + contextTokens(hub.tables.session.get(r.name)), 0);
  hub.emit("message.chatter", { by: sender, zone, class: "hang", code: "chatter", thing: "session/" + sender, level: 2, data: { code: "chatter", wakes: count, tokens } });
  letters(hub, [chiefOf(hub, zone)?.name], "Paused automatic wakes after " + count + " messages; estimated context " + tokens + " tokens.", zone);
}

function priority(row) {
  if (row.kind === "decision" || row.kind === "announcement" && row.state === "open") return 0;
  if (row.state === "open" && row.kind !== "announcement") return 1;
  if (row.kind === "answer" || row.kind === "result") return 2;
  return 3;
}

export function digest(items, force) {
  if (!force && items.length <= 12 && items.reduce((n, item) => n + item.lines.join("\n").length, 0) <= 4000) return items;
  let used = 0;
  const result = [], summaries = new Map();
  const sorted = [...items].sort((a,b) => priority(a.row) - priority(b.row) || a.row.at - b.row.at || a.row.id - b.row.id);
  for (const item of sorted) {
    const { row } = item, size = item.lines.join("\n").length;
    if (row.kind === "relay" || priority(row) < 3 && used + size <= 4000) {
      result.push(item);
      used += size;
    } else {
      const key = row.thread ?? row.id;
      if (!summaries.has(key)) summaries.set(key, { row, ids: [], preview: item.lines[row.replaces ? 1 : 0] });
      summaries.get(key).ids.push(row.id);
    }
  }
  for (const { row, ids, preview } of summaries.values())
    result.push({ row, ids, summary: (preview?.slice(0, 90) ?? "") + " (" + ids.length + ", " + row.state + ")" });
  return result;
}

export function circle(hub, start) {
  const visit = [start], prior = new Map([[start, null]]);
  for (const name of visit) {
    if (hub.tables.session.get(name)?.state !== "idle") continue;
    const rows = hub.store.all(`SELECT r.reader, r.message, m.data FROM message m JOIN receipt r ON m.id=r.message
      WHERE m.state='open' AND m.kind='question' AND m.sender=? AND r.via NOT IN ('raised','forwarded')
      AND NOT EXISTS (SELECT 1 FROM message a WHERE a.re=m.id AND a.sender=r.reader AND a.kind='answer' AND a.state='done')`, name);
    for (const [message, entries] of Map.groupBy(rows, r => r.message)) {
      const voiced = entries.map(r => r.reader).filter(reader => voice(hub, message, reader));
      if (!voiced.length) continue;
      const data = entries[0].data ? JSON.parse(entries[0].data) : {};
      const need = Math.max(1, Number(data.need ?? 1));
      const answered = hub.store.value("SELECT count(DISTINCT sender) FROM message WHERE re=? AND kind='answer' AND state='done' AND json_extract(plan,'$.late') IS NOT 1", message) ?? 0;
      const active = voiced.filter(reader => hub.tables.session.get(reader)?.state !== "idle").length;
      if (answered + active >= need) continue;
      for (const reader of voiced) {
        if (hub.tables.session.get(reader)?.state !== "idle") continue;
        if (reader === start) {
          const cycle = [];
          for (let at = name; at; at = prior.get(at)) cycle.unshift(at);
          return cycle;
        }
        if (!prior.has(reader)) { prior.set(reader, name); visit.push(reader); }
      }
    }
  }
  return [];
}

export function checkCircle(hub, name) {
  const names = circle(hub, name);
  if (!names.length) return;
  const zone = hub.tables.session.get(name)?.zone;
  const ref = "session/" + name;
  if (hub.store.value("SELECT 1 FROM event WHERE kind='message.waiting' AND ref=? AND at>=?", ref, hub.now() - hour)) return;
  hub.emit("message.waiting", { by: name, ref, zone, class: "hang", code: "waiting", thing: ref, level: 2, data: { code: "waiting", names } });
  letters(hub, [...names, chiefOf(hub, zone)?.name], names.join(" waits for ") + " waits for " + name + ". Please answer with what you know.", zone);
}

export function raise(hub, { message, reader }) {
  const m = hub.tables.message.get(message);
  if (!m || !atHome(hub, m)) return;
  const by = hub.store.value("SELECT [by] FROM unread WHERE message=? AND reader=?", message, reader);
  if (by == null || by > hub.now()) return;
  const plan = m.plan ?? {};
  const alerted = [...plan.alerted ?? [], reader];
  const raisedIndex = plan.raised?.indexOf(reader) ?? -1;
  if (raisedIndex >= 0 && raisedIndex < plan.raised.length - 1) {
    hub.store.run("UPDATE unread SET [by]=NULL WHERE message=? AND reader=?", m.id, reader);
    return hub.tables.message.set(m.id, { plan: { ...plan, alerted } });
  }
  if (plan.raisedAt != null && hub.now() - plan.raisedAt < 600_000) {
    hub.store.run("UPDATE unread SET [by]=? WHERE message=? AND reader=?", plan.raisedAt + 600_000, m.id, reader);
    return;
  }
  const levels = leadersFor(hub, hub.tables.session.get(reader)?.zone ?? m.zone);
  const target = levels.find(n => n && n !== m.sender && !plan.raised?.includes(n) &&
    !hub.store.value("SELECT 1 FROM receipt WHERE message=? AND reader=?", m.id, n));
  hub.store.run("UPDATE unread SET [by]=NULL WHERE message=? AND reader=?", m.id, reader);
  if (!target) return hub.tables.message.set(m.id, { plan: { ...plan, alerted } });
  const type = lookup(hub, m.kind, m.v);
  const raised = [...plan.raised ?? [], target];
  hub.tables.message.set(m.id, { plan: { ...plan, alerted, raised, raisedAt: hub.now() } });
  if (!type.is("vote") && !type.is("approval") && target !== "user") {
    issue(hub, m.id, [{ name: target, via: "raised" }]);
  } else {
    const body = "No hand-over of #" + m.id + " to " + reader + " yet.";
    letters(hub, [target], body, m.zone);
    if (target === "user") escalateHuman(hub, m, body);
  }
  letters(hub, [m.sender], reader + " has not received #" + m.id + "; notified " + target + ".", m.zone);
  hub.count("message.raised", 1, scopeOfMessage(hub, m));
}
