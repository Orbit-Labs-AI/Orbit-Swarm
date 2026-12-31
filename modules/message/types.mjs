import { fail } from "../../core/answer.mjs";
import { voice } from "../../core/mail.mjs";
import { board, get } from "../type.mjs";
import { parseName } from "../type/registry.mjs";
import { defaultsOf, givenData, matchesOf } from "../type/try.mjs";
import { factsAt, next, outcome, rulesOf } from "./flow.mjs";

export { rulesOf };

export const addressed = (hub, id) => hub.store.all(`SELECT reader AS name,via,instead FROM receipt WHERE message=?
  AND coalesce(via,'') NOT IN ('raised','forwarded')
  AND NOT EXISTS (SELECT 1 FROM receipt n WHERE n.message=? AND n.instead=receipt.reader)`, id, id);

function heldRole(hub, name, place, role, at) {
  if (!name || !role || !place) return false;
  const inPlace = z => place === "*" ? Boolean(z) : z === place || z?.startsWith(place + ".");
  const rows = hub.modules?.post?.posts
    ? hub.modules.post.posts(hub, name, { lineage: true, ended: true })
    : hub.tables?.post ? hub.tables.post.all("WHERE session=?", name) : [];
  if (rows.length) {
    return rows.some(p =>
      ["held", "leaving", "ended"].includes(p.state) && p.refused == null &&
      p.role === role && inPlace(p.zone) && (at == null || p.ended == null || p.ended >= at)
    );
  }
  const s = hub.tables?.session?.get(name);
  return Boolean(s && s.role === role && inPlace(s.zone));
}

export function capacity(hub, via, reader, at) {
  const address = via?.replace(/^@/, "");
  if (!address) return "none";
  if (address === "all" || address.endsWith("/*")) return "all";
  if (address === "lead") return "lead";
  const [place, role] = address.split("/");
  if (place !== "*" && !hub.tables.zone.get(place)) return "none";
  if (!role) return "lead";
  if (!reader || heldRole(hub, reader, place, role, at)) return role;
  const s = hub.tables?.session?.get(reader);
  const chief = hub.tables?.zone?.get(place)?.chief;
  if (chief === reader || (hub.modules?.post?.standIn && place !== "*" && hub.modules.post.standIn(hub, place)?.name === reader) ||
      s?.role === "lead" || s?.role === "coord") return "lead";
  return s?.role ?? "none";
}

function simulateMessage(type, { m, replies, readers, voices, itemType, defaults }) {
  const given = givenData(m.data, itemType, type, defaults);
  let data;
  try { data = type.fill(given, { readers: readers.length, now: m.at }); }
  catch (error) {
    if (error.code === "content") return { state: "refused", why: error.message, result: null };
    throw error;
  }
  const typeDue = type.take("due"), bound = typeDue != null ? m.at + typeDue : undefined;
  const simDue = m.due != null && bound != null ? Math.min(m.due, bound) : m.due ?? bound ?? null;
  const simM = { ...m, state: "open", data, due: simDue };
  const rules = rulesOf(type);
  const who = voices ? name => voices.get(name) ?? ((rules.anyone || rules.back === "often" && name === m.sender) ? name : undefined) : undefined;
  const check = (prefix, at) => {
    const facts = factsAt(type, simM, readers, prefix, at, { who });
    const step = next(simM, facts, at);
    return { facts, step };
  };
  let cur = check([], m.at);
  if (cur.step.do === "close") return { state: "closed", why: cur.step.why, result: outcome(cur.facts) };
  for (let k = 1; k <= replies.length; k++) {
    const t = replies[k - 1].at, prefix = replies.slice(0, k - 1);
    for (let w = 0; w < 8 && cur.step.do === "wait" && cur.step.wake != null && cur.step.wake < t && (simDue == null || cur.step.wake < simDue); w++) {
      cur = check(prefix, cur.step.wake);
      if (cur.step.do === "close") return { state: "closed", why: cur.step.why, result: outcome(cur.facts) };
    }
    if (simDue != null && t >= simDue) {
      const atDue = check(prefix, simDue);
      if (atDue.step.do === "close") return { state: "closed", why: atDue.step.why, result: outcome(atDue.facts) };
    }
    cur = check(replies.slice(0, k), t);
    if (cur.step.do === "close") return { state: "closed", why: cur.step.why, result: outcome(cur.facts) };
  }
  for (let w = 0; w < 8 && cur.step.do === "wait" && cur.step.wake != null && (simDue == null || cur.step.wake < simDue); w++) {
    cur = check(replies, cur.step.wake);
    if (cur.step.do === "close") return { state: "closed", why: cur.step.why, result: outcome(cur.facts) };
  }
  if (simDue != null) {
    const atDue = check(replies, simDue);
    if (atDue.step.do === "close") return { state: "closed", why: atDue.step.why, result: outcome(atDue.facts) };
  }
  return { state: "open", why: null, result: null };
}

