import { check, ownWords } from "../../core/guard.mjs";
import { language, words as phrase } from "../../core/guard-words.mjs";
import { alike } from "../../core/guard-text.mjs";
import { mask } from "../../core/scrub.mjs";
import { of, independent, localReaders } from "../../core/origin.mjs";
import { body, count, DAY, digest, fail, isolated, lookup, machine, pending, resolve, scopeOf, spotlight, visible } from "./common.mjs";
import { allowed, noteStages } from "./stages.mjs";
import { activeSet, mark } from "./sets.mjs";
import { frequency, judgement } from "./alarms.mjs";
import { quarantined, rateStatus } from "./quarantine.mjs";
const HOUR = 3_600_000;
const pendingSQL = "state IN ('held','asking')";
const group = (hub, item) => pending(item) && item.kind === "text" ?
  hub.tables.hold.all("WHERE first=? AND hub=? AND " + pendingSQL + " ORDER BY id", item.first, item.hub) : [item];
const similar = (a, b) => alike(a.print, b.print, Math.max(a.size, b.size));
const sender = (by, source) => source || by;
const details = new WeakMap();

function recent(hub, scope) {
  return hub.store.all("SELECT * FROM guard_print WHERE scope=? AND at>?", scope, hub.now() - DAY);
}

export function signals(hub, answer, input) {
  const { from, zone = from?.zone, readers = [], forward = false } = input;
  const scope = scopeOf(hub, zone, input.scope);
  const { by = "outside", source, print } = answer;
  const key = sender(by, source);
  const origin = typeof from?.origin === "object" && from.origin || of(hub, by);
  const taskRow = input.task && hub.tables.task?.get?.(input.task);
  const priv = input.private === true || Boolean(taskRow && (taskRow.private || taskRow.spec?.private));
  details.set(answer, { zone, scope, readers, person: from?.person, origin, policy: input.policy ?? answer.strict, private: priv });
  if (quarantined(hub, by, source)) return "quarantine";
  if (ownWords(hub, input, answer.strict)) return;
  const review = input.where === "guard.review" && from?.name === from?.person && ["terminal", "device"].includes(from?.proof);
  if (!review) {
    const auto = rateStatus(hub, scope, key);
    if (auto) {
      answer.rate = { count: auto.count, ends: auto.ends };
      if (auto.kind === "rate" && key && key !== "hub") {
        const recent = hub.store.value(
          "SELECT 1 FROM event WHERE kind='guard.held' AND code='held.run' AND thing=? AND at>? LIMIT 1",
          "person/" + key, hub.now() - HOUR
        );
        if (!recent) {
          hub.emit("guard.held", {
            ref: "person/" + key, zone, by: "guard", level: 2,
            class: "access", code: "held.run", thing: "person/" + key,
            text: `Sender ${key} triggered ${auto.count} guard holds within one hour.`,
            data: { sender: key, count: auto.count, ends: auto.ends, code: "held.run" }
          });
        }
      }
      return auto.kind;
    }
  }
  const size = answer.text.length;
  const held = hub.store.all("SELECT print,size FROM hold WHERE scope=? AND at>? AND kind='text' AND state IN ('held','asking','dropped')", scope, hub.now() - DAY);
  if (held.some(row => similar(row, { print, size }))) return "previous";
  if (!forward || readers.length) {
    const prior = recent(hub, scope);
    const copies = new Set();
    let copied = false;
    for (const row of prior) {
      if (!similar(row, { print, size })) continue;
      if (JSON.parse(row.readers).includes(by)) copied = true;
      if (row.copied) copies.add(row.by);
    }
    if (copied && !forward) answer.hits.push({ rule: "copy", class: "copy", how: "signal", score: copies.add(by).size >= 3 ? 0.6 : 0.3, at: 0, to: size });
    if (answer.hits.some(h => !h.evidence && ["act", "bait"].includes(h.class)) &&
        readers.some(r => !prior.some(p => p.by === by && JSON.parse(p.readers).includes(r))))
      answer.hits.push({ rule: "first", class: "first", how: "signal", score: 0.1, at: 0, to: size });
  }
}

