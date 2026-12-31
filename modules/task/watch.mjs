import { compile } from "../../core/rule.mjs";
import { local, through } from "../../core/rights.mjs";
import { gather } from "../type.mjs";
import { tell } from "../message.mjs";
import { localZone } from "../zone.mjs";
import { save } from "./save.mjs";
import { current } from "./round.mjs";

function windowFor(hub, task) {
  if (["user", "hub"].includes(task.by) && task.person === "user") return through(hub, local);
  const session = hub.tables.session.get(task.by);
  if (session && (session.ended != null || session.state === "closed")) {
    const person = session.person || "user";
    return through(hub, person === "user" ? local : { name: person, person, trust: "member" });
  }
  return through(hub, { name: task.by, person: task.person, trust: session?.trust ?? (session ? "swarm" : "member"), end: session?.end });
}

function inputs(hub, task, rule) {
  const values = { ...task.spec.data, due: task.due, now: hub.now() };
  const refs = ["zone/" + task.zone, "person/" + task.person];
  try {
    const result = gather(hub, { rules: [rule], values,
      scope() {
        const author = windowFor(hub, task), audience = [];
        for (const { id } of hub.store.all("SELECT id FROM person WHERE state='open' AND id!='user'")) {
          const reader = through(hub, { name: id, person: id });
          if (reader.access?.reach.has(task.zone)) audience.push(reader);
        }
        return { author, audience, refs };
      }
    });
    return { ...result, refs: [...result.refs] };
  } catch (error) {
    if (error.status !== 403 && error.status !== 404) throw error;
    return { blocked: true, refs, values };
  }
}

export function readyWhen(hub, task, refresh) {
  const key = "task.when/" + task.id, text = task.spec?.limits?.when;
  if (!text) {
    if (refresh) { hub.care(key, []); hub.at(key); }
    return true;
  }
  const rule = compile(text, { gives: "flag" }), { values, refs, blocked } = inputs(hub, task, rule);
  if (refresh) {
    const run = () => hub.tx(() => refresh(hub, task.id));
    hub.care(key, refs, run);
    hub.at(key, !blocked ? rule.next(values) : undefined, run);
  }
  return !blocked && rule.run(values) === true;
}

const minute = 60_000;
export function pauseRestored(hub) {
  const record = hub.store.value("SELECT value FROM setting WHERE name='restore.paused'");
  if (!record) return;
  const { workers, life } = JSON.parse(record);
  const retired = new Set(workers);
  const zh = hub.setting("userLanguage") === "zh";
  const tasks = [];
  for (const t of hub.tables.task.all("WHERE era IS NULL AND state IN ('doing','verify') ORDER BY number")) {
    const doing = t.state === "doing";
    if (!retired.has(doing ? t.owner : t.verifier) || !localZone(hub, t.zone)) continue;
    hub.modules.task.move(hub, t.id, "held", "hub", {
      ...(doing ? { owner: null, back: "ready" } : { verifier: null }),
      waits: null, lacks: null, text: zh ? "恢复备份后已暂停" : "Paused after restore"
    });
    tasks.push(t.number);
  }
  if (hub.tables.proof && hub.modules.check?.cancel) {
    for (const p of hub.tables.proof.all("WHERE ended IS NULL")) {
      if (!localZone(hub, p.zone) || !Array.isArray(p.asked)) continue;
      const stale = p.asked.filter(a => !a.void && a.how !== "person" && retired.has(a.agent));
      if (!stale.length) continue;
      const tid = p.kind === "real" && p.about?.startsWith("task/") ? p.about.slice(5) : null;
      const bound = tid ? hub.handles.get("task").find(hub, tid) : null;
      const quiet = Boolean(bound && bound.state === "held");
      for (const a of stale) hub.modules.check.cancel(hub, p.id, a.invite, "restore", { quiet });
    }
  }
  hub.store.run("DELETE FROM setting WHERE name='restore.paused'");
  if (!tasks.length) return;
  const list = tasks.slice(0, 10).map(n => "T" + n).join(zh ? "、" : ", ") + (tasks.length > 10 ? "…" : "");
  const cause = "restore:" + life;
  hub.modules.human.raise(hub, {
    type: "news", source: cause, cause, to: ["own"], requiredRight: "admin",
    title: zh ? "恢复备份时，已暂停中断的任务：" + list : "Work paused during restore: " + list,
    why: zh ? `旧的 Agent 已断开。请先核对备份之后的工作和外部操作回执，再逐项重新分配，例如 swarm task free T${tasks[0]}。`
      : `The old agents are offline. Check later work and receipts for external actions, then release each task, for example: swarm task free T${tasks[0]}.`,
    detail: "swarm task list --state held"
  });
}

