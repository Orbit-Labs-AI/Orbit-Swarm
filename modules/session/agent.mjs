import { enqueue } from "./report.mjs";
import { checkDelivery, saveStage } from "../history/execution.mjs";

export function packet(lines, act) {
  const ids = act?.do === "say" ? act.ids : null;
  return { lines, ids: ids ?? [], begun: false, ...(act?.manifest && { manifest: act.manifest }) };
}

function remaining(box, heard) {
  const ids = new Set(heard);
  return box.flatMap(entry => {
    if (!entry.ids.length) return [entry];
    const left = entry.ids.filter(id => !ids.has(id));
    return left.length ? [{ ...entry, ids: left }] : [];
  });
}

export function recover(shift, heard) {
  const left = remaining(shift.outbox ?? [], heard);
  return { close: left.some(row => row.begun && !row.sent), resend: [...new Set(left.flatMap(row => row.ids))] };
}

// change() reads the current shift, change(row) saves it under the job's shift fence.
export async function flush(hub, change, send) {
  const entry = hub.tx(() => {
    const row = change();
    const next = row?.outbox?.find(item => !item.sent);
    if (!next) return;
    if (next.begun) throw Error("unconfirmed pipe write");
    next.begun = true;
    change(row);
    return next;
  });
  if (!entry) return false;
  await hub.flushed();
  const current = change()?.outbox?.find(item => !item.sent);
  if (!current?.begun) return false;
  checkDelivery(hub, entry.manifest);
  try { await send(entry.lines); }
  catch (error) {
    if (entry.manifest) hub.tx(() => saveStage(hub, entry.manifest, "unknown"));
    throw error;
  }
  hub.tx(() => {
    if (entry.manifest) saveStage(hub, entry.manifest, "sent");
    const row = change();
    const index = row?.outbox?.findIndex(item => !item.sent);
    if (index == null || index < 0 || !row.outbox[index].begun) return;
    if (row.outbox[index].ids.length) row.outbox[index].sent = true;
    else row.outbox.splice(index, 1);
    change(row);
  });
  return true;
}

function factsOf(shift, facts, sample) {
  const at = sample.at;
  const state = value => sample.states.push([at, value]);
  for (const f of facts) {
    switch (f.kind) {
      case "ready":
        shift.talk = f.talk;
        shift.version = f.version;
        shift.model = f.model ?? shift.model;
        shift.opened = at;
        shift.state = "running";
        break;
      case "began": state("working"); break;
      case "heard": sample.heard.push(...f.ids); break;
      case "observed": break;
      case "said": sample.said = (sample.said ?? "") + f.text; break;
      case "step": {
        shift.seen = { ...shift.seen, step: f.id };
        const name = /^(?:read|read_file)$/i.test(f.tool) && /(?:^|\/)skills\/(swarm-[a-z0-9-]+)\/SKILL\.md$/.exec(f.text)?.[1];
        if (name) shift.seen.opening = [...shift.seen.opening ?? [], [f.id, name]].slice(-64);
        sample.step = { tool: f.tool, text: f.text };
        if (f.from) sample.from.push(f.from);
        break;
      }
      case "stepped": {
        const reading = shift.seen?.opening?.find(([id]) => id === f.id);
        if (reading) {
          if (f.ok) (sample.openedSkills ??= []).push(reading[1]);
          shift.seen = { ...shift.seen, opening: shift.seen.opening.filter(([id]) => id !== f.id) };
        }
        if (shift.seen?.step === f.id) shift.seen = { ...shift.seen, step: null };
        sample.step = { ...sample.step, ok: f.ok, ms: f.ms, sum: f.sum, cut: f.cut };
        break;
      }
      case "used": {
        const { kind, ...numbers } = f;
        const { harness, machine, person, account } = shift;
        sample.used.push({ ...numbers, at, harness, machine, person, account,
          id: f.id ?? [shift.n, shift.read, sample.used.length].join(":"), source: f.cost == null ? "none" : "harness" });
        break;
      }
      case "context": sample.context = { used: f.used, window: f.window }; break;
      case "limit": sample.limits.push(f); break;
      case "asks":
        sample.ask = { at, what: f.what, choices: f.choices };
        state("blocked");
        break;
      case "asked": sample.ask = null; state("working"); break;
      case "compacted": sample.compacted = true; break;
      case "fault": sample.faults.push(f); state("waiting"); break;
      case "ended":
        sample.turns++;
        sample.ended = { how: f.how };
        if (f.how !== "fault") state("idle");
        break;
      default: sample.odd++;
    }
  }
}

export function advance(shift, adapter, batch, at, { cap, onFact, reference } = {}) {
  if (shift.report?.final) throw Error("shift already ended");
  const row = { ...shift, read: batch.offset, outbox: [...shift.outbox ?? []] };
  const sample = { at, states: [], heard: [], used: [], faults: [], from: [], limits: [], turns: 0, odd: batch.bad ?? 0 };
  const facts = [];
  const take = result => {
    row.wire = result.wire ?? row.wire;
    if (result.lines?.length) row.outbox.push(packet(result.lines));
    sample.odd += result.odd ?? 0;
    facts.push(...result.facts ?? []);
  };
  for (const line of batch.lines) take(adapter.read(line, row.wire));
  if (batch.gone != null) {
    take(adapter.end(batch.gone, row.wire));
    row.state = "closing";
    row.code = batch.gone;
    sample.final = true;
  }
  factsOf(row, facts, sample);
  row.outbox = remaining(row.outbox, sample.heard);
  if (!enqueue(row, sample, cap)) {
    if (row.report?.pending || !reference || typeof sample.said !== "string") return null;
    const said = { ref: reference(sample.said) };
    if (!enqueue(row, { ...sample, said }, cap)) throw Error("report exceeds transport limit");
  }
  for (const f of facts) onFact?.(row, f);
  return row;
}