/** Which people hear of a held text: the members who lead its zone, and the owner always. raise() leaves out whoever has no right there. */
const judges = (hub, { zone }) => zone && [...hub.tables.person?.all("WHERE state='open' ORDER BY id").map(({ id }) => id) ?? [], "user"];
function ask(hub, item) {
  const zone = item.zone ?? "*", now = hub.now(), interval = hub.setting("guardAsk");
  const previous = hub.store.value("SELECT at FROM guard_notice WHERE zone=?", zone);
  const asked = [...item.asked];
  let who = null;
  for (let z = hub.tables.zone?.get(zone); z; z = z.parent && hub.tables.zone.get(z.parent)) {
    const lead = z.chief && hub.tables.session?.get(z.chief);
    if (lead && !lead.ended && !asked.includes(lead.name) && independent(hub, { ...lead, person: lead.person ?? "user" }, item)) {
      who = lead.name;
      break;
    }
    if (z.isolated) break;
  }
  const notify = previous == null || now - previous >= interval;
  if (notify) {
    asked.push(who ?? "@human");
    hub.store.run("INSERT OR REPLACE INTO guard_notice VALUES(?,?)", zone, now);
    hub.emit("guard.requested", { zone: item.zone, data: { case: item.id, who } });
    if (!who && hub.modules.human?.raise) {
      const lang = language(hub), summary = (lang === "zh" ? item.zh : item.say) ?? phrase(lang, "approval");
      hub.modules.human.raise(hub, { type: "held", source: "guard/" + item.id, zone: item.zone, to: judges(hub, item), data: { case: "G" + item.id, summary } });
    }
  }
  const wake = notify && !who ? item.ends : Math.min(item.ends, (notify ? now : previous) + interval);
  hub.tables.hold.set(item.id, { asked, wake });
}

export function open(hub, fields, options = {}) {
  const at = hub.now(), here = machine(hub);
  const ends = Math.min(fields.ends ?? Infinity, at + hub.setting("guardKeep"));
  let first;
  if (fields.kind === "text") {
    const actOf = thing => typeof thing === "string" ? thing.split(":")[0] : "";
    const act = actOf(fields.thing);
    const pending = hub.tables.hold.all("WHERE hub=? AND zone IS ? AND scope=? AND kind='text' AND policy=? AND ruleset=? AND " + pendingSQL,
      here, fields.zone, fields.scope, fields.policy, fields.ruleset);
    first = pending.find(row => actOf(row.thing) === act && similar(row, fields))?.first;
  }
  const id = hub.tables.hold.add({ at, hub: here, ...fields, first: first ?? 0, asked: [], ends });
  if (first == null) hub.tables.hold.set(id, { first: id });
  const item = hub.tables.hold.get(id);
  if (first != null) count(hub, "joined", item.zone, options);
  count(hub, "held." + item.class, item.zone, options);
  hub.emit(first == null ? "guard.held" : "guard.joined", { zone: item.zone, data: { case: id, thing: item.thing, class: item.class } });
  if (item.state === "held") {
    if (first == null) ask(hub, item);
    else hub.tables.hold.set(id, { wake: ends });
  }
  return hub.tables.hold.get(id);
}

