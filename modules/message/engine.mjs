import { fail, problemOf } from "../../core/answer.mjs";
import { compile } from "../../core/rule.mjs";
import { stepper } from "../../core/step.mjs";
import { endGrace, grace } from "./deadline.mjs";
import { issue, voice, mailbox } from "../../core/mail.mjs";
import { boundary, chiefOf, leadOf, participant, route } from "../../core/address.mjs";
import { may, through } from "../../core/rights.mjs";
import { gather as project } from "../type.mjs";
import { addressed, capacity, count, lookup, rulesOf, scopeOfMessage } from "./types.mjs";
import { external } from "./facts.mjs";
import { next, calendar, factsAt, outcome } from "./flow.mjs";
import { sender, dispatch, delivery, local, notify, tell, drop, owns, readable, rendered } from "./send.mjs";
import { escalateHuman, leadersFor } from "./care.mjs";

const byTime = "ORDER BY at,machine,id";
function gather(hub, m, now, reading = false, viewer) {
  const type = lookup(hub, m.kind, m.v), plan = m.plan ?? {};
  if (m.state !== "open") {
    const rules = rulesOf(type);
    if (plan.wait) rules.wait = plan.wait;
    const facts = { ...m.data, rules, at: m.at, now, due: m.due, round: m.round, most: plan.most, replies: [] };
    if (m.state === "planned") {
      const last = plan.last && hub.tables.message.get(plan.last);
      facts.result = last?.result;
      facts.lastOpen = last?.state === "open";
    }
    return external(hub, m, { rules, facts, type, viewer, readers: () => m.state === "planned"
      ? route(hub, sender(hub, m), m.to.map(a => "@" + a), { zone: m.zone, task: m.task }).found
      : addressed(hub, m.id) });
  }
  const all = addressed(hub, m.id).map(r => ({ ...r, as: capacity(hub, r.via, r.name, m.at) }));
  const group = plan.route?.[m.round - 1]?.map(r => ({ ...r, as: capacity(hub, r.via, r.name, m.at) })) ?? all;
  const rows = hub.tables.message.all("WHERE re=? AND state='done' " + byTime, m.id)
    .filter(row => row.kind === "answer" && !row.plan?.late && !hub.store.value(
      "SELECT 1 FROM message WHERE replaces=? AND state IN ('done','open')", row.id));
  const rules = rulesOf(type);
  const who = name => voice(hub, m.id, name) ??
    ((rules.anyone || rules.back === "often" && name === m.sender) ? name : undefined);
  const facts = factsAt(type, m, all, rows, now, { who, group });
  const silent = group.filter(r => !facts.replies.some(reply => reply.by === (r.instead ?? r.name)));
  const leaders = silent.length ? leadersFor(hub, hub.tables.session.get(silent[0].name)?.zone ?? m.zone) : [];
  facts.raiseTo = leaders.find(n => n && n !== m.sender && !plan.raised?.includes(n) &&
    !hub.store.value("SELECT 1 FROM receipt WHERE message=? AND reader=?", m.id, n));
  if (plan.route) {
    const order = plan.route.flat().reduce((map, r, i) => map.set(r.name, i), new Map());
    facts.replies.sort((a,b) => order.get(a.by) - order.get(b.by));
    Object.assign(facts, { station: m.round, stations: plan.route.length, capacity: group.length, here: group.length - silent.length,
      skipped: (plan.skipped ?? []).filter(n => !facts.replies.some(reply => reply.by === n)) });
  }
  if (!reading) facts.graceEnd = grace(hub,m,all,now);
  return external(hub, m, { rules: facts.rules, facts, type, viewer, readers: () => all });
}

