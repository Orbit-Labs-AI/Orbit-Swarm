import { fail } from "../../core/answer.mjs";
import { may as allowed } from "../../core/rights.mjs";
import { isEmpty } from "../allowance.mjs";
import { meets } from "../task/graph.mjs";
import { landingWhy, taskType } from "../task/types.mjs";
import { room } from "../machine.mjs";
import { isPlay } from "../session/runtime.mjs";
import { ask, reason, sayReason } from "./who.mjs";
import { personUsingUntil } from "./lease.mjs";
import { allot, budgetWait, expected, scope } from "./purse.mjs";
import { history } from "./plan.mjs";
import { account as allowance, machine as machineWidth } from "./pace.mjs";
import { priceOf } from "../price.mjs";
import { offers as harnessOffers } from "../../harness/index.mjs";
import { familyOf, keyOf, resolveModel, MODELS, offeredModels } from "../session/models.mjs";
import { packOf, startable } from "../task.mjs";
import { money, span } from "../../core/text.mjs";

function accountSupply(hub, offer, reported) {
  const resource = hub.modules.resource;
  return reported?.resource ?? resource.effective(hub, resource.accountFor(hub, offer));
}

function linkedPeer(hub, r, here, owner) {
  return r.node !== here && r.person === owner && !hub.tables.device?.get(r.node);
}

function machineWalls(supplies, r) {
  const sandboxes = supplies.filter(x => x.resource.kind === "sandbox" && x.resource.node === r.node).flatMap(x => x.resource.has ?? []);
  return sandboxes.length ? [...new Set([...(r.has ?? []), ...sandboxes])] : r.has;
}

export function offersFor(hub, claim) {
  const here = hub.modules.resource.here(hub);
  const supplies = hub.modules.resource.usable(hub, claim);
  const boardOwner = hub.modules.resource.owner(hub);
  const machines = supplies.filter(({ resource: r }) => r.kind === "machine" && (!claim.agent || !linkedPeer(hub, r, here, boardOwner)));
  const machineIds = new Set(machines.map(x => x.resource.node));
  const models = claim.agent ? harnessOffers(hub, { person: claim.person, zone: claim.zone, machines: machineIds }) : null;
  return machines.flatMap(({ resource: r, free, most, share }) => {
    const walls = machineWalls(supplies, r);
    const thereUntil = claim.agent && !claim.byHand ? personUsingUntil(hub, r, hub.now()) : null;
    const place = { machine: r.node, person: r.person, share, free, most, has: r.has, walls,
      away: r.state !== "ready", battery: Boolean(claim.agent && r.load?.battery < 0.4),
      there: thereUntil != null, until: r.off?.until ?? thereUntil };
    if (!models) return [place];
    const onMachine = models.filter(o => o.machine === r.node);
    if (!onMachine.length && place.away) return [place];
    if (!onMachine.length && r.person === claim.person) return [{ ...place, signed: false, noAgent: true }];
    return onMachine.map(o => {
      const account = supplies.find(x => x.resource.id === r.node + "/" + o.account);
      const row = accountSupply(hub, o, account);
      const quota = allowance(row, hub.now(), { ...claim, headStart: hub.setting("headStart"), keepBack: hub.setting("keepBack") });
      const harnessBusy = o.room != null
        ? (r.node === here ? running(hub, "harness = ?", o.harness)
          : hub.store.value(`SELECT count(*) FROM session WHERE ${RUNNING} AND machine = ? AND harness = ?`, r.node, o.harness))
        : 0;
      return { ...place, ...o, denied: r.person !== claim.person && !account,
        taken: account?.free.jobs <= 0 || (o.room != null && harnessBusy >= o.room), gate: row.gate, rests: quota.places === 0,
        until: quota.until ?? row.gate?.until ?? row.off?.until ?? place.until };
    });
  });
}

