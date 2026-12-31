import { boundary, chiefOf, leadOf, participant } from "../../core/address.mjs";
import { check, keeper, record } from "../../core/guard.mjs";
import { local, may, personCaller, through } from "../../core/rights.mjs";
import { mask } from "../../core/scrub.mjs";
import { digest, group } from "../guard/common.mjs";
import { lifecycle, refused } from "./life.mjs";
import { object, refuse } from "./fields.mjs";
import { packFiles, unpack } from "./pack.mjs";
import { syncProgram } from "./registry.mjs";
import { keyOf, leading, proposal, refOf } from "./storage.mjs";

function inspect(hub, body, scope, caller) {
  const zone = scope || null, visibility = zone ? "zone:" + zone : "public";
  const text = JSON.stringify(body);
  if (typeof text !== "string" || Buffer.byteLength(text) > 16384) refuse("a type file has at most 16 KB");
  const answer = check(hub, { text, where: "type", place: "type", from: caller, zone, scope: visibility });
  if (answer.action === "refuse") refuse("the guard refused this type");
  let file;
  try { file = JSON.parse(answer.text); } catch { refuse("the screened file is not valid JSON"); }
  return { file, answer, zone, visibility };
}

/** Pure guard screening of a single type or a pack; writes nothing until commit. */
export function screenSubmission(hub, file, scope, caller, options = {}) {
  if (!may(hub, caller, "say", scope || "*")) refuse("unavailable", "missing");
  const isPack = object(file) && Boolean(file.pack);
  const items = isPack ? packFiles(hub, file, options.prefix ?? "").files : [file];
  const checked = items.map(item => inspect(hub, item, scope, caller));
  const holds = checked.filter(c => c.answer.action === "hold");
  if (!holds.length) return { held: false, checked };
  const strongest = holds.reduce((a, b) => b.answer.score > a.answer.score ? b : a);
  const bodyText = isPack ? mask(JSON.stringify(file)) : strongest.answer.text;
  return {
    held: true,
    bodyText,
    scope,
    options: isPack ? { prefix: options.prefix ?? "", next: !!options.next } : null,
    answer: strongest.answer,
    zone: strongest.zone,
    visibility: strongest.visibility,
    checked
  };
}

/** Persist a guard-held type or pack locally with its guard case in one local transaction. */
export function recordHeld(hub, submission, caller) {
  const { name, person, trust, end, role } = caller;
  const id = hub.store.run(
    "INSERT INTO type_held(scope,body,caller,at,options) VALUES(?,?,?,?,?)",
    submission.scope, submission.bodyText, JSON.stringify({ name, person, trust, end, role }),
    hub.now(), submission.options ? JSON.stringify(submission.options) : null
  ).lastInsertRowid;
  const item = record(hub, submission.answer, {
    thing: "type:" + id, zone: submission.zone, scope: submission.visibility, words: submission.bodyText
  });
  if (!item) refuse("guard review is unavailable");
  return { held: true, id, case: item.id };
}

/** The guard's case and the text it holds are rows of this machine. The type is a row of the group, so they are written outside its decision. */
export function withhold(hub, body, scope, caller, options) {
  const screened = screenSubmission(hub, body, scope, caller, options);
  if (screened.held) return recordHeld(hub, screened, caller);
  for (const c of screened.checked) record(hub, c.answer, { zone: c.zone, scope: c.visibility });
}

function guardPassed(hub, scope, answer) {
  return Boolean(hub.tables.hold?.first(
    "WHERE thing LIKE 'type:%' AND state='passed' AND ruleset=? AND coalesce(zone,'')=? AND digest=?",
    answer.set, scope, digest(mask(answer.text))
  ));
}

export function previewFile(hub, file, zone, caller, { released = false, recheck = false } = {}) {
  if (!may(hub, caller, "say", zone || "*")) refuse("unavailable", "missing");
  const checked = inspect(hub, file, zone, caller);
  if (checked.answer.action === "hold" && !released && !(recheck && guardPassed(hub, zone, checked.answer)))
    refuse("guard review is required");
  return checked.file;
}

const prompt = row => "Review " + keyOf(row) + " (" + row.digest + ")";
function ask(hub, row) {
  const from = participant(hub, row.by), key = keyOf(row);
  if (!from) return;
  const chief = row.scope ? chiefOf(hub, row.scope) : leadOf(hub);
  const to = chief && (chief.person || "user") !== row.person ? "@" + chief.name : "@user";
  return hub.modules.message.send(hub, { type: "approval", from, to: [to], zone: row.scope || undefined,
    text: prompt(row), data: { subject: key } }).id;
}

export const actions = lifecycle({
  may, through,
  screen: (hub, body, scope, caller, opts) => ({ file: previewFile(hub, body, scope, caller, opts) })
});