function workplace(hub, task) {
  return task.given?.work && hub.tables.place.first("WHERE task=? AND session=? AND role='work' AND state='active'", task.id, task.owner);
}

async function reassign(hub, task) {
  const receipt = workplace(hub, task) ? await save(hub, task.id, task.owner) : null;
  if (hub.closing) return;
  hub.tx(() => {
    const t = hub.tables.task.get(task.id);
    if (!t || t.state !== "doing" || t.owner !== task.owner || !current(hub, t, task, "work")) return;
    if (receipt && !receipt.delivered) hub.modules.task.move(hub, t.id, "held", "hub", { text: receipt.why });
    else hub.modules.task.move(hub, t.id, "ready", "hub", { owner: null, verifier: null });
  });
}

export function activity(hub, id) {
  const row = hub.tables.task.get(id), key = "task.activity/" + id;
  const active = hub.live.taskActivity ??= new Map();
  let state = active.get(id);
  if (row?.state !== "doing" || !row.owner || !localZone(hub, row.zone) || !row.given?.work) {
    if (state) { active.delete(id); hub.care(key, []); hub.later(key); }
    return;
  }
  const worker = hub.tables.session.get(row.owner);
  if (!worker) return;
  const now = hub.clock.steady(), step = worker.stepAt ?? worker.since;
  const refresh = () => activity(hub, id);
  if (!state || state.owner !== row.owner || state.round !== row.round) {
    const usual = hub.modules.dispatch.usual(hub, { type: row.kind, model: worker.model, size: row.size, class: row.class });
    state = { usual, owner: row.owner, round: row.round, step, at: now, saved: now, quiet: Math.min(20 * minute, usual.hours * 180 * minute) };
    active.set(id, state);
    hub.care(key, ["session/" + row.owner], refresh);
  }
  if (step !== state.step) Object.assign(state, { step, at: now, warned: false, paused: undefined });
  if (worker.ended || ["waiting", "held", "paused", "blocked"].includes(worker.state) || row.lacks) {
    state.paused ??= now;
    hub.later(key);
    return;
  }
  if (state.paused != null) {
    state.at += now - state.paused;
    state.paused = undefined;
  }
  const limit = state.warned ? 10 * minute : state.quiet;
  if (now - state.at >= limit) {
    if (state.warned) {
      hub.after(() => reassign(hub, row));
      return;
    }
    state.warned = true;
    state.at = now;
    hub.tx(() => {
      hub.emit("task.stuck", { ref: "task/" + id, zone: row.zone, by: "hub", level: 1, data: { how: "quiet", title: row.title } });
      tell(hub, row.owner, "T" + row.number + " has not moved. What is blocking it?", { task: id, urgent: true });
    });
  }
  if (now - state.saved >= 15 * minute) {
    state.saved = now;
    if (state.savedStep !== step && workplace(hub, row)) {
      state.savedStep = step;
      hub.after(() => save(hub, row.id, row.owner));
    }
  }
  const next = Math.min(state.at + (state.warned ? 10 * minute : state.quiet), state.saved + 15 * minute);
  hub.later(key, Math.max(1, next - now), refresh);
}
