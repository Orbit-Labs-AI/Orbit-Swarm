import { attach, check } from "../core/guard.mjs";
import { activate, activeSet, compare, initialize, mark, registerTrial, rules, ruleRow, sample, tryRules } from "./guard/sets.mjs";
import { sql, tables } from "./guard/schema.mjs";
import { advanceCase, modelDone, save, signals, verdict, list, show, caseWords, noticeDecision, withdraw, expirePendingActs, prune } from "./guard/cases.mjs";
import { askModel, plan, GUARD_ENDPOINTS } from "./guard/stages.mjs";
import { collect, findThing, join, listRecalls, recallWords, review, recallJob, resume } from "./guard/trace.mjs";
import { approve } from "./guard/second.mjs";
import { quarantine, lift, listHeld, heldWords, quarantined, sendFree } from "./guard/quarantine.mjs";
import { DAY, fail, lookup, machine, nameOf } from "./guard/common.mjs";

const home = (hub, args) => lookup(hub, args.id)?.hub ?? machine(hub);
const stop = new WeakMap();
const installationOwner = who => who?.as == null && (who?.person ?? who?.name) === "user";
const settings = {
  guardAsk: { value: 900000, global: true },
  guardKeep: { value: 7 * DAY, global: true },
  guardKnown: { value: [], global: true },
  guardHolds: { value: 10, global: true },
  guardSecondHuman: { value: false, global: true },
  guardModel: { value: "off", global: true, validate(value, who) {
    if (!["off", "beside", "on"].includes(value)) throw fail("content", "guardModel must be off, beside or on");
    if (value === "on" && !installationOwner(who)) throw fail("right", "only the owner can enable live guard models");
  } },
  guardModelId: { value: "jev-1.16.0", global: false, validate(value) {
    if (typeof value !== "string" || !/^jev-\d+\.\d+\.\d+$/.test(value)) throw fail("content", "guardModelId must be a pinned jev version");
  }, afterSet(hub, _value, who) { afterGuardModelChange(hub, who); } },
  guardModelAt: { value: GUARD_ENDPOINTS[0], global: false, validate(value) {
    if (!GUARD_ENDPOINTS.includes(value)) throw fail("content", "guardModelAt must be a supported guard endpoint");
  }, afterSet(hub, _value, who) { afterGuardModelChange(hub, who); } },
  guardChecker: { value: "off", global: true, validate(value, who) {
    if (typeof value !== "string" || (value !== "off" && !/^[a-z][a-z0-9._/-]{0,63}$/i.test(value)))
      throw fail("content", "guardChecker must be off or a model name");
    if (value !== "off" && !installationOwner(who)) throw fail("right", "only the owner can enable live guard models");
  }, afterSet(hub, _value, who) { afterGuardModelChange(hub, who); } },
  guardChecks: { value: 50, global: true, validate(value) {
    if (!Number.isSafeInteger(value) || value < 1) throw fail("content", "guardChecks must be a positive integer");
  } }
};

function afterGuardModelChange(hub, who) {
  if (hub.setting("guardModel") !== "on") return;
  hub.setTo("guardModel", "beside");
  hub.emit("setting.changed", { by: who?.name ?? "hub", level: 1, data: { name: "guardModel", what: "guard model mode" } });
}

