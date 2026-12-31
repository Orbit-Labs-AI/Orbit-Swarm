import fs from "node:fs";
import path from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { dayOf } from "../../core/clock.mjs";
import { fail } from "../../core/answer.mjs";
import { CODE, INSTALL_FILE } from "../../core/paths.mjs";
import { DEFAULT_TRUSTED_KEYS, readJsonSafe, verifyManifestTree } from "../../core/release.mjs";
import { fetchUpload, head, uploadScope } from "../context/upload.mjs";
import { clock } from "../../core/text.mjs";
import { waitFor } from "../task.mjs";
import { active, find, nameOf } from "./behind.mjs";
import { gateSucceed } from "./gate.mjs";
import { step, solved, watch, isAwaitingProof, help, isGatedTarget, escalate, hasAnySignedInAgent, noSignedInAgent } from "./response.mjs";
import { context, causeOf } from "./admission.mjs";

/** Repair tasks, capacity/budget limits, independent proof verification and signed-release checks (section 4.10). */
import { mask } from "../../core/scrub.mjs";

export const REPAIR_ZONE_MAX = 2;
export const REPAIR_TOTAL_MAX = 4;
export const AUTO_REPAIRS_MAX = 2;
export const REPAIR_ROWS_MAX = 200;
export const REPAIR_SHARE_PCT = 10;
export const REPAIR_SINGLE_USD_CAP = 1.0;

/** Determine where the cause lies so the repair workspace, proof and installation rules match. */
export function classifyCauseLocation(trouble) {
  if (!trouble) return "zone";
  if (trouble.class === "hub" || trouble.code === "format.new") return "program";
  if (["provider", "allowance", "network"].includes(trouble.class)) return "outside";
  if (["kit.broken", "setup.failed", "tool.missing"].includes(trouble.code)) return "config";
  return "zone";
}

/** Enforce <= 2 concurrent repairs per zone and <= 4 overall, prioritizing most blocked work. */
export function checkRepairCapacity(activeRepairs, zone, { zoneMax = REPAIR_ZONE_MAX, totalMax = REPAIR_TOTAL_MAX } = {}) {
  const list = Array.isArray(activeRepairs) ? activeRepairs : [];
  if (list.length >= totalMax) {
    return { allowed: false, reason: "global-repair-limit", active: list.length, limit: totalMax };
  }
  const inZone = list.filter(r => (r.zone ?? "") === (zone ?? "")).length;
  if (inZone >= zoneMax) {
    return { allowed: false, reason: "zone-repair-limit", active: inZone, limit: zoneMax };
  }
  return { allowed: true, active: list.length, inZone };
}

export function prioritizeRepairs(troubles) {
  return [...troubles].sort((a, b) => {
    const aBlocked = Number(a.blockedCount ?? a.holds?.agents ?? 0);
    const bBlocked = Number(b.blockedCount ?? b.holds?.agents ?? 0);
    if (bBlocked !== aBlocked) return bBlocked - aBlocked;
    return (a.first ?? 0) - (b.first ?? 0);
  });
}

/**
 * Repair budget eligibility (section 4.10):
 * Use the greater allowance, NOT both:
 *   A) 10% of 7-day mean daily tokens (checked in tokens)
 *   B) 1 attempt per day with cheapest suitable model capped at USD 1 (checked in dollars; NOT an extra attempt after other repairs)
 * Never add tokens to dollars. If price/cap cannot be enforced or payer has not authorized it, wait.
 */
