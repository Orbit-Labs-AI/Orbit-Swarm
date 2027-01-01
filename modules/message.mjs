import { fail, page as paginate, rowLimit } from "../core/answer.mjs";
import { admit, arrived, deliver, frame, issue, mailbox, mark, pass, passPost, resume, screened, standing, wait, waiting, unread, unreadInfo } from "../core/mail.mjs";
import { derived, pendingMail, sql, tables, times as mailTimes } from "../core/mail-store.mjs";
import { addresses, destinations, granted, parse as parseAddress, route } from "../core/address.mjs";
import { chief, leads } from "../core/hub.mjs";
import { clock } from "../core/text.mjs";
import { pendingReview } from "../core/call.mjs";
import { safeMessage } from "../core/guard.mjs";
import { leaving } from "../core/leaving.mjs";
import { sets } from "../core/usage.mjs";
import { pageSize, remember, scope } from "./view.mjs";
import { types, lookup, kinds as KINDS, kindsOf, counters, openQuestion } from "./message/types.mjs";
import { asNumber, drop, reviewGuest, late, local, owns, pins, readable, release, rendered, requireMessage, send, tell, visible } from "./message/send.mjs";
import { decide, erase } from "./message/decisions.mjs";
import { checkCircle, circle, digest, raise } from "./message/care.mjs";
import { bind, condition, explain, relayBook, step } from "./message/engine.mjs";

export { arrived, bind, decide, deliver, send, send as post, tell, drop, release };
const HOUR = 3600000;
export { KINDS };

const header = (m, lang) => {
  const zh = lang === "zh";
  const done = m.type === "question" && m.state === "done"
    ? (m.replied ? (zh ? "（已答复）" : " (answered)") : (zh ? "（已结束）" : " (closed)"))
    : "";
  return `[#${m.id}] from ${m.from}${m.origin === 1 ? " (has read outside texts)" : ""}${m.type === "note" ? "" : ", " + m.type + done}`;
};
const quote = body => JSON.stringify(body ?? "").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
const asText = (m, lang) => `${header(m, lang)}${m.re ? `, about #${m.re}` : ""}: ${quote(m.text)}`
  + (m.flag ? `\n${m.flag}` : "")
  + (m.type === "question" && m.state === "open" ? `\n(swarm answer ${m.id} "…")` : "");
const mailOrder = hub => hub.ledger ? "at, machine, id" : "id";

