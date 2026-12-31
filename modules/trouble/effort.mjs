/** Effort without progress (S106): circle, adrift, fruitless, prompt.waits, optional judgement and escalation. */
import { hash } from "node:crypto";
import { mask } from "../../core/scrub.mjs";

export const RING_SIZE = 24;
export const FAMILIARIZATION_STEPS = 20;
export const ADRIFT_SAMPLE = 20;
export const ADRIFT_RATIO = 0.8;
export const FRUITLESS_MIN_TURNS = 30;
export const PROMPT_IDLE_MS = 5 * 60_000;
export const JUDGE_COOLDOWN_MS = 30 * 60_000;
export const JUDGE_MAX_TOKENS = 3000;
export const EXPLAIN_GRACE_MS = 30 * 60_000;
export const ESCALATE_STEPS = 10;

export const ADVANCE_KINDS = new Set([
  "condition.passed", "repo.commit", "artifact.kept", "artifact.renewed",
  "message.answered", "task.verdict", "task.state"
]);

const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls", "glob", "search", "view"]);
const PROMPT_LINE_RE = /(?:[?:]\s*|password\s*[:>]?\s*|passphrase\s*[:>]?\s*|\(y\/n\)\s*|\[y\/N\]\s*|\[Y\/n\]\s*)$/i;