export function checkRepairAllowance({
  meanDailyTokens7d = 0,
  repairTokensUsedToday = 0,
  repairAttemptsToday = 0,
  estimatedTokens = 0,
  estimatedUsd = 0,
  payerAuthorized = true,
  priceKnown = true,
  sharePct = REPAIR_SHARE_PCT,
  singleUsdCap = REPAIR_SINGLE_USD_CAP
} = {}) {
  if (!payerAuthorized) return { allowed: false, reason: "payer-not-authorized" };
  if (!priceKnown || !Number.isFinite(estimatedTokens) || !Number.isFinite(estimatedUsd)) {
    return { allowed: false, reason: "price-unknown" };
  }
  const tokenLimit = Math.floor(Math.max(0, Number(meanDailyTokens7d) || 0) * sharePct / 100);
  const fitsTokenShare = tokenLimit > 0 && (repairTokensUsedToday + estimatedTokens) <= tokenLimit;
  const fitsSingleAttempt = repairAttemptsToday === 0 && estimatedUsd <= singleUsdCap;

  if (fitsTokenShare) return { allowed: true, mode: "token-share", tokenLimit };
  if (fitsSingleAttempt) return { allowed: true, mode: "single-attempt-usd", singleUsdCap };
  return {
    allowed: false,
    reason: repairAttemptsToday > 0 ? "daily-repair-allowance-used" : "exceeds-single-attempt-cap",
    tokenLimit,
    singleUsdCap
  };
}

export function repairLimit(hub, row) {
  const { since, until } = dayOf(hub);
  let week = since;
  for (let i = 0; i < 7; i++) week = dayOf(hub, week - 1).since;
  const mean = hub.store.value(`SELECT coalesce(sum(input+read+write+output),0) FROM usage
    WHERE hour>=? AND hour<? AND coalesce(person,'user')=?`, week, since, row.person) / 7;
  const spent = hub.store.get(`SELECT coalesce(sum(u.input+u.read+u.write+u.output),0) tokens,coalesce(sum(u.cost),0) cost,
      coalesce(sum(u.unpriced),0) unpriced,coalesce(sum(u.uncounted),0) uncounted
    FROM usage u JOIN task t ON t.id=u.task WHERE u.hour>=? AND u.hour<? AND coalesce(u.person,'user')=?
      AND json_extract(t.spec,'$.trouble') IS NOT NULL`, since, until, row.person);
  const reserved = { tokens: 0, dollars: 0 };
  let attempts = 0;
  for (const lease of hub.tables.lease.all(`WHERE what='repair' AND person=?
      AND (ended IS NULL OR (began>=? AND began<?) OR json_extract(used,'$.pendingTokens')>0)`, row.person, since, until)) {
    if (lease.id !== row.id) attempts++;
    spent.tokens += lease.used?.pendingTokens ?? 0;
    if (lease.ended == null || lease.used?.pendingTokens)
      reserved.dollars += Math.max(0, (lease.allot?.dollars ?? 0) - (lease.used?.dollars ?? 0));
    if (lease.ended == null)
      reserved.tokens += Math.max(0, (lease.allot?.tokens ?? 0) - (lease.used?.tokens ?? 0));
  }
  const grant = checkRepairAllowance({ meanDailyTokens7d: mean, repairTokensUsedToday: spent.tokens + reserved.tokens,
    estimatedTokens: 1, repairAttemptsToday: attempts, sharePct: hub.setting("repairShare") });
  if (!grant.allowed) return { denied: grant.reason, limit: {} };
  const limit = grant.mode === "token-share" ? { tokens: grant.tokenLimit } : { cost: grant.singleUsdCap };
  return { limit, spent, reserved, unknown: { cost: spent.unpriced, tokens: spent.uncounted } };
}

export function roomForRepair(hub, zone) {
  const [zoneMax, totalMax] = hub.setting("repairsAtOnce");
  const live = hub.store.all(`SELECT zone FROM task WHERE kind='fix' AND state NOT IN ('done','dropped')
    AND era IS NULL AND json_extract(spec,'$.trouble') IS NOT NULL`);
  return checkRepairCapacity(live, zone, { zoneMax, totalMax }).allowed;
}