export function hold(hub, claim) {
  if (hub.modules.human?.halted?.(hub, claim)?.length) return { for: "person", say: "this work is on hold", lasting: false };
  if (hub.modules.stats?.held?.(hub, claim.zone)) return { for: "person", say: "this zone is on hold", lasting: false };
}

function availability(hub, claim, options, tz) {
  const failure = reason(claim, options, tz);
  if (failure?.for !== "machine" || !claim.agent || !claim.on || claim.person !== hub.modules.resource.owner(hub))
    return failure;

  // A linked Hub cannot run our interactive agents. Only use its status to explain an explicit placement.
  const wanted = [claim.on].flat(), here = hub.modules.resource.here(hub);
  const supplies = hub.modules.resource.usable(hub, claim), offline = [];
  for (const { resource: r, most, free } of supplies) {
    if (r.kind !== "machine" || r.state !== "away" || !wanted.includes(r.node) || !linkedPeer(hub, r, here, claim.person)) continue;
    offline.push({ machine: r.node, person: r.person, most, free, has: r.has, walls: machineWalls(supplies, r),
      away: true, until: r.off?.until });
  }
  const wait = offline.length && reason(claim, offline, tz);
  return wait?.for === "away" ? wait : failure;
}

export function may(hub, claim) {
  return hold(hub, claim) ?? availability(hub, claim, offersFor(hub, claim), hub.setting("tz"));
}

export const RUNNING = "era IS NULL AND ended IS NULL AND after IS NULL AND (state IN ('starting', 'working') OR role = 'lead')";
export const running = (hub, where = "1", ...values) => hub.store.value(
  `SELECT count(*) FROM session WHERE ${RUNNING} AND ${where}${hub.live.helm ? " AND machine = ?" : ""}`,
  ...values, ...(hub.live.helm ? [hub.ledger.id] : []));

export function places(hub) {
  const node = hub.ledger?.id ?? "here", row = hub.tables.resource.get(node);
  const cap = Math.min(hub.setting("most"), hub.live.helm ? hub.live.helm.state.share?.slots ?? 0 : Infinity);
  if (!row) return cap;
  if (row.state !== "ready") return 0;
  if (!hub.setting("sampling")) return cap;
  const runs = { memory: 0, cores: 0 };
  let waiting = false;
  for (const lease of hub.tables.lease.all("WHERE node=? AND ended IS NULL AND what IN ('run','land','check')", node)) {
    if (lease.state === "waits") { waiting = true; continue; }
    for (const key of Object.keys(runs)) runs[key] += lease.takes[node]?.[key] ?? 0;
  }
  return Math.min(cap, machineWidth(row, { running: running(hub), runs, waiting }));
}

export function rank(hub, task) {
  const rows = hub.modules.learn.recent(hub, task), measured = new Map();
  let ms = 0, cost = 0, priced = 0, n = 0;
  for (const row of rows) {
    const key = keyOf(row.model);
    if (!key || row.passed == null) continue;
    const record = measured.get(key) ?? { n: 0, first: 0, ms: 0, cost: 0, priced: 0 };
    record.n++; n++;
    if (!row.tries && !row.red && row.passed && (!row.initial || row.initial === "pass")) record.first++;
    record.ms += row.ms; ms += row.ms;
    if (row.cost != null) {
      record.cost += row.cost; cost += row.cost;
      record.priced++; priced++;
    }
    measured.set(key, record);
  }
  for (const item of measured.values()) {
    item.ms /= item.n;
    item.cost = item.priced ? item.cost / item.priced : null;
    // One prior success and one miss prevent a lucky first task from settling the choice.
    const reliability = (item.first + 1) / (item.n + 2);
    const speed = item.ms / (ms / n), price = cost && item.priced ? item.cost / (cost / priced) : 1;
    item.score = reliability ** 2 / Math.sqrt((1 + speed) * (1 + price));
  }
  const defaults = offeredModels(hub, task);
  const best = [...measured.keys()].sort((a, b) => measured.get(b).score - measured.get(a).score);
  const order = [...new Set([...best, ...defaults])];
  const every = hub.setting("modelTrialEvery");
  const trial = n && every > 0 && task.number % every === 0 && order.length > 1
    ? order.slice(1).sort((a, b) => (measured.get(a)?.n ?? 0) - (measured.get(b)?.n ?? 0))[0] : undefined;
  return { measured, order: trial ? [trial, ...order.filter(key => key !== trial)] : order, trial };
}