async function checkOutputs(hub, file, options, caller, start = performance.now()) {
  if (file.board !== "check") refuse("only a check can have output");
  const checked = previewFile(hub, file, options.zone, caller, { released: options.released });
  const { type } = actions.prepare(hub, checked, { ...options, preflight: true }, caller);
  const { fixtureOf } = await import("../check/read.mjs");
  const reader = { base: type.program.id, find: type.rules.find?.value, join: type.rules.join?.value,
    holds: type.rule("holds")?.source, unknown: type.rule("unknown")?.source };
  const results = new Map();
  for (const [index, c] of checked.cases.entries()) if (c.output !== undefined) {
    if (performance.now() - start >= 2000) refuse("the examples took more than two seconds");
    if (typeof c.output !== "string" || !object(c.facts)) refuse("a check example needs output and facts");
    const result = await fixtureOf({ read: type.id, reader }, { code: c.facts.code, seconds: c.facts.seconds, output: c.output, facts: c.facts });
    if (performance.now() - start >= 2000) refuse("the examples took more than two seconds");
    const found = Object.fromEntries(Object.keys(reader.find ?? {}).filter(k => result.facts[k] !== undefined).map(k => [k, result.facts[k]]));
    results.set(index, found);
  }
  return { outputs: results, checkedDigest: type.digest, type };
}

export async function outputs(hub, file, options, caller) {
  if (object(file) && file.pack) {
    if (!Array.isArray(file.types) || !file.types.some(item => item?.cases?.some(c => c?.output !== undefined))) return;
    const { files } = packFiles(hub, file, options.prefix ?? "");
    const packOutputs = new Map(), extra = new Map(), start = performance.now();
    for (const [index, item] of files.entries()) {
      if (item.cases?.some(c => c.output !== undefined)) {
        const { outputs: results, checkedDigest, type } = await checkOutputs(hub, item, { ...options, extra }, caller, start);
        packOutputs.set(index, { outputs: results, checkedDigest });
        extra.set(item.board + "/" + item.id, type);
      } else if (item.board === "check") {
        const checked = previewFile(hub, item, options.zone, caller, { released: options.released });
        const { type } = actions.prepare(hub, checked, { ...options, extra, preflight: true }, caller);
        extra.set(item.board + "/" + item.id, type);
      }
    }
    return { packOutputs };
  }
  if (!file.cases?.some(c => c.output !== undefined)) return;
  const { outputs: results, checkedDigest } = await checkOutputs(hub, file, options, caller);
  return { outputs: results, checkedDigest };
}

export function installType(hub, file, options, caller) {
  const write = { ...options, window: through(hub, caller) };
  if (object(file) && file.pack) return unpack(hub, file, write, caller, actions);
  return actions.add(hub, file, write, caller);
}

function restoreCaller(hub, saved) {
  if (!saved || typeof saved !== "object" || typeof saved.name !== "string" || !saved.name) refuse("unavailable", "missing");
  const name = saved.name, person = saved.person ?? name, end = saved.end;
  if (person === "user" && name === "user" && !end && saved.trust !== "outside") return local;
  return personCaller(hub, person, end, name);
}

async function installReleased(hub, { id, scope, body, options, caller }, originHub, expectedTrust) {
  if (typeof scope !== "string" || typeof body !== "string" || (options != null && !object(options)))
    refuse("invalid released type");
  let file;
  try { file = JSON.parse(body); } catch { refuse("the screened file is not valid JSON"); }
  const actor = restoreCaller(hub, caller);
  if (expectedTrust === "outside" && actor.trust !== "outside") refuse("the held type caller changed", "clash");
  const prefix = typeof options?.prefix === "string" ? options.prefix : "";
  const next = Boolean(options?.next);
  const opts = { zone: scope, prefix, next, released: true };
  const checkedOutputs = await outputs(hub, file, opts, actor);
  const write = () => installType(hub, file, { ...opts, ...checkedOutputs }, actor);
  if (!hub.live?.helm) return hub.tx(write);
  const call = originHub ? { end: "release:" + originHub, who: actor.name, key: String(id), of: digest([scope, body, options ?? null]) } : undefined;
  return hub.live.helm.propose(write, call);
}

