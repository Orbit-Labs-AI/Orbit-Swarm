import { scheduled } from "../core/frame.mjs";
import { agentJobs, endAgent, listen, sendAgent } from "./dispatch/agent.mjs";
import { preferenceVerbs } from "./share.mjs";
import { some } from "../core/text.mjs";
import { pace } from "./allowance.mjs";
import { localZone } from "./zone.mjs";
import { bundle, WEIGHT } from "./task/graph.mjs";
import { claim, reconsider } from "./dispatch/lease.mjs";
import { dayReport, divideDays } from "./dispatch/day.mjs";
import { allot, budgetWait, expected, fits, scope } from "./dispatch/purse.mjs";
import { ask, reason } from "./dispatch/who.mjs";
import { giveWay, move as moveLease, resume, asleep, save, restAfterWait, working, idle, reclaimIdle } from "./dispatch/care.mjs";
import { armLapsedLeases, onLeaseLapsed } from "./dispatch/lapse.mjs";
import { next as choose } from "./dispatch/aim.mjs";
import { pools, partition, activate } from "./dispatch/wire.mjs";
import { history, forecast, usual, explain, clearExplain, syncBlockNotices } from "./dispatch/plan.mjs";
import { environment } from "./env/types.mjs";
import { offers as harnessOffers } from "../harness/index.mjs";
import { open } from "./session.mjs";
import { isPlay } from "./session/runtime.mjs";
import { accountOf } from "./session/models.mjs";
import { assignments, graphOf, packKey, startable } from "./task.mjs";
import { assessTask, createDispatchContext, modelLimit, offersFor, hold, may, RUNNING, running, places, rank, launchOffer, select, account, full, hasWaiters, width, describe, choiceWords, workClaim, blockedBy, choices, personOf } from "./dispatch/choice.mjs";
import { assign, begin, finishTake, needed, prove, release, releaseIdleOwnVerifiers, offerReady, next, verify } from "./dispatch/assign.mjs";

export { account, claim, forecast, full, may, offersFor, usual, width };

function capacity(hub) {
  const { id, state: { share } } = hub.live.helm;
  const { priority, n } = hub.store.get(`SELECT min(t.priority) AS priority, count(*) AS n FROM task t LEFT JOIN zone z ON z.id = t.zone
    WHERE t.era IS NULL AND t.state IN ('ready','verify') AND coalesce(z.home, ?) = ?`, hub.peer.seed, id);
  const busy = {};
  for (const { account, n } of hub.store.all(`SELECT account, count(*) AS n FROM session WHERE ${RUNNING} AND machine = ? GROUP BY account`, id)) {
    const key = accountOf(account);
    busy[key] = (busy[key] ?? 0) + n;
  }
  const accounts = Object.create(null), most = hub.setting("mostOf");
  for (const offer of harnessOffers(hub, { person: "user", machines: new Set([id]) })) {
    const cap = modelLimit(most, offer);
    accounts[offer.account] = Math.max(accounts[offer.account] ?? 0, cap);
  }
  return { id, priority: priority ?? 99, n, busy, accounts, day: dayReport(hub), pools: pools(hub), max: hub.live.room ? 0 : hub.setting("most"), strain: hub.live.strain ?? 0, rate: pace(hub), share };
}

function divide(hub, offers) {
  offers.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  const plan = {}, limits = Object.create(null);
  for (const { id, max, share, strain, n } of offers) {
    const before = Math.max(1, share?.slots ?? 0), next = strain > (share?.strain ?? 0) ? Math.max(1, Math.floor(before / 2)) : before + (n ? 1 : 0);
    plan[id] = { slots: Math.min(max, next), strain, accounts: {} };
  }
  for (const offer of offers) for (const [provider, cap] of Object.entries(offer.accounts))
    limits[provider] = Math.max(limits[provider] ?? 0, cap);
  for (const [key, cap] of Object.entries(limits)) {
    const old = r => Math.max(r.share?.accounts[key] ?? 0, r.busy[key] ?? 0);
    const used = offers.reduce((n, r) => n + (r.busy[key] ?? 0), 0), booked = offers.reduce((n, r) => n + old(r), 0);
    const rate = Math.min(...offers.map(r => r.rate[key] ?? 1));
    let left = Math.min(cap, booked + 1, rate < 1 ? Math.max(rate ? 1 : 0, Math.floor(used * rate)) : cap);
    // A reduced share is not free to give away until its owner reports the reduction.
    let free = Math.max(0, left - booked);
    for (const r of offers) {
      const wanted = Math.min(left, r.accounts[key] ?? 0, plan[r.id].slots, r.n + (r.busy[key] ?? 0) + 1), grant = Math.min(wanted, old(r) + free);
      if (grant) plan[r.id].accounts[key] = grant;
      left -= wanted;
      free -= Math.max(0, grant - old(r));
    }
  }
  partition(hub, offers, plan);
  divideDays(hub, offers, plan);
  return plan;
}

