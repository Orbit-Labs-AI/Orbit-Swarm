import { compile } from "../../core/rule.mjs";

const day = 86_400_000;
const rule = source => typeof source === "string" ? compile(source) : source;
const wait = wake => wake == null ? { do: "wait" } : { do: "wait", wake };
const close = why => ({ do: "close", why });

export function rulesOf(type) {
  const rules = Object.fromEntries(Object.keys(type.rules).map(k => [k, type.take(k)]));
  rules.closes = type.rule("closes");
  rules.result = Object.fromEntries(Object.keys(rules.result ?? {}).map(k => [k, type.rule("result", k)]));
  return rules;
}

export function factsAt(type, m, people, rows, now, { who, group } = {}) {
  const rules = rulesOf(type), plan = m.plan ?? {};
  if (plan.wait) rules.wait = plan.wait;
  const roles = new Map(people.map(r => [r.instead ?? r.name, r.as ?? "none"]));
  const voiceOf = who ?? (name => {
    const direct = people.find(r => r.name === name);
    if (direct) return direct.instead ?? direct.name;
    const proxy = people.find(r => r.instead === name);
    if (proxy) return name;
    return (rules.anyone || rules.back === "often" && name === m.sender) ? name : undefined;
  });
  const replies = answers(m.id, rules.back, rows, voiceOf);
  for (const r of replies) r.as = roles.get(r.by) ?? "none";
  const countPeople = people.length + 1;
  const facts = { ...m.data, rules, at: m.at, now, due: m.due, round: m.round, most: plan.most,
    readers: people.length, people: countPeople, replies };
  if (rules.back === "often") Object.assign(facts, dialogue(replies, countPeople));
  const active = group ?? people;
  const silent = active.filter(r => !replies.some(reply => reply.by === (r.instead ?? r.name)));
  facts.silent = silent.length > 0;
  facts.silentNames = silent.map(r => r.name);
  return facts;
}

export function next(m, facts, now) {
  const p = m.plan ?? {}, { rules = {} } = facts;
  const values = { ...m.data, at: m.at, due: m.due, round: m.round, most: p.most ?? 24, ...facts, now };
  const future = (...dates) => wait(dates.filter(at => at > now).sort((a, b) => a - b)[0]);
  if (m.state === "held") {
    const expires = Math.min(m.due ?? Infinity, m.at + 7 * day);
    return now >= expires ? { do: "drop", why: "expired" } : wait(expires);
  }
  if (m.state === "planned") {
    const when = rule(p.when), until = rule(p.until);
    if (until?.run(values) === true) return close("until");
    if (p.every && m.round >= (p.most ?? 24)) return close("most");
    const blocked = when && when.run(values) !== true;
    const expires = blocked ? Math.min(m.at + 30 * day, m.due ?? Infinity) : m.due;
    if (expires != null && now >= expires) return { do: "drop", why: "due" };
    const at = p.next ?? p.at;
    if (at > now || blocked) return future(at, expires, when?.next(values), until?.next(values));
    if (!p.every) return { do: "send" };
    return { do: facts.lastOpen ? "skip" : "round" };
  }
  if (m.state !== "open") return wait();
  if (facts.graceEnd != null || m.due != null && now >= m.due) return facts.graceEnd > now ? wait(facts.graceEnd) : close("due");
  const closes = rule(rules.closes);
  if (closes ? closes.run(values) === true : !rules.back || rules.back === "none") return close("rule");
  const since = p.since ?? m.at;
  let station, remind, raise;
  if (rules.way === "line") {
    station = since + rules.wait;
    if (facts.here >= Math.min(values.need ?? 1, facts.capacity ?? Infinity) || now >= station) return { do: "station" };
  }
  if (rules.remind && facts.silent) {
    if (!p.reminded) {
      remind = since + rules.remind;
      if (now >= remind) return { do: "remind" };
    } else if (facts.raiseTo) {
      raise = (p.raisedAt ?? since + rules.remind) + rules.remind;
      if (now >= raise) return { do: "raise", to: facts.raiseTo };
    }
  }
  return future(m.due, closes?.next(values), station, remind, raise);
}

export function outcome(facts) {
  const result = {};
  for (const [key, expression] of Object.entries(facts.rules.result ?? {})) {
    const value = rule(expression).run(facts);
    if (value !== undefined) result[key] = value;
  }
  return result;
}

const order = (a, b) => a.at - b.at || (a.machine < b.machine ? -1 : a.machine > b.machine ? 1 : a.id - b.id);

export function answers(id, back, rows, voice) {
  const heard = new Map();
  for (const row of rows.filter(r => r.re === id && r.state === "done" && (!r.kind || r.kind === "answer" || r.reply)).sort(order)) {
    const by = voice(row.sender);
    if (!by) continue;
    const key = back === "once" ? by : row.id;
    heard.delete(key);
    heard.set(key, { ...row.data, id: row.id, text: row.text, by, at: row.at, as: row.as ?? "none" });
  }
  return [...heard.values()];
}

export function dialogue(replies, people) {
  const agreed = new Set();
  let speaker, turns = 0;
  for (const { by, done } of replies) {
    if (by !== speaker) turns++;
    speaker = by;
    if (done) agreed.add(by);
    else agreed.clear();
  }
  return { round: 1 + Math.floor(turns / people), done: agreed.size };
}

export function calendar(at, every, now) {
  if (every % day) {
    const skipped = Math.max(0, Math.floor((now - at) / every));
    return { next: at + (skipped + 1) * every, skipped };
  }
  // Advance whole days in wall time from the original anchor, including across changes of offset.
  const time = n => {
    const d = new Date(at);
    return d.setDate(d.getDate() + n * (every / day));
  };
  let skipped = Math.max(0, Math.floor((now - at) / every));
  while (skipped && time(skipped) > now) skipped--;
  while (time(skipped + 1) <= now) skipped++;
  return { next: time(skipped + 1), skipped };
}
