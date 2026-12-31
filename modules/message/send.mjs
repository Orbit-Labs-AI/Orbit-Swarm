import { hash } from "node:crypto";
import { mask } from "../../core/scrub.mjs";
import { fail } from "../../core/answer.mjs";
import { placeOf } from "../../core/rights.mjs";
import { isDeepStrictEqual } from "node:util";
import { destinations, route, boundary, granted, canReceive, participant } from "../../core/address.mjs";
import { put, screened, voice, issue, standing, mark, here, atHome as local } from "../../core/mail.mjs";
import { pendingMail } from "../../core/mail-store.mjs";
import { leaving } from "../../core/leaving.mjs";
import { check, keeper, record, routed, safeMessage, second } from "../../core/guard.mjs";
import { compile } from "../../core/rule.mjs";
import { firstOf } from "../../core/text.mjs";
import { leads, chief, machineOf } from "../../core/hub.mjs";
import { duration } from "../../core/value.mjs";
import { get, span } from "../type.mjs";
import { checkCircle, quiet } from "./care.mjs";
import { external } from "./facts.mjs";
import { count, form, kindOf, lookup, rulesOf, scopeOfMessage } from "./types.mjs";

export { local };
export const asNumber = value => value == null ? undefined : Number(String(value).replace(/^[#M]/, ""));
const compact = data => Object.fromEntries(Object.entries(data).filter(([,v]) => v != null));
const directly = (hub, name) => name === "user" || hub.tables.person?.get(name);
const endOf = who => who?.end ?? who?.page ?? who?.device ?? who?.name;

export function sender(hub, m) {
  if (m.sender === "hub" || m.sender === "user") return { name: m.sender, role: m.sender, zone: m.zone };
  const session = hub.tables.session.get(m.sender), identity = participant(hub, m.sender);
  if (!identity || session?.ended != null || session?.after) fail("right", "the sender is no longer active");
  return { ...session, ...identity, zone: session?.zone ?? m.zone };
}

export function owns(hub, from, m) {
  return from.name === m.sender || hub.modules.post.predecessors(hub, from.name).includes(m.sender);
}

function allowed(hub, m, caller) {
  if (!m || caller?.name === "guest" && !m.zone) return false;
  if (!caller || caller.owner || caller.name === m.sender || caller.name === "user" || caller.name === "hub") return true;
  const replaced = hub.store.value("SELECT 1 FROM message WHERE replaces=? AND state IN ('open','done')", m.id);
  if (m.state === "held" || m.state === "dropped" || replaced) {
    if (owns(hub, caller, m)) return true;
    if (m.state !== "held" && hub.store.value("SELECT 1 FROM seen WHERE message=? AND reader=? AND read IS NOT NULL", m.id, caller.name)) return true;
    return granted(hub, caller, m.zone ? "lead" : "admin", m.zone ?? "*") ?? Boolean(m.zone && caller.zone === m.zone && chief(caller));
  }
  if (hub.store.value("SELECT 1 FROM receipt WHERE message=? AND reader=?", m.id, caller.name) || owns(hub, caller, m) || voice(hub, m.id, caller.name)) return true;
  return Boolean(m.zone && (granted(hub, caller, "see", m.zone) ?? (boundary(hub, m.zone) === boundary(hub, caller.zone))));
}

export function readable(hub, m, caller) {
  if (allowed(hub, m, caller)) return screened(hub, m);
}

export const visible = (hub, m, caller) => Boolean(readable(hub, m, caller));

export function requireMessage(hub, id, caller) {
  const m = readable(hub, hub.tables.message.get(asNumber(id)), caller);
  if (!m) fail("missing","there is no message #" + id);
  return m;
}

function authorize(hub, from, rules, zone) {
  if (from.role === "hub") return;
  const right = rules.may;
  const ok = granted(hub, from, right, zone ?? "*") ?? (right === "admin" ? leads(from) : right !== "lead" || chief(from));
  if (right === "hub" || !ok) fail("right", "sending this message requires " + right);
}

function timing(type, input, at) {
  const p = input.plan ?? {}, take = k => type.take(k, input[k] ?? p[k]);
  const when = input.when ?? p.when ?? type.take("when"), until = input.until ?? p.until ?? type.take("until"), every = take("every");
  if ((until || input.most != null || p.most != null) && !every) fail("usage", "--until and --most need --every");
  for (const [option, text] of Object.entries({ when, until })) if (text) {
    try { compile(text, { shape: type.shape, gives: type.rules[option].gives }); }
    catch (error) { fail("content", "--" + option + ": " + error.message, { option }); }
  }
  const time = input.at ?? p.at;
  const offset = typeof time === "string" ? (Number.isFinite(span(time)) ? span(time) : duration(time)) : NaN;
  const start = Number.isSafeInteger(offset) ? at + offset : time;
  const next = type.take("at", start, at);
  const raw = input.due ?? p.due;
  const absolute = typeof raw === "number" || typeof raw === "string" && /^\d{4}-/.test(raw);
  const due = absolute ? (typeof raw === "number" ? raw : Date.parse(raw)) : undefined;
  if (absolute && (!Number.isSafeInteger(due) || due <= at)) fail("usage", "choose a future deadline");
  return { due, plan: compact({ at: next, next, when, until, every, most: every ? take("most") : undefined,
    wait: take("wait"), duration: absolute ? undefined : type.take("due", raw), skipped: every ? 0 : undefined }) };
}

function payload(row) {
  return row && (Object.keys(row.data ?? {}).length ? row.text + "\n" + JSON.stringify(row.data) : row.text);
}

export function rendered(row) {
  return row.plan?.approved && row.plan.approved === hash("sha256", payload(row)) ? mask(row.text) : safeMessage(row.text);
}

/** Guard expiry can arrive after the message has already dropped itself at its deadline. */
function keeperDrop(hub, id, by, why) {
  const row = hub.tables.message.get(id);
  if (row?.state === "dropped" && local(hub, row)) return result(hub, row);
  return drop(hub, id, by, why);
}

keeper("message", {
  text: (hub, id) => payload(hub.tables.message.get(id)),
  release, drop: keeperDrop,
  back(hub, id, why) {
    const row = hub.tables.message.get(id);
    if (row?.state !== "done") return drop(hub, id, "guard", why);
    if (!local(hub, row)) fail("state", "Only the message home can recall it.");
    hub.tables.message.set(id, { state: "dropped", closed: hub.now(), wake: null, plan: { ...row.plan, why } });
    hub.emit("message.dropped", { by: "guard", zone: row.zone, ref: "message/" + id, data: { why } });
  }
});

function screen(hub, from, text, data, zone, task) {
  let verdict;
  function clean(value, main = false) {
    if (Array.isArray(value)) return value.map(s => clean(s));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k,v]) => [k,clean(v)]));
    if (typeof value !== "string" || !value) return value;
    const earlier = main && (from.checked?.stdin ?? from.checked?.text);
    const answer = earlier && earlier.text === value ? earlier : check(hub, { text: value, where: "message", place: "message", from, zone, task, routing: true, self: true });
    if (answer.action === "refuse")
      fail("content", "message not sent: remove sensitive content and restate the result");
    if (!verdict || answer.action === "hold" || verdict.action !== "hold" && answer.action !== "pass") verdict = answer;
    return answer.text;
  }
  const body = clean(text, true), fields = clean(data);
  return { body, fields, verdict };
}