function* replayMessages(window, { type, of, since, limit = 1001 }) {
  if (!window.tables?.message) return;
  const candidateLine = type.take("way") === "line";
  let yielded = 0, beforeAt = null, beforeId = null;
  for (;;) {
    const batch = window.tables.message.all(
      `WHERE state='done' AND era IS NULL AND kind<>'answer'
        AND (? IS NULL OR at >= ?)
        AND (? IS NULL OR at < ? OR (at = ? AND id < ?))
        ORDER BY at DESC, id DESC LIMIT 200`,
      since ?? null, since ?? null, beforeAt, beforeAt, beforeAt, beforeId
    );
    if (!batch.length) return;
    for (const m of batch) {
      beforeAt = m.at;
      beforeId = m.id;
      let itemType;
      try { itemType = get(window, "message", m.kind, m.v ?? undefined, { zone: m.zone ?? undefined }); }
      catch { continue; }
      if (itemType.aside || !matchesOf("message", itemType, of)) continue;
      if (candidateLine || itemType.take("way") === "line" || m.plan?.route) {
        yield { what: "message/" + m.id, skipped: true };
        continue;
      }
      const readers = addressed(window, m.id).map(r => ({ ...r, as: capacity(window, r.via, r.name, m.at) }));
      const replies = window.tables.message.all("WHERE re=? AND state='done' ORDER BY at,machine,id", m.id)
        .filter(row => row.kind === "answer" && !row.plan?.late && !window.store.value(
          "SELECT 1 FROM message WHERE replaces=? AND state IN ('done','open')", row.id));
      const voices = new Map();
      for (const r of replies) if (!voices.has(r.sender)) voices.set(r.sender, voice(window, m.id, r.sender));
      const defaults = defaultsOf(itemType, { readers: readers.length, now: m.at });
      const row = { what: "message/" + m.id, m, replies, readers, voices, itemType, defaults };
      yield { ...row, before: simulateMessage(itemType, row) };
      if (++yielded >= limit) return;
    }
    if (batch.length < 200) return;
  }
}

export const openQuestion = "kind = 'question' AND state IS 'open' AND answered IS NULL";
export const kinds = ["note","question","answer","decision","result","notice","announcement","vote","approval","relay","dialogue"];
const forms = ["one","several","role","zone","all","relay","dialogue","plan"];
export const counters = [
  ...[...kinds,"own"].flatMap(k => ["sent","answered","expired"].map(op => "message." + op + "." + k)),
  ...forms.map(k => "message.form." + k),
  "message.repeated", "message.raised", "message.quieted", "message.replaced", "message.erased",
  "plan.round", "plan.skipped", "relay.missing", "dialogue.agreed"
];

export function count(hub, op, kind, n = 1, scope) {
  const key = kind ? "message." + op + "." + (kinds.includes(kind) ? kind : "own") : op;
  hub.after(() => hub.count(key, n, scope));
}

export function scopeOfMessage(hub, m) {
  const task = m?.task && hub.tables.task?.get?.(m.task);
  return { zone: m?.zone, private: Boolean(task && (task.private || task.spec?.private)) };
}

export function form(m) {
  if (m.plan?.parent || m.plan?.when || m.plan?.at) return "plan";
  if (m.plan?.route) return "relay";
  if (m.kind === "dialogue") return "dialogue";
  if (m.to.includes("all")) return "all";
  if (m.to.some(a => a.endsWith("/*"))) return "zone";
  if (m.to.some(a => a.includes("/"))) return "role";
  return m.to.length > 1 ? "several" : "one";
}