export function fillRepairSlots(hub) {
  if (!hasAnySignedInAgent(hub)) return;
  const [zoneMax, totalMax] = hub.setting("repairsAtOnce");
  const live = hub.store.all(`SELECT zone FROM task WHERE kind='fix' AND state NOT IN ('done','dropped')
    AND era IS NULL AND json_extract(spec,'$.trouble') IS NOT NULL`);
  let total = live.length;
  if (total >= totalMax) return;
  const byZone = new Map();
  for (const r of live) byZone.set(r.zone ?? "", (byZone.get(r.zone ?? "") ?? 0) + 1);
  const hasSwarm = Boolean(hub.tables.zone.get("swarm"));
  const noAgentCache = new Map();
  const maxSkipped = Math.max(32, totalMax * 8);
  let nonRepairable = 0;
  for (const item of hub.store.each(`SELECT t.id, t.first, t.zone, t.person, t.task
      FROM trouble t JOIN trouble_priority p ON p.id = t.id
      WHERE t.state='open' AND t.era IS NULL AND t.solved IS NULL AND t.due IS NULL AND t.helper IS NULL
        AND t.behind IS NULL AND t.hub=? AND NOT (t.class='machine' AND t.code='clock.jump')
      ORDER BY p.agents DESC, t.first ASC, t.id ASC`, hub.ledger?.id ?? "here")) {
    if (total >= totalMax) break;
    const targetZone = item.zone ?? (hasSwarm ? "swarm" : null);
    const zKey = targetZone ?? "";
    if ((byZone.get(zKey) ?? 0) >= zoneMax) continue;
    const work = item.task && hub.tables.task.get(item.task);
    const person = work?.person ?? item.person ?? "user";
    const agentKey = person + "\0" + zKey;
    let lacksAgent = noAgentCache.get(agentKey);
    if (lacksAgent === undefined) {
      lacksAgent = noSignedInAgent(hub, person, targetZone);
      noAgentCache.set(agentKey, lacksAgent);
    }
    if (lacksAgent) continue;
    const row = hub.tables.trouble.get(item.id);
    if (!row || row.state !== "open" || row.solved != null || row.helper != null) continue;
    help(hub, row, work);
    const updated = hub.tables.trouble.get(item.id);
    if (updated?.helper && updated.helper !== row.helper) {
      total++;
      byZone.set(zKey, (byZone.get(zKey) ?? 0) + 1);
    } else if (++nonRepairable >= maxSkipped) {
      break;
    }
  }
}

export async function validatePatch(hub, { patch }, caller) {
  if (patch == null || typeof patch.text === "string") return;
  const zone = caller.zone;
  const digest = patch.digest?.replace(/^sha256:/, "");
  if (!/^[a-f0-9]{64}$/.test(digest) || !Number.isSafeInteger(patch.bytes) || patch.bytes < 1)
    fail("usage", "attach a nonempty patch");
  await fetchUpload(hub, caller, zone, patch);
  if (head(hub, uploadScope(hub, caller, zone), digest)?.bytes !== patch.bytes) fail("missing", "no such uploaded file");
  return digest;
}

export function isDistributedInstall(hub) {
  if (hub?.live?.distributedInstall !== undefined) return Boolean(hub.live.distributedInstall);
  if (path.basename(CODE) !== "app") return false;
  const root = path.dirname(CODE);
  return fs.existsSync(path.join(root, "MANIFEST")) && fs.existsSync(path.join(root, "MANIFEST.sig"));
}

export function signedReleaseStatus(hub) {
  if (hub?.live?.signedRelease !== undefined) return hub.live.signedRelease;
  if (!isDistributedInstall(hub)) return { verified: false };
  if (hub?.live?._signedReleaseStatus) return hub.live._signedReleaseStatus;
  const root = path.dirname(CODE);
  const install = readJsonSafe(INSTALL_FILE);
  const trustedKeys = [...DEFAULT_TRUSTED_KEYS, ...(install?.trusted_keys ?? [])];
  let status;
  try {
    verifyManifestTree(root, { trustedKeys, expectedVersion: pkg.version });
    status = { verified: true, version: pkg.version };
  } catch {
    status = { verified: false };
  }
  if (hub?.live) hub.live._signedReleaseStatus = status;
  return status;
}