export function save(hub, answer, options) {
  const { thing, due, revision } = options;
  const words = mask(options.words ?? answer.text);
  const info = details.get(answer);
  const batch = thing?.startsWith("batch:");
  if (batch) {
    const prior = hub.tables.hold.first("WHERE kind='batch' AND hub=? AND thing=?", machine(hub), thing);
    if (prior) {
      if (prior.by !== answer.by || prior.digest !== digest(answer.text)) throw fail("clash", "The batch line changed.");
      return prior;
    }
  }
  const zone = options.zone ?? info?.zone ?? null;
  const scope = scopeOf(hub, zone, options.scope ?? info?.scope);
  const { action, by = "outside", score, hits, source, strict: trust, origin, print, set: ruleset, ms } = answer;
  if (answer.failed) {
    hub.store.run("INSERT OR REPLACE INTO guard_pause VALUES(?,?,?)", answer.set, answer.failed, hub.now() + HOUR);
    hub.emit("guard.ruleFailed", { zone, level: 3, data: { rule: answer.failed, set: answer.set } });
  }
  const scopeOptions = { private: info?.private === true };
  const screened = count(hub, "screened", zone, scopeOptions);
  if (action === "refuse") { count(hub, "refused", zone, scopeOptions); return; }
  if (!info || info.scope !== scope) throw fail("broken", "The guard needs the same visibility scope at check and commit.");
  if (action === "clean" || action === "mask") count(hub, action === "clean" ? "cleaned" : "masked", zone, scopeOptions);
  const now = hub.now(), size = answer.text.length, here = machine(hub);
  let item;
  if (action === "hold") {
    if (!thing) throw fail("content", "This text must be held for review.");
    const sources = [...new Set([...(info.origin.sources ?? []), ...(source ? [source] : [])])];
    const asking = !batch && answer.stage && !answer.stage.shadow;
    item = open(hub, { kind: batch ? "batch" : "text", words: batch ? answer.text : undefined, thing, zone, scope, state: asking ? "asking" : "held",
      wake: asking ? Math.min(now + 10000, due ?? Infinity) : null, class: answer.class ?? "review", by, person: info.person, trust, origin,
      sources: sources.slice(0, 64), incomplete: !!info.origin.incomplete || sources.length > 64, source, score, ruleset, size, print,
      policy: info.policy, digest: digest(words), revision: revision == null ? null : String(revision), ends: due, forced: answer.forced,
      remark: answer.remark, say: answer.say, zh: answer.zh }, scopeOptions);
    answer.case = item.id;
  }
  frequency(hub, zone, screened, item, scopeOptions);
  if (!batch && answer.stage && thing) {
    const data = { ...answer.stage, zone, thing, by, hold: item?.id, deadline: Math.min(now + 10000, item?.ends ?? Infinity), digest: digest(words) };
    hub.order("guard.ask", { key: digest([thing, now, data.digest]), data, by });
  }
  const screenRow = { at: now, hub: here, thing, zone, place: answer.place ?? answer.where ?? "text",
    by, trust, origin, stage: "rules", action, score, hits, ruleset, ms, hold: item?.id };
  const recorded = (hits?.length ?? 0) > 0 || Boolean(item) || Boolean(answer.stage) || action !== "pass";
  if (recorded) {
    if (thing || item) hub.tables.screening.add(screenRow);
    else hub.after(() => { if (!hub.closing && !hub.store.readOnly) hub.tx(() => hub.tables.screening.add(screenRow)); });
  }
  if (batch || !thing) return item;
  const seq = hub.tables.guard_print.add({ at: now, hub: here, thing, zone, scope, by, readers: JSON.stringify(info.readers),
    print, size, score, action, ruleset, trust, copied: Number(hits.some(h => h.rule === "copy")) });
  if (seq % 128 === 0) hub.store.run(`DELETE FROM guard_print WHERE hub=? AND seq<=(
    SELECT seq FROM guard_print WHERE hub=? ORDER BY seq DESC LIMIT 1 OFFSET 4096)`, here, here);
  return item;
}

function finish(hub, item, state, judge, why, automatic = false, remark = null) {
  const at = hub.now();
  const changes = { state, judge, judged: at, why: mask(why), wake: null, ...(remark ? { remark } : {}) };
  if (item.kind === "act" && state === "passed") changes.wake = changes.ends = at + DAY;
  hub.tables.hold.set(item.id, changes);
  if (item.kind === "text") {
    const { owner, key } = resolve(item.thing);
    if (state === "passed") owner.release(hub, key, judge, remark);
    else owner.drop(hub, key, judge, changes.why);
    if (state !== "expired" && !automatic) {
      hub.store.run("UPDATE screening SET good=?, judge=?, judged=? WHERE hold=? AND stage='rules'", Number(state === "dropped"), judge, at, item.id);
      count(hub, (state === "passed" ? "wrong." : "right.") + item.class, item.zone);
      judgement(hub, item);
    }
  }
  hub.emit("guard.judged", { zone: item.zone, by: judge, data: { case: item.id, state } });
  return { id: item.id, state };
}

