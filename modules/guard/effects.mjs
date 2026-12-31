import { language, words } from "../../core/guard-words.mjs";
import { scan } from "../../core/guard.mjs";
import { body, digest, fail, machine, resolve, visible } from "./common.mjs";
import { quarantine } from "./quarantine.mjs";
import { activeSet, mark } from "./sets.mjs";

function invoke(hub, module, method, ...args) {
  const fn = hub.modules[module]?.[method];
  if (!fn) throw fail("away", "The " + module + "." + method + " operation is unavailable.");
  return fn(hub, ...args);
}

export function checkpoint(hub, reader) {
  if (!hub.tables.artifact) return;
  const entry = hub.store.get(`SELECT v.entry, v.n, v.digest FROM artifact a JOIN version v ON v.entry=a.id
    WHERE coalesce(a.session,v.[by])=? AND a.zone IS ? AND a.kind='handover' AND a.gone IS NULL AND a.era IS NULL
      AND v.state='head' AND v.cause IS NOT 'guard' AND v.erased IS NULL AND v.thin IS NULL AND v.digest IS NOT NULL
      AND coalesce(v.ended,v.at)<? ORDER BY coalesce(v.ended,v.at) DESC,v.entry DESC,v.n DESC LIMIT 1`, reader.name, reader.zone, reader.since);
  if (entry) return { ref: "A" + entry.entry + "@" + entry.n, digest: entry.digest };
}

async function replace(hub, row, step, caller) {
  if (lookupEffect(hub, row, step).done) return { done: true };
  const { target } = step, { name, zone, saved } = target;
  verify(hub, target, caller);
  let text = words(language(hub), "restart"), screened;
  if (saved) {
    const entry = await invoke(hub, "context", "open", saved.ref, caller);
    if (!entry.text || entry.digest !== saved.digest) throw fail("clash", "The handover changed.");
    screened = await scan(hub, { text: entry.text, from: { name, trust: "member" }, where: "file", zone }, activeSet(hub));
    if (screened.action === "hold" || screened.action === "refuse") throw fail("clash", "The handover needs review.");
    text += "\n\n" + screened.text.split("\n").map(s => "| " + s).join("\n");
  }
  return commit(hub, row, step, caller, () => {
    const prior = hub.tables.session?.get(name);
    if (prior?.origin !== "hub" || prior.zone !== zone) throw fail("clash", "A person must choose a replacement.");
    const current = checkpoint(hub, target);
    if (current?.ref !== saved?.ref || current?.digest !== saved?.digest || screened && screened.set !== activeSet(hub).id)
      throw fail("clash", "The handover changed.");
    const { role, harness, model, person, trust } = prior;
    return invoke(hub, "session", "open", { key: row.id + ":" + step.key, name: "replacement-" + step.key.slice(-12), zone,
      role, harness, model, person, trust, text }, caller.name);
  });
}

function local(hub, row, { action, key, target }, caller) {
  const { name, thing, zone } = target, { why } = row;
  const data = { why, zone, by: caller.name, key: row.id + ":" + key };
  switch (action) {
    case "stop":
      quarantine(hub, { who: name, why }, caller);
      return invoke(hub, "human", "halt", "agent/" + name, { ...data, now: true }, caller);
    case "void":
    case "undo": {
      if (target.task) return invoke(hub, "human", "halt", "task/" + target.task, { ...data, now: true }, caller);
      if (target.verdict) return invoke(hub, "check", "invalidate", target.verdict, why);
      const keeper = resolve(thing);
      return keeper.owner.back(hub, keeper.key, why, { ...data, exact: true });
    }
    case "renew": {
      const title = words(language(hub), "replaceKeys");
      return invoke(hub, "human", "raise", { ...data, type: "step", source: thing, title, data: { title, about: thing } });
    }
    case "tell": return invoke(hub, "message", "tell", name, words(language(hub), "withdrawn", row), { zone, urgent: true });
    case "learn": return mark(hub, { id: thing, why }, caller, false);
    default: throw fail("broken", "Unknown recall step.");
  }
}

function verify(hub, target, caller) {
  if (!visible(hub, caller, target)) throw fail("right", "The target is no longer available.");
  if (target.machine && target.machine !== machine(hub)) throw fail("away", "The target must be recalled at its home.");
}