function shareChanged(hub, { kind, ref, data }) {
  if (kind === "share.ended" || kind === "share.dropped" && data.now) {
    const id = Number(ref.slice(6));
    for (const lease of hub.tables.lease.all("WHERE ended IS NULL AND share IS NOT NULL AND session IS NOT NULL AND run IS NULL")) {
      if (lease.share[data.resource] !== id) continue;
      const s = hub.tables.session.get(lease.session);
      if (s?.origin === "hub" && s.ended == null && s.machine === lease.node)
        hub.modules.session.hold(hub, s.name, kind === "share.ended" ? "share ended" : "share dropped");
    }
  }
  soon(hub);
}

function wake(hub) {
  hub.tx(() => reconsider(hub));
  soon(hub);
}

function queue(hub) {
  if (!hub.access) {
    const out = [];
    for (const [task, why] of hub.live.queue ?? []) {
      out.push({ task, why });
      if (out.length >= 100) break;
    }
    return out;
  }
  return hub.store.all("SELECT id, state, waits, lacks FROM task WHERE era IS NULL AND (state='ready' OR waits IS NOT NULL OR (kind='request' AND state='doing' AND owner IS NULL AND json_extract(spec,'$.needsPlan')=1)) ORDER BY priority,number LIMIT 100")
    .map(t => ({ task: t.id, why: t.waits ?? t.state, code: t.lacks ?? undefined }));
}

function changed(hub, event) {
  if (event.kind === "task.verify") hub.after(() => verify(hub, hub.tables.task.get(event.ref.slice(5))));
  if (event.kind === "task.doing" || event.kind === "task.changed" && event.data?.epoch) {
    const task = hub.tables.task.get(event.ref.slice(5));
    if (task?.owner) {
      release(hub, task.owner);
      const epoch = task.given?.work;
      if (task.state === "doing" && epoch && localZone(hub, task.zone)) {
        const leases = hub.tables.lease.all(`WHERE node=? AND task=? AND session=? AND person=?
          AND state='held' AND ended IS NULL AND what IN ('work','repair')`,
          hub.modules.resource.here(hub), task.id, task.owner, task.person);
        for (const row of leases) {
          if (row.epoch[0] !== epoch[0] || row.epoch[1] >= epoch[1]) continue;
          hub.tables.lease.set(row.id, { epoch });
          hub.store.run("DELETE FROM lease_renew WHERE id=?", row.id);
        }
      }
    }
  }
  if (["task.done", "task.dropped", "task.held", "task.ready", "task.waiting"].includes(event.kind)) {
    const id = event.ref.slice(5), now = hub.now();
    for (const row of hub.tables.lease.all("WHERE task=? AND ended IS NULL", id)) {
      if (row.request?.manual) hub.tables.lease.set(row.id, { state: "ended", ended: now, why: event.kind.slice(5) });
    }
  }
  if (event.kind === "task.done" || event.kind === "task.dropped") clearExplain(hub, event.ref.slice(5), event.kind === "task.done" ? "task finished" : "task dropped");
  if (["task.landing", "task.done", "task.doing", "task.dropped", "task.held"].includes(event.kind)) releaseIdleOwnVerifiers(hub, event.ref.slice(5));
  if (event.kind === "session.closed" || event.kind === "session.succeeded") {
    const name = event.ref.slice(8), now = hub.now();
    for (const row of hub.tables.lease.all("WHERE session=? AND ended IS NULL", name)) {
      if (row.request?.manual) hub.tables.lease.set(row.id, { state: "ended", ended: now, why: "session closed" });
    }
    release(hub, name);
  }
  offerReady(hub);
  soon(hub);
}

const vacant = (hub, id) => !hub.tables.task.count("era IS NULL AND zone = ? AND state IN ('ready','doing','verify','landing')", id);

