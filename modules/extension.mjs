import { fail } from "../core/answer.mjs";
import { allows } from "../core/rights.mjs";
import { canSkipModule, canSkipStep } from "../core/keep-policy.mjs";
import {
  PROGRAM_EXTENSION_SQL, addProgramExtension, dropProgramExtension, loadProgramExtensions
} from "./extension/program.mjs";

const admin = { right: "admin", place: "*" };
const required = new Set("extension log type member zone session message task context".split(" "));
const protectedModule = m => m.must || required.has(m.name) || !canSkipModule(m.name);

function steps(m) {
  const names = Object.keys(m.on ?? {}).map(kind => m.name + " on " + kind);
  for (const field of ["due", "watch", "jobs", "follow"])
    for (const kind of Object.keys(m[field] ?? {})) names.push((field === "jobs" ? "job" : field) + " " + kind);
  return names;
}

function change(hub, { step, why }, caller, off) {
  const modules = Object.values(hub.modules);
  const owner = modules.find(m => m.name === step || steps(m).includes(step));
  if (!owner) fail("missing", "there is no such extension or step");
  const whole = owner.name === step;
  const group = new Set([step]);
  if (whole) for (const m of modules) if (m.needs?.some(name => group.has(name))) group.add(m.name);
  if (off) {
    if (!why?.trim()) fail("usage", "give a reason to stop the step");
    const userUpkeep = step.startsWith("watch ") && hub.upkeep?.has(step.slice(6)) && !protectedModule(owner);
    if (whole ? modules.some(m => group.has(m.name) && protectedModule(m)) : (!userUpkeep && !canSkipStep(step)) || protectedModule(owner))
      fail("right", "this step has to keep working");
    for (const target of group) {
      if (hub.tables.rest.get(target)) continue;
      if (target === step) hub.skip(step, why, caller.name);
      else hub.skip(target, "needs " + step, "hub");
    }
  } else {
    if (hub.resting.has(owner.name)) fail("broken", "repair the extension and restart the hub");
    for (const target of group) {
      const entry = hub.tables.rest.get(target);
      if (target !== step && !(entry?.by === "hub" && entry.why === "needs " + step)) continue;
      const m = whole ? hub.modules[target] : owner;
      const need = m.needs?.find(key => hub.resting.has(key) || hub.tables.rest.get(key));
      if (need) fail("state", "resume {name} first", { name: need });
      hub.resume(target);
    }
  }
  return { id: step, say: step + (off ? " rests" : " is back") };
}

function state(window, m, detail) {
  const names = steps(m);
  const summary = { name: m.name, state: "works", behind: 0 };
  if (detail) {
    const timings = window.timings;
    const slow = names.filter(step => timings.has(step)).map(step => {
      const { slow, max } = timings.get(step);
      return { step, count: slow, max };
    });
    Object.assign(summary, { tables: Object.keys(m.tables ?? {}), steps: names, jobs: Object.keys(m.jobs ?? {}), needs: m.needs ?? [], slow });
  }
  const failure = window.resting.get(m.name);
  if (failure) return { ...summary, state: "rests", step: m.name, why: failure };
  for (const step of [m.name, ...names]) {
    const rest = window.tables.rest.get(step);
    if (rest) return { ...summary, state: "rests", step, why: rest.why, since: rest.at,
      behind: Math.max(0, window.seq - rest.since + 1) };
  }
  for (const step of names) {
    const stuck = window.tables.stuck.first("WHERE step=?", step);
    if (stuck) return { ...summary, state: "stuck", step, why: stuck.why, since: stuck.at, ...(stuck.trouble && { trouble: stuck.trouble }) };
  }
  return summary;
}

function inspect(window, { name, state: filter }) {
  if (!window.resting || !window.owner && (!window.access || !allows(window.access, "admin", "*"))) fail("right", "only a server administrator can inspect extensions");
  if (name !== undefined) {
    if (Object.hasOwn(window.modules, name)) return state(window, window.modules[name], true);
    const prog = window.tables.program_extension?.get(name);
    if (prog) {
      const stale = window.resting.get("ext:" + name);
      return {
        name: prog.name, kind: "program", state: stale ? "rests" : "works",
        step: stale ? "ext:" + prog.name : undefined, why: stale,
        behind: 0, folder: prog.folder, digest: prog.digest,
        wants: prog.manifest?.wants, verbs: Object.keys(prog.manifest?.verbs ?? {}),
        tables: [], steps: [], jobs: [], needs: [], slow: []
      };
    }
    if (window.resting.has(name)) return { name, state: "rests", step: name, behind: 0, why: window.resting.get(name), tables: [], steps: [], jobs: [], needs: [], slow: [] };
    fail("missing", "there is no such extension");
  }
  const rows = Object.values(window.modules).map(m => state(window, m, false));
  for (const [restingName, why] of window.resting) {
    if (!Object.hasOwn(window.modules, restingName)) rows.push({ name: restingName, state: "rests", step: restingName, behind: 0, why });
  }
  const filtered = rows.filter(m => !filter || filter === m.state);
  return { rows: filtered, count: filtered.length };
}

export const extension = {
  name: "extension", skill: "swarm-script",
  sql: PROGRAM_EXTENSION_SQL,
  start(hub) {
    if (!hub.store.readOnly) loadProgramExtensions(hub);
  },
  tables: {
    rest: { key: "step", sees: "(SELECT admin_all FROM meta)" },
    stuck: { key: "step", sees: "(SELECT admin_all FROM meta)" },
    program_extension: { key: "name", json: ["manifest"], sees: "(SELECT admin_all FROM meta)" }
  },
  events: {
    "extension.rests": { keep: "year", data: "step:text why:text" },
    "extension.back": { keep: "year", data: "step:text missed:int" }
  },
  verbs: {
    "extension.add": { right: "own", place: "*", at: "here", say: "inspects or confirms an external program extension by folder digest",
      args: "<folder:text> --digest:text",
      eg: ["swarm extension add ./jira", "swarm extension add ./jira --digest 0123456789abcdef"],
      run: (hub, args, caller) => addProgramExtension(hub, args, caller) },
    "extension.drop": { right: "own", place: "*", at: "here", say: "removes a confirmed external program extension and its commands",
      args: "<name:text>",
      eg: ["swarm extension drop jira"],
      run: (hub, args, caller) => dropProgramExtension(hub, args, caller) },
    "extension.off": { ...admin, at: "here", say: "lets a module or one step of it rest", args: "<step:text> <why:text...>",
      eg: ["swarm extension off 'learn on task.*' too loud"], run: (hub, args, caller) => change(hub, args, caller, true) },
    "extension.on": { ...admin, at: "here", say: "lets a module work again and do what it missed", args: "<step:text>",
      eg: ["swarm extension on learn"], run: (hub, args, caller) => change(hub, args, caller, false) }
  },
  reads: {
    extensions: { ...admin, command: "extension.list", say: "every module, its state and what it failed on",
      args: "--state:(works,stuck,rests)", eg: ["swarm extension list"], run: inspect, row: m => [m.name, m.state, m.step, m.behind, m.why] },
    extension: { ...admin, command: "extension.show", say: "one module: tables, steps and jobs",
      args: "<name:text>", eg: ["swarm extension show task"], run: inspect,
      words: m => [m.name + "  " + m.state, m.why, ...["needs", "tables", "steps", "jobs"].filter(k => m[k].length)
        .map(k => k + ": " + m[k].join(", ")), ...m.slow.map(r => r.step + ": " + r.count + " slow, longest " + Math.ceil(r.max) + " ms")]
        .filter(Boolean).join("\n") }
  }
};