export function chosen(hub, task, key, ranking) {
  const record = ranking?.measured.get(key), model = MODELS[key].name;
  const say = !ranking ? "The task requested {model} for “{title}”."
    : ranking.trial === key ? "The hub is trying {model} on “{title}” to compare its results with similar work."
    : !record ? "The hub chose {model} for “{title}” because it suits the work and has room."
    : record.priced ? "The hub chose {model} for “{title}”: {first} of {n} passed first time, averaging {time} and {cost} at API prices."
    : "The hub chose {model} for “{title}”: {first} of {n} passed first time, averaging {time}.";
  hub.emit("model.chosen", { ref: "task/" + task.id, by: "hub", zone: task.zone, data: {
    say, title: task.title, model, first: record?.first, n: record?.n, time: record && span(record.ms), cost: record?.priced ? money(record.cost) : undefined
  } });
}

export function rateOf(hub, model, key) {
  if (!hub.store) return null;
  const at = hub.now();
  const tail = String(model ?? "").split("/").at(-1);
  for (const candidate of new Set([model, tail, tail?.toLowerCase(), key].filter(Boolean))) {
    const rates = priceOf(hub.store, candidate, at);
    if (rates?.output != null) return {
      input: rates.input != null ? Number(rates.input) / 1000 : 0,
      output: Number(rates.output) / 1000,
      cache: rates.read != null ? Number(rates.read) / 1000 : 0
    };
  }
  return null;
}

export function candidates(hub, role, model, person, zone, order, machines) {
  const preferred = order ?? [];
  return harnessOffers(hub, { person, zone, machines, model }).flatMap(o => {
    const key = keyOf(o.model) ?? o.model;
    if (o.harness === "play" && !isPlay(hub)) return [];
    const id = o.model.includes("/") ? o.model : o.account + "/" + (MODELS[key]?.id ?? o.model);
    return [{ ...o, id, model: key, family: o.family ?? o.harness, price: o.price ?? rateOf(hub, o.model, key) }];
  }).sort((a, b) => {
    const index = o => preferred.includes(o.model) ? preferred.indexOf(o.model) : preferred.length;
    return index(a) - index(b);
  });
}

export function modelLimit(most, offer, fallback = 4) {
  const { model, id, family } = offer, key = keyOf(model);
  const names = [id, model, model.split("/").at(-1), key, MODELS[key]?.id, family, familyOf(model)];
  const limits = names.filter(name => name && Object.hasOwn(most, name)).map(name => most[name]);
  return limits.length ? Math.min(...limits) : fallback;
}