async function borrow(hub) {
  if (full(hub)) return;
  const zones = hub.tables.zone.all("WHERE state = 'open'"), helm = hub.live.helm;
  for (const { id, parent } of zones) {
    if (!parent || !localZone(hub, id) || !vacant(hub, id)) continue;
    for (const other of zones) {
      if ((other.parent ?? other.id) !== parent || vacant(hub, other.id)) continue;
      const owner = helm.homeOf("zone/" + other.id);
      if (hub.peer.ids().includes(owner) && await helm.request(owner, { op: "borrow", zone: other.id, to: id })) break;
    }
  }
}

function spare(hub, { zone, to }, from) {
  const source = hub.tables.zone.get(zone), target = hub.tables.zone.get(to);
  if (!source || !target?.parent || target.state !== "open" || target.parent !== (source.parent ?? zone) || target.home !== from) return false;
  if (!localZone(hub, zone) || !hub.setting("dispatch") || !vacant(hub, to)) return false;
  if (!full(hub) && running(hub, "zone = ? AND role != 'coord'", zone) < (source.most ?? Infinity)) return false;
  const next = startable(hub).filter(t => t.zone === zone && !t.pack && !t.owner && !t.branch && t.state === "ready" &&
    !hub.store.value("SELECT 1 FROM edge JOIN task ON task.id = edge.task WHERE needs = ? AND task.state = 'waiting' AND era IS NULL", t.id))
    .sort((a, b) => WEIGHT[b.size ?? "M"] - WEIGHT[a.size ?? "M"] || a.priority - b.priority)[0];
  if (!next) return false;
  hub.tx(() => hub.verbs.get("task.set").run(hub, { id: next.id, line: ["zone: " + to] }, { name: "hub", role: "hub" }));
  return true;
}

function diagnosticOffer(hub, task, s, tokens, timeoutMs) {
  const request = workClaim(hub, task), here = hub.modules.resource.here(hub);
  if (request.private || request.person !== (s.person ?? "user") || request.person !== hub.modules.resource.owner(hub) ||
      s.machine && s.machine !== here || hold(hub, request)) return;
  const limits = scope(hub, request);
  let best, least = Infinity;
  for (const o of choices(hub, task, request)) {
    if (o.machine !== here || o.person !== request.person || !o.can?.ask || ask(request, o)) continue;
    if (hub.tables.harness.get(o.harness)?.home === 0) continue;
    const price = Math.max(o.price?.input ?? Infinity, o.price?.output ?? Infinity);
    if (best && price >= least) continue;
    const dollars = Number.isFinite(price) ? tokens * price / 1e6 : undefined;
    if (!fits(limits, { tokens, dollars, hours: timeoutMs / 3600000 }, request)) continue;
    best = o;
    least = price;
  }
  return best;
}

export function diagnose(hub, task) {
  if (!task || !["ready", "waiting"].includes(task.state) || !localZone(hub, task.zone)) return null;
  if (["request", "decision"].includes(task.kind)) return null;
  const { failure } = assessTask(hub, task);
  if (!failure?.lasting) return failure;
  if (failure.for === "signin" && !hub.tables.resource.count("kind='machine'")) return null;
  explain(hub, task, failure, { notify: false });
  return failure;
}

export function diagnoseCheck(hub, c, zone, caller) {
  if (!c || !hub.tables.resource?.count("kind='machine'")) return null;
  let base = c.env;
  try { base = environment(hub, c.env, zone)?.base ?? c.env; } catch {}
  const has = [...(c.needs?.has ?? []), ...(base === "container" ? ["docker"] : [])];
  const failure = may(hub, {
    what: "check", person: caller?.person ?? caller?.name ?? "user", zone,
    cores: c.needs?.cores, memory: c.needs?.memory, disk: c.needs?.disk,
    has: has.length ? has : undefined,
    walls: base === "container" ? "container" : undefined,
    minutes: c.needs?.minutes
  });
  return failure?.lasting ? failure : null;
}