export function remedy(hub, row, run, caller) {
  const candidate = run && hub.tables.run.get(Number(String(run).replace(/^R/i, "")));
  if (run && (!candidate || candidate.held || candidate.zone !== row.zone)) fail("missing", "no such proof run");
  const before = candidate && hub.tables.run.first(
    "WHERE zone IS ? AND task IS ? AND command=? AND state='failed' AND NOT coalesce(held,0) AND id<? ORDER BY id DESC",
    candidate.zone, candidate.task, candidate.command, candidate.id);
  const proofRun = r => r && ({ id: "R" + r.id, passed: r.state === "passed", task: r.task, condition: r.check,
    environment: JSON.stringify([r.env, r.envd]) });
  const task = row.helper ?? row.task ?? candidate?.task;
  const author = task && hub.tables.task.get(task)?.owner;
  const authorFamily = author && hub.tables.session.get(author)?.family;
  const proverFamily = caller.person !== caller.name && hub.tables.session.get(caller.name)?.family;
  const check = verifyRepairProof({
    trouble: row, fixRun: proofRun(candidate), baselineRun: proofRun(before), author, authorFamily, prover: caller.name, proverFamily,
    recoveryEvidence: { verified: candidate?.state === "passed" && (candidate.ended ?? candidate.at) >= (hub.events.get(row.log)?.at ?? row.first) },
    distributedInstall: isDistributedInstall(hub)
  });
  if (!check.ok) fail(check.code, check.error);
  return check;
}

/**
 * Verify independent proof submitted with `trouble fix <id> <how> --run <run> [--patch <entry>]`.
 * Uses exact error sentences from section 3.7.
 */
export function verifyRepairProof({
  trouble,
  fixRun = null,
  baselineRun = null,
  prover,
  author,
  proverFamily = null,
  authorFamily = null,
  recoveryEvidence = null,
  applyToInstall = false,
  distributedInstall = false,
  causeLocation = classifyCauseLocation(trouble)
} = {}) {
  if (distributedInstall && applyToInstall) {
    return {
      ok: false,
      code: "right",
      error: "the installed program changes only by a signed update; keep the candidate in the repair copy"
    };
  }

  if (prover && author && prover === author)
    return { ok: false, code: "person", error: "nobody proves his own repair: you wrote it" };
  if (proverFamily && authorFamily && proverFamily === authorFamily)
    return { ok: false, code: "person", error: "nobody proves his own repair: an independent model family must verify it" };
  const matchesWork = !trouble?.helper && !trouble?.task ||
    !!fixRun?.task && (fixRun.task === trouble.helper || fixRun.task === trouble.task);
  // Settings and outside services need evidence of recovery rather than a fabricated code test.
  if (causeLocation === "config" || causeLocation === "outside") {
    if (!recoveryEvidence?.verified || !matchesWork) {
      return {
        ok: false,
        code: "missing",
        error: "a remedy needs verified recovery evidence showing the action or workaround succeeded"
      };
    }
    return { ok: true, mode: causeLocation, observeImmediately: true };
  }

  // Code repairs (zone work or program) require baseline fail + candidate pass + independent reviewer.
  if (!fixRun || !fixRun.id) {
    return {
      ok: false,
      code: "missing",
      error: "a remedy needs its proof: --run R31, a run that failed before the change and holds with it"
    };
  }
  if (!baselineRun || baselineRun.passed !== false) {
    return {
      ok: false,
      code: "state",
      error: `${fixRun.id} never failed: run it once without the change, so that it shows the fault`
    };
  }
  if (fixRun.passed !== true) {
    return { ok: false, code: "state", error: `${fixRun.id} did not pass with the change` };
  }
  if (baselineRun.condition !== fixRun.condition) {
    return { ok: false, code: "state", error: "baseline and candidate runs must prove the same condition" };
  }
  if (baselineRun.environment !== fixRun.environment) {
    return { ok: false, code: "state", error: "baseline and candidate runs must use the same environment" };
  }
  if (!matchesWork) return { ok: false, code: "state", error: "proof run does not belong to this repair task" };

  // For distributed program repairs, observation starts ONLY after the signed release is installed and the step succeeds.
  const needsSignedInstall = causeLocation === "program" && distributedInstall;
  return {
    ok: true,
    mode: causeLocation,
    needsSignedInstall,
    observeImmediately: !needsSignedInstall
  };
}