export function advanceCase(hub, row) {
  const item = hub.tables.hold.get(row.id);
  if (!item || item.hub !== machine(hub) || !pending(item) && !(item.kind === "act" && item.state === "passed")) return;
  if (hub.now() >= item.ends) return finish(hub, item, "expired", "hub", "The review time ended.");
  if (item.wake > hub.now()) return;
  if (item.state === "asking") hub.tables.hold.set(item.id, { state: "held" });
  ask(hub, item);
}

const stricter = (again, item) => ["hold", "refuse"].includes(again.action) || (again.score ?? 0) > (item.score ?? 0);

function recheck(hub, item, text, where, current) {
  if (current.id === item.ruleset || text == null) return null;
  return check(hub, { text, where: where ?? "message", place: where ?? "message", from: { name: item.by, trust: item.trust, origin: item.origin, person: item.person },
    zone: item.zone, origin: item.origin, source: item.source }, current);
}

export function modelDone(hub, { data }, outcome) {
  noteStages(hub, data, outcome);
  if (data.shadow || !data.hold) return;
  const item = hub.tables.hold.get(data.hold);
  if (!item || item.state !== "asking") return;
  if (hub.now() >= item.ends) return advanceCase(hub, item);
  if (outcome?.action && outcome.action !== "hold" && hub.now() < data.deadline && allowed(hub, data) && hub.setting("guardModel") === data.mode &&
      !quarantined(hub, item.by, item.source) && digest(body(hub, item)) === item.digest) {
    const current = activeSet(hub);
    const again = recheck(hub, item, body(hub, item), data.where, current);
    if (!again || !stricter(again, item))
      return finish(hub, item, "passed", "guard", "Automatic clearance.", true, outcome.remark ?? null);
  }
  hub.tables.hold.set(item.id, { state: "held" });
  ask(hub, item);
}

function snapshot(hub, rows) {
  const texts = rows.map(row => body(hub, row));
  const review = digest([activeSet(hub).id, rows.map((row, i) => [row.first, row.id, row.revision, row.state, digest(texts[i])])]);
  return { review, texts };
}

function authorized(hub, caller, item) {
  if (!item || !visible(hub, caller, item)) throw fail("right", "There is no such case.");
}

function requirePerson(caller) {
  if (!caller?.person || caller.name !== caller.person || !["terminal", "device"].includes(caller.proof))
    throw fail("right", "An authenticated person must answer this notice.");
}

export function expirePendingActs(hub, { zone = null, by, keepKey = null, match, why = "Superseded by a newer hand-in." }) {
  if (!hub.tables.hold || !by) return [];
  const here = machine(hub);
  const rows = hub.tables.hold.all(
    "WHERE kind='act' AND hub=? AND zone IS ? AND by=? AND state='held'",
    here, zone, by
  );
  const expired = [];
  for (const row of rows) {
    if (keepKey && row.key === keepKey) continue;
    let parsed;
    try { parsed = JSON.parse(row.words); }
    catch { continue; }
    if (match && !match(parsed, row)) continue;
    finish(hub, row, "expired", "hub", why, true);
    hub.modules.human?.settle?.(hub, "guard/" + row.id, why);
    expired.push(row.id);
  }
  return expired;
}

export function withdraw(hub, id, caller) {
  requirePerson(caller);
  const item = lookup(hub, id);
  authorized(hub, caller, item);
  if (item.hub !== machine(hub) || item.state !== "passed" || !independent(hub, caller, item))
    throw fail("state", "Only an unused approval or a released text can be withdrawn here.");
  const why = "The reviewer corrected the approval.";
  if (item.kind === "act") {
    finish(hub, item, "dropped", caller.name, why);
    return [];
  }
  if (item.kind !== "text" || digest(body(hub, item)) !== item.digest) throw fail("clash", "The text changed.");
  const readers = localReaders(hub, item.thing, { caller, since: item.at }).rows;
  const { owner, key } = resolve(item.thing);
  owner.back(hub, key, why, { exact: true });
  mark(hub, { id: item.thing, why }, caller, false);
  hub.tables.hold.set(item.id, { state: "dropped", wake: null });
  hub.emit("guard.judged", { zone: item.zone, by: caller.name, data: { case: item.id, state: "dropped", corrected: true } });
  return [...new Set(readers.map(r => r.session))];
}

