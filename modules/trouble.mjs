import { MakersIntake, INTAKE_MAX_BYTES } from "./trouble/makers.mjs";
import { collectorDiskState } from "./stats/receiver.mjs";
import { randomUUID } from "node:crypto";
import { inline } from "../core/object.mjs";
import { fail } from "../core/answer.mjs";
import { mask } from "../core/scrub.mjs";
import { clock } from "../core/text.mjs";
import { classOfThing, registerCodes } from "./trouble/codes.mjs";
import { checkFalseAlarms, pause } from "./trouble/retry.mjs";
import { planManualJoin, validateStands, active, find, nameOf, onThing } from "./trouble/behind.mjs";
import { GATE_SQL, dueGate, freshGate, gateClaimProbe, gateFail, gateSucceed, gateView, gateWake } from "./trouble/gate.mjs";
import { EXPECT_SQL } from "./trouble/expect.mjs";
import { audit, audits } from "./trouble/audit.mjs";
import { REPORT_SQL, armReports, deliverReport, reportsOf, reportSource, sendReport } from "./trouble/report.mjs";
import { repairLimit, fillRepairSlots, remedy, validatePatch, repairFor, reserveRepair, proof, confirmSignedInstall, advanceGate } from "./trouble/repair.mjs";
import {
  authorizedRows, describeTrouble, listTroubles, priority, protectedCondition, showTrouble, troubleById
} from "./trouble/views.mjs";
import {
  expectsOf, effortOf, watchEffort, advanceEffort, notifyChief, step, releaseBehind, solved, watch, humanAction, timer,
  arm, ask, schedule, watchForRelapse, escalate, retry, providerUntil
} from "./trouble/response.mjs";
import { classify, observe, take } from "./trouble/admission.mjs";
import { queueLanding, compareLanding } from "./trouble/undo.mjs";

export { classify, humanAction, take };

const RETRY_CLICK_COOLDOWN_MS = 10_000;

const TROUBLE_SQL = `
CREATE TABLE IF NOT EXISTS trouble (
  id INTEGER PRIMARY KEY, class TEXT NOT NULL, state TEXT NOT NULL, cause TEXT, title TEXT, what TEXT, effect TEXT, next TEXT,
  count INTEGER NOT NULL DEFAULT 1, tries INTEGER NOT NULL DEFAULT 0, first INTEGER NOT NULL, last INTEGER NOT NULL, solved INTEGER,
  zone TEXT, machine TEXT NOT NULL DEFAULT 'here', session TEXT, task TEXT, helper TEXT, log INTEGER, due INTEGER,
  notice TEXT, held INTEGER, era TEXT, hub TEXT NOT NULL DEFAULT 'here',
  thing TEXT, code TEXT, site TEXT, fixes INTEGER NOT NULL DEFAULT 0, back INTEGER NOT NULL DEFAULT 0,
  behind INTEGER, apart INTEGER NOT NULL DEFAULT 0, attempt INTEGER NOT NULL DEFAULT 0, leftAtCount INTEGER,
  person TEXT, scope TEXT NOT NULL DEFAULT 'zone', trace TEXT, opened INTEGER,
  how TEXT, remedy TEXT, run TEXT, patch TEXT, fixed TEXT, report TEXT, sent INTEGER, known TEXT, why TEXT,
  unreproCount INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS trouble_open_time ON trouble(last DESC) WHERE solved IS NULL AND era IS NULL;
CREATE INDEX IF NOT EXISTS trouble_notice ON trouble(notice) WHERE solved IS NULL AND notice IS NOT NULL;
CREATE INDEX IF NOT EXISTS trouble_first ON trouble(first) WHERE era IS NULL;
CREATE INDEX IF NOT EXISTS trouble_symptom ON trouble(hub,zone,person,scope,first) WHERE solved IS NULL AND era IS NULL;
CREATE INDEX IF NOT EXISTS trouble_due ON trouble(due) WHERE solved IS NULL AND era IS NULL AND due IS NOT NULL;
CREATE INDEX IF NOT EXISTS trouble_recent ON trouble(hub, cause, solved DESC) WHERE era IS NULL;
CREATE INDEX IF NOT EXISTS trouble_like ON trouble(class, code, solved DESC) WHERE era IS NULL;
CREATE INDEX IF NOT EXISTS trouble_thing ON trouble(thing) WHERE solved IS NULL;
CREATE INDEX IF NOT EXISTS trouble_behind ON trouble(behind) WHERE solved IS NULL AND behind IS NOT NULL;
CREATE INDEX IF NOT EXISTS trouble_task ON trouble(task) WHERE solved IS NULL;
CREATE INDEX IF NOT EXISTS trouble_session ON trouble(session) WHERE solved IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS trouble_open ON trouble(hub, cause) WHERE solved IS NULL AND era IS NULL;
CREATE TABLE IF NOT EXISTS trouble_priority (id INTEGER PRIMARY KEY, era TEXT, active INTEGER, human INTEGER, agents INTEGER);
CREATE INDEX IF NOT EXISTS trouble_priority_open ON trouble_priority(era,active,human DESC,agents DESC,id DESC);
CREATE INDEX IF NOT EXISTS trouble_priority_all ON trouble_priority(era,human DESC,agents DESC,id DESC);
CREATE INDEX IF NOT EXISTS trouble_class ON trouble(class, solved DESC) WHERE era IS NULL;
CREATE TABLE IF NOT EXISTS trouble_changes (
  id TEXT PRIMARY KEY, repo TEXT NOT NULL, zone TEXT NOT NULL, at INTEGER NOT NULL, changes TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS trouble_changes_time ON trouble_changes(repo,zone,at);
CREATE TABLE IF NOT EXISTS trace_budget (
  trace TEXT NOT NULL, day TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (trace, day)
);
` + GATE_SQL + EXPECT_SQL + REPORT_SQL;