export function types(hub) {
  if (board(hub, "message")) return;
  board(hub, "message", {
    folder: new URL("../../types/message/", import.meta.url),
    title: "Messages", zh: "消息",
    reserved: ["id", "by", "at", "text", "as"],
    keys: {
      to: { type: "list", each: { type: "address" }, max: 32, order: "free", about: "who gets it when the sender names nobody" },
      may: { type: "one", choices: ["say", "work", "lead", "admin", "hub"], order: "up", value: "say", about: "the right the sender needs; hub: only the hub itself" },
      anyone: { type: "flag", order: "off", value: false, about: "an answer counts although its author did not get the message" },
      late: { type: "flag", order: "off", value: false, about: "whoever joins before it closes gets it too" },
      at: { type: "time", order: "free", about: "when it goes out" },
      when: { type: "rule", order: "free", gives: "flag", about: "it goes out once this holds" },
      every: { type: "span", min: "1m", order: "more", about: "it comes back after this span" },
      until: { type: "rule", order: "free", gives: "flag", about: "no further round once this holds" },
      most: { type: "number", min: 1, max: 1000, order: "less", value: 24, about: "rounds at the most" },
      way: { type: "one", choices: ["all", "line"], order: "part", value: "all", about: "to everybody at once, or one station after the other" },
      wait: { type: "span", min: "1m", max: "7d", order: "less", value: "30m", about: "how long a station has" },
      back: { type: "one", choices: ["often", "once", "none"], order: "up", value: "none", about: "every reply goes to all others; the last one of each reader counts; no reply is expected" },
      reply: { type: "fields", order: "fields", about: "fields that an answer carries" },
      wakes: { type: "one", choices: ["yes", "working", "no"], order: "up", value: "no", about: "it reaches everybody at once, only those who are at work, or nobody before their next step; " + "`true`" + " and " + "`false`" + " mean yes and no" },
      remind: { type: "span", min: "5m", order: "more", about: "after this span it asks the silent ones once more" },
      closes: { type: "rule", order: "free", gives: "flag", about: "it closes once this holds" },
      due: { type: "span", min: "1m", max: "30d", order: "less", value: "1d", about: "it closes at the latest after this span" },
      result: { type: "rules", order: "adds", about: "named values, computed when it closes" },
      tells: { type: "one", choices: ["all", "sender"], order: "up", value: "sender", about: "who hears the result" },
      sky: { type: "parts", parts: { tone: { type: "one", choices: ["ai", "good", "warn", "bad"] }, way: { type: "one", choices: ["each", "station", "return", "stay"] } }, order: "free", about: "its light on the Overview" }
    },
    facts: {
      readers: "number", people: "number", round: "number", station: "number", stations: "number", skipped: { list: "text" },
      replies: { list: { parts: { id: "number", by: "text", at: "number", text: "text", as: "text" } } },
      done: "number", at: "number", due: "number", result: { parts: "any" }, task: { parts: "any" }
    },
    replay: replayMessages,
    simulate: simulateMessage,
    why: (window, id) => {
      const item = window.waitsOf ? window.waitsOf(id) : window.modules.message.explain(window, id, undefined, window);
      return item && { ...item, can: ref => {
        try {
          if (ref.startsWith("check/")) return Boolean(window.tables.checks?.get(Number(ref.slice(6))));
          if (ref.startsWith("artifact/")) {
            const a = window.tables.artifact?.get(Number(ref.slice(9)));
            return Boolean(a && !a.era && (!a.held || window.owner) && (a.version !== 0 || a.beside > 0));
          }
          return Boolean(window.row(ref));
        } catch (error) { if ([403, 404].includes(error.status)) return false; throw error; }
      } };
    },
    public: {
      M: {
        kind: { parts: { result: { parts: "any" }, state: "text", round: "number", type: "text" } },
        read(window, id) {
          const row = window.tables.message.get(id);
          return { ref: "message/" + id, values: row && { state: row.state, round: row.round, type: row.kind, result: row.result } };
        }
      }
    }
  });
}

export function lookup(hub, id, version, zone) {
  types(hub);
  const type = get(hub, "message", id, version, { zone });
  if (type.aside) fail("state", type.aside);
  return type;
}

/** The name under which messages of a type stand: an own one with the zone that made it. */
export const kindOf = ({ scope, id }) => scope ? scope + ":" + id : id;

/** Turns names of types, as somebody writes them in ZONE, into the names under which messages stand. A type that was dropped still finds the messages it left. */
export function kindsOf(hub, names, zone) {
  return names && [names].flat().map(name => {
    try { return kindOf(get(hub, "message", name, undefined, { zone, read: true })); }
    catch (error) {
      const kept = kindOf(parseName(name, "message"));
      if (["missing", "old"].includes(error.code) && hub.tables.message.all("WHERE kind=? LIMIT 1", kept).length) return kept;
      throw error;
    }
  });
}