export function select(hub, model, { role = "build", not, only, apart, order, reserved, priority, zone, person = "user", offers } = {}) {
  const off = hub.setting("offAccounts"), most = hub.setting("mostOf"), stopAt = hub.setting("stopAt");
  const here = hub.modules.resource.here(hub);
  let best, least = Infinity;
  for (const o of offers ?? candidates(hub, role, model, person, zone, order)) {
    const key = o.model, provider = o.account, remote = Boolean(o.machine && o.machine !== here);
    if (best && best.model !== key) break;
    if (apart && o.family === apart || only && provider !== only || o.id === not || provider === not ||
        off.includes(provider) || (!remote && isEmpty(hub, provider))) continue;
    const onHost = (where, ...values) => remote
      ? hub.store.value(`SELECT count(*) FROM session WHERE ${RUNNING} AND machine = ? AND ${where}`, o.machine, ...values)
      : running(hub, where, ...values);
    const prefix = remote ? o.machine + ":" : "";
    const cap = modelLimit(most, o, o.harness === "play" && isPlay(hub) ? (hub.modules.resource?.playPlaces?.() ?? 8) : 4);
    if (onHost("model = ?", key) + (reserved?.get(prefix + key) ?? 0) >= cap) continue;
    if (o.room != null && onHost("harness = ?", o.harness) + (reserved?.get(prefix + "harness:" + o.harness) ?? 0) >= o.room) continue;
    if (Object.hasOwn(most, o.family) && onHost("family = ?", o.family) +
        (reserved?.get(prefix + o.family) ?? 0) >= most[o.family]) continue;
    const week = remote ? 0 : hub.store.value(`SELECT max(used) FROM allowance WHERE account = ?
      AND window IN ('7d', 'weekly') AND (resets IS NULL OR resets > ?)`, provider, hub.now()) ?? 0;
    if (week >= stopAt) continue;
    const supply = accountSupply(hub, o);
    const available = allowance(supply, hub.now(), { priority, what: role,
      headStart: hub.setting("headStart"), keepBack: hub.setting("keepBack") }).places;
    const grant = Math.min(available, !remote && hub.live.helm ? hub.live.helm.state.share?.accounts?.[provider] ?? 0 : Infinity);
    const busy = onHost("(account=? OR substr(account,1,?)=?)", provider, provider.length + 1, provider + "/");
    const rKey = remote ? o.machine + "/" + provider : provider;
    if (busy + (reserved?.get(rKey) ?? 0) >= grant) continue;
    const score = busy + week;
    if (score < least) { best = o; least = score; }
  }
  return best;
}

export function account(hub, model, options) {
  return select(hub, model, options)?.id;
}

export function launchOffer(hub, offer) {
  hub.modules.resource.provide(hub, offer);
  const { harness, model, account, family } = offer;
  return { offer: { harness, model, account, family }, harness, model, account, family };
}

export function full(hub) {
  if (hub.live.helm && !hub.live.helm.state.share) return "waiting for the first share from the lead";
  const node = hub.ledger?.id ?? "here", row = hub.tables.resource.get(node);
  if (row?.state === "off") return "this machine takes no new work";
  if (row?.state === "away") return "the machine is offline";
  if (row?.load?.battery < 0.2) return "battery is low";
  const pressure = room(hub);
  if (pressure) return pressure;
  const most = places(hub), now = running(hub, "role != 'lead'");
  if (most <= 0) return hub.live.helm ? "waiting for the first share from the lead" : "the machine has no room";
  return now >= most ? `all ${most} places are taken` : "";
}

/** Each ready pack needs a separate set of files, a place on the machine and an available model. */
function affected(hub, target) {
  const matches = new Set();
  for (const row of hub.tables.resource.all("WHERE kind='account'")) {
    const name = row.id.slice(row.node.length + 1);
    if (target === "account/" + name || target === "provider/" + name.replace(/-\d+$/, "") + "@" + row.node)
      matches.add(row.id);
  }
  return matches;
}

export function hasWaiters(hub, target) {
  if (hub.live.waitingGates?.has(target)) return true;
  const accounts = affected(hub, target);
  return hub.tables.lease.all("WHERE state='waits' AND ended IS NULL")
    .some(l => Object.keys(l.takes).some(id => accounts.has(id)));
}

