import { fail } from "../../core/answer.mjs";
import { scheduled } from "../../core/frame.mjs";
import { current } from "./round.mjs";
import { lateArtifact } from "../history/archive.mjs";

const repoOf = hub => scheduled(() => hub.resting?.has("repo") ? null : hub.modules.repo);

function assigned(hub, id, by, handing = false, allowHeld = false) {
  const t = hub.modules.task.resolve(hub, id);
  const replacing = handing && t.state === "verify" && t.spec?.proof && hub.tables.proof.get(t.spec.proof)?.state === "asking";
  const paused = allowHeld && t.state === "held" && t.back === "doing";
  if (t.era || t.state !== "doing" && !replacing && !paused || !by || t.owner !== by ||
      !paused && (!t.given?.work || !current(hub, t, { epoch: t.given.work }, "work")))
    fail("state", "not the current work assignment");
  return t;
}

export function handover(hub, id) {
  const row = hub.modules.task.resolve(hub, id);
  if (row.saved && row.spec?.handover?.bundle === row.saved) return row.spec.handover;
}

export async function saveBeforeTransfer(hub, task, to) {
  const repo = repoOf(hub);
  if (!repo || task.state !== "doing" || !task.owner || task.owner === to || !scheduled(() => repo.configured(hub, task))) return;
  await scheduled(() => save(hub, task.id, task.owner)).catch(() => {});
}

export async function saveSession(hub, name, { allowHeld = false } = {}) {
  const repo = repoOf(hub);
  if (!repo) return;
  const states = allowHeld ? "state IN ('doing','held')" : "state = 'doing'";
  for (const t of hub.tables.task.all(`WHERE owner = ? AND ${states} AND era IS NULL`, name)) {
    if (t.state === "held" && t.back !== "doing") continue;
    if (scheduled(() => repo.configured(hub, t))) await scheduled(() => save(hub, t.id, name, { allowHeld: t.state === "held" })).catch(() => {});
  }
}

export async function save(hub, id, by, { allowHeld = false } = {}) {
  const repo = repoOf(hub);
  if (!repo) return { delivered: false, why: "repository module unavailable" };
  const t = assigned(hub, id, by, false, allowHeld);
  const place = hub.tables.place.first("WHERE task=? AND session=? AND role='work' AND state='active' ORDER BY created DESC", t.id, by);
  const workEpoch = t.given?.work ?? place?.epoch;
  if (!place || !workEpoch || (t.state === "doing" && !current(hub, t, { epoch: place.epoch }, "work")))
    throw Error("no current workplace for this assignment");
  const sequence = (t.spec.saveSequence ?? 0) + 1;
  hub.tx(() => hub.tables.task.set(t.id, { spec: { ...t.spec, saveSequence: sequence } }));
  const result = (delivered, why, hand = {}) => hub.tx(() => {
    const latest = hub.tables.task.get(t.id);
    const sameState = latest && latest.owner === by && latest.spec.saveSequence === sequence
      && (latest.state === "doing" && current(hub, latest, { epoch: workEpoch, round: t.round }, "work")
        || allowHeld && latest.state === "held" && latest.back === "doing");
    if (!sameState) return { delivered: false, why: "the assignment changed" };
    const answer = { delivered, why, commit: hand.commit, bundle: delivered ? hand.bundle : undefined };
    if (delivered) {
      const s = hub.tables.session.get(by);
      const steps = hub.store.all("SELECT text FROM spoken WHERE session=? AND kind='step' ORDER BY rowid DESC LIMIT 5", by).map(r => r.text).reverse();
      const last = { ...answer, by, said: s?.facts?.said ?? latest.spec.said, step: s?.step, steps, lacked: latest.lacks, epoch: workEpoch, sequence };
      hub.tables.task.set(t.id, { saved: hand.bundle, spec: { ...latest.spec, handover: last } });
    }
    hub.emit("task.saved", { by, ref: "task/" + t.id, zone: t.zone, level: delivered ? 0 : 1,
      data: { digest: answer.bundle, delivered, why, how: delivered && hand.complete ? undefined : "incomplete", epoch: workEpoch, sequence }, detail: why });
    return answer;
  });
  let hand;
  try {
    hand = await scheduled(() => repo.snapshot(hub, { place: place.id, task: t.id, epoch: workEpoch, sequence }));
    if (!hand.stable || !hand.bundle) return result(false, "the snapshot is incomplete", hand);
    const latest = assigned(hub, t.id, by, false, allowHeld);
    if ((latest.state === "doing" && !current(hub, latest, hand, "work")) || latest.spec.saveSequence !== sequence)
      return result(false, "the assignment changed", hand);
    const receipt = await scheduled(() => repo.receive(hub, { ...hand, zone: t.zone }, { name: by }));
    if (receipt.saved !== hand.bundle) return result(false, "the home did not confirm this bundle", hand);
  } catch (error) {
    const tooLarge = error.code === "limit" || error.code === "large" || /exceeds \d+ MiB|too large|maxBuffer|output exceeds/i.test(error.message ?? "");
    return result(false, tooLarge ? "too large to transfer; local snapshot kept" : "handover incomplete; keep the local work", hand);
  }
  return result(true, undefined, hand);
}