function commit(hub, row, step, caller, run) {
  return hub.tx(() => {
    if (lookupEffect(hub, row, step).done) return { done: true };
    const { target } = step;
    verify(hub, target, caller);
    if (["void", "undo"].includes(step.action)) {
      const current = target.task ? hub.tables.task.get(target.task) : target.verdict ? hub.tables.verdict.get(target.verdict) : body(hub, target);
      if (!target.revision || !current || digest(current) !== target.revision) throw fail("clash", "The revision changed. A person must review it.");
    }
    const result = run(hub, row, step, caller);
    if (result?.then || result === false) throw fail("maybe", "The result needs reconciliation.");
    hub.store.run("INSERT INTO guard_effect(key,at) VALUES(?,?)", row.id + ":" + step.key, hub.now());
    return { done: true };
  });
}

async function revert(hub, row, step, caller) {
  if (lookupEffect(hub, row, step).done) return { done: true };
  const { target } = step;
  verify(hub, target, caller);
  if (!target.expected) throw fail("clash", "The repository needs a new preview.");
  await invoke(hub, "repo", "undo", { ...target, why: row.why, by: caller.name, commit(task) {
    let fix;
    commit(hub, row, step, caller, () => fix = task());
    return fix;
  } });
  if (!lookupEffect(hub, row, step).done) throw fail("maybe", "The revert task was not confirmed.");
  return { done: true };
}

export function apply(hub, row, step, caller, run = local) {
  if (step.action === "replace") return replace(hub, row, step, caller);
  if (step.action === "revert") return revert(hub, row, step, caller);
  return commit(hub, row, step, caller, run);
}

export async function report(hub, row, step) {
  const context = hub.modules.context;
  if (!context?.write) throw Object.assign(fail("away", "The library is not ready to accept this report."), { noEffect: true });
  const key = row.id + ":" + step.key;
  const { zone } = row.scope.source;
  const path = (zone ? zone + ":" : "") + "/guard/recall-" + row.id + ".md";
  const caller = row.scope.caller;
  const steps = row.steps.filter(s => s.action !== "report" && s.target.zone === zone);
  const lang = language(hub, caller.lang), title = words(lang, "title", row);
  const stepLines = [];
  for (const s of steps) {
    const label = s.target?.thing ?? s.target?.name ?? s.target?.repo ?? "";
    const detail = [words(lang, s.state), label, s.why].filter(Boolean).join(" — ");
    stepLines.push("- " + words(lang, s.action) + ": " + detail);
    if (s.state === "failed" && s.action === "undo" && typeof s.target?.thing === "string" && s.target.thing.startsWith("file:")) {
      try {
        const { owner, key } = resolve(s.target.thing);
        const diff = owner.diff?.(hub, key);
        if (diff) stepLines.push("\x60\x60\x60diff\n" + diff + "\n\x60\x60\x60");
      } catch {}
    }
  }
  const lines = ["# " + title, "", words(lang, "source", row), "", ...stepLines];
  if (steps.length + 1 < row.steps.length) lines.push("", words(lang, "hidden"));
  if (row.scope.truncated || row.scope.missing.length) lines.push("", words(lang, "incomplete"));
  let savedPath;
  await context.write(hub, { path, zone, text: lines.join("\n"), title }, {
    ...caller, key,
    commit: task => hub.tx(() => {
      if (!visible(hub, caller, row.scope.source)) throw fail("right", "The report is no longer available.");
      if (lookupEffect(hub, row, step).done) return;
      const saved = task();
      if (!saved?.path || saved.state === "beside") throw fail("clash", "The report needs a new library revision.");
      hub.store.run("INSERT INTO guard_effect(key,at) VALUES(?,?)", key, hub.now());
      savedPath = saved.path;
      return saved;
    })
  });
  const done = lookupEffect(hub, row, step);
  if (!done.done) throw fail("maybe", "The library did not confirm the report.");
  return { done: true, report: savedPath ?? done.report };
}

export function lookupEffect(hub, row, step) {
  if (!hub.store.value("SELECT 1 FROM guard_effect WHERE key=?", row.id + ":" + step.key)) return { absent: true, fenced: true };
  if (step.action === "report") {
    const { zone } = row.scope.source;
    return { done: true, report: (zone ?? "swarm") + ":/guard/recall-" + row.id + ".md" };
  }
  return { done: true };
}