function fields(input) {
  const data = { ...input.data };
  function add(key, value) {
    if (value == null) return;
    if (Object.hasOwn(data, key)) fail("usage", key + " was given twice");
    data[key] = value;
  }
  for (const key of ["choice","done","need","propose","recommend","because"]) add(key, input[key]);
  if (input.option?.length) add("options", input.option);
  for (const pair of [input.set ?? []].flat()) {
    const i = pair.indexOf("=");
    if (i < 1 || !/^[a-zA-Z][\w-]*$/.test(pair.slice(0, i))) fail("usage", "use --set name=value");
    add(pair.slice(0,i), pair.slice(i+1));
  }
  if (Buffer.byteLength(JSON.stringify(data)) > 8192) fail("large", "message fields exceed 8 KB");
  return data;
}

export function pins(hub, given, from, readers, zone) {
  if (!given?.length) return;
  if (given.length > 9) fail("usage","a message takes at most nine files");
  const author = from.trust || from.role === "hub" ? from : participant(hub,from.name);
  const files = given.map(ref => {
    const match = /^A?(\d+)(?:@(\d+))?(#[^#\r\n]+)?$/.exec(ref);
    if (!match) fail("usage","name a library entry, such as A12");
    const entry = hub.tables.artifact.get(Number(match[1]));
    const version = Number(match[2] ?? entry?.version ?? 1);
    if (!entry || version < 1 || version > (entry.version ?? 1)) fail("missing","there is no such file");
    if (!author || !granted(hub,author,"see",placeOf(entry))) fail("missing","there is no such file");
    return "A" + entry.id + "@" + version + (match[3] ?? "");
  });
  if (!readers.every(r => canReceive(hub, r.name, zone, files))) fail("right","not every reader can open that file",{option:"file"});
  return files;
}

export function late(hub, name) {
  const s = hub.tables.session.get(name);
  if (!s) return;
  for (const m of hub.tables.message.all(pendingMail + " AND state='open' AND hub=? AND (due IS NULL OR due>?)", here(hub), hub.now())) {
    const type = lookup(hub, m.kind, m.v);
    if (!type.take("late") || hub.store.value("SELECT 1 FROM receipt WHERE message=? AND reader=?", m.id, name)) continue;
    const groups = m.to.filter(a => a.includes("/") || a === "all").map(a => "@" + a);
    if (!groups.length || !canReceive(hub,name,m.zone,m.files)) continue;
    let target;
    try {
      const from = sender(hub, m);
      authorize(hub, from, rulesOf(type), s.zone);
      target = route(hub, from, groups, { zone: m.zone }).found.find(r => r.name === name && !r.fallback);
    } catch (error) {
      if (![403,404].includes(error.status)) throw error;
      continue;
    }
    if (target) issue(hub, m.id, [target]);
  }
}

function parseChoice(item) {
  if (item && typeof item === "object") {
    const key = String(item.key);
    return compact({ key, text: item.text ?? key, then: item.then || undefined });
  }
  const [key, text, then] = String(item).split("|").map(s => s.trim());
  return compact({ key, text: text || key, then: then || undefined });
}

function recommendations(hub, m, recipients, rules) {
  if (rules.back === "none" || !hub.tables.session.get(m.sender)) return [];
  const named = recipients.filter(({name, via}) => via === "@" + name && directly(hub, name));
  if (!named.length) return [];
  const { options, recommend, because, propose } = m.data;
  const rawChoices = options ?? rules.reply?.choice?.choices;
  const parsed = rawChoices?.map(parseChoice);
  const keys = parsed?.map(c => c.key);
  if (keys ? !keys.includes(recommend) || !because?.trim() : !propose?.trim())
    fail("usage", "recommend one of the options and give a reason: --recommend small --because why; for a free answer use --propose text");
  const clean = m.text.replace(/^(?:@(?:(?:zone|task|item):)?[\w.*:-]+(?:\/[\w.*-]+)?[\s,:，：]+)+/, "").trim() || m.text;
  const [first, why] = firstOf(clean), title = first.replace(/[.。]$/, ""), source = "message/" + m.id;
  return named.map(({name}) => compact({ type: "question", by: m.sender, to: [name], zone: m.zone, source, why,
    cause: source + ":" + name, title, data: { about: source, title }, options: parsed,
    recommend, because, propose, vote: m.kind === "vote", files: m.files, due: m.due, silence: "wait" }));
}

export function notify(hub, row, recipients) {
  if (row.round <= 1 || !row.plan?.route) {
    const scope = scopeOfMessage(hub, row);
    count(hub, "sent", row.kind, 1, scope);
    count(hub, "message.form." + form(row), null, 1, scope);
  }
  for (const request of recommendations(hub, row, recipients, rulesOf(lookup(hub, row.kind, row.v))))
    hub.modules.human?.raise?.(hub, request);
  hub.emit("message.sent", { ref: "message/" + row.id, zone: row.zone, by: row.sender,
    story: row.kind === "question" ? "message.question" : undefined,
    data: { type: row.kind, kind: row.kind, task: row.task, round: row.round, readers: recipients.length,
      other: recipients.length === 1 ? recipients[0].name : recipients.length + " readers",
      what: row.sender === "hub" ? row.text.slice(0,240) : "#" + row.id } });
}

function duplicate(hub, m, rules) {
  const prev = hub.tables.message.first('WHERE sender=? AND era IS NULL AND at>=? ORDER BY at DESC,machine DESC,id DESC',
    m.sender, m.at - 600000);
  if (!prev || prev.state === "dropped" || prev.state === "done" && rules.back !== "none") return;
  if (["to","kind","v","text","re","task","zone","files","urgent","replaces"].some(k => !isDeepStrictEqual(prev[k] ?? null, m[k] ?? null))) return;
  if (!isDeepStrictEqual(prev.data ?? {}, m.data)) return;
  const options = p => compact({ at:p?.at, when:p?.when, every:p?.every, until:p?.until, most:p?.most, wait:p?.wait, duration:p?.duration });
  if (!isDeepStrictEqual(options(prev.plan), options(m.plan)) || !m.plan.duration && prev.due !== m.due) return;
  return prev;
}

export function result(hub, m, warnings = [], repeated = false) {
  const readers = hub.store.value("SELECT count(*) FROM receipt WHERE message=? AND reader!='@lead' AND instead IS NULL", m.id);
  const say = repeated ? "#" + m.id + " already says this" : "#" + m.id + " to " + m.to.map(a => a.startsWith("@") ? a : "@" + a).join(", ") +
    ", " + readers + " readers, " + m.state + (warnings.length ? "; " + warnings.join("; ") : "");
  return compact({ id: m.id, state: m.state, to: m.to.map(a => a.startsWith("@") ? a : "@" + a), readers, due: m.due,
    warnings: warnings.length ? warnings : undefined, say, next: ["swarm thread " + m.id] });
}

export function delivery(hub, m, from, earlier, old, planning = false) {
  const type = lookup(hub, m.kind, m.v), rules = rulesOf(type);
  const addresses = old ? hub.store.all("SELECT reader FROM receipt WHERE message=? AND instead IS NULL AND via NOT IN ('raised','forwarded')", old.id)
    .map(r => r.reader === from.name ? "@me" : "@" + r.reader) : [];
  const routed = route(hub, from, addresses.length ? addresses : m.to.map(a => a.startsWith("@") ? a : "@" + a),
    { zone: m.zone, task: m.task, earlier });
  if (type.is("question") && !type.is("vote") && !type.is("approval") && from.name !== "hub" &&
      routed.found.some(r => r.name === "@lead")) {
    const leadEntries = routed.found.filter(r => r.name === "@lead");
    if (from.name === "user") {
      for (const r of leadEntries) {
        r.leaderless = true;
        r.fallback ??= "No coordinator or lead is active; queued for when a lead starts.";
      }
    } else {
      const owner = routed.found.find(r => r.name === "user");
      routed.found = routed.found.filter(r => r.name !== "@lead");
      if (owner) owner.leaderless = true;
      else routed.found.push({ name: "user", via: leadEntries[0].via, leaderless: true,
        fallback: "No lead is active. The owner received your question." });
    }
  }
  if (!routed.zone && rules.way === "line") {
    const stations = new Set(routed.found.map(r => hub.tables.session.get(r.name)?.zone));
    if (stations.size === 1) routed.zone = stations.values().next().value;
  }
  if (!type.is("answer") || !earlier || !voice(hub, earlier.id, from.name)) {
    const places = new Set([routed.zone]);
    for (const { name } of routed.found) {
      const place = hub.tables.session.get(name)?.zone;
      if (place) places.add(place);
    }
    for (const place of places) authorize(hub, from, rules, place);
  }
  if (!planning && rules.back !== "none") {
    if (type.is("vote") && routed.found.length && routed.found.every(r => r.name === "@lead") && routed.zone)
      fail("missing", "There is nobody coordinating " + routed.zone + ". Send the vote to @" + routed.zone + "/* to ask everyone in the zone.");
    if (!routed.found.length || type.is("vote") && routed.found.every(r => r.name === "@lead"))
      fail("missing", "nobody but you is in " + (routed.zone ?? "that group"));
  }
  if (routed.found.some(r => !canReceive(hub, r.name, routed.zone)))
    fail("right", "not every reader can still see this message");
  const data = planning || type.is("answer") ? m.data : compact(type.fill(m.data, { readers: routed.found.length, now: hub.now() }));
  if (!planning && data.need > routed.found.length && rules.way !== "line" && !rules.anyone) fail("usage", "need exceeds the number of readers");
  if (data.options && new Set(data.options.map(o => parseChoice(o).key)).size !== data.options.length) fail("usage", "give distinct options");
  const files = pins(hub, m.files, from, routed.found, routed.zone);
  external(hub, { ...m, zone: routed.zone }, { rules, facts: data, type, readers: () => routed.found, write: true });
  hub.modules.type?.authorizeUse?.(hub, from, type, { zone: routed.zone, readers: routed.found.length,
    every: m.plan?.every, most: m.plan?.most, back: rules.back });
  const routeByStation = rules.way === "line" ? [...new Set(routed.found.map(r => r.via))]
    .map(via => routed.found.filter(r => r.via === via)) : undefined;
  return { ...routed, files, data, route: routeByStation, rules };
}

export function dispatch(hub, draft, from, resolved, reuse = false) {
  const { rules, data, files, zone, route, found } = resolved;
  const now = hub.now(), plan = { ...draft.plan, since: now, reminded: false, route };
  const open = rules.back !== "none" || rules.closes;
  const due = draft.due ?? (open ? now + plan.duration : null);
  const wakes = draft.urgent || rules.wakes === "yes" ? true : rules.wakes === "working" ? "working" : null;
  const row = { ...draft, data, files, zone, plan, due, round: draft.round || 1, wakes, state: open ? "open" : "done", closed: open ? null : now, wake: null };
  const readers = route?.[0] ?? found;
  if (found.length > 2000) fail("usage", "name at most 2,000 readers");
  quiet(hub, row, readers);
  const old = row.replaces && hub.tables.message.get(row.replaces);
  if (old) {
    const existing = hub.tables.message.first("WHERE replaces=? AND state IN ('open','done')", old.id);
    if (existing) fail("clash", "#" + old.id + " was replaced by #" + existing.id + ": --replaces " + existing.id);
    if (old.state !== "done") drop(hub, old.id, row.sender, "replaced");
    count(hub, "message.replaced", null, 1, scopeOfMessage(hub, row));
  }
  if (reuse) {
    hub.tables.message.set(row.id, row);
    issue(hub, row.id, readers, now);
  } else row.id = put(hub, row, readers);
  row.thread ??= row.id;
  if (!row.trace) hub.tables.message.set(row.id, { trace: String(row.id) });
  notify(hub, row, readers);
  const isoLead = readers.find(r => r.isolatedLeaderless);
  const pubLead = readers.find(r => r.leaderless);
  if (isoLead) hub.modules.zone?.escalateLeaderless?.(hub, isoLead.isolatedLeaderless, {
    kind: "isolated-mail", why: `no active coordinator in ${isoLead.isolatedLeaderless} for ${isoLead.via} (#${row.id})`
  });
  if (pubLead) hub.modules.zone?.escalateLeaderless?.(hub, row.zone, {
    kind: "leaderless-mail", why: `no active coordinator or lead for ${pubLead.via} (#${row.id})`
  });
  if (row.kind === "question") checkCircle(hub, row.sender);
  if (open) hub.modules.message.step(hub, row.id);
  if (row.re && row.kind === "answer") {
    mark(hub, from.name, [row.re], undefined, endOf(from));
    hub.modules.message.step(hub, row.re);
  }
  return hub.tables.message.get(row.id);
}

const reviewed = Symbol("reviewed guest audience");

export function reviewGuest(hub, from, verb, args, { redact = false } = {}) {
  if (!canReceive(hub, "guest", args.zone, args.files)) fail("right", "A guest cannot read this message.");
  const answer = leaving(hub, { text: payload(args), to: "guest", by: from, task: args.task, zone: args.zone });
  if (answer.action === "refuse" || (!redact && answer.action !== "pass"))
    fail("content", answer.say || "Remove private details before sending this to a guest.");
  const reviewedArgs = redact && answer.action === "mask"
    ? { ...args, text: answer.text, files: undefined, replaced: answer.replaced, say: answer.say }
    : args;
  return second(hub, from, verb, reviewedArgs) ?? reviewed;
}

function guestText(hub, from, message, extra = []) {
  const kinds = new Set(extra);
  const scrub = value => {
    if (Array.isArray(value)) return value.map(scrub);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)]));
    if (typeof value !== "string" || !value) return value;
    const answer = leaving(hub, { text: value, to: "guest", by: from, task: message.task, zone: message.zone });
    if (answer.action === "refuse") fail("content", answer.say || "Remove private details before sending this to a guest.");
    for (const k of answer.replaced ?? []) kinds.add(k);
    return answer.text;
  };
  message.text = scrub(message.text);
  if (message.data && typeof message.data === "object") message.data = scrub(message.data);
  if (!kinds.size) return null;
  const replaced = [...kinds];
  return { replaced, say: "Private details were replaced (" + replaced.join(", ") + ")." };
}