/** Looks once at what can be done and what there is to do it with. It runs when either has changed, never by the clock. */
export function dispatch(hub) {
  if (!hub.setting("dispatch") || hub.closing) return;
  const why = hub.live.queue = new Map(), pause = hub.setting("startGap") * 1000;
  let opened = 0, needRoom = 0, nextThere = Infinity;
  const blocked = (remote = false) => (opened ? "one after the other" : remote ? null : full(hub));
  const trimHarnessCaps = () => {
    for (const h of hub.tables.harness?.all("WHERE most IS NOT NULL") ?? []) {
      const openCount = hub.tables.session.count("era IS NULL AND ended IS NULL AND after IS NULL AND origin='hub' AND harness=?", h.id);
      if (openCount > h.most) reclaimIdle(hub, openCount - h.most, { harness: h.id, includeAsleep: true });
    }
  };
  hub.tx(() => {
    trimHarnessCaps();
    const tests = hub.tables.task.all("WHERE era IS NULL AND state = 'verify' AND verifier IS NULL AND proof = 'agent' ORDER BY priority, changed");
    const local = task => localZone(hub, task.zone);
    const ready = startable(hub).filter(local), seen = new Set();
    offerReady(hub, ready);
    const orders = hub.tables.task.all("WHERE era IS NULL AND kind = 'request' AND owner IS NULL AND (state = 'ready' OR (state = 'doing' AND json_extract(spec, '$.needsPlan') = 1)) ORDER BY priority, number");
    const work = [...orders.filter(local), ...ready];
    const reserved = new Set();
    for (const offer of hub.live.offers?.values() ?? []) for (const id of offer.ids ?? []) reserved.add(id);
    const smallGroups = Map.groupBy(
      ready.filter(t => t.size === "S" && !t.pack && !t.owner && !t.branch && t.state === "ready" && !reserved.has(t.id) && t.spec?.areas?.length),
      t => JSON.stringify([t.zone, t.person ?? "user", !!t.private, t.kind, t.request ?? null, t.spec?.limits ?? {}, t.spec?.apart ?? null])
    );
    const autoPacks = new Map();
    for (const group of smallGroups.values()) {
      if (group.length < 2) continue;
      const packed = bundle(group, 5);
      for (const [id, lead] of packed) autoPacks.set(id, lead);
    }
    const autoMembers = new Map();
    for (const [id, lead] of autoPacks) (autoMembers.get(lead) ?? autoMembers.set(lead, []).get(lead)).push(id);
    const ctx = createDispatchContext(hub);
    const widths = hub.live.widths = new Map();
    const candidates = [], eligible = new Map(), claims = new Map();
    const unrestricted = new Map(), budgetEstimates = new Map(), budgetRoots = new Set();
    const waitingGates = hub.live.waitingGates = new Set(), blockedEntries = [];
    const estimates = work.length && ctx.hasAnyOffers ? history(hub) : null;
    if (estimates?.alarms?.length) hub.modules.learn?.modelAlarms?.(hub, estimates.alarms);
    for (const task of work) {
      const zone = ctx.zone(task.zone), autoLead = autoPacks.get(task.id);
      const key = autoLead ? "auto:" + autoLead : packKey(task);
      if (seen.has(key)) continue;
      seen.add(key);
      const { request, options, available, feasible, levels, needs, failure } = assessTask(hub, task, { estimates, ctx });
      if (failure?.for === "budget") {
        const taskLevels = levels.filter(l => l.id && !l.daily);
        if (taskLevels.length && feasible.length) {
          const minOf = k => {
            const vals = needs.map(e => e[k]).filter(v => v != null && Number.isFinite(v));
            return vals.length ? Math.min(...vals) : undefined;
          };
          budgetEstimates.set(task.id, { dollars: minOf("dollars"), tokens: minOf("tokens"), hours: minOf("hours") });
          for (const l of taskLevels) budgetRoots.add(l.id);
        }
      }
      if (failure && !failure.lasting) for (const o of options) if (o.gate) waitingGates.add(o.gate.target);
      if (failure?.for === "there" && Number.isFinite(failure.until)) nextThere = Math.min(nextThere, failure.until);
      if (failure) blockedEntries.push({ task, failure });
      explain(hub, task, failure, { notify: false });
      if (!widths.has(task.zone)) widths.set(task.zone, width(hub, task.zone, work, ctx));
      const ceiling = zone?.most ?? widths.get(task.zone);
      let wait = failure?.say;
      if (!wait && reserved.has(task.id)) wait = "offered to a waiting agent";
      if (!wait && ctx.runningInZone(task.zone) >= ceiling)
        wait = zone?.most ? zone.title + " has its " + some(ceiling, "place") : "no independent place is free";
      if (wait) {
        if (!reserved.has(task.id) && failure && ["room", "width"].includes(failure.for)) needRoom++;
        if (task.priority === 0 && !reserved.has(task.id) && (!failure || ["room","width"].includes(failure.for)))
          giveWay(hub, task, request);
        why.set(task.id, wait);
        continue;
      }
      candidates.push({ ...task, ...(autoLead && { bundle: autoMembers.get(autoLead) }), since: task.changed });
      claims.set(task.id, request);
      eligible.set(task.id, available);
      if (available.some(o => o.by)) {
        const others = options.map(o => ({ ...o, forbidden: false, penalty: 1 })).filter(o => !ask(request, o));
        const levels = scope(hub, request);
        unrestricted.set(task.id, others.filter(o => allot(levels, expected(estimates.estimate(task, o)), request)));
      }
    }
    const held = Object.fromEntries(hub.store.all("SELECT zone,count(*) AS n FROM session WHERE " + RUNNING + " GROUP BY zone")
      .map(r => [r.zone, r.n]));
    const sight = candidates.length && { open: graphOf(hub, "state NOT IN ('done','dropped')"), ready: candidates,
      now: hub.now(), held, places: places(hub), offers: t => eligible.get(t.id),
      dollar: hub.setting("dollar"), waitMost: hub.setting("waitMost"), zoneFloor: hub.setting("zoneFloor"), history: estimates };
    const pick = sight && choose(sight);
    if (pick && pick.offer.by && !pick.unpriced) {
      const other = choose({ ...sight, ready: [pick.task], offers: unrestricted.get(pick.task.id) });
      if (other && !other.unpriced) pick.extraDollars = pick.cost - other.cost;
    }
    const here = hub.modules.resource.here(hub), ownerName = hub.modules.resource.owner(hub);
    const start = (task, fn, remote = false) => {
      const wait = blocked(remote) || fn();
      if (wait) why.set(task.id, wait);
      else opened++;
    };
    const pickRemote = Boolean(pick?.offer?.machine && pick.offer.machine !== here);
    const workOne = () => start(pick.task, () => begin(hub, pick, claims.get(pick.task.id)), pickRemote);
    if (pick && pick.task.priority === 0) {
      if (!pickRemote && full(hub)) giveWay(hub, pick.task, claims.get(pick.task.id));
      workOne();
    } else if (!work.some(t => t.priority === 0) && !full(hub) && resume(hub)) opened++;
    if (!opened) for (const proof of [...(hub.live.waitingProofs?.values() ?? [])]) {
      if (needed(hub, proof)) { opened++; break; }
    }
    for (const task of tests.filter(local)) {
      if (seen.has(packKey(task))) continue;
      seen.add(packKey(task));
      start(task, () => prove(hub, task), personOf(hub, task) !== ownerName);
    }
    if (pick && pick.task.priority !== 0) workOne();
    const roomWait = [...why.values()].some(w => /full|room|places|resources/i.test(w));
    if (!opened && (needRoom > 0 || candidates.length && (full(hub) || roomWait))) {
      reclaimIdle(hub, Math.max(1, needRoom || candidates.length));
    }
    if (opened) trimHarnessCaps();
    const startGapWait = [...why.values()].some(w => /spacing|start/i.test(w));
    const capacityWait = roomWait || [...why.values()].some(w => /budget|not lent/i.test(w));
    if (candidates.length > 0 && opened === 0 && !full(hub) && !startGapWait && !capacityWait && !hub.modules.human?.halted?.(hub, "*")?.length) {
      hub.live.stuckCycles = (hub.live.stuckCycles ?? 0) + 1;
      if (hub.live.stuckCycles === 2) {
        hub.emit("hub.fault", {
          by: "hub", level: 3, class: "hub", code: "stuck", thing: "hub/dispatch",
          data: {
            step: "dispatch", cycles: hub.live.stuckCycles,
            ready: candidates.map(t => t.id), places: places(hub),
            reasons: Object.fromEntries([...why.entries()].slice(0, 10))
          },
          text: "Dispatch found ready work and free capacity twice without opening a session."
        });
      }
    } else {
      hub.live.stuckCycles = 0;
    }
    syncBlockNotices(hub, blockedEntries);
    for (const rootId of budgetRoots) hub.modules.task.settle(hub, rootId, budgetEstimates);
    for (const task of candidates) if (task.id !== pick?.task?.id)
      why.set(task.id, opened ? "one after the other" : full(hub) || "waiting for a compatible place");
    for (const { id, title, parent, acting } of hub.tables.zone.all("WHERE state = 'open' AND chief IS NULL")) {
      if (!localZone(hub, id)) continue;
      const left = hub.tables.task.count("era IS NULL AND zone = ? AND state NOT IN ('done', 'dropped')", id);
      const prior = acting?.kind === "replace" && acting.replaced;
      if (!prior && left < (hub.live.helm ? 1 : hub.setting("chiefFrom"))) continue;
      if (full(hub) || hub.modules.human.halted(hub, { zone: id }).length) continue;
      const prev = prior && hub.tables.session.get(prior);
      const role = acting?.role ?? "coord";
      const chosen = select(hub, null, { role, zone: id });
      const launch = chosen ? launchOffer(hub, chosen)
        : prior && prev?.harness === "play" && isPlay(hub)
          ? { harness: "play", model: prev.model ?? "play", account: "play", family: prev.family ?? "play" }
          : null;
      if (launch && !hub.modules.resource.agentBudget(hub, { role, zone: id, person: prev?.person ?? "user" }, {})) {
        try {
          open(hub, { role, zone: id, ...launch, title: "Coordinator of " + title,
            text: prior ? `You replace @${prior} in ${id}. Check swarm message list --zone ${id} --open and swarm task list --zone ${id} before acting.` : undefined,
            parent: parent && hub.tables.zone.get(parent)?.chief });
        } catch (err) {
          if (![403, 409, 429].includes(err?.status)) throw err;
        }
      }
    }
    const queueKey = JSON.stringify(queue(hub));
    if (queueKey !== hub.live.lastQueueKey) {
      hub.live.lastQueueKey = queueKey;
      const elapsed = hub.now() - (hub.live.lastQueueTouchAt ?? 0);
      if (elapsed >= 1000) {
        hub.live.lastQueueTouchAt = hub.now();
        hub.later("queue.touch");
        hub.touch("queue/now");
      } else if (!hub.dueAt("queue.touch")) {
        hub.later("queue.touch", Math.max(50, 1000 - elapsed), () => {
          hub.live.lastQueueTouchAt = hub.now();
          hub.touch("queue/now");
        });
      }
    }
  });
  if (opened && (hub.live.waitingProofs?.size || [...why.values()].includes("one after the other"))) hub.later("dispatch", pause, () => dispatch(hub));
  if (Number.isFinite(nextThere)) hub.at("dispatch.there", nextThere, () => soon(hub));
  if (hub.live.helm) hub.after(() => borrow(hub));
}
const each = run => ({ at: () => "each", run });
const strain = (hub, { seq, origin }) => {
  if (hub.live.helm && origin === hub.ledger.id) hub.live.strain = seq;
};
function soon(hub) {
  activate(hub);
  return hub.dueAt("dispatch") ?? hub.later("dispatch", 250, () => dispatch(hub));
}

