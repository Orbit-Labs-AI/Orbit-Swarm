const modes = new Set(["normal", "rest", "read", "trial"]);
const safety = [
  /\b(?:right|rights|auth|grant|window|door|isolation|isolated|guard|screen|quarantine|halt|server|trouble|store|durability|lock|backup|restore|wipe|erase|key|member|invite|device|secret|watch)\b/i,
  /^(?:starting|closing)\b/i
];
const prefix = /^(?:reaction|due|watch|job|follow|do)\s+/i;
const operation = /^[a-z][a-z0-9_-]*(?: (?:on|due|watch|job|follow) |\.[a-z][a-z0-9_-]*$)/i;
const safe = name => !safety.some(test => test.test(name));

export const classifyMode = value => modes.has(value) ? value : "normal";

export function canSkipModule(name) {
  return typeof name === "string" && /^[a-z][a-z0-9_-]{0,63}$/i.test(name.trim()) && safe(name);
}

export function canSkipStep(step, truncated = false) {
  if (truncated || typeof step !== "string") return false;
  const name = step.trim();
  return name.length <= 142 && (prefix.test(name) || operation.test(name)) && safe(name.replace(prefix, ""));
}

export function detectWakeJump({ elapsedMs, expectedMs, graceMs = 15000 }) {
  return elapsedMs > expectedMs + graceMs;
}

export function resolveBootId({ prevBoot, prevUptimeSec, currentUptimeSec, now = Date.now(), pid = 0 }) {
  return typeof prevBoot === "string" && prevBoot && Number.isFinite(prevUptimeSec) &&
    Number.isFinite(currentUptimeSec) && currentUptimeSec >= prevUptimeSec - 1 ? prevBoot : `boot-${now}-${pid}`;
}

export function decideRecovery(state, failure, { windowMs = 600000, maxFalls = 5,
  backoffMs = [0, 1000, 2000, 4000], updateWindowMs = 600000, updateMaxFalls = 3 } = {}) {
  const { boot, version, previous, updatedAt } = state;
  const { at, steady, step, code, signal, stepTruncated } = failure;
  const mode = classifyMode(state.mode), skip = new Set(state.skip);
  const entry = { at, boot, version, steady, step: step ?? null, truncated: !!stepTruncated, code: code ?? signal ?? "unknown" };
  const falls = [...(state.falls ?? []), entry].filter(f =>
    f.boot === boot && f.version === version && steady >= f.steady && steady - f.steady <= windowMs);
  const result = { mode, falls, skip: [...skip], delayMs: 0 };
  if (mode === "rest" || mode === "read") return { ...result, action: "fallback" };
  const updating = failure.isUpdateWindow || Number.isFinite(updatedAt) && steady >= updatedAt && steady - updatedAt <= updateWindowMs;
  if (updating && previous && (!failure.readyReached || falls.length >= updateMaxFalls)) {
    if (state.yankedStop) return { ...result, action: "blocked", mode: "rest",
      reason: "previous version is stop-withdrawn; keep data intact and wait for owner" };
    return { ...result, action: "rollback", mode: "normal", to: previous, skip: [] };
  }
  if (falls.length >= maxFalls) return { ...result, action: "rest", mode: "rest" };
  if (canSkipStep(step, entry.truncated) && falls.filter(f => !f.truncated && f.step === step).length >= 2) skip.add(step);
  const delayMs = backoffMs[Math.min(falls.length, backoffMs.length) - 1];
  return { ...result, action: "restart", mode: "normal", delayMs, skip: [...skip] };
}

function holdSteps(hub) {
  const current = new Set(hub.skipped);
  for (const { step } of hub.store.all("SELECT step FROM rest WHERE by='keeper'")) {
    if (!current.delete(step)) hub.resume(step);
  }
  for (const step of current) {
    const [group, name] = step.split(" ");
    const registered = name === "on" ? hub.modules[group]?.on?.[step.slice(group.length + 4)]
      : group === "watch" ? (hub.watch?.has(name) || hub.upkeep?.has(name))
      : ({ job: hub.jobs, due: hub.due, follow: hub.follow })[group]?.has(name);
    if (!registered) continue;
    const since = hub.store.value("SELECT seq+1 FROM reader WHERE name='on'");
    hub.commit(() => hub.reactions.skip(step, "repeated crash", "keeper", since));
  }
}

export function applyMode(hub, { mode, skip = [] } = {}) {
  hub.mode = classifyMode(mode);
  hub.rest ||= hub.mode !== "normal";
  hub.readOnly = hub.mode === "read";
  hub.trial = hub.mode === "trial";
  hub.skipped = new Set(skip.filter(step => canSkipStep(step)).map(step => step.replace(/^(reaction|do) /, "")));
  hub.slowSteps = 0;
  const broken = () => { throw Object.assign(Error("database is in read-only mode (broken); restore a verified backup"), { code: "broken" }); };
  if (hub.readOnly) hub.tx = hub.emit = broken;
  if (!hub.rest) holdSteps(hub);
  return hub;
}

export function checkHighWater({ boardId, life, durableSeq, maxEventSeq, lastHeartbeat }) {
  if (!lastHeartbeat || lastHeartbeat.seq == null) return { status: "ok" };
  if (lastHeartbeat.board && boardId && lastHeartbeat.board !== boardId) {
    return { status: "different_board", expected: lastHeartbeat.board, actual: boardId };
  }
  if (lastHeartbeat.life != null && life != null && lastHeartbeat.life !== life) {
    return { status: "different_life", expected: lastHeartbeat.life, actual: life };
  }
  // Prefer durable high-water mark (which does not decrease after pruning) over max surviving event seq.
  const current = durableSeq ?? maxEventSeq ?? 0;
  if (current < lastHeartbeat.seq) {
    return { status: "gap", expected: lastHeartbeat.seq, actual: current, missing: lastHeartbeat.seq - current };
  }
  return { status: "ok" };
}