export async function receive(hub, task, args, caller, options) {
  const repo = repoOf(hub);
  if (!repo || !scheduled(() => repo.configured(hub, task))) return;
  const t = assigned(hub, task.id, caller.name, true);
  const hand = args.hand ?? await scheduled(() => repo.handNear(hub, { task: t.id, preview: Boolean(options?.preview) }, caller));
  if (hand.task !== t.id || !current(hub, t, hand, "work"))
    fail("state", "The hand-in does not match the current assignment and round. Check the task before submitting again.");
  if (args.commit && (!/^[a-f0-9]{7,64}$/i.test(args.commit) || !hand.commit?.startsWith(args.commit.toLowerCase())))
    fail("usage", "Use the assigned commit or its first seven or more hexadecimal digits.");
  const joined = await scheduled(() => repo.receive(hub, { ...hand, zone: t.zone }, caller, options));
  return { hand, subject: { kind: "tree", ...joined }, replaces: t.state === "verify" ? t.spec.proof : undefined };
}

export async function keepLate(hub, task, args, caller) {
  const repo = repoOf(hub), { context } = hub.modules;
  const place = hub.tables.place.first("WHERE task=? AND session=? AND role='work' ORDER BY created DESC", task.id, caller.name);
  let hand = args.hand;
  if (!hand && repo && scheduled(() => repo.configured(hub, task)) && caller.cwd) {
    try { hand = await scheduled(() => repo.handNear(hub, { task: task.id, stale: true }, caller)); }
    catch { /* preserve note and files even when the stale worktree is gone or dirty */ }
  }
  const epoch = hand?.epoch ?? place?.epoch ?? task.epoch;
  const attempt = (Array.isArray(epoch) && Number.isSafeInteger(epoch[1]) && epoch[1] > 0 ? epoch[1] : null) ?? task.round ?? 1;
  const dir = `/tasks/T${task.number}/late-${attempt}`;
  const path = `${task.zone}:${dir}/hand-in.md`;
  let base;
  try { base = context.read(hub, path, caller)?.version; }
  catch (error) { if (error.code !== "missing") throw error; }
  const commit = hand?.commit ?? args.commit ?? null;
  const text = [
    `# Late hand-in for T${task.number}`,
    "",
    `- Author: ${caller.name}`,
    `- Task state: ${task.state}${task.owner ? " (assigned to " + task.owner + ")" : ""}`,
    Array.isArray(epoch) && `- Epoch: ${JSON.stringify(epoch)}`,
    commit && `- Commit: ${commit}`,
    hand?.bundle && `- Bundle: ${hand.bundle}`,
    args.learned && `- Learned: ${args.learned}`,
    args.used?.length && `- Used: ${args.used.join(", ")}`,
    args.wrong?.length && `- Wrong: ${args.wrong.join(", ")}`,
    args.note && `\n${args.note}`
  ].filter(Boolean).join("\n");
  const files = args.file ?? [];
  const pending = [], names = new Set();
  const finish = () => caller.commit(() => {
    let main;
    for (const { isMain, store } of pending) {
      const entry = store();
      if (isMain) main = entry;
    }
    const latest = hub.tables.task.get(task.id) ?? task;
    lateArtifact(hub, main?.id, task.id, caller.name, hand?.epoch ?? place?.epoch, hand?.round);
    const clock = new Date(latest.changed ?? hub.now()).toISOString().slice(11, 16);
    const reason = latest.owner ? `given to ${latest.owner} at ${clock}` : `already ${latest.state}`;
    const say = `T${task.number} was ${reason}; your work is kept as ${dir}/`;
    return { late: true, kept: dir + "/", entry: main?.id, commit, bundle: hand?.bundle ?? null, say };
  });
  const prepareFile = i => {
    if (i === files.length) {
      return context.write(hub, { path, base, task: task.id, type: "report", title: `Late hand-in for T${task.number} by ${caller.name}`, text }, {
        ...caller,
        commit(store) { pending.push({ isMain: true, store }); return finish(); }
      });
    }
    const file = files[i];
    if (!file || typeof file.name !== "string" || !file.name || /[\\/#:\0]/.test(file.name) || /^\.{1,2}$/.test(file.name) ||
        names.has(file.name) || typeof file.text !== "string" && typeof file.digest !== "string")
      fail("usage", "each attachment must be a distinct prepared upload, not a local path");
    names.add(file.name);
    const filePath = `${task.zone}:${dir}/${file.name}`;
    const input = { path: filePath, task: task.id, type: "evidence", filename: file.name, text: file.text,
      digest: file.digest?.replace(/^sha256:/, ""), bytes: file.bytes };
    return context.write(hub, input, { ...caller, commit(store) { pending.push({ isMain: false, store }); return prepareFile(i + 1); } });
  };
  return prepareFile(0);
}

export function checkReceipt(hub, id, by, receipt) {
  if (!receipt) return;
  const task = assigned(hub, id, by, true);
  if (receipt.replaces !== (task.state === "verify" ? task.spec.proof : undefined) || !current(hub, task, receipt.hand, "work"))
    fail("state", "stale assignment; result retained only as evidence");
}

export async function withEvidence(hub, task, files, caller, finish) {
  if (!files.length) return caller.commit(() => finish());
  if (files.length > 64) fail("large", "send at most 64 files with a hand-in");
  const pending = [], names = new Set();
  const prepare = i => {
    if (i === files.length) return caller.commit(() => {
      const evidence = Object.create(null);
      for (const { name, store } of pending) {
        const entry = store();
        if (entry.state === "beside" || entry.version !== entry.head) fail("state", "approval is needed before hand-in");
        evidence[name] = hub.tables.artifact.get(entry.id).digest;
      }
      return finish(evidence);
    });
    const file = files[i];
    if (!file || typeof file.name !== "string" || !file.name || /[\\/#:\0]/.test(file.name) || /^\.{1,2}$/.test(file.name) ||
        names.has(file.name) || typeof file.text !== "string" && typeof file.digest !== "string")
      fail("usage", "each attachment must be a distinct prepared upload, not a local path");
    names.add(file.name);
    const phase = task.state === "verify" ? "verify" : "work";
    const path = `${task.zone}:/tasks/T${task.number}/evidence/${task.round}/${phase}/${file.name}`;
    const input = { path, task: task.id, type: "evidence", filename: file.name, text: file.text,
      digest: file.digest?.replace(/^sha256:/, ""), bytes: file.bytes };
    return hub.modules.context.write(hub, input, { ...caller, commit(store) {
      pending.push({ name: file.name, store });
      return prepare(i + 1);
    } });
  };
  return prepare(0);
}