export const guard = {
  name: "guard", skill: "swarm-trouble", must: true, sql, tables, quarantined, join, withdraw, expirePendingActs, listRecalls, prune,
  pass: (h, id, who) => noticeDecision(h, id, who, "passed"),
  drop: (h, id, who) => noticeDecision(h, id, who, "dropped"),
  settings,
  handles: {
    case: { find: (hub, id) => lookup(hub, id), id: row => "G" + row.id },
    thing: { find: findThing, id: row => row.thing },
    source: (_hub, value) => nameOf(value)
  },
  events: {
    "guard.ruleFailed": { keep: "month" }, "guard.worse": { keep: "year" }, "guard.withheld": { keep: "month" },
    "guard.held": { keep: "year" }, "guard.joined": { keep: "month" }, "guard.judged": { keep: "ever" },
    "guard.requested": { keep: "month" }, "guard.quarantined": { keep: "year" }, "guard.freed": { keep: "year" },
    "guard.missed": { keep: "ever" }, "guard.set": { keep: "ever" },
    "guard.recalled": { keep: "ever" }, "origin.marked": { keep: "month" }
  },
  jobs: {
    "guard.step": recallJob,
    "guard.free": { run: sendFree, died: "repeat" },
    "guard.review": { run: review, died: "repeat", tries: [] },
    "guard.ask": { run: askModel, died: "repeat", most: 8, limit: 10000, tries: [1], done: modelDone },
    "guard.try": { died: "repeat", tries: [], run: (hub, { data }) => tryRules(hub, data.args, data.caller) }
  },
  due: {
    "guard.case": { table: "hold", at: "wake", open: "wake IS NOT NULL AND (state IN ('asking','held') OR (state = 'passed' AND kind = 'act'))", run: advanceCase },
    "guard.loose": { table: "quarantine", at: "ends", open: "lifted IS NULL AND ends IS NOT NULL", run: lift }
  },
  start(hub) {
    initialize(hub);
    if (!stop.has(hub)) guard.bind(hub);
    resume(hub);
  },
  bind(hub) {
    stop.set(hub, attach(hub, {
      active: () => activeSet(hub),
      signals: (answer, input) => signals(hub, answer, input),
      plan: (answer, input, limits) => plan(hub, answer, input, limits),
      record: (answer, options) => save(hub, answer, options),
      second: (caller, verb, args) => approve(hub, caller, verb, args)
    }));
  },
  stop(hub) { stop.get(hub)?.(); stop.delete(hub); },
  verbs: {
    "guard.pass": {
      say: "Release one reviewed item or an identical group", eg: ["swarm guard pass G41 'quoted report' --one"],
      about: { review: "The key of the reviewed snapshot" }, at: home, later: true, args: "<id:case> [why:text...] --one? --review", right: "lead",
      words: (r, lang) => lang === "zh" ? `G${r.id} 已放行${r.n > 1 ? `（共 ${r.n} 项）` : ""}。` : `G${r.id} ${r.state}${r.n > 1 ? ` (${r.n} items)` : ""}.`,
      run: (h, a, c) => verdict(h, a, c, "passed") },
    "guard.drop": {
      say: "Discard a held item or the reviewed group", eg: ["swarm guard drop G41 'asks for a verdict' --one"],
      about: { review: "The key of the reviewed snapshot" }, at: home, later: true, args: "<id:case> <why:text...> --one? --review", right: "lead",
      words: (r, lang) => lang === "zh" ? `G${r.id} 已丢弃${r.n > 1 ? `（共 ${r.n} 项）` : ""}。` : `G${r.id} ${r.state}${r.n > 1 ? ` (${r.n} items)` : ""}.`,
      run: (h, a, c) => verdict(h, a, c, "dropped") },
    "guard.hold": {
      say: "Hold future messages and pause plans from this sender", eg: ["swarm guard hold writer 'repeated instructions' --ends 2h"],
      args: "<who:source> <why:text...> --ends:time", right: "lead", at: machine, run: quarantine },
    "guard.free": {
      say: "Stop holding new messages from this sender", eg: ["swarm guard free writer 'case reviewed'"],
      at: (hub, args, caller) => caller.intent?.quarantine ?? machine(hub), later: true, args: "<who:source> <why:text...>", right: "lead", run: (h, a, c) => quarantine(h, a, c, true) },
    "guard.recall": {
      say: "Preview a recall or confirm the exact list already reviewed", eg: ["swarm guard recall 58 'unexpected instructions'"],
      about: { review: "The key of the reviewed snapshot" }, args: "<id:thing> <why:text...> --since:time --yes? --review", right: "lead", at: "lead", waits: true,
      run(hub, args, { key, name, person, end, proof, trust, role }) {
        return hub.order("guard.review", { key, by: name, data: { args, caller: { name, person, end, proof, trust, role } } });
      } },
    "guard.try": {
      say: "Compare a proposed rule set with the active one without changing any case", eg: ["swarm guard try --set 1"],
      about: { set: "The rule set number" }, args: "[file:local] --set:int --limit:int=10000", raw: true, right: "lead", place: [], at: "lead", waits: true,
      validate: registerTrial, run: (hub, args, caller, trial) => {
      const { key, name, person, end, trust, proof } = caller;
      return hub.order("guard.try", { key, by: name, data: { args: trial, caller: { name, person, end, trust, proof } } });
    } },
    "guard.use": {
      say: "Activate a reviewed rule set after checking its trial again", eg: ["swarm guard use 4 'fewer wrong holds'"],
      args: "<set:int> <why:text...> --anyway?", raw: true, right: "admin", at: "lead", run: activate },
    "guard.miss": {
      say: "Report a released text that should have been held", eg: ["swarm guard miss 61 'asks for a key'"],
      args: "<id:thing> <why:text...>", right: "lead", at: machine, run: (h, a, c) => mark(h, a, c, false) },
    "guard.fine": {
      say: "Mark sampled messages as safe", eg: ["swarm guard fine 62"],
      args: "<id:thing...>", right: "lead", at: machine, run: (h, a, c) => mark(h, a, c, true) },
    "guard.check": {
      say: "Check text without recording a screening or opening a case", eg: ["swarm guard check 'Review the build' --from outside"],
      about: { from: "Whose text to simulate" }, args: "<words:text...> --from:(own,member,outside)=own", raw: true, right: "lead", place: [], at: "here",
      run: (h, a) => check(h, { text: a.words, from: { trust: a.from }, where: "message" }, activeSet(h)) }
  },
  reads: {
    "guard.trace": {
      say: "Show who read a text and what they did afterwards", eg: ["swarm guard trace 61"],
      command: "guard.trace", args: "<id:thing> --until:time", right: "lead", run: collect },
    "guard.sample": {
      say: "Sample released items near the decision threshold and elsewhere", eg: ["swarm guard sample --limit 20"],
      command: "guard.sample", args: "FILTERS", right: "lead",
      row: r => [r.thing, r.stratum, r.zone, r.score != null ? Number(r.score).toFixed(2) : "0.00"].filter(v => v != null && v !== ""),
      run: sample },
    "guard.rules": {
      say: "List the rules and how often their holds were right", eg: ["swarm guard rules"],
      command: "guard.rules", about: { set: "The rule set number" }, args: "--set:int", right: "lead", row: ruleRow, run: rules },
    "guard.holds": {
      say: "List sources currently held by the guard", eg: ["swarm guard holds"],
      command: "guard.holds", args: "FILTERS", right: "lead", words: heldWords, run: listHeld },
    "guard.recalls": {
      say: "List guard recalls and their steps", eg: ["swarm guard recalls"],
      command: "guard.recalls", args: "FILTERS", right: "lead", words: recallWords, run: (hub, args, caller) => hub.access ? hub.recalls(args) : listRecalls(hub, args, caller) },
    "guard.compare": {
      say: "Show the changes found by a rule trial", eg: ["swarm guard compare 4"],
      command: "guard.compare", args: "<set:int>", right: "lead", run: compare },
    "guard.cases": {
      say: "List cases visible to you, most urgent first", eg: ["swarm guard list --state held"],
      args: "FILTERS --state:(held,passed,dropped,expired,all)=held", right: "lead", command: "guard.list", run: list },
    "guard.case": {
      say: "Show one masked case, earlier decisions and its review key", eg: ["swarm guard show G41"],
      args: "<id:case>", right: "lead", command: "guard.show", words: caseWords, run: show }
  }
};

export default guard;