export function createDispatchContext(hub) {
  const here = hub.modules.resource.here(hub);
  const owner = hub.modules.resource.owner(hub);
  const hereRow = hub.tables.resource.get(here);
  const tz = hub.setting("tz");
  const modelTrialEvery = hub.setting("modelTrialEvery");
  const hasRemote = Boolean(hub.live.remoteHarnesses?.size) ||
    hub.tables.resource.count("kind='machine' AND node != ?", here) > 0;
  const hasLocalOffers = isPlay(hub) || hub.tables.harness?.count("state='good' AND use=1") > 0;
  const hasAnyOffers = hasLocalOffers || Boolean(hub.live.remoteHarnesses?.size);
  const hasActiveHalts = Boolean(hub.tables.halt && hub.store.value("SELECT 1 FROM halt_live WHERE until > ? LIMIT 1", hub.now()));
  const hasActivePrefers = Boolean(hub.tables.prefer?.first("WHERE until IS NULL OR until>?", hub.now()));
  const zoneRunning = new Map();
  for (const r of hub.store.all(
    `SELECT zone, count(*) AS n FROM session WHERE ${RUNNING} AND role NOT IN ('coord','verify')${hub.live.helm ? " AND machine = ?" : ""} GROUP BY zone`,
    ...(hub.live.helm ? [hub.ledger.id] : [])
  )) zoneRunning.set(r.zone ?? "", r.n);
  const zones = new Map(), roles = new Map(), zoneHeld = new Map(), choicesCache = new Map();
  return {
    here, owner, hereRow, tz, modelTrialEvery, hasRemote, hasAnyOffers, hasActiveHalts, hasActivePrefers,
    zoneRunning, zones, roles, zoneHeld, choicesCache,
    zone(id) {
      if (id == null) return undefined;
      if (!zones.has(id)) zones.set(id, hub.tables.zone.get(id));
      return zones.get(id);
    },
    role(task) {
      const key = task.kind + "\0" + (task.spec?.v ?? "") + "\0" + (task.zone ?? "");
      let r = roles.get(key);
      if (r === undefined) { r = roleOf(hub, task); roles.set(key, r); }
      return r;
    },
    heldZone(zone) {
      const key = zone ?? "";
      if (!zoneHeld.has(key)) zoneHeld.set(key, Boolean(hub.modules.stats?.held?.(hub, zone)));
      return zoneHeld.get(key);
    },
    runningInZone(zone) { return zoneRunning.get(zone ?? "") ?? 0; }
  };
}

export function width(hub, zone, work, ctx) {
  if (/^(account|provider)\//.test(zone)) {
    const ids = affected(hub, zone);
    return Math.max(0, ...[...ids].map(id => {
      const account = hub.tables.resource.get(id);
      return Math.min(account.width?.places ?? account.have.jobs, account.most?.jobs ?? Infinity);
    }));
  }
  const active = ctx ? ctx.runningInZone(zone) : running(hub, "zone = ? AND role NOT IN ('coord','verify')", zone);
  const cap = (ctx ? ctx.zone(zone) : hub.tables.zone.get(zone))?.most ?? Infinity;
  if (active >= cap) return cap;
  const free = room(hub) ? 0 : Math.max(0, places(hub) - running(hub, "role != 'lead'"));
  const here = ctx ? ctx.here : hub.modules.resource.here(hub);
  const hasRemote = ctx ? ctx.hasRemote : (Boolean(hub.live.remoteHarnesses?.size) ||
    hub.tables.resource.count("kind='machine' AND node != ?", here) > 0);
  const hasAnyOffers = ctx ? ctx.hasAnyOffers : (isPlay(hub) || hub.tables.harness?.count("state='good' AND use=1") > 0 || Boolean(hub.live.remoteHarnesses?.size));
  if (!hasAnyOffers || (!hasRemote && free <= 0)) return Math.min(cap, active);
  work ??= startable(hub);
  const chosen = [], reserved = new Map(), rankCache = new Map();
  let size = active, localAdded = 0;
  for (const first of work) {
    if (size >= cap || (!hasRemote && localAdded >= free)) break;
    if (first.zone !== zone) continue;
    const pack = packOf(hub, first);
    if (pack.some(t => chosen.some(c => meets(t, c)))) continue;
    const model = pack.find(t => t.model)?.model;
    const role = ctx ? ctx.role(first) : roleOf(hub, first);
    let order;
    if (!model) {
      const rKey = role + "\0" + (first.class ?? "") + "\0" + (first.zone ?? "") + "\0" +
        (ctx && ctx.modelTrialEvery > 0 && first.number % ctx.modelTrialEvery === 0 ? first.number : "");
      order = rankCache.get(rKey);
      if (!order) { order = rank(hub, { ...first, kind: role }).order; rankCache.set(rKey, order); }
    }
    const chosenOffer = select(hub, model, { role, priority: first.priority, order, reserved, zone, person: first.person });
    if (!chosenOffer) continue;
    const remote = Boolean(chosenOffer.machine && chosenOffer.machine !== here);
    if (!remote && localAdded >= free) continue;
    const prefix = remote ? chosenOffer.machine + ":" : "";
    const keys = [prefix + chosenOffer.model, prefix + chosenOffer.family,
      remote ? chosenOffer.machine + "/" + chosenOffer.account : chosenOffer.account];
    if (chosenOffer.room != null) keys.push(prefix + "harness:" + chosenOffer.harness);
    for (const key of new Set(keys))
      reserved.set(key, (reserved.get(key) ?? 0) + 1);
    if (!remote) localAdded++;
    chosen.push(...pack);
    size++;
  }
  return Math.min(cap, size);
}