export const dispatching = {
  audits: {
    unassignedReview: {
      sql: `SELECT id,zone FROM task t WHERE state='verify' AND era IS NULL AND proof='agent'
        AND verifier IS NULL AND why IS NULL AND lacks IS NULL
        AND NOT EXISTS (SELECT 1 FROM run WHERE task=t.id AND ended IS NULL)`,
      mend(hub, [row]) {
        if (!localZone(hub, row.zone) || !hub.setting("dispatch")) return false;
        const task = hub.tables.task.get(row.id);
        if (!task || task.state !== "verify" || task.era || task.verifier || task.lacks) return false;
        if (hub.modules.human.halted(hub, { zone: task.zone }).length) return false;
        const remote = personOf(hub, task) !== hub.modules.resource.owner(hub);
        if (!remote && full(hub)) return false;
        return !scheduled(() => prove(hub, task));
      }
    }
  },
  name: "dispatch", skill: "swarm-resource", claim, may, diagnose, diagnosticOffer, rank, forecast, usual, move: moveLease, queue, clearExplain,
  account, verify, full, width, assign, borrow, spare, capacity, divide, soon, hasWaiters, wake, reclaimIdle,
  needs: ["task", "zone", "session", "machine", "allowance", "resource", "share", "learn", "check", "human", "stats"],
  events: {
    "dispatch.chosen": { keep: "year" }, "dispatch.impossible": { keep: "year" },
    "dispatch.possible": { keep: "year" }, "dispatch.aside": { keep: "month" }
  },
  settings: {
    modelTrialEvery: { value: 10, say: "try another suitable model every so many tasks; zero turns trials off" },
    stepAside: { value: true, say: "let a worker step aside for urgent work" },
    dollar: { value: .3, say: "weighted hours per dollar" },
    waitMost: { value: 72, say: "hours before the oldest eligible work goes first" },
    zoneFloor: { value: .5, say: "fraction of places reserved for fair access across zones" },
    dispatch: { value: true, say: "whether ready tasks are given to agents by themselves" },
    most: { value: 24, say: "sessions at work at the same time, the lead not counted" },
    mostOf: { value: {}, say: "the same for each model" },
    takeFor: { value: 30, say: "seconds to take an offer before the dispatcher can assign it" },
    startGap: { value: 3, say: "seconds between two starts" },
    reuseBelow: { value: 40, say: "share of its context below which a session that is through gets the next piece of its zone" },
    chiefFrom: { value: 12, say: "open tasks from which a zone gets a coordinator of its own" }
  },
  verbs: {
    ...assignments(assign, finishTake),
    ...preferenceVerbs(blockedBy),
    next: { at: "agent", right: "work", eg: ["swarm next --timeout 30"], say: "wait for up to three ready pieces in your zone; task take claims one", args: "--timeout:int=540", waits: true, run: next },
  },
  reads: {
    choice: { command: "dispatch.show", right: "see", args: "[id:task]", say: "explain offers and waiting work",
      eg: ["swarm dispatch show T12"], skill: "swarm-resource", run: describe,
      row: t => ["T" + t.number, t.title, t.state, t.person && t.person !== "user" ? "@" + t.person : null, t.waits].filter(Boolean),
      words: choiceWords }
  },
  sendAgent,
  rows: { queue: hub => ({ id: "now", list: queue(hub) }) },
  jobs: { ...agentJobs, "dispatch.save": { run: save, died: "repeat", tries: [5, 30], limit: "2m" } },
  on: {
    "session.waiting": restAfterWait, "session.working": working, "session.asleep": (hub, event) => { asleep(hub, event); soon(hub); },
    "proof.needed": needed, "price.set": each(soon), "resource.*": soon, "share.*": shareChanged, "prefer.*": soon, "lease.lapsed": each(onLeaseLapsed),
    "zone.*": each(soon), "board.join": each(changed), "board.cut": each(changed), "task.*": each(changed),
    "halt.on": each(hub => { offerReady(hub); soon(hub); }),
    "halt.off": each(hub => { offerReady(hub); soon(hub); }),
    "session.opened": (hub) => { offerReady(hub); soon(hub); },
    "proof.met": (hub) => { releaseIdleOwnVerifiers(hub); soon(hub); },
    "proof.unmet": (hub) => { releaseIdleOwnVerifiers(hub); soon(hub); },
    "proof.undecided": (hub) => { releaseIdleOwnVerifiers(hub); soon(hub); },
    "session.free": soon, "session.closed": (hub, e) => { endAgent(hub, e); changed(hub, e); }, "session.succeeded": changed, "session.idle": (hub, event) => { idle(hub, event); offerReady(hub); soon(hub); },
    "limit.hit": each(strain), "machine.full": each(strain), "limit.back": each(soon), "machine.free": each(soon), "setting.changed": each(soon),
    "alert.over": each(hub => { offerReady(hub); soon(hub); }),
    "alert.told": each((hub, event) => { if (event.data?.state === "unknown") { offerReady(hub); soon(hub); } })
  },
  stop(hub) { delete hub.live.diagnose; for (const who of hub.live.offers?.keys() ?? []) release(hub, who); },
  start(hub) {
    hub.live.diagnose = { task: diagnose, check: diagnoseCheck };
    listen(hub);
    for (const p of hub.tables.proof.all("WHERE state='asking' AND ended IS NULL"))
      if (localZone(hub, p.zone)) hub.modules.check.decide(hub, p.id);
    for (const t of hub.tables.task.all("WHERE era IS NULL AND state = 'verify' AND proof = 'checks'")) hub.after(() => verify(hub, t));
    hub.after(() => hub.tx(() => armLapsedLeases(hub)));
    soon(hub);
  }
};