export function send(hub, input, { review, forwarded, explicit } = {}) {
  const { from } = input, replaces = asNumber(input.replaces);
  const old = replaces && requireMessage(hub, replaces, from);
  const re = old?.re ?? asNumber(input.re);
  let earlier = re && requireMessage(hub, re, from);
  if (old && (!owns(hub, from, old) || !local(hub, old))) fail("right", "only the sender can correct a message at its home");
  if (earlier?.era || old?.era) fail("state", "that message belongs to a closed chapter");
  const directAnswer = !forwarded && !old && input.type === "note" && earlier?.kind === "question" && earlier.state === "open" &&
    !input.at && !input.when && !input.every && voice(hub, re, from.name) &&
    destinations(input.to, input.text ?? "").addresses.every(a => a === "@" + earlier.sender);
  const requested = directAnswer ? "answer" : old?.kind ?? input.type ?? input.kind ?? "note";
  const taskZone = !old && !input.zone && !earlier?.zone && input.task
    ? (() => {
        const w = /^T\d+$/.test(input.task) ? hub.tables.task.first("WHERE number = ?", Number(input.task.slice(1))) : hub.tables.task.get(input.task);
        return w && (from.owner || from.name === "user" || from.role === "hub" || granted(hub, from, "see", w.zone)) ? w.zone : undefined;
      })()
    : undefined;
  const type = lookup(hub, requested, old?.v ?? input.v, old ? undefined : input.zone ?? taskZone ?? from.zone);
  const kind = kindOf(type), rules = rulesOf(type);
  if (type.is("decision") && !input.decision && !old) fail("usage",'a decision also becomes a library entry: swarm decide "…"');
  const raw = (input.text ?? input.choice ?? (input.done ? "done" : "")).trim();
  if (!raw) fail("usage", "the message is empty");
  if ([...raw].length > 4000) fail("large", "4,000 characters are allowed: put it into a file and use --file A12");
  const screenTask = old?.task ?? input.task ?? earlier?.task ?? from.task;
  const { body, fields: given, verdict: reading } = from.unscreened
    ? { body: raw, fields: fields(input), verdict: { action: "pass", origin: null, set: null, remark: null } }
    : screen(hub, from, raw, fields(input), old?.zone ?? input.zone ?? earlier?.zone ?? taskZone ?? from.zone, screenTask);
  const now = hub.now();
  const at = hub.ledger ? Math.max(now, (earlier?.at ?? -1) + 1, (old?.at ?? -1) + 1) : now;
  const timingSpec = timing(type, input, now), { plan } = timingSpec;
  let { addresses } = destinations(input.to, forwarded || explicit || from.role === "hub" ? "" : body);
  let data;
  const reply = type.is("answer");
  if (reply) {
    if (!earlier || earlier.state === "held" || earlier.state === "planned" || earlier.state === "dropped") fail("usage", "name a dispatched message to answer");
    const parent = lookup(hub, earlier.kind, earlier.v), back = parent.take("back");
    if (!parent.take("anyone") && !voice(hub, re, from.name) && !(back === "often" && owns(hub, from, earlier)))
      fail("right", "#" + re + " was not addressed to you; you have no voice");
    data = compact(parent.reply(given, earlier.data, { now }));
    const group = back === "often" ? standing(hub, re).map(r => r.reader) : [];
    addresses = [...new Set([earlier.sender, ...group])].filter(n => n !== from.name).map(n => "@" + n);
    if (earlier.state === "open" && earlier.due != null && hub.now() >= earlier.due && local(hub, earlier)) {
      hub.modules.message.step(hub, re);
      earlier = hub.tables.message.get(re);
    }
    if (earlier.state === "done") plan.late = true;
  } else data = compact(type.fill(given, { preset: true, now }));
  if (old) addresses = old.to.map(a => a.startsWith("@") ? a : "@" + a);
  if (!addresses.length) addresses = earlier ? ["@" + earlier.sender] : rules.to ?? [];
  if (!addresses.length) fail("usage","say who it is for: @name, @zone, @zone/role, @T12 or @lead");
  if (addresses.length > 32) fail("usage", "name at most 32 addresses");
  const zone = old ? old.zone : input.zone ?? earlier?.zone;
  const task = old ? old.task : input.task ?? earlier?.task ?? from.task;
  const draft = { ...timingSpec, sender: from.name, end: reply ? from.end ?? from.page ?? from.device ?? from.name : undefined, kind, v: type.v,
    to: addresses.map(a => a.slice(1)), zone, task, re, replaces, thread: old?.thread ?? earlier?.thread ?? earlier?.id,
    at, text: body, data, files: input.files ?? input.file,
    machine: (from.end && hub.tables.device?.get(from.end)?.kind === "node" ? from.end : from.viaHub) ?? hub.ledger?.id ?? machineOf(hub, from.name),
    urgent: input.urgent ? 1 : undefined, origin: reading.origin, ruleset: reading.set, flag: reading.remark,
    trace: old?.trace ?? earlier?.trace ?? task };
  const delayed = !!(plan.at != null || plan.every || plan.when || plan.until);
  const resolved = delivery(hub, draft, from, earlier, old, delayed);
  draft.zone = resolved.zone;
  const verdict = from.unscreened ? reading : routed(hub, reading, { from, zone: draft.zone, task, readers: resolved.found.map(r => r.name) });
  draft.flag = verdict.remark;
  draft.files = resolved.files;
  recommendations(hub, draft, resolved.found, rules);
  if (!delayed) draft.data = resolved.data;
  const guest = resolved.found.some(r => r.name === "guest");
  const priorMasked = verdict.action === "mask" || from.checked?.text?.action === "mask" || from.checked?.stdin?.action === "mask";
  const guestNote = guest ? guestText(hub, from, draft, priorMasked ? ["secret"] : []) : null;
  if (input.preview) {
    const readers = resolved.found.filter(r => r.name !== "@lead");
    const context = readers.reduce((sum, r) => {
      const s = hub.tables.session.get(r.name);
      const wake = input.urgent || rules.wakes === "yes" || rules.wakes === "working" && s?.state === "working";
      const used = s?.used != null ? Number(s.used) : (s?.window && s?.context != null ? Math.round(Number(s.window) * Number(s.context) / 100) : 0);
      return sum + (wake ? used : 0);
    }, 0);
    const text = Math.ceil(draft.text.length / 4) * readers.length;
    const baseSay = readers.length + " readers, about " + (text + context) + " tokens" + (delayed ? " (estimated at current membership)" : "");
    return { readers: readers.length, estimated: !!delayed, cost: { text, context },
      ...(guestNote && { text: draft.text, replaced: guestNote.replaced, warnings: [guestNote.say] }),
      say: guestNote ? baseSay + "; " + guestNote.say : baseSay };
  }
  const prev = duplicate(hub, draft, rules);
  if (prev) {
    count(hub, "message.repeated", null, 1, scopeOfMessage(hub, prev));
    return result(hub, prev, [], true);
  }
  if (from.role !== "hub" && hub.tables.message.count("sender=? AND at>?", from.name, at - 60000) >= hub.setting("mailRate"))
    fail("much", hub.setting("mailRate") + " messages in a minute: wait a minute, or put the rest into one");
  const held = verdict.action === "hold";
  if (held && type.is("decision")) fail("content", "The guard held this decision. Revise it before publishing it in the library.");
  if (guest && review !== reviewed) {
    const review = second(hub, from, "send", { kind, text: draft.text, to: draft.to, files: draft.files, zone: draft.zone, task, re, data: draft.data,
      ...(guestNote && { replaced: guestNote.replaced, say: guestNote.say }) });
    if (review) return review;
  }
  if (!held && verdict.strict === "own" && (verdict.remark || verdict.self)) plan.approved = hash("sha256", payload(draft));
  let row;
  if (held || delayed) {
    const state = held ? "held" : "planned";
    const id = put(hub, { ...draft, state, round: 0 }, []);
    hub.emit("message." + state, { ref: "message/" + id, zone: draft.zone, by: from.name,
      data: held ? { class: verdict.class, score: verdict.score } : { type: kind, next: plan.next, every: plan.every } });
    hub.modules.message.step(hub, id);
    row = hub.tables.message.get(id);
  } else row = dispatch(hub, draft, from, resolved);
  record(hub, verdict, { thing: "message:" + row.id, zone: row.zone, words: payload(row), due: row.due });
  if (type.by !== "program" || type.scope)
    hub.countOwnType?.(type, (board, name) => get(hub, board, name), scopeOfMessage(hub, row));
  const holdNotice = held && (verdict.forced === "rate" || verdict.forced === "quarantine")
    ? [from.lang === "zh" ? (verdict.zh ?? verdict.say) : verdict.say] : [];
  const warnings = [...resolved.found.flatMap(r => r.fallback ?? []), ...(guestNote ? [guestNote.say] : []), ...holdNotice];
  const response = result(hub, row, warnings);
  if (guestNote) response.replaced = guestNote.replaced;
  if (verdict.action !== "pass") response.guard = { action: verdict.action, say: verdict.say };
  else if (guestNote) response.guard = { action: "mask", say: guestNote.say };
  return response;
}