async function receiveRelease(hub, req, from) {
  if (!hub.peer.copies().includes(from)) refuse("unavailable", "missing");
  if (!req || !Number.isSafeInteger(req.id) || typeof req.body !== "string" || typeof req.scope !== "string" || !object(req.caller)
      || (req.options != null && !object(req.options)))
    refuse("invalid type release");
  if (object(req.seen)) {
    const vector = Object.fromEntries(Object.entries(req.seen).filter(([k, n]) => typeof k === "string" && Number.isSafeInteger(n) && n >= 0));
    if (Object.keys(vector).length) await hub.ledger.reached(vector, { ms: 5000 });
  }
  const item = hub.tables.hold.first("WHERE hub=? AND thing=? AND state='passed'", from, "type:" + req.id);
  if (!item) refuse("the guard has not released this type", "state");
  if ((item.zone ?? "") !== req.scope) refuse("the held type scope changed", "clash");
  if (digest(mask(req.body)) !== item.digest) refuse("the held type changed", "clash");
  if (req.caller.name !== item.by || (req.caller.person ?? req.caller.name) !== (item.person ?? item.by))
    refuse("the held type caller changed", "clash");
  return installReleased(hub, req, from, item.trust);
}

export function join(hub) {
  if (!hub.peer) return;
  hub.peer.handle("type.release", (req, from) => receiveRelease(hub, req, from));
  hub.care("type.program", ["lead"], () => syncProgram(hub));
  syncProgram(hub);
}

const held = (h, id) => h.store.get("SELECT * FROM type_held WHERE id=?", id);
function drop(h, id) { h.store.run("DELETE FROM type_held WHERE id=?", id); }

keeper("type", {
  text(h, id) { return held(h, id)?.body; },
  release(h, id) {
    if (!held(h, id)) refuse("unavailable", "missing");
    h.order("type.release", { key: String(id), data: { id } });
  },
  drop,
  back(h, id) { if (held(h, id)) drop(h, id); }
});

function settle(hub, key, asked) {
  const row = proposal(hub, key);
  if (!row) return;
  const message = asked && hub.tables.message.get(asked);
  if (!message || message.kind !== "approval" || message.data?.subject !== keyOf(row) || message.sender !== row.by || message.text !== prompt(row) ||
      message.state !== "done" || message.result?.yes !== true) return void refused(hub, row, "not approved", "hub");
  for (const id of message.plan?.accepted ?? []) {
    const answer = hub.tables.message.get(id);
    if (answer?.re !== asked || answer.kind !== "answer" || answer.state !== "done" || answer.data?.choice !== "yes") continue;
    const name = answer.sender, session = hub.tables.session.get(name);
    const person = session ? session.person || "user" : name;
    if (!name || person === row.person) continue;
    const end = answer.end && answer.end !== name ? answer.end : session?.end;
    if (!end && person !== "user" && boundary(hub, row.scope)) continue;
    try {
      actions.decide(hub, key, true, personCaller(hub, person, end, name));
      return;
    } catch (error) {
      if (error.code !== "missing" && ![403, 404].includes(error.status)) throw error;
    }
  }
  refused(hub, row, "no independent approval with current authority", "hub");
}

/** One look at a proposal: whoever leads asks, waits for the answer and lets the group decide. The others look again when the lead changes. */
export function review(hub, row) {
  const key = keyOf(row);
  if (!leading(hub)) return { refs: ["lead"] };
  const question = hub.tables.message.first(
    "WHERE kind='approval' AND sender=? AND text=? AND json_extract(data,'$.subject')=? ORDER BY id",
    row.by, prompt(row), key);
  const asked = question?.id ?? ask(hub, row);
  const { state } = asked ? hub.tables.message.get(asked) : { state: "dropped" };
  if (!["done", "dropped"].includes(state)) return { refs: ["lead", "message/" + asked] };
  const { board, scope, id, version } = row;
  hub.order("type.settle", { key, data: { key: { board, scope, id, version }, asked: asked ?? null } });
  return { refs: ["lead", refOf(row)] };
}

export function follow(hub, row) {
  const key = keyOf(row), now = proposal(hub, row);
  const wait = now && review(hub, now);
  hub.care("type.proposal/" + key, wait?.refs ?? [], () => hub.tx(() => follow(hub, row)));
}

export const jobs = {
  "type.settle": {
    died: "repeat", most: 1,
    run: (hub, { data: { key, asked } }) => leading(hub) && proposal(hub, key) ? group(hub, () => settle(hub, key, asked)) : undefined
  },
  "type.release": {
    died: "repeat", most: 1,
    async run(hub, { data: { id } }) {
      const row = held(hub, id);
      if (!row) return;
      const payload = {
        id,
        scope: row.scope,
        body: row.body,
        options: row.options ? JSON.parse(row.options) : null,
        caller: JSON.parse(row.caller)
      };
      if (!hub.live?.helm) return installReleased(hub, payload);
      const leader = hub.live.helm.requireLead();
      if (leader === hub.ledger.name) return installReleased(hub, payload, hub.ledger.name);
      return hub.peer.request(leader, "type.release", { ...payload, seen: hub.ledger.vector() }, 15000);
    },
    done(hub, { data: { id } }) { drop(hub, id); }
  }
};