/** Verify that a distributed program repair is now running on a signed installed release and ready to enter watched. */
export function verifySignedReleaseInstall({ signedRelease, installedVersion, stepSucceeded }) {
  if (!signedRelease?.verified) {
    return { ok: false, reason: "unsigned-release" };
  }
  if (!installedVersion || installedVersion !== signedRelease.version) {
    return { ok: false, reason: "version-not-installed" };
  }
  if (!stepSucceeded) {
    return { ok: false, reason: "awaiting-production-step-success" };
  }
  return { ok: true, state: "watched" };
}

/** Advance distributed program repairs to watched only after a verified signed release is installed and the step succeeds. */
export function confirmSignedInstall(hub, e) {
  const waiting = hub.tables.trouble.all(
    `WHERE ${active} AND state='helped' AND due IS NULL AND remedy IS NOT NULL AND (class='hub' OR code='format.new')`
  );
  if (!waiting.length) {
    hub.live.awaitingSignedInstall = false;
    return;
  }
  if (!isDistributedInstall(hub) || e.level >= 2) return;
  const signedRelease = signedReleaseStatus(hub);
  const installedVersion = hub.live.installedVersion ?? pkg.version;
  let remaining = 0;
  for (const row of waiting) {
    const helperId = row.helper;
    if (helperId && e.ref === "task/" + helperId) { remaining++; continue; }
    const original = hub.events.get(row.log);
    const origVersion = original?.data?.version;
    if (origVersion && installedVersion === origVersion) { remaining++; continue; }
    const stepSucceeded = Boolean(
      e.data?.stepSucceeded === true ||
      (original?.data?.step && e.data?.step === original.data.step) ||
      (e.kind === "run.passed" && e.data?.task !== helperId)
    );
    const verdict = verifySignedReleaseInstall({ signedRelease, installedVersion, stepSucceeded });
    if (!verdict.ok) { remaining++; continue; }
    watch(hub, row, e, "repair", {
      extra: { fixed: installedVersion },
      eventData: { version: installedVersion }
    });
  }
  hub.live.awaitingSignedInstall = remaining > 0;
}

/** Check whether automatic repairs must give up and hand over to the lead. Never spawns a repair of a repair. */
export function shouldEscalateRepair(trouble, { maxRepairs = AUTO_REPAIRS_MAX, budgetExhausted = false, isRepairTaskFault = false } = {}) {
  if (isRepairTaskFault) return { escalate: false, appendStepToOriginal: true };
  if (budgetExhausted) return { escalate: true, reason: "budget-exhausted", target: "lead" };
  if (Number(trouble?.fixes ?? 0) >= maxRepairs) {
    return { escalate: true, reason: "two-repairs-failed", target: "lead" };
  }
  return { escalate: false, appendStepToOriginal: false };
}

/** Filter and mask up to 200 rows touched by a failed step (`trouble show --rows`) with row & column checks. */
export function filterRepairRows(rows, { canReadRow = () => true, canReadCol = () => true, max = REPAIR_ROWS_MAX } = {}) {
  const out = [];
  for (const row of rows ?? []) {
    if (out.length >= max) break;
    if (!canReadRow(row)) continue;
    const filtered = {};
    for (const [col, val] of Object.entries(row)) {
      if (!canReadCol(row, col)) continue;
      filtered[col] = mask.deep(val);
    }
    out.push(filtered);
  }
  return out;
}

export function repairFor(hub, id) {
  return hub.tables.trouble.first(`WHERE ${active} AND task=? AND class IN ('repository','test') AND helper IS NOT NULL`, id);
}