export const tell = (hub, to, text, options = {}) =>
  send(hub, { ...options, from: { name: "hub", role: "hub" }, to: [to], text: safeMessage(text), type: "notice" });

export function drop(hub, id, by, why) {
  const m = hub.tables.message.get(id);
  if (!m || !local(hub, m) || !["open", "planned", "held"].includes(m.state)) fail("state", "that message cannot be withdrawn");
  hub.tables.message.set(id, { state: "dropped", closed: hub.now(), wake: null, plan: { ...m.plan, why } });
  hub.modules.human?.settle?.(hub, "message/" + id, why);
  hub.emit("message.dropped", { by, zone: m.zone, ref: "message/" + id, data: { why } });
  return result(hub, hub.tables.message.get(id));
}

export function release(hub, id, by, remark) {
  const m = hub.tables.message.get(id);
  if (m?.state !== "held" || !local(hub, m)) fail("state", "that message is not held here");
  if (hub.now() >= Math.min(m.at + 7 * 86400000, m.due ?? Infinity)) return drop(hub, id, by, "expired");
  hub.tables.message.set(id, { state: "planned", ...(remark ? { flag: remark } : {}), plan: { ...m.plan, approved: hash("sha256", payload(m)) } });
  hub.emit("message.released", { by, zone: m.zone, ref: "message/" + id });
  hub.modules.message.step(hub, id);
  return result(hub, hub.tables.message.get(id));
}