const typeOf = (hub, task) => taskType(hub, task.kind, task.spec?.v, task.zone);
export const roleOf = (hub, task) => typeOf(hub, task).take("role");
export const branchOf = (hub, task) => task.branch ?? ((hub.modules.repo.configured(hub, task) ||
  hub.tables.zone.get(task.zone)?.project) && typeOf(hub, task).take("branch") === "yes"
  ? `${task.zone}/${task.pack ?? task.id}` : undefined);

function fastHold(hub, request, ctx) {
  if (!ctx) return hold(hub, request);
  if (ctx.hasActiveHalts && hub.modules.human?.halted?.(hub, request)?.length)
    return { for: "person", say: "this work is on hold", lasting: false };
  if (ctx.heldZone(request.zone))
    return { for: "person", say: "this zone is on hold", lasting: false };
}

function claimCacheKey(task, request, role, ctx) {
  if (ctx.hasActivePrefers) return null;
  if (ctx.hasAnyOffers && !request.agent.model && ctx.modelTrialEvery > 0 && task.number % ctx.modelTrialEvery === 0) return null;
  const a = request.agent;
  return JSON.stringify([
    request.what, request.person, request.priority, request.private, request.zone,
    request.on, request.has, request.walls, request.disk,
    a.model, a.family, a.effort, a.harness, a.can, a.window, a.apart,
    role, task.kind, task.class ?? null
  ]);
}

/** Single place deciding why a task cannot begin: hold, offer eligibility, and budget limits. */
export function assessTask(hub, task, { estimates, ctx } = {}) {
  const request = workClaim(hub, task, ctx);
  const role = ctx ? ctx.role(task) : roleOf(hub, task);
  const tz = ctx ? ctx.tz : hub.setting("tz");
  const cKey = ctx ? claimCacheKey(task, request, role, ctx) : null;
  let cached = cKey ? ctx.choicesCache.get(cKey) : undefined;
  if (!cached) {
    const options = choices(hub, task, request, undefined, ctx);
    const baseFailure = availability(hub, request, options, tz);
    const available = options.filter(o => !ask(request, o));
    cached = { options, baseFailure, available };
    if (cKey) ctx.choicesCache.set(cKey, cached);
  }
  const { options } = cached;
  let failure = fastHold(hub, request, ctx) ?? cached.baseFailure;
  let available = cached.available;
  const feasible = available;
  let levels = [], needs = [];
  if (!failure) {
    levels = scope(hub, request);
    if (levels.length) {
      const est = estimates ?? history(hub);
      needs = feasible.map(o => expected(est.estimate(task, o)));
      available = feasible.filter((_, i) => allot(levels, needs[i], request));
      if (!available.length) failure = budgetWait(hub, request, levels, needs, feasible);
    }
  }
  return { request, options, available, feasible, levels, needs, failure };
}