/** Detect 4 identical consecutive calls or a 2..4-call cycle repeated 3 times since last file change. */
export function detectCircle(ring) {
  if (!Array.isArray(ring) || ring.length < 4) return null;
  // Slice back to the most recent file-changing step
  let start = ring.length;
  while (start > 0 && !ring[start - 1].filesChanged) start--;
  const seg = ring.slice(start);
  if (seg.length < 4) return null;

  const sig = item => `${item.tool}|${item.inputSum ?? ""}|${item.resultSum ?? ""}`;
  const sigs = seg.map(sig);
  const n = sigs.length;

  // 4 equal calls in a row
  if (n >= 4 && sigs[n - 1] === sigs[n - 2] && sigs[n - 2] === sigs[n - 3] && sigs[n - 3] === sigs[n - 4]) {
    return { kind: "repeat", period: 1, repeats: 4, calls: seg.slice(-4) };
  }

  // Cycle of length 2..4 repeated 3 times
  for (let period = 2; period <= 4; period++) {
    if (n < period * 3) continue;
    const tail = sigs.slice(n - period * 3);
    let matches = true;
    for (let i = 0; i < period; i++) {
      if (tail[i] !== tail[i + period] || tail[i] !== tail[i + period * 2]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return { kind: "cycle", period, repeats: 3, calls: seg.slice(-period * 3) };
    }
  }
  return null;
}

function matchesScope(filePath, allowed) {
  if (!filePath || !allowed?.length) return false;
  const clean = String(filePath).replace(/^\.\//, "");
  return allowed.some(pattern => {
    const p = String(pattern).replace(/^\.\//, "");
    if (p.endsWith("/")) return clean.startsWith(p);
    if (p.endsWith("/*")) return clean.startsWith(p.slice(0, -1));
    return clean === p || clean.startsWith(p + "/");
  });
}

/**
 * Adrift check: after 20 familiarization steps, inspect 20 attributed write/edit operations
 * (excluding read-only tools, check files and own notes). No declared task files -> no signal.
 */
export function detectAdrift({ totalSteps, writeOps, taskFiles = [], checkFiles = [], ownNotes = [] }) {
  if (!taskFiles?.length) return null;
  if (totalSteps <= FAMILIARIZATION_STEPS) return null;
  const eligible = writeOps.filter(op =>
    op && !READ_ONLY_TOOLS.has(op.tool) && op.file &&
    !matchesScope(op.file, checkFiles) && !matchesScope(op.file, ownNotes)
  );
  if (eligible.length < ADRIFT_SAMPLE) return null;
  const sample = eligible.slice(-ADRIFT_SAMPLE);
  const outside = sample.filter(op => !matchesScope(op.file, taskFiles));
  const ratio = outside.length / sample.length;
  if (ratio >= ADRIFT_RATIO) {
    return { outsideCount: outside.length, total: sample.length, ratio, files: [...new Set(outside.map(o => o.file))] };
  }
  return null;
}

/**
 * Fruitless check: time and cost since last advance >= 2x median for this type/class/model
 * AND >= 30 turns (or doubled once if diagnostic judgement previously returned "yes").
 */
export function detectFruitless({ elapsedMs, cost, turns, medianMs, medianCost, doubled = false }) {
  const mult = doubled ? 4 : 2;
  const minTurns = doubled ? FRUITLESS_MIN_TURNS * 2 : FRUITLESS_MIN_TURNS;
  if (turns < minTurns) return null;
  if (!Number.isFinite(medianMs) || medianMs <= 0 || !Number.isFinite(medianCost) || medianCost <= 0) return null;
  if (elapsedMs >= medianMs * mult && cost >= medianCost * mult) {
    return { elapsedMs, cost, turns, medianMs, medianCost, factor: mult };
  }
  return null;
}

/**
 * Prompt wait check: command attached to an interactive stdin/PTY with zero CPU for >= 5 min
 * whose last line looks like an interactive prompt. Closed / /dev/null stdin never triggers.
 */
export const looksLikePrompt = line => PROMPT_LINE_RE.test(line.trim());

export function detectPromptWait({ interactive = false, cpuMsDelta = 0, idleMs = 0, lastLine = "" }) {
  if (!interactive) return null;
  if (idleMs < PROMPT_IDLE_MS) return null;
  if (cpuMsDelta > 50) return null;
  const trimmed = String(lastLine ?? "").trim();
  if (!trimmed || !looksLikePrompt(trimmed)) return null;
  return { idleMs, lastLine: mask(trimmed).slice(0, 200) };
}

/**
 * In-memory effort tracker per active session (resets cleanly after hub restart per section 4.7).
 */
export class EffortTracker {
  #sessions = new Map();

  state(session, now = Date.now()) {
    if (!this.#sessions.has(session)) {
      this.#sessions.set(session, {
        session,
        ring: [], pending: new Map(), warned: new Set(),
        writeOps: [],
        totalSteps: 0,
        lastAdvanceAt: now,
        turnsSinceAdvance: 0,
        costSinceAdvance: 0,
        doubled: false,
        lastJudgeAt: null,
        nudgedAt: null,
        stepsSinceNudge: 0,
        explainedUntil: null,
        explanation: null,
        escalated: false
      });
    }
    return this.#sessions.get(session);
  }

  has(session) { return this.#sessions.has(session); }

  clear(session) {
    if (session) this.#sessions.delete(session);
    else this.#sessions.clear();
  }

  /** Record a real advance (words, steps and file edits alone do NOT call this). */
  recordAdvance(session, kind, now = Date.now()) {
    if (!ADVANCE_KINDS.has(kind)) return false;
    const s = this.state(session, now);
    s.lastAdvanceAt = now;
    s.ring.length = s.writeOps.length = 0;
    s.warned.clear();
    s.turnsSinceAdvance = 0;
    s.costSinceAdvance = 0;
    s.nudgedAt = null;
    s.stepsSinceNudge = 0;
    s.escalated = false;
    return true;
  }

  recordTurn(session, { cost = 0, now = Date.now() } = {}) {
    const s = this.state(session, now);
    s.turnsSinceAdvance += 1;
    s.costSinceAdvance += Math.max(0, Number(cost) || 0);
  }

  accept(session, fact, ctx) {
    const s = this.state(session, ctx.now);
    if (fact.kind === "used") s.costSinceAdvance += Math.max(0, fact.cost ?? 0);
    if (fact.kind === "ended") {
      this.recordTurn(session, ctx);
      if (s.turnsSinceAdvance >= FRUITLESS_MIN_TURNS && !s.warned.has("fruitless")) {
        const { hours, dollars } = ctx.usual();
        const detail = detectFruitless({ elapsedMs: ctx.now - s.lastAdvanceAt, turns: s.turnsSinceAdvance,
          cost: s.costSinceAdvance, medianMs: hours * 3600000, medianCost: dollars, doubled: s.doubled });
        if (detail) return { signal: "fruitless", detail };
      }
    }
    if (fact.kind === "step") {
      const tool = String(fact.tool ?? "").toLowerCase(), input = mask(String(fact.text ?? ""));
      const isWrite = /^(?:edit|write|filechange|apply_patch|multiedit|write_file|edit_file)$/.test(tool);
      s.pending.set(fact.id, { tool, inputSum: hash("sha256", input), isWrite,
        file: isWrite ? input.slice(0, 500) : null });
      if (s.pending.size > RING_SIZE) s.pending.delete(s.pending.keys().next().value);
    }
    if (fact.kind !== "stepped") return;
    const step = s.pending.get(fact.id);
    if (!step) return;
    s.pending.delete(fact.id);
    return this.recordStep(session, { ...step, resultSum: fact.sum ?? (fact.ok ? "ok" : "fail"), filesChanged: Boolean(step.isWrite && fact.ok) }, ctx);
  }

  /** Record a tool call into the 24-item ring and check for circle/adrift/fruitless signals. */
  recordStep(session, step, ctx = {}) {
    const now = ctx.now ?? Date.now();
    const s = this.state(session, now);
    s.totalSteps += 1;
    if (s.nudgedAt != null) s.stepsSinceNudge += 1;

    const entry = {
      tool: step.tool,
      inputSum: step.inputSum ?? null,
      resultSum: step.resultSum ?? null,
      filesChanged: Boolean(step.filesChanged),
      file: step.file ?? null,
      at: now
    };
    s.ring.push(entry);
    if (s.ring.length > RING_SIZE) s.ring.shift();

    if (step.isWrite && step.file && !READ_ONLY_TOOLS.has(step.tool)) {
      s.writeOps.push({ tool: step.tool, file: step.file, at: now });
      if (s.writeOps.length > ADRIFT_SAMPLE * 2) s.writeOps.shift();
    }

    if (s.explainedUntil != null && now < s.explainedUntil) {
      return { signal: null, graceActive: true };
    }

    const circle = detectCircle(s.ring);
    if (circle) return { signal: "circle", detail: circle, confirmed: true, escalate: s.nudgedAt != null && s.stepsSinceNudge >= ESCALATE_STEPS };

    const adrift = detectAdrift({
      totalSteps: s.totalSteps,
      writeOps: s.writeOps,
      taskFiles: ctx.taskFiles,
      checkFiles: ctx.checkFiles,
      ownNotes: ctx.ownNotes
    });
    if (adrift) return { signal: "adrift", detail: adrift, confirmed: false, escalate: s.nudgedAt != null && s.stepsSinceNudge >= ESCALATE_STEPS };

    const fruitless = detectFruitless({
      elapsedMs: now - s.lastAdvanceAt,
      cost: s.costSinceAdvance,
      turns: s.turnsSinceAdvance,
      medianMs: ctx.medianMs,
      medianCost: ctx.medianCost,
      doubled: s.doubled
    });
    if (fruitless) return { signal: "fruitless", detail: fruitless, confirmed: false, escalate: s.nudgedAt != null && s.stepsSinceNudge >= ESCALATE_STEPS };

    return { signal: null };
  }

  /**
   * Optional diagnostic judgement for adrift/fruitless via harness.ask.
   * Respects 30-min cooldown, 3,000-token cap, model/rights/budget availability.
   * `yes` doubles thresholds once; `unsure` or unavailable records only without nudging.
   */
  async evaluate(session, signal, { ask, hasModel = false, hasBudget = true, hasRights = true, taskId, sheet = "", now = Date.now() } = {}) {
    const s = this.state(session, now);
    if (signal.signal === "circle") {
      return this.#planNudgeOrEscalate(s, "circle", signal.detail, taskId, now);
    }
    if (!signal.signal) return { action: "none" };
    if (!ask || !hasModel || !hasBudget || !hasRights) {
      return { action: "record-only", reason: "no-judgement-available", signal: signal.signal };
    }
    if (s.lastJudgeAt != null && now - s.lastJudgeAt < JUDGE_COOLDOWN_MS) {
      return { action: "record-only", reason: "cooldown", signal: signal.signal };
    }
    s.lastJudgeAt = now;
    const excerpt = {
      task: taskId ?? null,
      sheet: mask(String(sheet)).slice(0, 1200),
      steps: s.ring.map(({ tool, file, filesChanged }) => ({ tool, file, filesChanged }))
    };
    const verdict = await ask({ maxTokens: JUDGE_MAX_TOKENS, tools: false, cwd: null, input: excerpt });
    const answer = typeof verdict === "string" ? verdict.trim().toLowerCase() : verdict?.answer;
    if (answer === "yes") {
      s.doubled = true;
      return { action: "doubled", signal: signal.signal };
    }
    if (answer === "no") {
      return this.#planNudgeOrEscalate(s, signal.signal, signal.detail, taskId, now);
    }
    return { action: "record-only", reason: "unsure", signal: signal.signal };
  }

  recordExplanation(session, text, now = Date.now()) {
    const s = this.state(session, now);
    s.explanation = mask(String(text ?? "")).slice(0, 300);
    s.explainedUntil = now + EXPLAIN_GRACE_MS;
    s.stepsSinceNudge = 0;
  }

  #planNudgeOrEscalate(s, code, detail, taskId, now) {
    if (s.escalated || s.nudgedAt != null && s.stepsSinceNudge < ESCALATE_STEPS) return { action: "none" };
    if (s.nudgedAt != null) {
      s.escalated = true;
      const t = taskId ?? "TASK";
      return {
        action: "coordinator",
        code,
        detail,
        commands: [
          `swarm task free ${t}`,
          `swarm say @${s.session} "Check progress on ${t}"`,
          `swarm task set ${t} ...`
        ]
      };
    }
    s.nudgedAt = now;
    s.stepsSinceNudge = 0;
    const message = code === "circle"
      ? `You repeated the same tool call without file changes (${detail.repeats} times). Say in one line what is blocking progress or try another approach.`
      : code === "adrift"
        ? `You changed ${detail.outsideCount} of the last ${detail.total} files outside ${taskId ?? "your task"}. Say in one line why, or return to the task files.`
        : `${taskId ?? "This task"} has spent ${detail.turns} turns without a recorded advance. Say in one line what is missing.`;
    return { action: "nudge", code, detail, message };
  }
}