export function reserveRepair(hub, id) {
  const row = repairFor(hub, id);
  if (!row) return;
  const task = hub.tables.task.get(id);
  if (task?.state !== "ready") return;
  if (row.helper === id) help(hub, row, task);
  const helper = row.helper && hub.tables.task.get(row.helper);
  if (helper && helper.id !== id && !["done", "dropped"].includes(helper.state)) waitFor(hub, id, helper.id, "hub");
}

export function advanceGate(hub, target, eventSeq = null) {
  if (!isGatedTarget(target)) return;
  const gate = hub.tables.gate.get(target);
  if (!gate || gate.mode === "open") return;
  if (eventSeq != null && gate.last_seq === eventSeq) return;
  const dispatchWidth = hub.modules.dispatch.width(hub, target);
  hub.modules.trouble.gateResult(hub, target, { ok: true, dispatchWidth, ...(eventSeq != null && { eventSeq }) });
}

function recovered(hub, row, eventSeq = null) {
  if (row?.thing) advanceGate(hub, row.thing, eventSeq);
}

const openForProof = `${active} AND state != 'watched'`;

export function proof(hub, e) {
  const { kind, ref } = e, { trouble, task } = hub.tables;
  if (kind === "session.opened") {
    if (e.data?.role !== "lead") return;
    for (const prior of hub.tables.session.all("WHERE role='lead' AND after=?", nameOf(ref, "session"))) {
      for (const row of trouble.all(`WHERE ${active} AND session=?`, prior.name)) {
        if (["session.lost", "session.failed", "session.unreachable"].includes(hub.events.get(row.log)?.kind)) solved(hub, row, e, { how: "person" });
      }
    }
    return;
  }
  if (kind === "type.back") return solved(hub, trouble.first(`WHERE ${active} AND thing=?`, ref), e);
  if (kind === "session.reachable") return solved(hub, find(hub, "pane/" + nameOf(ref, "session")), e);
  if (kind === "limit.back") {
    const resolved = find(hub, causeOf(e, context(hub, e)));
    recovered(hub, resolved, e.seq);
    return solved(hub, resolved, e);
  }
  if (kind.startsWith("session.")) {
    const session = nameOf(ref, "session");
    if (!session || e.data?.progress === false) return;
    const stepped = new Set();
    for (const row of trouble.all(`WHERE ${openForProof} AND session = ? AND class IN ('provider','network','hang','crash','refusal')`, session)) {
      if (row.thing && !stepped.has(row.thing)) {
        stepped.add(row.thing);
        recovered(hub, row, e.seq);
      }
      const source = hub.events.get(row.log)?.kind;
      if (source?.startsWith("session.") && source !== "session.unreachable") {
        watch(hub, row, e, row.tries > 0 ? "retry" : "itself");
      }
    }
    for (const row of trouble.all(`WHERE ${active} AND state = 'watched' AND session = ? AND class IN ('provider','network','hang','crash','refusal')`, session)) {
      if (row.thing && !stepped.has(row.thing)) {
        stepped.add(row.thing);
        recovered(hub, row, e.seq);
      }
      if (isAwaitingProof(hub, row)) {
        watch(hub, row, e, row.how ?? (row.fixes > 0 ? "repair" : row.tries > 0 ? "retry" : "itself"));
      }
    }
    const s = hub.tables.session.get(session);
    if (s) {
      const mach = s.machine ?? hub.ledger?.id ?? "here";
      const acct = s.account?.split("/", 1)[0];
      const prov = acct?.replace(/-\d+$/, "") ?? s.harness;
      const candidates = new Set([
        ...(acct ? [`account/${acct}`, `provider/${acct}@${mach}`] : []),
        ...(prov ? [`provider/${prov}@${mach}`] : []),
        ...(s.harness ? [`provider/${s.harness}@${mach}`, `harness/${s.harness}@${mach}`] : [])
      ]);
      for (const g of hub.tables.gate.all("WHERE mode IN ('trying', 'opening')")) {
        if (candidates.has(g.target) && !stepped.has(g.target)) {
          stepped.add(g.target);
          advanceGate(hub, g.target, e.seq);
        }
      }
    }
    return;
  }
  if (kind === "run.passed" && e.by === "hub") {
    const resolved = find(hub, causeOf(e, context(hub, e)));
    if (resolved && (resolved.state !== "watched" || isAwaitingProof(hub, resolved))) {
      return watch(hub, resolved, e, "repair");
    }
    return;
  }
  if (kind === "repo.landed") {
    const id = nameOf(ref, "task");
    for (const row of trouble.all(`WHERE ${openForProof} AND task = ? AND class = 'repository'`, id)) {
      watch(hub, row, e, "repair");
    }
    for (const row of trouble.all(`WHERE ${active} AND state = 'watched' AND task = ? AND class = 'repository'`, id)) {
      if (isAwaitingProof(hub, row)) watch(hub, row, e, row.how ?? "repair");
    }
  }
  if (kind !== "task.verify" && kind !== "task.done") return;
  const id = nameOf(ref, "task");
  if (kind === "task.done") {
    for (const row of trouble.all(`WHERE ${openForProof} AND task = ? AND class = 'test'`, id)) {
      if (hub.events.get(row.log)?.kind === "task.held") watch(hub, row, e, "repair");
    }
    for (const row of trouble.all(`WHERE ${active} AND state = 'watched' AND task = ? AND class = 'test'`, id)) {
      if (hub.events.get(row.log)?.kind === "task.held" && isAwaitingProof(hub, row)) watch(hub, row, e, row.how ?? "repair");
    }
  }
  const helper = task.get(id);
  if (!helper?.spec?.trouble) return;
  const row = trouble.first(`WHERE ${openForProof} AND id = ?`, helper.spec.trouble);
  if (!row || row.helper !== id || row.due != null) return;
  if (e.seq != null && hub.store.value("SELECT 1 FROM event WHERE kind IN ('trouble.helped','trouble.watched') AND ref=? AND json_extract(data,'$.source')=?", "trouble/" + row.id, e.seq)) return;
  if (kind === "task.done") {
    const original = hub.events.get(row.log);
    const verified = Boolean(helper.spec.verdict?.passed && helper.spec.verdict.by !== helper.owner);
    if (classifyCauseLocation(row) === "program" && isDistributedInstall(hub)) {
      if (!verified) return escalate(hub, row);
      hub.live.awaitingSignedInstall = true;
      step(hub, row, { state: "helped", due: null, remedy: row.remedy ?? helper.spec.said ?? "Candidate repair ready.",
        next: "Install the signed release and repeat the failing step." },
        "Candidate repair for “{title}” was verified; install the signed release and repeat the failing step.", { source: e.seq });
      return;
    }
    if (!verified) return escalate(hub, row);
    const needsSessionProof = Boolean(row.session && original?.kind?.startsWith("session."));
    watch(hub, row, e, "repair", {
      awaitProof: needsSessionProof,
      extra: { fixes: (row.fixes ?? 0) + 1 }
    });
    const blocked = row.task && task.get(row.task);
    if (blocked?.state === "held" && blocked.zone === row.zone) {
      const code = "T" + blocked.number, zh = hub.setting("userLanguage") === "zh";
      hub.modules.human.raise(hub, {
        type: "news", source: "trouble/" + row.id, cause: "repair:" + row.id + ":" + id,
        zone: row.zone, orderer: blocked.person, about: ["task/" + blocked.id],
        title: zh ? `修复已完成，${code} 仍在暂停。` : `The repair finished but ${code} is still paused.`,
        why: zh ? `确认可以继续后，请运行 swarm task free ${code}。` : `Review the fix before resuming with swarm task free ${code}.`
      });
    }
    if (needsSessionProof) {
      hub.after(() => hub.modules.session.recover(hub, row.session, original.kind, true));
    }
    return;
  }
  const who = helper.owner ?? e.by;
  step(hub, row, { next: "The hub is waiting for proof of recovery." },
    "{who} reported a remedy for “{title}”; the hub is waiting for proof.", { who, by: who, detail: helper.spec.said, source: e.seq });
}