export function noticeDecision(hub, id, caller, state) {
  requirePerson(caller);
  return verdict(hub, { id, one: true, why: "Reviewed in a notice." }, caller, state);
}

export function verdict(hub, args, caller, state) {
  const item = lookup(hub, args.id);
  authorized(hub, caller, item);
  if (item.hub !== machine(hub)) throw fail("away", "This case must be decided at its home.");
  if (!pending(item)) throw fail("state", "G" + item.id + " was " + item.state + " by " + item.judge);
  if (args.one && args.review) throw fail("content", "Choose one of --one and --review.");
  const rows = args.one ? [item] : group(hub, item);
  if (!args.review && rows.length > 1) throw fail("clash", "Use --one or --review with the displayed snapshot.");
  for (const row of rows) {
    authorized(hub, caller, row);
    if (!independent(hub, caller, row)) throw fail("right", "Somebody else must decide this case.");
  }
  const { review, texts } = snapshot(hub, rows);
  if (args.review && args.review !== review) throw fail("clash", "The group changed. Review it again.");
  if (rows.some((row, i) => row.ends <= hub.now() || texts[i] == null)) {
    if (rows.length > 1) throw fail("clash", "The group changed. Review it again.");
    return finish(hub, item, "expired", "hub", "The time or original text is gone.");
  }
  if (rows.some((row, i) => row.kind === "text" && row.digest !== digest(texts[i]))) throw fail("clash", "The text changed.");
  if (state === "passed" && new Set(texts).size > 1) throw fail("clash", "Only identical items can pass together.");
  if (state === "passed") {
    const current = activeSet(hub);
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].kind !== "text") continue;
      const where = hub.tables.screening.first("WHERE hold=? AND stage='rules'", rows[i].id)?.place ?? "message";
      const again = recheck(hub, rows[i], texts[i], where, current);
      if (again && stricter(again, rows[i])) throw fail("clash", "The rules changed. Review it again.");
    }
  }
  const results = rows.map(row => finish(hub, row, state, caller.name, args.why));
  return { ...results[0], n: results.length };
}

export function caseWords({ id, state, kind, thing, from, zone, say, items, review }, lang) {
  const zh = lang === "zh";
  const lines = [[id, state, say].filter(Boolean).join("  ")];
  const meta = [kind && (zh ? "类型: " : "Kind: ") + kind, thing && (zh ? "对象: " : "Thing: ") + thing,
    from?.name && (zh ? "发起: " : "From: ") + from.name, zone && (zh ? "分区: " : "Zone: ") + zone].filter(Boolean);
  if (meta.length) lines.push(meta.join("  "));
  for (const item of items) {
    if (items.length > 1) lines.push("G" + item.id);
    if (!item.text) continue;
    let formatted = false;
    if (kind === "act") {
      try {
        const parsed = JSON.parse(item.text);
        if (parsed && typeof parsed === "object" && parsed.verb) {
          lines.push((zh ? "操作: " : "Verb: ") + parsed.verb);
          const a = parsed.args ?? {};
          if (a.task) lines.push((zh ? "任务: " : "Task: ") + a.task + (a.repo ? " (" + a.repo + ")" : ""));
          if (Array.isArray(a.paths) && a.paths.length) lines.push((zh ? "文件: " : "Paths: ") + a.paths.join(", "));
          if (Array.isArray(a.entries) && a.entries.length) {
            for (const [p, before, after] of a.entries) lines.push(`  ${p}: ${before ?? "(new)"} -> ${after ?? "(deleted)"}`);
          }
          formatted = true;
        }
      } catch {}
    }
    if (!formatted) lines.push(...item.text.split("\n").map(line => "| " + line));
  }
  if (review) lines.push((zh ? "审核键: " : "Review key: ") + review);
  if (items.length > 1) lines.push("--review " + review);
  if (state === "held") {
    const scopeFlag = items.length > 1 ? `--review ${review}` : "--one";
    lines.push(zh
      ? `操作: swarm guard pass ${id} "<原因>" ${scopeFlag}  |  swarm guard drop ${id} "<原因>" ${scopeFlag}`
      : `Actions: swarm guard pass ${id} "<reason>" ${scopeFlag}  |  swarm guard drop ${id} "<reason>" ${scopeFlag}`);
  }
  return lines.join("\n");
}

