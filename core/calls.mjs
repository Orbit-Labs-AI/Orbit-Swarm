import { problemOf } from "./answer.mjs";
import { canPreview, canTransact } from "./table.mjs";
import { digest } from "./call.mjs";
import { bindsCheckout } from "./usage.mjs";

export const terminalOnly = fn => bindsCheckout(fn) || ["enter", "agent.register", "agent.back"].includes(fn.name);

const object = v => v && typeof v === "object" && !Array.isArray(v);
function reject(say, line, code = "usage") {
  throw Object.assign(problemOf(code, say), { line });
}

function values(args, fn, replace) {
  return Object.fromEntries(Object.entries(args).map(([name, value]) => {
    const local = fn.args?.find(a => a.name === name)?.kind?.split("|").includes("local");
    const one = v => typeof v !== "string" ? v : v.replace(/\$(\$|[a-z][a-z0-9-]*)/g, (_, key) =>
      key === "$" ? "$" : replace(key, local));
    return [name, Array.isArray(value) ? value.map(one) : one(value)];
  }));
}

export function plan(functions, { key, calls, together = false, dry = false }) {
  if (typeof key !== "string" || !key.length || key.length > 200) reject("a batch needs a key of up to 200 characters");
  if (!Array.isArray(calls) || !calls.length || calls.length > 100) reject("a batch takes 1 to 100 commands");
  if (typeof together !== "boolean" || typeof dry !== "boolean") reject("together and dry are flags");
  if (Buffer.byteLength(JSON.stringify({ key, calls, together, dry })) > 1024 * 1024) reject("the batch must fit in 1 MiB", undefined, "large");
  const names = new Set();
  return calls.map((step, i) => {
    const line = i + 1;
    if (!object(step) || Object.keys(step).some(k => !["do", "as", "args"].includes(k))) reject("supply do, as and args", line);
    const fn = functions.find(f => f.name === step.do) ?? functions.find(f => f.aka?.includes(step.do));
    if (!fn || terminalOnly(fn) || fn.secret || fn.issues || fn.fresh || fn.final || fn.name === "batch" || fn.offline) {
      reject("that command cannot run in a batch", line);
    }
    if ((together && !canTransact(fn)) || (dry && fn.kind !== "read" && !canPreview(fn))) {
      reject("that command cannot run in a transaction", line);
    }
    const { args = {}, as } = step;
    if (!object(args)) reject("give arguments as an object", line);
    values(args, fn, (key, local) => {
      if (local || !names.has(key)) reject(local ? "a path cannot contain a reference" : "unknown result name", line);
    });
    if (as !== undefined) {
      if (typeof as !== "string" || !/^[a-z][a-z0-9-]*$/.test(as) || names.has(as)) reject("give each result a unique name", line);
      names.add(as);
    }
    return { fn, args, as, line };
  });
}

export async function batch(service, request) {
  const { key, together = false, dry = false } = request;
  const { device, caller } = service;
  const steps = plan(service.functions, request);
  const commands = steps.map(({ fn, args, as }) => ({ do: fn.name, args, as }));
  const call = digest({ together, commands });
  const scope = { device, caller, call, ...(dry ? { dry } : { key }) };
  const rows = [], results = new Map();
  let home;
  function run({ fn, line, args }, atomic) {
    const fields = values(args, fn, name => {
      const value = results.get(name);
      if (typeof value !== "string" && !Number.isSafeInteger(value)) reject("that answer has no ID", line);
      return value;
    });
    if (atomic) {
      const place = service.home(fn, fields);
      if (!place || (home && home !== place)) reject("the batch needs one known home", line);
      home = place;
    }
    const given = { ...scope, args: fields, dry };
    if (!atomic) given.key = "batch:" + digest([key, line]);
    return service.run(fn, given, atomic);
  }
  function collect({ as }, answer) {
    rows.push(answer);
    if (as) results.set(as, answer?.id);
  }
  if (!together && !dry) {
    // A completed prefix must not let a retry substitute a different suffix.
    await service.commit(scope, () => ({ bound: true }));
    for (const step of steps) {
      try { collect(step, await run(step, false)); }
      catch (error) { throw Object.assign(error, { line: step.line, rows }); }
    }
    return { rows };
  }

  let reply;
  try {
    reply = await service.commit(scope, () => {
      for (const step of steps) {
        try {
          const result = run(step, true);
          if (typeof result?.then === "function") reject("a transaction cannot wait", step.line);
          collect(step, result);
        } catch (error) { throw Object.assign(error, { line: step.line }); }
      }
      return { rows };
    });
  } catch (error) {
    if (!error.held) throw error;
    const { line, held } = error;
    const thing = "batch:" + digest([device, caller, key, line]);
    reply = dry ? { heldLine: line } : await service.commit(scope, () => ({
      heldLine: line, id: service.quarantine(held.answer, { ...held.details, thing })
    }));
  }
  if (reply.heldLine) throw Object.assign(Error("text needs review; no business changes were made"), {
    code: "content", case: "held", line: reply.heldLine, id: reply.id
  });
  return reply;
}

const taskRuleId = /^(?:T[1-9]\d*|[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*-[1-9]\d*)$/;

export function waitForRead(name, args = {}, answer) {
  if (name === "task.show") {
    const id = answer?.id ?? args.id, state = answer?.state;
    if (typeof id === "string" && taskRuleId.test(id) && typeof state === "string" && /^[a-z]+$/.test(state)) {
      return `swarm wait --for '${id}.state != "${state}"'`;
    }
  }
  if (name === "task.list") {
    const states = [args.state ?? []].flat();
    if (args.mine || states.includes("ready")) return "swarm next";
  }
  return "swarm wait";
}

const VOLATILE = new Set(["now", "up", "seq", "duration", "durations", "spans", "age", "elapsed", "idleMs"]);

export function repeatInfo(history, scope, name, args, answer, now) {
  const stable = answer && typeof answer === "object" && !Array.isArray(answer)
    ? Object.fromEntries(Object.entries(answer).filter(([k]) => !VOLATILE.has(k)))
    : answer;
  const key = digest([name, args, stable]);
  const recent = (history.get(scope) ?? []).filter(r => now - r.at <= 600000).slice(-7);
  recent.push({ key, at: now });
  history.set(scope, recent);
  if (history.size > 2048) history.delete(history.keys().next().value);
  const same = recent.filter(r => r.key === key);
  return same.length >= 4 ? { count: same.length, since: same[0].at } : null;
}

export function repeat(history, scope, name, args, answer, now) {
  return Boolean(repeatInfo(history, scope, name, args, answer, now));
}