export function describe(hub, { id }, view) {
  const owner = !hub.access && (view?.owner || view?.person === hub.modules.resource.owner(hub));
  if (!owner && !hub.access) fail("missing", "no such task");
  if (!id) {
    const rows = hub.tables.task.all("WHERE era IS NULL AND (state IN ('ready','waiting','verify') OR (kind='request' AND state='doing' AND owner IS NULL AND json_extract(spec,'$.needsPlan')=1)) ORDER BY priority,number LIMIT 100");
    return { rows: rows.map(t => ({ id: t.id, number: t.number, title: t.title, state: t.state, person: t.person || "user", waits: t.waits, lacks: t.lacks })) };
  }
  const task = hub.modules.task.resolve(hub, id);
  const summary = { id: task.id, number: task.number, title: task.title, state: task.state, person: task.person || "user", model: task.model };
  if (["done", "dropped"].includes(task.state)) return { ...summary, waits: null, offers: [] };
  if (task.state === "landing") {
    const lw = landingWhy(hub.tables, task);
    return { ...summary, waits: lw ? { for: lw.for, say: lw.say, lasting: false } : null, offers: [] };
  }
  if (!owner) return { ...summary, waits: task.waits, lacks: task.lacks, offers: [] };
  const est = history(hub);
  const { request, options, levels, failure } = assessTask(hub, task, { estimates: est });
  const agents = options.filter(o => !o.noAgent), predicted = agents.map(o => est.estimate(task, o));
  let budget = failure && ["price", "day", "budget"].includes(failure.for) ? failure : undefined;
  const offers = agents.map((o, i) => {
    const prediction = predicted[i];
    const { hours, cost, pass, estimated, unpriced, n } = prediction;
    let blocked = reason(request, [o], hub.setting("tz"));
    if (!blocked && levels.length && !allot(levels, expected(prediction), request))
      blocked = budget ??= budgetWait(hub, request, levels, predicted.map(one => expected(one)), agents);
    return { model: o.model, machine: o.machine, family: o.family, hours, pass, estimated, n,
      dollars: unpriced ? null : cost, blocked };
  });
  const waits = failure ?? (task.waits ? { for: task.lacks ?? "place", say: task.waits, lasting: false } : null);
  return { ...summary, waits, offers };
}

export function choiceWords(task, lang) {
  const zh = lang === "zh";
  const tier = o => !o.blocked ? 0 : o.blocked.lasting ? 2 : 1;
  const ordered = task.offers.toSorted((a, b) => tier(a) - tier(b) || a.hours - b.hours);
  const best = [...Map.groupBy(ordered, o => JSON.stringify([o.model, o.machine])).values()].map(group => group[0]);
  const who = task.person && task.person !== "user" ? "@" + task.person : null;
  const lines = [["T" + task.number, task.title, task.state, who, task.model].filter(Boolean).join(" ")];
  if (task.waits) lines.push(sayReason(task.waits, lang));
  for (const o of best.slice(0, 4)) lines.push([o.model, o.machine, o.hours.toFixed(2) + " h",
    Math.round(100 * o.pass) + (zh ? "% 首次通过" : "% first pass"),
    o.dollars == null ? (zh ? "价格未知" : "price unknown") : "USD " + o.dollars.toFixed(2),
    o.blocked?.say ?? (zh ? "可用" : "available")].filter(Boolean).join(" "));
  if (best.length > 4) lines.push(zh ? "使用 --json 查看所有选项。" : "Use --json for all offers.");
  return lines.join("\n");
}

export function workClaim(hub, task, ctx) {
  const limits = task.spec?.limits ?? {}, model = (task.pack ? packOf(hub, task).find(t => t.model)?.model : task.model);
  const row = ctx ? ctx.hereRow : hub.tables.resource.get(hub.modules.resource.here(hub));
  const role = ctx ? ctx.role(task) : roleOf(hub, task);
  return { what: task.spec?.trouble ? "repair" : role === "plan" ? "plan" : "work", task: task.id, person: personOf(hub, task),
    priority: task.priority, private: !!(task.private || task.spec?.private), zone: task.zone, trace: task.trace, on: limits.on,
    has: limits.has, walls: limits.walls, memory: row?.load?.each.memory[0],
    cores: row?.load?.each.cores[0], disk: limits.disk,
    agent: { model: (model && resolveModel(hub, model)) ?? keyOf(model) ?? model, family: limits.family, effort: limits.effort, harness: limits.harness,
      can: limits.can, window: limits.window, apart: task.spec?.apart } };
}