export function pending(hub, task) {
  return hub.store.value(`SELECT 1 FROM trouble t JOIN event e ON e.seq=t.log
    WHERE t.solved IS NULL AND t.era IS NULL AND t.task=? AND t.state='retrying'
    AND t.due IS NOT NULL AND json_extract(e.data,'$.retry') IS NOT NULL LIMIT 1`, task);
}

function atTrouble(hub, { id }) {
  const row = hub.tables.trouble.get(id);
  if (!row) fail("missing", "no such trouble");
  return row.hub;
}

function resolveCopy(hub, event) {
  if (!hub.owner || !event.thing || event.origin !== hub.ledger?.id) return;
  const code = event.kind === "machine.level" ? "copy.behind" : "ledger.gap";
  solved(hub, hub.tables.trouble.first(`WHERE ${active} AND code=? AND thing=? AND hub=?`, code, event.thing, hub.ledger.id), event);
}

export const trouble = {
  name: "trouble",
  routes: { "POST /report": {
    raw: true, gate: "collect", maximum: INTAKE_MAX_BYTES,
    run(hub, _headers, rawBody, remoteAddress) {
      const intake = hub.live.makersIntake ??= new MakersIntake(hub.store);
      return intake.accept({ collectEnabled: true, rawBody, remoteAddress, now: hub.now(), ...collectorDiskState(hub) });
    }
  } },
  skill: "swarm-trouble", digests: ["trouble.patch"],
  needs: ["log", "human", "task", "message", "zone", "post", "type", "session", "dispatch", "allowance", "member", "usage", "resource"],
  handles: { trouble: (window, id) => window.tables.trouble.get(Number(id)) },
  events: Object.fromEntries(["reported", "opened", "open", "retrying", "behind", "quiet", "human", "helped", "watched", "left", "solved"]
    .map(name => ["trouble." + name, { keep: "year" }])),
  classify,
  humanAction,
  repairFor,
  take,
  solved,
  watch,
  pause,
  authorizedRows,
  protected: protectedCondition,
  gate: (hub, thing) => gateView(hub.tables.gate.get(thing)),
  claimProbe(hub, thing, probeId) {
    const row = gateWake(hub.tables.gate.get(thing)).row;
    const result = gateClaimProbe(row, { probeId, now: hub.now() });
    if (result.claimed) hub.tables.gate.put(result.row);
    return result;
  },
  gateResult(hub, thing, options) {
    const gate = hub.tables.gate, row = gate.get(thing) ?? freshGate(thing);
    const result = options.ok ? gateSucceed(row, options) : gateFail(row, { ...options, now: hub.now() });
    if (!result.ignored && !result.effect?.ignored) gate.put(result.row);
    return result;
  },
  deliverReport,
  expects: expectsOf, audit, audits,
  reports: reportsOf,
  effort: effortOf,
  on: {
    "machine.level": { at: () => "each", run: resolveCopy },
    "peer.filled": { at: () => "each", run: resolveCopy },
    "*"(hub, e) {
      if (!hub.owner || e.kind.startsWith("trouble.")) return;
      if (e.trouble != null || (e.seq != null && hub.store.value("SELECT trouble FROM event WHERE seq=?", e.seq) != null)) return;
      advanceEffort(hub, e);
      if (e.kind === "repo.landed") queueLanding(hub, e);
      if (e.level >= 2) return hub.tx(() => observe(hub, e));
      if (e.kind === "task.done" || e.kind === "task.dropped") {
        const id = nameOf(e.ref, "task");
        const parent = id && hub.tables.task.get(id)?.spec?.trouble;
        if (parent) hub.tx(() => {
          const row = hub.tables.trouble.get(parent);
          if (e.kind === "task.dropped" && row?.helper === id && row.state === "helped" && !row.solved && row.due == null)
            ask(hub, row, "dropped");
          fillRepairSlots(hub);
        });
      }
      if (hub.live.awaitingSignedInstall) hub.tx(() => confirmSignedInstall(hub, e));
      if (e.kind === "task.ready") return hub.tx(() => reserveRepair(hub, nameOf(e.ref, "task")));
      const healers = hub.heals?.get(e.kind);
      if (healers?.length) {
        hub.tx(() => {
          const owner = hub.machine;
          const refs = new Set();
          for (const { fn } of healers) {
            const out = fn(e, hub);
            if (typeof out === "string" && out) refs.add(out);
            else if (Array.isArray(out)) for (const r of out) if (typeof r === "string" && r) refs.add(r);
          }
          for (const ref of refs) {
            advanceGate(hub, ref, e.seq);
            for (const row of hub.tables.trouble.all(`WHERE ${active} AND hub = ? AND thing = ?`, owner, ref)) {
              if (e.zone != null && row.zone != null && row.zone !== e.zone) continue;
              solved(hub, row, e, { how: row.tries > 0 ? "retry" : "itself" });
            }
          }
        });
      }
      if (hub.live.declaredExpects?.has(e.kind)) {
        hub.tx(() => {
          const exp = expectsOf(hub), now = hub.now(), machine = hub.machine;
          for (const spec of hub.live.declaredExpects.get(e.kind)) {
            const subject = typeof spec.subject === "function" ? spec.subject(e, hub) : (spec.subject ?? e.kind);
            const id = `${e.kind}@${machine}:${subject}`;
            const prev = hub.store.get("SELECT trouble FROM expect_deadline WHERE id = ?", id);
            exp.succeeded({ kind: e.kind, machine, subject, now });
            if (prev?.trouble != null) {
              const row = hub.tables.trouble.get(prev.trouble);
              if (row && row.solved == null) solved(hub, row, e, { how: "itself" });
            }
          }
        });
      }
      if (["session.opened", "session.working", "session.progress", "session.idle", "session.reachable", "limit.back", "run.passed", "repo.landed",
        "task.verify", "task.done", "type.back"].includes(e.kind)) {
        hub.tx(() => proof(hub, e));
      }
    }
  },
  onThing,
  prepare(_hub, event) { event.class ??= classify(event); },
  settings: {
    automaticRepairs: { global: true, value: 2, say: "maximum automatic repairs of one recurring fault before the lead takes over" },
    repairsAtOnce: { global: true, value: [2, 4], say: "concurrent repairs per zone and overall" },
    repairShare: { global: true, value: 10, say: "percent of mean daily tokens over 7 days available for repairs" },
    watchLeast: { value: 5, say: "minimum minutes a trouble is watched before closing" },
    askAfter: { value: 30, say: "minutes before a person is asked for an offline machine" },
    quietAfterFix: { value: 5, say: "minutes without a recurrence before a verified hub repair is considered effective" }
  },
  pending, repairLimit,
  account: (hub, account) => find(hub, "account/" + account),
  pane: (hub, session) => find(hub, "pane/" + session),
  waiting: (hub, session) => hub.tables.trouble.count(`${active} AND session = ? AND class IN ('provider','network','hang','crash','refusal')`, session),
  start(hub) {
    if (!hub.owner) return;
    hub.live.sessionFacts = (s, facts) => watchEffort(hub, s, facts);
    const issue = (hub, notice) => hub.tables.trouble.first(`WHERE ${active} AND state='human' AND notice=? AND id=?`,
      "N" + notice.id, Number(notice.data.id));
    hub.modules.human.registerSource(hub, "send", reportSource);
    hub.modules.human.registerSource(hub, "repair", {
      still: (hub, notice) => notice.id == null
        ? Boolean(hub.tables.trouble.first(`WHERE ${active} AND id=?`, Number(notice.data.id)))
        : Boolean(issue(hub, notice)),
      answers: {
        done(hub, notice) {
          const row = issue(hub, notice);
          if (row.tries) hub.tables.trouble.set(row.id, { tries: 0 });
          (hub.live.humanConfirmedRetry ??= new Set()).add(row.id);
          schedule(hub, row, hub.now());
          return { action: "trouble.retry" };
        },
        cant(hub, notice) {
          escalate(hub, issue(hub, notice));
          return { action: "trouble.cant" };
        }
      }
    });
    fillRepairSlots(hub);
    hub.live.codeCleanups = [];
    const declaredExpects = new Map();
    for (const mod of Object.values(hub.modules)) {
      if (mod.codes) hub.live.codeCleanups.push(registerCodes(mod.codes));
      if (mod.stands) {
        for (const [kind, fn] of Object.entries(mod.stands)) {
          if (typeof fn === "function") {
            const sample = fn(hub, "sample") ?? [];
            validateStands(kind, sample);
          }
        }
      }
      if (mod.expects && typeof mod.expects === "object" && !Array.isArray(mod.expects)) {
        const exp = expectsOf(hub), now = hub.now(), machine = hub.machine;
        for (const [kind, spec] of Object.entries(mod.expects)) {
          if (!spec || !(spec.every > 0)) continue;
          const subject = typeof spec.subject === "string" ? spec.subject : kind;
          exp.register({
            kind, machine, subject, every: spec.every,
            class: spec.class ?? "hub", code: spec.code ?? "missing",
            thing: spec.thing ?? ("expect/" + kind), now
          });
          const list = declaredExpects.get(kind) ?? [];
          list.push(spec);
          declaredExpects.set(kind, list);
        }
      }
    }
    hub.live.declaredExpects = declaredExpects;
    for (const row of hub.tables.trouble.all(`WHERE ${active} AND due IS NOT NULL`)) {
      if (hub.ledger && row.hub !== hub.ledger.id) continue;
      if (row.state === "helped" && watchForRelapse(row, hub.events.get(row.log))) {
        row.due = hub.now() + hub.setting("quietAfterFix") * 60_000;
        hub.tables.trouble.set(row.id, { due: row.due });
      }
      arm(hub, row);
    }
    hub.live.awaitingSignedInstall = Boolean(hub.tables.trouble.first(
      `WHERE ${active} AND state='helped' AND due IS NULL AND remedy IS NOT NULL AND (class='hub' OR code='format.new')`
    ));
    armReports(hub);
  },
  stop(hub) {
    delete hub.live.sessionFacts;
    hub.live.effortTracker?.clear();
    delete hub.live.effortFailures;
    for (const cleanup of hub.live.codeCleanups ?? []) cleanup();
    delete hub.live.codeCleanups;
  },
  jobs: { "trouble.undo": { run: compareLanding, died: "repeat", tries: [5, 30], limit: "1m" } },
  sql: TROUBLE_SQL,
  derived: { trouble_priority: priority },
  due: {
    "trouble.gate": { table: "gate", at: "due", open: "due IS NOT NULL", run: dueGate },
    "trouble.expect": {
      table: "expect_deadline", at: "due", open: "enabled = 1 AND trouble IS NULL",
      run(hub, row) {
        expectsOf(hub).checkDue({
          machine: row.machine, now: hub.now(),
          openIncident: (fault, rec) => take(hub, {
            ...fault,
            kind: rec.kind === "backup" ? "hub.overdue" : fault.kind,
            data: { ...fault.data, job: rec.kind }
          })?.trouble?.id ?? null
        });
      }
    }
  },
  tables: {
    gate: {
      key: "target", sees: "EXISTS (SELECT 1 FROM trouble WHERE thing=target AND solved IS NULL)",
      hides: Object.fromEntries(["good", "fail_streak", "ceiling", "clean_rounds", "wait", "credit",
        "credit_rem", "generation", "probe", "opened_at", "probe_at", "last_seq"].map(field => [field, "never"]))
    },
    expect_deadline: { key: "id", sees: "0" },
    trouble_changes: { key: "id", sees: "0" },
    trouble_priority: { sees: "id IN (SELECT id FROM trouble)" },
    trouble: {
      writer: "here",
      sees: `NOT coalesce(held, 0) AND (zone IS NULL OR zone IN (SELECT zone FROM reach))
        AND (zone IS NOT NULL AND scope NOT LIKE 'private:%' OR person IN (SELECT name FROM me))`
    }
  },
  verbs: {
    "trouble.add": { at: "here",
      right: "say",
      say: "reports a fault that the hub cannot observe directly",
      about: { class: "Trouble category", thing: "Affected entity reference (for example machine/studio)" },
      args: "<what:text...> --thing:text --class:(machine,network,allowance,provider,refusal,hang,crash,test,repository,hub,data,access) --zone:zone --task:task --urgent?",
      eg: ["swarm trouble add Network unavailable --class network --zone core"],
      run(hub, { what, thing, class: cls, zone, task, urgent }, caller) {
        const resolvedClass = cls ?? classOfThing(thing);
        if (!thing && !resolvedClass) {
          fail("usage", "say what is broken: --thing check/C4, machine/studio, harness/codex, or --class network");
        }
        const resolvedThing = thing ?? "report/" + randomUUID();
        const { trouble: row } = take(hub, {
          kind: "trouble.reported",
          level: urgent ? 3 : 2,
          class: resolvedClass,
          code: "manual",
          thing: resolvedThing,
          ref: task ? "task/" + task : resolvedThing,
          zone: zone ?? caller.zone,
          by: caller.name ?? "user",
          text: mask(what),
          data: { person: caller.name ?? "user", task, manual: true }
        });
        return caller.json ? row : `trouble ${row.id}: ${row.title}`;
      }
    },
    "trouble.note": { at: atTrouble,
      right: "work",
      say: "adds a finding to a trouble",
      args: "<id:trouble> <text:text...>",
      eg: ["swarm trouble note 7 The link is back"],
      run(hub, { id, text }, caller) {
        const row = hub.tables.trouble.get(id);
        if (!row) fail("missing", `no trouble ${id}`);
        step(hub, row, {}, "{who} noted on “{title}”: {note}", { by: caller.name, who: caller.name, note: mask(text) });
        return caller.json ? { id, ok: true } : `noted on trouble ${id}`;
      }
    },
    "trouble.retry": { at: atTrouble,
      right: "work",
      say: "wakes the original retry owner under all limits",
      args: "<id:trouble>",
      eg: ["swarm trouble retry 7"],
      run(hub, { id }, caller) {
        id = Number(id);
        const row = hub.tables.trouble.get(id);
        if (!row) fail("missing", `no trouble ${id}`);
        if (row.solved != null) {
          fail("state", `trouble ${id} is over since ${clock(row.solved, hub.now())}; if it is back, say how: swarm trouble add …`);
        }
        const clicks = (hub.live.retryClicks ??= new Map());
        const now = hub.now();
        if (clicks.has(id) && now - clicks.get(id) < RETRY_CLICK_COOLDOWN_MS) {
          return caller.json ? { id, state: row.state, tries: row.tries, deduplicated: true } : `trouble ${id} is already ${row.state}`;
        }
        clicks.set(id, now);
        // Never reset tries; race via attempt generation fencing
        const event = row.log != null ? hub.events.get(row.log) : null;
        const floor = providerUntil(event, now);
        const due = floor != null && floor > now ? floor : now;
        const attempt = (row.attempt ?? 0) + 1;
        if (due > now) {
          const at = clock(due, now);
          step(hub, row, { state: "retrying", due, attempt, next: "The hub will try again at " + at + "." },
            "Retry requested for “{title}”; the provider asked to wait until {at}.", { by: caller.name, at });
          arm(hub, row);
          return caller.json ? hub.tables.trouble.get(id) : `trouble ${id} will retry at ${at}`;
        }
        step(hub, row, { state: "retrying", due, attempt, next: "Retrying now." }, "Retry requested for “{title}”.", { by: caller.name });
        retry(hub, id, due, attempt);
        return caller.json ? hub.tables.trouble.get(id) : `retrying trouble ${id}`;
      }
    },
    "trouble.join": { at: atTrouble,
      right: "work", also: { cause: "work" },
      say: "marks one trouble as standing behind another",
      args: "<id:trouble> <cause:trouble> [why:text...]",
      eg: ["swarm trouble join 8 7 same outage"],
      run(hub, { id, cause, why }, caller) {
        id = Number(id);
        cause = Number(cause);
        const open = hub.tables.trouble.all(`WHERE ${active} AND (id IN (?,?) OR behind=?
          OR id=(SELECT behind FROM trouble WHERE id=?))`, id, cause, id, cause);
        const plan = planManualJoin(id, cause, open);
        if (!plan.ok) fail("state", plan.error);
        const child = hub.tables.trouble.get(id);
        hub.at(timer(child));
        step(hub, child, { state: "behind", behind: plan.rootId, apart: 0, due: null, why: why ? mask(why) : null, next: `Waiting on root trouble #${plan.rootId}.` },
          `“{title}” now stands behind trouble #${plan.rootId}.`, { by: caller.name, behind: plan.rootId });
        for (const depId of plan.repointIds) {
          const dep = hub.tables.trouble.get(depId);
          if (dep) hub.tables.trouble.set(depId, { behind: plan.rootId });
        }
        return caller.json ? hub.tables.trouble.get(id) : `trouble ${id} now stands behind ${plan.rootId}`;
      }
    },
    "trouble.part": { at: atTrouble,
      right: "work",
      say: "detaches a trouble so it stands on its own",
      args: "<id:trouble> [why:text...]",
      eg: ["swarm trouble part 8 independent cause"],
      run(hub, { id, why }, caller) {
        const row = hub.tables.trouble.get(id);
        if (!row) fail("missing", `no trouble ${id}`);
        step(hub, row, { state: "open", behind: null, apart: 1, why: why ? mask(why) : null, next: "Standing on its own." },
          "“{title}” was parted to stand on its own.", { by: caller.name });
        return caller.json ? hub.tables.trouble.get(id) : `trouble ${id} stands on its own`;
      }
    },
    "trouble.fix": { at: atTrouble, validate: validatePatch,
      right: "work",
      say: "submits a remedy with its independent proof run",
      args: "<id:trouble> <how:text...> --run:run --patch:local",
      eg: ["swarm trouble fix 7 restored the index --run R31"],
      run(hub, { id, how, run, patch }, caller, digest) {
        const row = hub.tables.trouble.get(id);
        if (!row) fail("missing", `no trouble ${id}`);
        const check = remedy(hub, row, run, caller);
        if (patch && !digest) {
          if (!patch.text) fail("usage", "attach a nonempty patch");
          if (Buffer.byteLength(patch.text) > inline) fail("large", "upload the patch before recording the remedy");
          digest = hub.objects.now(patch.text);
        }
        if (check.observeImmediately) {
          watch(hub, row, null, "repair", {
            by: caller.name,
            extra: { remedy: mask(how), run, patch: digest ?? null, fixes: (row.fixes ?? 0) + 1 },
            eventData: { run }
          });
        } else {
          const attempt = (row.attempt ?? 0) + 1;
          step(hub, row, {
            state: "helped", remedy: mask(how), run, patch: digest ?? null,
            fixes: (row.fixes ?? 0) + 1, due: null, attempt,
            next: "Install the signed release and repeat the failing step."
          }, "Remedy recorded for “{title}”; install the signed release and repeat the failing step.", { by: caller.name, run });
          hub.at(timer(row));
          if (check.needsSignedInstall) hub.live.awaitingSignedInstall = true;
        }
        const result = hub.tables.trouble.get(id);
        return caller.json ? result : result.next;
      }
    },
    "trouble.quiet": { at: "here",
      right: "lead",
      say: "announces a maintenance silence for a thing (up to 7 days)",
      args: "<thing:text> --ends!:time --zone:zone [why:text...]",
      eg: ["swarm trouble quiet machine/studio --ends 1h --zone core"],
      run(hub, { thing, ends, why, zone }, caller) {
        zone ??= caller.zone;
        const s = expectsOf(hub).addSilence({
          thing, zone, person: zone ? null : caller.person,
          by: caller.name ?? "user", why: mask(why ?? "announced silence"), starts: hub.now(), ends
        });
        return caller.json ? s : `silenced ${thing} until ${clock(ends, hub.now())}`;
      }
    },
    "trouble.close": { at: atTrouble,
      right: "lead",
      say: "closes a trouble as left or false alarm",
      args: "<id:trouble> <why:text...> --false?",
      eg: ["swarm trouble close 7 planned maintenance --false"],
      run(hub, { id, why, false: isFalse }, caller) {
        const row = hub.tables.trouble.get(id);
        if (!row) fail("missing", `no trouble ${id}`);
        hub.at(timer(row));
        if (isFalse) {
          solved(hub, row, null, { how: "false", remedy: mask(why) });
          hub.tables.trouble.set(id, { why: mask(why) });
          const recent = hub.store.all(
            "SELECT how FROM trouble WHERE class = ? AND code = ? AND solved IS NOT NULL AND era IS NULL ORDER BY solved DESC LIMIT 10",
            row.class, row.code
          ).map(r => r.how);
          const fa = checkFalseAlarms(recent);
          if (fa.noisy) {
            notifyChief(hub, row, `${row.class}/${row.code} had ${fa.falseCount} false alarms in the last ${fa.total} troubles; tune its threshold.`, false);
          }
          return caller.json ? hub.tables.trouble.get(id) : `closed trouble ${id} as false alarm`;
        }
        step(hub, row, {
          state: "left", leftAtCount: row.count, due: null, how: "left", why: mask(why),
          next: "Closed as left; still counted."
        }, "Closed “{title}” as left: {why}", { by: caller.name, why: mask(why) });
        releaseBehind(hub, row.id);
        return caller.json ? hub.tables.trouble.get(id) : `closed trouble ${id} as left`;
      }
    },
    "trouble.send": { ...sendReport, at: atTrouble }
  },
  reads: {
    troubles: {
      command: "trouble.list", right: "see", say: "open troubles, those needing a person first",
      args: "FILTERS --class --state --thing:text --all?", eg: ["swarm trouble list --class provider"],
      row: (r, lang) => ["#" + r.id, r.state, r.class, r.zone, (lang === "zh" && r.zh ? r.zh : r.title) || r.what].filter(Boolean),
      run: listTroubles
    },
    trouble: {
      command: "trouble.show", right: "see", say: "the cause, affected work, evidence and repair steps",
      about: { rows: "Include related affected tasks, sessions, and troubles" },
      args: "<id:trouble> --log? --rows?", eg: ["swarm trouble show 7 --log"], words: describeTrouble, run: showTrouble
    }
  },
  rows: { trouble: troubleById }
};