/** What a message waits for, with the values as they stand: for whoever may read it, and only while it waits. */
export function explain(hub, id, caller, viewerWindow) {
  const m = readable(hub, hub.tables.message.get(id), caller);
  if (!m || m.era) return;
  const plan = m.plan ?? {}, waits = ["planned", "open"].includes(m.state);
  const item = { state: m.state, type: m.kind, until: m.due ?? undefined, open: waits };
  if (!waits) return item;
  const viewer = viewerWindow ?? (caller ? through(hub, caller) : hub);
  const { values, refs, blocked } = gather(hub, m, hub.now(), true, viewer);
  const rules = m.state === "open" ? { closes: values.rules.closes }
    : { when: plan.when && compile(plan.when), until: plan.until && compile(plan.until) };
  const silent = m.state === "open" && values.silentNames?.length ? values.silentNames : undefined;
  let say;
  if (!blocked && (!caller || caller.owner || caller.name === "user" || owns(hub, caller, m))) {
    try {
      const shared = gather(hub, m, hub.now(), true);
      if (shared.blocked && shared.unshared?.length) {
        say = "not every reader can see " + shared.unshared[0] + "; change the readers or grant access";
      }
    } catch {}
  }
  return { ...item, blocked, refs: [...refs].filter(ref => !/^(?:person|session|zone)\//.test(ref)), values, for: silent, say,
    rules: Object.entries(rules).filter(([, rule]) => rule).map(([key, rule]) => ({ key, rule, from: m.kind })),
    next: plan.next > hub.now() ? plan.next : undefined };
}

function refusePlan(hub, m, error) {
  if (m.state !== "planned" || ![403,404].includes(error.status) && !["right","missing"].includes(error.code)) throw error;
  drop(hub, m.id, "hub", "access changed");
}

function schedule(hub, m, action, now) {
  const { plan } = m;
  const repeating = action.do !== "send";
  const round = m.round + 1;
  const child = repeating ? { ...m, id: undefined, round, re: m.id, at: now,
    plan: { duration: plan.duration, wait: plan.wait, parent: m.id } } : m;
  const old = m.replaces && hub.tables.message.get(m.replaces);
  let from, resolved;
  try {
    from = sender(hub, m);
    resolved = delivery(hub, m, from, repeating ? m : m.re && hub.tables.message.get(m.re), old);
  } catch (error) {
    return refusePlan(hub,m,error);
  }
  if (!repeating) return dispatch(hub, m, from, resolved, true);
  const { next, skipped } = calendar(plan.next ?? plan.at ?? now, plan.every, now);
  const missed = skipped + Number(action.do === "skip");
  const updated = { ...plan, next, skipped: (plan.skipped ?? 0) + missed };
  if (missed) count(hub, "plan.skipped", null, missed, scopeOfMessage(hub, m));
  if (action.do === "skip") return hub.tables.message.set(m.id, { plan: updated });
  count(hub, "plan.round", null, 1, scopeOfMessage(hub, m));
  const sent = dispatch(hub, child, from, resolved);
  hub.tables.message.set(m.id, { round, plan: { ...updated, last: sent.id } });
}

const clip = (text, max) => {
  const s = String(text ?? "").trim().replace(/\s+/g, " ");
  return s.length <= max ? s : s.slice(0, max - 1).trimEnd() + "…";
};
const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");
const tail = reason => reason ? " — " + reason : "";
function aboutOf(m) {
  const line = (rendered(m) ?? "").trim().replace(/^(?:@[\w./*-]+[,:]?\s+)+/, "").split(/\r?\n/)[0].trim();
  const title = clip(line, 80);
  return title ? "(#" + m.id + ": " + title + ")" : "(#" + m.id + ")";
}
function noteOf(text, omit) {
  const s = clip(text, 240);
  if (!s) return "";
  return omit && s.toLowerCase() === String(omit).trim().toLowerCase() ? "" : s;
}
function plainValue(v) {
  if (v == null) return "";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (Array.isArray(v)) return v.map(plainValue).filter(Boolean).join(", ");
  if (typeof v === "object") return Object.entries(v).map(([k, x]) => (k + " " + plainValue(x)).trim()).join(", ");
  return clip(v, 160);
}
function plainResult(result) {
  if (!result || typeof result !== "object") return "";
  const entries = Object.entries(result).filter(([, v]) => v != null &&
    (!Array.isArray(v) || v.length) && (typeof v !== "object" || Array.isArray(v) || Object.keys(v).length));
  if (!entries.length) return "";
  if (entries.length === 1 && entries[0][0] === "text") return clip(entries[0][1], 240);
  return entries.map(([k, v]) => k + ": " + plainValue(v)).join(", ");
}
function lastSummary(hub, m, result) {
  if (!result || typeof result !== "object") return "";
  if (result.votes && typeof result.votes === "object") {
    const entries = Object.entries(result.votes).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    const cast = entries.reduce((sum, [, n]) => sum + n, 0);
    if (result.valid && result.choice != null) {
      const last = m.plan?.last && hub.tables.message.get(m.plan.last);
      const total = Math.max(last ? addressed(hub, last.id).length : 0, cast);
      const won = result.votes[result.choice] ?? 0;
      const others = entries.filter(([k]) => k !== result.choice).map(([k, n]) => k + " " + n).join(", ");
      return result.choice + ": " + won + " of " + total + (others ? ", " + others : "");
    }
    return entries.map(([k, n]) => k + " " + n).join(", ");
  }
  if (typeof result.yes === "boolean") {
    const reason = noteOf(result.text, result.yes ? "yes" : "no");
    return (result.yes ? "Approved" : "Not approved") + (reason ? ": " + reason : "");
  }
  if (typeof result.agreed === "boolean") {
    const reason = noteOf(result.text, "done");
    return (result.agreed ? "Agreed" : "No agreement") + (reason ? ": " + reason : "");
  }
  if (Array.isArray(result.parts)) {
    const miss = result.missing?.length ? ", skipped " + result.missing.join(", ") : "";
    return plural(result.parts.length, "part") + miss;
  }
  return plainResult(result);
}
function closedNotice(hub, m, f, result, why, plan) {
  const about = aboutOf(m);
  if (m.state === "planned") {
    const last = lastSummary(hub, m, result);
    if (why === "most") return "Schedule finished after " + plural(m.round, "round") + " " + about + tail(last);
    if (m.round > 0) return "Schedule ended after " + plural(m.round, "round") + " " + about + tail(last);
    return "Schedule ended before sending " + about;
  }
  const type = lookup(hub, m.kind, m.v);
  if (f.rules.way === "line" || type.is("relay")) {
    const parts = f.replies.length, skipped = f.skipped ?? [];
    const miss = skipped.length ? ", skipped " + skipped.join(", ") : "";
    if (!parts) return "Relay ended with no replies" + miss + " " + about;
    const head = why === "due" ? "Relay timed out" : "Relay complete";
    const book = plan.book ? " in " + plan.book.ref : "";
    const first = head + ": " + plural(parts, "part") + book + miss + " " + about;
    const body = plan.book ? f.replies.at(-1).text : f.replies.map(r => r.by + ": " + r.text).join("\n");
    return body ? first + "\n" + body : first;
  }
  if (type.is("vote") || result?.votes && typeof result.votes === "object") {
    const entries = Object.entries(result?.votes ?? {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    const cast = entries.reduce((sum, [, n]) => sum + n, 0), total = Math.max(f.readers ?? 0, cast);
    if (result?.valid && result.choice != null) {
      const won = result.votes?.[result.choice] ?? 0;
      const others = entries.filter(([k]) => k !== result.choice).map(([k, n]) => k + " " + n).join(", ");
      const tally = result.choice + ": " + won + " of " + total + (others ? ", " + others : "");
      const winner = f.replies.findLast(r => r.choice === result.choice && noteOf(r.text, result.choice));
      const reason = winner ? noteOf(winner.text, result.choice) : (others ? "" : noteOf(result.text, result.choice));
      return tally + " " + about + tail(reason);
    }
    if (!cast) return (why === "due" ? "No votes in time" : "No votes") + " " + about;
    const tally = entries.map(([k, n]) => k + " " + n).join(", ");
    return (why === "due" ? "No clear result in time" : "No clear result") + ": " + tally + " " + about;
  }
  if (type.is("approval") || typeof result?.yes === "boolean") {
    if (result?.yes) {
      const reply = f.replies.findLast(r => r.choice === "yes" && noteOf(r.text, "yes"));
      return "Approved " + about + tail(reply ? noteOf(reply.text, "yes") : noteOf(result.text, "yes"));
    }
    if (why === "due") {
      const reply = f.replies.findLast(r => noteOf(r.text, r.choice));
      return "Not approved in time " + about + tail(reply ? noteOf(reply.text, reply.choice) : noteOf(result?.text));
    }
    const reply = f.replies.findLast(r => r.choice === "no" && noteOf(r.text, "no"));
    return "Not approved " + about + tail(reply ? noteOf(reply.text, "no") : noteOf(result?.text, "no"));
  }
  if (type.is("dialogue") || f.rules.back === "often" || typeof result?.agreed === "boolean") {
    const limit = m.data?.rounds, rounds = Math.max(1, limit && f.round > limit ? limit : f.round ?? m.round ?? 1);
    const reply = f.replies.findLast(r => noteOf(r.text, "done"));
    const reason = reply ? noteOf(reply.text, "done") : noteOf(result?.text, "done");
    if (result?.agreed) return "Agreed after " + plural(rounds, "round") + " " + about + tail(reason);
    if (why === "due") return "Time up without agreement after " + plural(rounds, "round") + " " + about + tail(reason);
    return "Ended without agreement after " + plural(rounds, "round") + " " + about + tail(reason);
  }
  if (type.is("announcement")) return "Announcement ended " + about;
  if (type.is("question")) {
    const need = m.data?.need ?? 1, got = f.replies.length, reason = noteOf(result?.text);
    if (why === "due") {
      if (!got) return "No answer in time " + about;
      return "Timed out with " + got + " of " + need + " " + (need === 1 ? "answer" : "answers") + " " + about + tail(reason);
    }
    return "Answered " + about + tail(reason);
  }
  return (why === "due" ? "Timed out" : "Closed") + " " + about + tail(plainResult(result));
}

function settle(hub, m, f, why, now) {
  const result = m.state === "planned" ? f.result : outcome(f);
  const answered = f.replies[0]?.at, scope = scopeOfMessage(hub, m);
  if (answered != null) count(hub, "answered", m.kind, 1, scope);
  if (why === "due") count(hub, "expired", m.kind, 1, scope);
  if (f.rules.way === "line" && f.skipped.length) count(hub, "relay.missing", null, f.skipped.length, scope);
  if (f.rules.back === "often" && result?.agreed) count(hub, "dialogue.agreed", null, 1, scope);
  const plan = { ...m.plan, why, accepted: f.replies.map(r => r.id) };
  hub.tables.message.set(m.id, { state: "done", closed: now, round: f.round, answered, result, plan, wake: null });
  hub.modules.human?.settle?.(hub, "message/" + m.id, why);
  hub.emit("message.closed", { ref: "message/" + m.id, zone: m.zone, data: { why } });
  if (f.rules.tells === "all" || f.rules.way === "line" || why === "due" || m.state === "planned") {
    const to = new Set([m.sender]);
    if (f.rules.tells === "all") for (const r of addressed(hub, m.id)) to.add(r.name);
    const text = closedNotice(hub, m, f, result, why, plan).slice(0, 4000);
    for (const n of to) if (n !== "hub" && n !== "@lead")
      tell(hub, n, text, { re: m.id, zone: m.zone, files: plan.book && [plan.book.ref] });
  }
  if (plan.parent) step(hub, plan.parent);
}

function bindRelay(hub, m, replies, closing) {
  if (!replies.length) return false;
  const size = replies.reduce((n, r) => n + r.text.length + r.by.length + 4, m.text.length);
  if (size <= (closing ? 3800 : 8000) && !m.plan.book) return false;
  const parts = replies.map(r => r.id);
  const previous = m.plan.book?.parts;
  if (previous?.length === parts.length && previous.every((id,i) => id === parts[i])) return false;
  const binding = hub.order("message.bind", { key: m.id + "/" + m.round + "/" + parts.join(","),
    ref: "message/" + m.id, data: { id:m.id, parts }, by:m.sender, trace:m.trace });
  hub.tables.message.set(m.id, { plan: { ...m.plan, binding:binding.id }, wake:null });
  return true;
}

export function relayBook(hub, caller, entry, n) {
  if (!Number.isSafeInteger(entry) || !Number.isSafeInteger(n) || entry < 1 || n < 1) return false;
  const file = hub.tables.artifact.get(entry);
  if (!file || file.gone || file.held) return false;
  const id = /^\/relays\/M(\d+)\.md$/.exec(file.place)?.[1];
  const m = id && hub.tables.message.get(Number(id)), book = m?.plan?.book;
  if (book?.entry !== entry || book.version !== n || file.zone !== m.zone || !["open","done"].includes(m.state)) return false;
  if (!owns(hub,caller,m) && !voice(hub,m.id,caller.name)) return false;
  if (m.zone) return may(hub,caller,"see",m.zone);
  const station = hub.tables.session.get(caller.name);
  if (station) return !!station.zone && !boundary(hub,station.zone) && may(hub,caller,"see",station.zone);
  if (caller.person !== caller.name) return false;
  const zones = new Set(m.plan.route.flat().map(r => hub.tables.session.get(r.name)?.zone).filter(Boolean));
  return zones.size > 0 && [...zones].every(zone => !boundary(hub,zone) && may(hub,caller,"see",zone));
}

export const bind = {
  died: "repeat", most: 2,
  async run(hub, job) {
    const { id, parts } = job.data;
    const m = hub.tables.message.get(id);
    if (m?.state !== "open" || m.plan.binding !== job.id || !local(hub,m)) return;
    const body = () => [m.text, ...parts.map(n => {
      const r = hub.tables.message.get(n);
      if (r?.state !== "done" || r.re !== id || !r.text) fail("clash", "the relay changed while gathering its parts");
      return "#" + n + " " + r.sender + ": " + r.text;
    })].join("\n\n");
    const text = body();
    const original = hub.tables.session.get(m.sender);
    const by = original?.ended != null || original?.after ? original.person || "user" : m.sender;
    const author = participant(hub, by);
    if (!author) fail("right", "the relay author is no longer a member");
    return hub.modules.context.writeRelay(hub, m, text, {
      ...author, zone:m.zone,
      commit: save => hub.tx(() => {
        const row = hub.tables.message.get(id);
        if (row?.state !== "open" || row.plan.binding !== job.id || !local(hub,row)) return;
        if (body() !== text) fail("clash", "the relay changed before publication");
        const entry = save();
        if (!["head","same"].includes(entry.state)) fail("state", "the relay needs review before it can be handed on");
        const ref = "A" + entry.id + "@" + entry.version;
        hub.tables.message.set(id, { plan: { ...row.plan, binding:undefined, book:{ entry:entry.id, version:entry.version, ref, parts } } });
        step(hub, id);
        return ref;
      })
    });
  },
  failed(hub, job) {
    const m = hub.tables.message.get(job.data.id);
    if (m?.state === "open" && m.plan.binding === job.id) drop(hub,m.id,"hub","relay file could not be committed");
  }
};

function expire(hub, m, why) {
  drop(hub, m.id, "hub", why);
  if (m.sender && m.sender !== "hub" && m.sender !== "@lead") {
    try {
      tell(hub, m.sender, "#" + m.id + " was never sent: it waited until its end");
    } catch (error) {
      if (![403, 404].includes(error.status) && !["right", "missing"].includes(error.code)) throw error;
    }
  }
}

function advance(hub, m, f, action, now) {
  if (f.rules?.way === "line" && (action.do === "station" || action.do === "close") &&
      bindRelay(hub, m, f.replies, action.do === "close" || m.round === f.stations)) return;
  const { plan = {} } = m;
  if (action.do === "close") return settle(hub, m, f, action.why, now);
  if (action.do === "drop") return expire(hub, m, action.why);
  if (m.state === "planned") return schedule(hub, m, action, now);
  if (action.do === "station") {
    const round = m.round + 1;
    const skipped = [...f.skipped, ...(f.here < Math.min(f.need, f.capacity) ? f.silentNames : [])];
    const newPlan = { ...plan, skipped, since: now, reminded: false, raised: [], raisedAt: undefined };
    hub.tables.message.set(m.id, { round, plan: newPlan });
    const group = plan.route[round - 1];
    if (group) {
      issue(hub, m.id, group, now);
      notify(hub, { ...m, round }, group);
    }
  } else if (action.do === "remind") {
    hub.tables.message.set(m.id, { plan: { ...plan, reminded: true } });
    for (const name of f.silentNames) {
      hub.emit("advice.question", { by: "hub", zone: m.zone, ref: "message/" + m.id, data: { who: m.sender, key: m.id } });
      tell(hub, name, "Please answer #" + m.id + ": swarm thread " + m.id, { re: m.id, urgent: true });
    }
  } else if (action.do === "raise") {
    hub.tables.message.set(m.id, { plan: { ...plan, raised: [...plan.raised ?? [], action.to], raisedAt: now } });
    if (!f.rules.reply?.choice && action.to !== "user")
      issue(hub, m.id, [{ name: action.to, via: "raised" }]);
    else {
      const body = "No answer to #" + m.id + " yet.";
      tell(hub, action.to, body, { zone: m.zone });
      if (action.to === "user") escalateHuman(hub, m, body);
    }
    tell(hub, m.sender, "No answer to #" + m.id + "; notified " + action.to + ".", { zone: m.zone });
  }
}

const look = stepper({
  item: (hub, id) => hub.tables.message.get(id),
  waits: m => !m.era && ["held", "planned", "open"].includes(m.state),
  gather(hub, m) {
    if (m.plan?.binding || m.state === "planned" && hub.modules.guard?.quarantined?.(hub, m.sender, m.source)) return { blocked: true };
    if (m.state === "planned") {
      const sender = hub.tables.session.get(m.sender), refs = new Set();
      let until = Infinity;
      const hold = hits => {
        for (const h of hits) {
          refs.add("halt/" + h.id);
          if (h.until != null) until = Math.min(until, h.until);
        }
      };
      if (sender?.held || sender?.state === "held") refs.add("session/" + m.sender);
      const halted = hub.modules.human?.halted;
      if (halted) {
        if (sender) {
          hold(halted(hub, sender));
          if (m.task && m.task !== sender.task) hold(halted(hub, "task/" + m.task));
          if ((m.zone ?? null) !== (sender.zone ?? null)) hold(halted(hub, m.zone ? "zone/" + m.zone : "*"));
        } else {
          const human = m.sender === "user" || Boolean(hub.tables.person?.get(m.sender));
          hold(halted(hub, { zone: m.zone, task: m.task, ...(human ? { person: m.sender } : {}) }));
          if (m.task) hold(halted(hub, "task/" + m.task));
        }
      }
      if (refs.size) return Number.isFinite(until) ? { blocked: true, refs, next: until } : { blocked: true, refs };
    }
    if (m.state === "held") return { values: {} };
    let facts;
    try { facts = gather(hub, m, hub.now()); }
    catch (error) {
      refusePlan(hub,m,error);
      return { blocked:true };
    }
    const { values } = facts;
    if (values.rules?.back === "often" && values.round !== m.round) hub.tables.message.set(m.id, { round: values.round });
    return facts;
  },
  next(m, f, now) {
    const action = next(m, f, now);
    return action.do === "wait" ? { ...action, at: action.wake } : { ...action, f, now };
  },
  apply(hub, m, action) { advance(hub, m, action.f, action, action.now); }
});

const PLAN_WAIT = 30 * 86_400_000;

export function step(hub, id) {
  if (!local(hub, hub.tables.message.get(id))) return endGrace(hub, id);
  const waiting = look(hub, id);
  const row = hub.tables.message.get(id);
  let wake = waiting?.next ?? null;
  if (row?.state === "planned" && row.plan?.when && !hub.modules.guard?.quarantined?.(hub, row.sender, row.source)) {
    const expires = Math.min(row.at + PLAN_WAIT, row.due ?? Infinity);
    if (hub.now() >= expires) {
      expire(hub, row, "due");
      return waiting ? { refs: waiting.refs } : undefined;
    }
    if (wake == null || expires < wake) wake = expires;
  }
  if (wake == null) endGrace(hub, id);
  if (hub.tables.message.get(id).wake !== wake) hub.tables.message.set(id, { wake });
  return waiting && wake != null ? { ...waiting, next: wake } : waiting;
}

export function condition(hub, source, timeout, caller) {
  let rule;
  try { rule = compile(source); }
  catch (error) { fail("content", error.message); }
  const signal = caller.signal ? AbortSignal.any([caller.signal, hub.signal]) : hub.signal;
  const key = "message.condition/" + caller.name;
  const end = hub.now() + timeout;
  const box = mailbox(hub);
  box.conditions ??= new Map();
  box.conditions.get(key)?.();
  return new Promise((resolve, reject) => {
    let refs = new Set();
    const off = hub.listen(news => {
      if (news.refs && !news.refs.isDisjointFrom(refs)) check();
    });
    const abort = () => finish(false);
    function finish(met, error) {
      off();
      signal.removeEventListener("abort", abort);
      hub.at(key);
      box.conditions.delete(key);
      if (error) reject(error);
      else resolve({ met, exit: met ? 0 : 1, say: met ? "condition met" : "time is up" });
    }
    function check() {
      try {
        const target = participant(hub, caller.name);
        const author = rule.names.size && target ? through(hub, target) : undefined;
        const facts = project(hub, { rules:[rule], values:{now:hub.now()}, author, audience:[] });
        refs = facts.refs;
        if (facts.blocked) return finish(false, problemOf("missing", "there is no such item"));
        if (rule.run(facts.values) === true) return finish(true);
        if (hub.now() >= end) return finish(false);
        hub.at(key, Math.min(end, rule.next(facts.values) ?? end), check);
      } catch (error) { finish(false, error); }
    }
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once:true });
    box.conditions.set(key,abort);
    check();
  });
}