export function blockedBy(hub, id, caller) {
  const blocked = [];
  for (const task of hub.tables.task.all("WHERE era IS NULL AND owner IS NULL AND (state='ready' OR (kind='request' AND state='doing' AND json_extract(spec,'$.needsPlan')=1))")) {
    if (!allowed(hub, caller, "see", task.zone) || task.private && personOf(hub, task) !== caller.person) continue;
    const request = workClaim(hub, task), options = choices(hub, task, request);
    if (!options.some(o => o.forbidden && o.by === id) || !reason(request, options)?.lasting) continue;
    if (!reason(request, choices(hub, task, request, id))?.lasting) blocked.push("T" + task.number);
  }
  return blocked;
}

export function choices(hub, task, request, ignore, ctx) {
  const node = ctx ? ctx.here : hub.modules.resource.here(hub), role = ctx ? ctx.role(task) : roleOf(hub, task);
  const supplies = hub.modules.resource.usable(hub, request);
  const boardOwner = ctx ? ctx.owner : hub.modules.resource.owner(hub);
  const machines = supplies.filter(({ resource: r }) => r.kind === "machine" && (!request.agent || !linkedPeer(hub, r, node, boardOwner)));
  const fallback = !machines.length && request.person === (ctx ? ctx.owner : hub.modules.resource.owner(hub));
  if (!machines.length && !fallback) return [];
  const places = fallback ? [{ resource: { id: node, node, person: request.person, state: "ready" } }] : machines;
  const machineIds = new Set(places.map(x => x.resource.node));
  const models = candidates(hub, role, null, request.person, request.zone, undefined, machineIds);
  const ranking = models.length && !request.agent.model ? rank(hub, { ...task, kind: role }) : undefined;
  return places.flatMap(m => {
    const r = m.resource, host = r.node;
    const walls = machineWalls(supplies, r);
    const thereUntil = request.agent && !request.byHand ? personUsingUntil(hub, r, hub.now()) : null;
    const place = { machine: host, person: r.person ?? request.person,
      most: m.most, free: m.free, has: r.has, walls,
      share: m.share, away: r.state != null && r.state !== "ready",
      battery: Boolean(request.agent && r.load?.battery < 0.4),
      there: thereUntil != null, until: r.off?.until ?? thereUntil };
    const onHost = models.filter(o => o.machine === host);
    if (!onHost.length && place.away) return [place];
    if (!onHost.length && r.person === request.person) return [{ ...place, signed: false, noAgent: true }];
    return onHost.map(o => {
      const provider = o.account;
      const local = host === node;
      const account = supplies.find(x => x.resource.id === host + "/" + provider);
      const row = accountSupply(hub, o, account);
      const quota = allowance(row, hub.now(), { ...request, headStart: hub.setting("headStart"), keepBack: hub.setting("keepBack") });
      const id = local ? select(hub, o.model, { role, priority: task.priority, offers: [o] })?.id : o.id;
      const pref = hub.modules.share.preference(hub, { ...task, ...request, type: task.kind, tags: task.spec?.tags ?? [] }, { ...o, account: provider }, ignore);
      const denied = r.person !== request.person && !account;
      const taken = local ? !id || o.taken : account?.free.jobs <= 0;
      return { ...place, ...o, ...pref, id, denied, ranking, account: provider, gate: row.gate, taken,
        rests: quota.places === 0 || o.rests, until: quota.until ?? o.until ?? place.until, scarcity: row.windows?.length ? quota.scarcity : undefined };
    });
  });
}

export function personOf(hub, task) {
  return task.person || "user";
}