export function show(hub, { id }, caller, summary = false) {
  const item = lookup(hub, id);
  authorized(hub, caller, item);
  const rows = group(hub, item);
  for (const row of rows) authorized(hub, caller, row);
  const { review, texts } = snapshot(hub, rows);
  const byHuman = caller.name === caller.person;
  const render = text => byHuman || !text ? text : spotlight(text);
  const result = { id: "G" + item.id, state: item.state, kind: item.kind, thing: item.thing, class: item.class, say: item.say, zh: item.zh,
    from: { name: item.by, trust: item.trust, origin: item.origin }, zone: item.zone, score: item.score, n: rows.length,
    refs: rows.map(r => r.thing), review, at: item.at, ends: item.ends, asked: item.asked, next: { at: item.wake },
    may: rows.every(r => pending(r) && independent(hub, caller, r)) ? ["pass", "drop"] : [] };
  const previous = item.kind === "act" ? [] : hub.tables.hold.all("WHERE scope=? AND judged IS NOT NULL AND id<>? ORDER BY judged DESC LIMIT 4096", item.scope, item.id)
    .filter(row => visible(hub, caller, row));
  const earlier = previous.filter(row => similar(row, item));
  const same = previous.filter(row => row.by === item.by && row.class === item.class).slice(0, 3);
  if (earlier.some(r => r.state === "dropped") || new Set(rows.map(r => r.by)).size >= 3) result.advice = { do: "drop" };
  else if (same.length === 3 && same.every(r => r.state === "passed")) result.advice = { do: "pass" };
  if (summary) return result;
  const marks = hub.tables.screening.first("WHERE hold=? AND stage='rules'", item.id)?.hits ?? [];
  return { ...result, text: render(texts[rows.findIndex(r => r.id === item.id)]), sources: item.sources,
    items: rows.map((r, i) => ({ id: r.id, text: render(texts[i]) })),
    marks: marks.map(({ at, to, class: kind }) => ({ at, to, class: kind })),
    earlier: earlier.map(({ id, state, judged }) => ({ id, state, judged })) };
}

export function list(hub, { state = "held", zone, machine: node, since, until, outside, limit = 20 }, caller) {
  const seen = new Set(), rows = [];
  for (const row of hub.tables.hold.all("ORDER BY ends,id")) {
    if (zone && zone !== row.zone || node && node !== row.hub || outside && isolated(hub, row.zone) ||
      since != null && row.at < since || until != null && row.at > until ||
      !visible(hub, caller, row) || state !== "all" && state !== row.state) continue;
    if (pending(row) && seen.has(row.first)) continue;
    if (pending(row)) seen.add(row.first);
    rows.push(show(hub, { id: "G" + row.id }, caller, true));
    if (rows.length >= limit) break;
  }
  return rows;
}

/** Delete unjudged screening rows and expired read trails; judged screenings stay forever. */
export function prune(hub, { now = hub.now(), cutoff = now - 90 * DAY, batch = 1000 } = {}) {
  let screening = 0, trail = 0;
  while (!hub.closing) {
    const removed = hub.tx(() => hub.store.run(
      "DELETE FROM screening WHERE id IN (SELECT id FROM screening WHERE good IS NULL AND judge IS NULL AND at < ? LIMIT ?)",
      cutoff, batch).changes);
    screening += removed;
    if (removed < batch) break;
  }
  while (!hub.closing) {
    const rows = hub.store.all("SELECT session, ref, version, how FROM trail WHERE last < ? LIMIT ?", cutoff, batch);
    if (!rows.length) break;
    hub.tx(() => { for (const r of rows) hub.store.run("DELETE FROM trail WHERE session=? AND ref=? AND version=? AND how=?", r.session, r.ref, r.version, r.how); });
    trail += rows.length;
    if (rows.length < batch) break;
  }
  return { screening, trail };
}