function letters(hub, rows, name, force) {
  const items = rows.map(row => {
    const lines = [rendered(row)?.replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n") ?? ""];
    if (row.replaces) lines.unshift("replaces #" + row.replaces);
    if (row.plan?.route) {
      const book = row.plan.book;
      const parts = book ? book.parts.map(id => hub.tables.message.get(id)) :
        hub.tables.message.all("WHERE re=? AND kind='answer' AND state='done' ORDER BY at,machine,id", row.id);
      if (book) lines.push("All parts: " + book.ref);
      for (const part of parts) if (part?.state === "done") {
        const heading = "#" + part.id + " " + part.sender + " " + clock(part.at);
        lines.push(book && part !== parts.at(-1) ? heading : heading + ": " + rendered(part));
      }
    }
    if (row.data?.options) lines.push("options: " + row.data.options.join(", "));
    if (row.files?.length) lines.push("files: " + row.files.join(", "));
    if (row.flag) lines.push(safeMessage(row.flag));
    const choice = ["approval", "vote"].includes(row.kind) ? " --choice CHOICE" : "";
    const action = row.state === "open" && row.kind !== "announcement" || choice
      ? "swarm answer " + row.id + choice + ' "why"' : undefined;
    return { row, lines, action };
  });
  return digest(items, force);
}

function talk(hub, args) {
  const { period, from = period ? 0 : hub.now() - HOUR, to = period ? Number.MAX_SAFE_INTEGER : hub.now() + 1 } = args;
  function interval(start, index) {
    const { where, values } = scope("messages", { ...args, from:start, to });
    // For live traffic seek by time, not by the entire chapter. Questions have a partial index.
    if (!period) {
      where[0] = "era IS NULL";
      values.shift();
    }
    const source = period || hub.access ? "message" : "message INDEXED BY " + index;
    return { filter:source + " WHERE " + where.join(" AND "), values };
  }
  const { filter, values } = interval(from,"message_at");
  const times = hub.store.get(`SELECT json_group_array(handed) FILTER (WHERE handed IS NOT NULL) AS handed,
      json_group_array(read) FILTER (WHERE read IS NOT NULL) AS read
    FROM (
      SELECT coalesce(min(s.handed),r.handed)-coalesce(r.sent,m.at) AS handed,
        coalesce(min(s.read),r.read)-coalesce(r.sent,m.at) AS read
      FROM (SELECT id,at FROM ${filter}) m
      CROSS JOIN receipt r ON r.message=m.id
      LEFT JOIN seen s ON s.message=m.id AND s.reader=r.reader
      GROUP BY m.id,r.reader
    )`, ...values);
  const lag = key => {
    const list = Float64Array.from(JSON.parse(times[key])).sort();
    return { half: list[Math.floor(list.length / 2)] ?? null, most: list[Math.floor(list.length * 0.95)] ?? null };
  };
  const asked = interval(args.from ?? (period ? 0 : hub.now() - 24 * HOUR),"message_pending_questions");
  const open = hub.store.value(`SELECT count(*) FROM ${asked.filter} AND ${openQuestion}`, ...asked.values);
  const sent = hub.store.value(`SELECT count(*) FROM ${filter}`, ...values);
  return { sent, handed: lag("handed"), read: lag("read"), open };
}

const receipts = (hub, id) => hub.store.all(`SELECT reader, handed, read FROM ${mailTimes} WHERE message = ?`, id);
function batchMeta(hub, list, caller) {
  if (!list.length) return null;
  const ids = list.map(m => m.id), placeholders = ids.map(() => "?").join(",");
  const replaced = new Map(), valueRows = ids.map(() => "(?)").join(",");
  for (const r of hub.store.all(`WITH ids(id) AS (VALUES ${valueRows})
    SELECT m.replaces, m.id FROM ids CROSS JOIN message m
    ON m.replaces = ids.id AND m.replaces IS NOT NULL AND m.state IN ('done','open')`, ...ids)) {
    if (!replaced.has(r.replaces)) replaced.set(r.replaces, r.id);
  }
  const counts = new Map();
  for (const r of hub.store.all(`SELECT r.message, count(*) AS readers,
      sum(CASE WHEN r.handed IS NOT NULL OR EXISTS (SELECT 1 FROM seen s WHERE s.message=r.message AND s.reader=r.reader AND s.handed IS NOT NULL) THEN 1 ELSE 0 END) AS handed,
      sum(CASE WHEN r.read IS NOT NULL OR EXISTS (SELECT 1 FROM seen s WHERE s.message=r.message AND s.reader=r.reader AND s.read IS NOT NULL) THEN 1 ELSE 0 END) AS read
    FROM receipt r WHERE r.message IN (${placeholders}) GROUP BY r.message`, ...ids)) {
    counts.set(r.message, r);
  }
  const replied = new Map();
  for (const r of hub.store.all(`SELECT re, count(DISTINCT sender) AS n FROM message
    WHERE re IN (${placeholders}) AND kind='answer' AND state='done' AND json_extract(plan,'$.late') IS NOT 1
    GROUP BY re`, ...ids)) {
    replied.set(r.re, r.n);
  }
  let models = null;
  if (!caller.name) {
    const senders = [...new Set(list.map(m => m.sender))];
    models = new Map();
    for (const r of hub.store.all(`SELECT name, model FROM session WHERE name IN (${senders.map(() => "?").join(",")})`, ...senders)) {
      models.set(r.name, r.model);
    }
  }
  return { replaced, counts, replied, models };
}
function rowOf(hub, m, view = {}, batch = null, knownReader = null) {
  const caller = view.caller ?? view;
  const checkCaller = caller.name || caller.owner === false ? caller : undefined;
  if (batch && knownReader && checkCaller && checkCaller.name === knownReader && m &&
      m.state !== "held" && m.state !== "dropped" && !batch.replaced.has(m.id) && !(checkCaller.name === "guest" && !m.zone)) {
    m = screened(hub, m);
  } else {
    m = readable(hub, m, checkCaller);
  }
  if (!m) return;
  const { held, text, end, plan, wake, hub: writer, ...rest } = m;
  const hidden = held && !view.owner;
  let readers, handed, read, replaced, replied, model;
  if (batch) {
    const c = batch.counts.get(m.id);
    readers = c?.readers ?? 0;
    handed = c?.handed ?? 0;
    read = c?.read ?? 0;
    replaced = batch.replaced.get(m.id);
    replied = batch.replied.get(m.id) ?? 0;
    model = caller.name ? undefined : batch.models?.get(m.sender);
  } else {
    const got = receipts(hub, m.id);
    readers = got.length;
    handed = got.filter(r => r.handed != null).length;
    read = got.filter(r => r.read != null).length;
    replaced = hub.store.value("SELECT id FROM message WHERE replaces=? AND state IN ('done','open')", m.id);
    replied = hub.store.value("SELECT count(DISTINCT sender) FROM message WHERE re=? AND kind='answer' AND state='done' AND json_extract(plan,'$.late') IS NOT 1", m.id);
    model = caller.name ? undefined : hub.store.value("SELECT model FROM session WHERE name=?", m.sender);
  }
  const options = plan && Object.fromEntries(["at","when","until","every","most","next","since","reminded","skipped","why"].filter(k => plan[k] != null).map(k => [k,plan[k]]));
  const guest = caller?.person === "guest" || caller?.name === "guest";
  let shownText = hidden ? null : rendered(m);
  if (guest && typeof shownText === "string") {
    const scrubbed = "access" in hub
      ? hub.scrubGuest(shownText, { zone: m.zone, task: m.task })
      : leaving(hub, { text: shownText, to: "guest", by: caller, zone: m.zone, task: m.task });
    if (scrubbed.action === "refuse") return;
    shownText = scrubbed.text;
  }
  const row = { ...rest, ...(guest && { files: undefined }), type: m.kind, from: m.sender, plan: options, replaced, end: caller.name === m.sender ? end : undefined,
    urgent: m.urgent ? true : undefined, text: shownText, length: hidden ? text?.length : undefined,
    model, readers, handed, read, replied };
  if (!caller.name) return row;
  const { sender, kind, model: _model, answered, era, length, ...publicRow } = row;
  publicRow.to = m.to.map(a => a.startsWith("@") ? a : "@" + a);
  return Object.fromEntries(Object.entries(publicRow).filter(([, value]) => value != null));
}
function rowsOf(hub, list, view, knownReader = null) {
  if (!list.length) return [];
  const batch = batchMeta(hub, list, view.caller ?? view);
  return list.map(m => rowOf(hub, m, view, batch, knownReader)).filter(Boolean);
}

function home(hub, args, caller) {
  const m = requireMessage(hub, args.replaces ?? args.n, caller);
  return hub.ledger.writer("message", m);
}

function sendTo(hub, args, caller) {
  if (args.replaces) return home(hub, args, caller);
  if (args.at == null && !args.when && !args.every) return hub.ledger.name;
  const { addresses } = destinations(args.to, args.text);
  if (addresses.length === 1 && addresses[0] === "@me") return hub.ledger.name;
  const zone = args.zone ?? (args.task && hub.tables.task.get(args.task)?.zone) ?? caller.zone;
  return zone ? hub.live.helm?.writer?.(zone, hub.ledger.vector()) ?? hub.ledger.homeOf(zone)?.hub : hub.ledger.name;
}

export function messagePlace(args, caller, window) {
  if (!window?.tables) return args.zone;
  const zones = new Set();
  if (args.zone) zones.add(args.zone);
  const ref = args.replaces ?? args.re ?? args.n;
  if (ref != null) {
    const z = window.tables.message?.get(asNumber(ref))?.zone;
    if (z) zones.add(z);
  }
  if (args.task) {
    const z = window.tables.task?.get(args.task)?.zone;
    if (z) zones.add(z);
  }
  const text = typeof args.text === "string" && args.text !== "-" ? args.text : "";
  for (const via of destinations(args.to, text).addresses) {
    let parsed;
    try { parsed = parseAddress(via); }
    catch { continue; }
    if (parsed.zone) {
      const z = parsed.zone === "here" ? caller?.zone : parsed.zone;
      if (z && z !== "*" && window.tables.zone?.get(z)) zones.add(z);
    } else if (parsed.task != null) {
      const z = window.tables.task?.first("WHERE number = ?", parsed.task)?.zone;
      if (z) zones.add(z);
    } else if (parsed.name) {
      if (parsed.name === "here") { if (caller?.zone) zones.add(caller.zone); }
      else if (window.tables.zone?.get(parsed.name)) zones.add(parsed.name);
      else {
        let s = window.tables.session?.get(parsed.name);
        const seen = new Set();
        while (s?.after && !seen.has(s.name)) { seen.add(s.name); s = window.tables.session.get(s.after) ?? s; }
        if (s?.zone) zones.add(s.zone);
      }
    }
  }
  return zones.size ? [...zones] : undefined;
}

function sending(kind, say, args, example, about) {
  return { say, args, ...(about && { about }), boards: { type: "message" }, eg: [example], skill: "swarm-message", at: sendTo,
    ...(kind !== "answer" && { place: messagePlace }), right: kind === "answer" ? "see" : "say", later: true, holds: true,
    tool: ["note", "question", "answer"].includes(kind),
    run(hub, args, from) {
      const type = kind ?? args.type;
      const text = args.text === "-" ? from.stdin : args.text;
      const to = args.all ? ["@all"] : args.to;
      const sent = send(hub, { ...args, type, re: args.n ?? args.re, text, to, from, preview:from.dry });
      return sent[pendingReview] || from.json || from.dry ? sent : sent.say;
    }
  };
}

const endOf = who => who.end ?? who.page ?? who.device ?? who.name;

function marks(hub, emitted, caller) {
  const ids = emitted.flat().flatMap(m => m.fullIds ?? (m.text == null ? [] : [m.id]));
  arrived(hub, caller.name, ids, endOf(caller));
}

/** What a list of messages can be cut down by. Several types at once, and also one that has been dropped: its messages are still there. */
const LISTED = sets.FILTERS.replace("--type:type", "--type:text,"), TYPES = "One type or several, with commas.";
const mailReads = {
  inbox: {
    command: "inbox", right: "see", tool: true, marks, eg: ["swarm inbox --open"], skill: "swarm-message", args: LISTED + " --open? --planned? --digest?",
    about: { type: TYPES, open: "Show unread messages and open questions waiting for you", digest: "Return a compact digest of waiting messages" },
    say: "the last messages to you; --open shows unread mail and open questions",
    words: (rows, lang) => (Array.isArray(rows) ? rows.map(m => asText(m, lang)).join("\n\n") : rows.text) || (lang === "zh" ? "暂无消息。" : "nothing"),
    run(hub, { last = 10, ...args }, view) {
      const caller = view.caller ?? view, { name } = caller;
      if (args.digest) return frame(hub, waiting(hub, name, true), name, true);
      const scope = args.planned ? { state: "planned", agent: name } : { reader: name };
      return message.reads.messages.run(hub, { ...args, ...scope, limit: args.limit ?? last }, view).rows.reverse();
    }
  },
  thread: {
    command: "thread", right: "see", marks, eg: ["swarm thread 58"], skill: "swarm-message", args: "<n:message> --period",
    say: "a whole discussion, by the number of any message in it",
    words: (rows, lang) => rows.map(m => clock(m.at) + " " + asText(m, lang)).join("\n\n") || (lang === "zh" ? "暂无消息。" : "nothing"),
    run(hub, { n, period }, view) {
      if (/^T\d+$/i.test(n)) fail("usage", n + " is a task or decision: swarm task show " + n.toUpperCase());
      const caller = view.caller ?? view;
      const m = requireMessage(hub, n, caller);
      if (m.era && !caller.owner && !leads(caller) && period !== m.era)
        fail("state", "this thread belongs to a closed chapter; select it with --period");
      return threadOf(hub, m.id).map(m => rowOf(hub, m, view)).filter(Boolean);
    }
  }
};

const each = run => ({ at: () => "each", run });

export const message = {
  name: "message", needs: ["type","guard","post","zone"], talk: remember(talk), types, arrived, send, tell, visible, screened, relayBook, explain, letters, step, raise, circle, release, drop, erase, unread, unreadInfo,
  isReply: (_hub, r) => r.kind === "answer" && !r.plan?.late,
  audits: {
    missedDelivery: {
      find: (hub, limit) => hub.store.all(`SELECT DISTINCT s.name, s.zone FROM unread u JOIN session s ON s.name=u.reader
        JOIN message m ON m.id=u.message WHERE m.at<? AND s.hub=? AND s.era IS NULL AND (
          s.state='idle' AND m.wakes IN ('true','1') AND NOT EXISTS
          (SELECT 1 FROM seen WHERE reader=s.name AND message=m.id AND handed IS NOT NULL)
          OR s.ended IS NOT NULL AND m.kind='question' AND m.state='open'
        ) LIMIT ?`, hub.now() - 600000, hub.ledger?.id ?? "here", limit),
      mend(hub, [s]) {
        if (!hub.mine("session/" + s.name)) return false;
        hub.after(() => deliver(hub, s.name));
      }
    }
  },
  sql, tables, counters, derived,
  events: {
    "message.sent": { keep: "year" }, "message.planned": { keep: "year" }, "message.closed": { keep: "year" },
    "message.held": { keep: "year" }, "message.released": { keep: "year" }, "message.dropped": { keep: "year" },
    "message.chatter": { keep: "month" }, "message.waiting": { keep: "month" },
    "advice.question": { keep: "month" }, "decision.made": { keep: "ever" }
  },
  watch: {
    "message.rules": {
      open: "SELECT id FROM message " + pendingMail,
      look(hub, id) {
        const wait = step(hub, id);
        if (wait?.refs) return { refs: [...wait.refs] };
      }
    }
  },
  due: {
    "message.step": { table: "message", at: "wake", open: "wake IS NOT NULL", run: (hub, m) => step(hub, m.id) },
    "message.raise": { table: "unread", at: "by", open: "[by] IS NOT NULL", run: raise }
  },
  handles: {
    message: { find: (window, word) => window.tables.message.get(asNumber(word)), id: row => row.id, place: row => row.zone ?? undefined },
    address: { find: (_window, word) => ({ address: word }), id: row => row.address, place: () => undefined }
  },
  settings: { askAgain: { global: true, value: 15, say: "minutes before a reminder" }, mailRate: { global: true, value: 30, say: "messages per sender per minute" } },
  verbs: {
    send: sending(undefined, "sends a message of any type; swarm type list shows them", "<type:type> <text:text...> --to:address, --zone:zone --re:message --task:task --file:file* --set* --data:json --recommend --because:text --propose:text --due:time --wait:span --at:time --when:rule --every:span --until:rule --most:int --replaces:message --urgent?", "swarm send vote \"@core/* Which parser?\" --set options=small,fast", { at: "Time to deliver a scheduled message", when: "Rule that triggers sending a scheduled message", until: "Rule that stops repeating a scheduled message", most: "Maximum number of scheduled deliveries" }),
    say: sending("note", "tells something that can wait; wakes nobody", "<text:text...> --to:address, --zone:zone --re:message --task:task --file:file* --at:time --when:rule --every:span --until:rule --most:int --replaces:message --urgent?", "swarm say \"@ben The parser is in A12.\"", { at: "Time to deliver a scheduled message", when: "Rule that triggers sending a scheduled message", until: "Rule that stops repeating a scheduled message", most: "Maximum number of scheduled deliveries" }),
    ask: sending("question", "asks something you need; wakes the readers and stays open until it is answered", "<text:text...> --to:address, --zone:zone --re:message --task:task --file:file* --need --option:text* --recommend --because:text --propose:text --due:time --at:time --when:rule --every:span --until:rule --most:int --replaces:message", "swarm ask \"@ben Which format does the old file use?\"", { at: "Time to deliver a scheduled message", when: "Rule that triggers sending a scheduled message", until: "Rule that stops repeating a scheduled message", most: "Maximum number of scheduled deliveries" }),
    answer: sending("answer", "answers a message, votes, approves or adds a part to a relay", "<n:message> [text:text...] --choice --done? --set* --file:file*", "swarm answer 58 \"Version 2, see A12.\"", { done: "Mark the relay or question complete" }),
    forward: {
      eg: ["swarm forward 58 @ada"], skill: "swarm-message", at: home, right: "say", later: true, say: "hands a message on to somebody else as well; not a vote", args: "<n:message> <to:address> [why:text...]",
      run(hub, { n, to, why }, caller) {
        const m = requireMessage(hub, n, caller);
        if (!local(hub, m) || !["open","done"].includes(m.state) || lookup(hub, m.kind, m.v).is("vote")) fail("state", "that message cannot be forwarded");
        const known = new Set(receipts(hub, m.id).map(r => r.reader));
        const target = route(hub, caller, [to], { zone: m.zone, earlier: m }).found.filter(r => !known.has(r.name));
        pins(hub, m.files, caller, target, m.zone);
        const review = target.some(r => r.name === "guest") && reviewGuest(hub, caller, "forward",
          { n: m.id, to, why, text: m.text, data: m.data, files: m.files, zone: m.zone, task: m.task });
        if (review?.[pendingReview]) return review;
        if (why && target.length) {
          const note = send(hub, { type: "note", from: caller, re: m.id, zone: m.zone, text: why,
            to: target.map(r => "@" + r.name) }, { forwarded: true, review });
          if (note[pendingReview]) return note;
          if (note.state !== "done") fail("content", "Revise the forwarding reason before sending it.");
        }
        issue(hub, m.id, target.map(r => ({ name: r.name, via: "forwarded" })));
        return "#" + m.id + " forwarded";
      }
    },
    withdraw: {
      eg: ['swarm withdraw 58 "solved in the meantime"'], skill: "swarm-message", at: home, right: "say", later: true, say: "takes back what is planned or still open", args: "<n:message> <why:text...>",
      run(hub, { n, why }, caller) {
        const m = requireMessage(hub, n, caller);
        const mayLead = granted(hub, caller, "lead", m.zone ?? "*") ?? (caller.name === "user" || chief(caller) && caller.zone === m.zone);
        if (!owns(hub, caller, m) && !mayLead) fail("right", "only the sender or the lead can withdraw it");
        const result = drop(hub, m.id, caller.name, caller.checked?.why?.self ? why : safeMessage(why));
        return caller.json ? result : result.say;
      }
    },
    seen: {
      at: "here", right: "see", eg: ["swarm seen 58 --handed"], skill: "swarm-message", later: true, say: "mark messages handed or read on this device", args: "<ids:message...> --handed?",
      run(hub, { ids, handed }, caller) {
        const numbers = [ids].flat().map(id => Number(String(id).replace(/^#/, "")));
        mark(hub, caller.name, numbers, handed ? "handed" : undefined, endOf(caller));
        return numbers;
      }
    },
    wait: {
      at: "here", right: "see",
      say: "waits for mail or a condition without polling, then prints the result",
      about: { for: "Rule expression to wait until true" },
      args: "--for:rule --timeout:int=540", eg: ["swarm wait --timeout 60"], skill: "swarm-message",
      waits: true,
      async run(hub, { timeout, for: rule }, caller) {
        const waiters = hub.live.waitingSessions ??= new Map();
        const who = caller?.name;
        if (who) waiters.set(who, (waiters.get(who) ?? 0) + 1);
        try {
          if (rule) return await condition(hub, rule, timeout * 1000, caller);
          const { name, signal, json } = caller;
          const list = await wait(hub, name, timeout * 1000, signal);
          const letter = frame(hub, list, name);
          if (!signal?.aborted) arrived(hub, name, json ? list.map(m => m.id) : letter.fullIds, endOf(caller));
          if (json) return list.map(m => rowOf(hub, hub.tables.message.get(m.id), { caller })).filter(Boolean);
          return list.length ? letter.text : "nothing new";
        } finally {
          if (who) {
            const left = (waiters.get(who) ?? 1) - 1;
            if (left > 0) waiters.set(who, left);
            else waiters.delete(who);
          }
        }
      }
    }
  },
  rows: { message: (hub, id, view) => rowOf(hub, hub.tables.message.get(Number(id)), view) },
  reads: {
    ...mailReads,
    addresses: { command: "address.list", eg: ["swarm address list core"], skill: "swarm-message", say: "whom you may write to", args: "[q]", right: "see",
      row: r => [r.address, r.title && r.title !== r.address.slice(1) ? r.title : null, r.readers === 1 ? "1 reader" : r.readers + " readers"].filter(Boolean),
      run: (hub, { q }, view) => addresses(hub, q, view.caller ?? view) },
    message: { command: "message.show", eg: ["swarm message show 58"], skill: "swarm-message", right: "see", args: "<n:message>", say: "one message, its readers and replies",
      words(m, lang) {
        const zh = lang === "zh";
        const to = Array.isArray(m.to) ? m.to.join(", ") : m.to;
        const head = [
          "#" + m.id,
          "[" + [m.type, m.state && m.state !== "open" ? m.state : null].filter(Boolean).join(", ") + "]",
          m.from + (to ? " → " + to : ""),
          m.zone,
          m.task,
          m.at != null ? clock(m.at) : null
        ].filter(Boolean).join("  ");
        const lines = [head];
        if (m.text) lines.push(m.text);
        if (m.who?.length) {
          const readers = m.who.map(w => w.reader + (w.read ? (zh ? "（已读）" : " (read)") : w.handed ? (zh ? "（已送达）" : " (delivered)") : ""));
          lines.push((zh ? "收件人：" : "Readers: ") + readers.join(", "));
        }
        if (m.replies?.length) {
          lines.push(zh ? "回复：" : "Replies:");
          for (const r of m.replies) lines.push(`  #${r.id} ${r.from}: ${r.text ?? ""}`);
        }
        return lines.join("\n");
      },
      run(hub, { id, n }, view) {
        const caller = view.caller ?? view, mid = asNumber(id ?? n);
        const m = rowOf(hub, hub.tables.message.get(mid), view);
        if (!m) fail("missing", "there is no message #" + mid);
        return { ...m, who: standing(hub, mid, caller.name), replies: hub.tables.message.all("WHERE re=? AND kind='answer' ORDER BY at,machine,id", mid)
          .map(row => rowOf(hub, row, view)).filter(Boolean) };
      }
    },
    messages: { command: "message.list", eg: ["swarm message list --zone core --open"], skill: "swarm-message", say: "messages, newest first", right: "see",
      args: LISTED + " --state:(held,planned,open,done,dropped) --agent:agent --reader --thread:message --task:task --open?",
      about: { type: TYPES, page: "The number of the last message of the page before.", cluster: "A request, a module, kind:NAME or pack:ZONE/NAME." },
      cursorAfter: m => String(m.id),
      row: m => ["#" + m.id, m.type, m.zone, m.from, m.text?.slice(0, 80)].filter(Boolean),
      run(hub, { type, since, until, page, ...args }, view) {
      const { open, thread, by, task, reader, before = page, limit } = args;
      const size = rowLimit(limit, 50);
      const { where, values, and } = scope("messages", { kind: kindsOf(hub, type, args.zone ?? (view.caller ?? view).zone), from: since, to: until, ...args }, view);
      if (thread) {
        const rows = threadOf(hub, Number(thread)).map(m => rowOf(hub, m, view)).filter(Boolean)
          .map(m => ({ ...m, receipts: view.owner ? receipts(hub, m.id) : undefined }));
        return { rows, count: rows.length };
      }
      if (args.state) and("state=?", args.state);
      if (args.agent) and("sender=?", args.agent);
      const names = reader ? [reader, ...hub.modules.post.predecessors(hub, reader)] : [];
      const inbox = reader && !hub.ledger && names.length === 1;
      if (reader && !inbox) and("id IN (SELECT message FROM receipt WHERE reader IN (" + names.map(() => "?") + "))", ...names);
      if (open && reader) {
        const qs = names.map(() => "?").join(",");
        and(`(state='open' OR id IN (SELECT message FROM unread WHERE reader IN (${qs})))`, ...names);
      } else if (open) and("state='open'");
      if (by) and("(sender = ? OR id IN (SELECT message FROM receipt WHERE reader = ?))", by, by);
      if (task) and("task = ?", task);
      const allMatch = where.join(" AND "), allValues = [...values];
      if (before) and(hub.ledger ? "(at,machine,id) < (SELECT at,machine,id FROM message WHERE id = ?)" : "id < ?", Number(before));
      const cursorAfter = m => String(m.id);
      // A single local mailbox can seek directly to the newest receipt instead of collecting a year of ids.
      if (inbox) {
        const entries = hub.store.all(`SELECT message.* FROM (SELECT message AS received FROM receipt WHERE reader=?) r
          CROSS JOIN message WHERE id=received AND ${where.join(" AND ")} ORDER BY received DESC LIMIT ?`, reader, ...values, size + 1);
        const rows = rowsOf(hub, entries.map(r => hub.tables.message.read(r)), view, reader);
        const result = paginate(rows, { limit: size, cursorAfter });
        if (result.page || before) {
          const total = hub.store.value(`SELECT count(*) FROM (SELECT 1 FROM (SELECT message AS received FROM receipt WHERE reader=?) r
            CROSS JOIN message WHERE id=received AND ${allMatch} LIMIT 1001)`, reader, ...allValues);
          result.count = Math.min(total, 1000);
          if (total > 1000) result.more = true;
        }
        return result;
      }
      const order = hub.ledger ? "at DESC, machine DESC, id DESC" : "id DESC";
      const rows = rowsOf(hub, hub.tables.message.all(`WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ?`, ...values, size + 1), view);
      const result = paginate(rows, { limit: size, cursorAfter });
      if (result.page || before) {
        const total = hub.store.value(`SELECT count(*) FROM (SELECT 1 FROM message WHERE ${allMatch} LIMIT 1001)`, ...allValues);
        result.count = Math.min(total, 1000);
        if (total > 1000) result.more = true;
      }
      return result;
    } }
  },
  on: {
    "message.sent": each((hub, { origin, ref }) => {
      if (!origin || origin === hub.ledger?.id) return;
      const m = hub.tables.message.get(Number(ref.slice(8)));
      if (!m || m.era || !hub.tx(() => admit(hub, m))) return;
      if (m.kind === "answer" && m.re) hub.tx(() => {
        step(hub, m.re);
        const parent = hub.tables.message.get(m.re);
        if (parent?.state === "done" && local(hub, parent) && !m.plan?.late && !parent.plan?.accepted?.includes(m.id)) {
          if (m.sender && m.sender !== "hub" && m.sender !== "@lead") {
            tell(hub, m.sender, "Your answer to #" + parent.id + " arrived after it closed and was not counted.", { re: parent.id, zone: parent.zone });
          }
        }
      });
      hub.after(() => { for (const { reader } of receipts(hub, m.id)) deliver(hub, reader); });
    }),
    "guard.freed": each((hub, { data }) => {
      const who = data?.who;
      hub.tx(() => {
        for (const m of hub.tables.message.all(pendingMail + " AND state='planned' AND wake IS NULL")) {
          if (who?.startsWith("@") && m.sender !== who.slice(1) && !m.sender.startsWith(who.slice(1) + "/")) continue;
          if (who && !who.startsWith("@") && !who.includes(":") && m.sender !== who) continue;
          if (local(hub, m)) step(hub,m.id);
        }
      });
    }),
    "post.ended": each((hub, event) => hub.after(() => passPost(hub, event))),
    "post.held": each((hub, event) => late(hub, event.data?.who ?? event.data?.session)),
    "session.*": each((hub, { ref, kind }) => {
      if (!ref?.startsWith("session/")) return;
      const name = ref.slice(8);
      if (kind === "session.opened") hub.tx(() => late(hub, name));
      if (kind === "session.idle") hub.tx(() => checkCircle(hub, name));
      hub.after(() => {
        if (kind === "session.closed" || kind === "session.succeeded") mailbox(hub).waiters.get(name)?.finish();
        if (kind === "session.opened" && ["lead", "coord"].includes(hub.tables.session.get(name)?.role)) return resume(hub);
        return deliver(hub, name);
      });
    })
  },
  stop(hub) {
    for (const waiter of mailbox(hub).waiters.values()) waiter.finish();
    for (const window of mailbox(hub).deadlines?.values() ?? []) window.stop();
  },
  start: types
};

const threadOf = (hub, id) => {
  const m = hub.tables.message.get(id), root = m?.thread ?? id;
  return m ? hub.tables.message.all(`WHERE era IS ? AND (id = ? OR thread = ?) ORDER BY ${mailOrder(hub)}`, m.era, root, root) : [];
};
