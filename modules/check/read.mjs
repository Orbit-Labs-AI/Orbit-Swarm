import { Worker, parentPort, workerData } from "node:worker_threads";
import { Script } from "node:vm";
import { createRequire } from "node:module";
import { compile } from "../../core/rule.mjs";
import { countsIn, coverage, formal, junit, lastObject } from "./reports.mjs";

export { countsIn };
const require = createRequire(import.meta.url);
const unknown = (text, facts = {}) => ({ result: "unknown", facts, text });
const drivers = ["exit", "tests", "json", "junit", "cover", "lean", "dafny", "tla", "smt"];

const findFacts = new Script(String.raw`
  Object.fromEntries(Object.entries(find).map(([name, pattern]) => {
    const regex = new RegExp(pattern, "g");
    const group = new RegExp("(?:" + pattern + ")|").exec("").length > 1;
    let value = group ? undefined : 0;
    for (const line of output.split(/\r?\n/)) {
      for (const match of line.matchAll(regex)) {
        if (!group) ++value;
        else value = match[1]?.trim() && Number.isFinite(+match[1]) ? +match[1] : undefined;
      }
    }
    return [name, value];
  }))
`);

function figures(id, output, driver, code) {
  switch (id) {
    case "tests": return countsIn(output);
    case "json": return lastObject(output);
    case "junit": return junit(output);
    case "cover": return coverage(output, driver.changed);
    case "exit": case "dafny": return {};
    default: return formal(id, output, driver, code);
  }
}

function read({ id, reader, output, code, seconds, driver, cut, rule, fixture }) {
  const base = drivers.includes(id) ? id : reader?.base;
  if (!drivers.includes(base)) return unknown("No such reader");
  const rules = require("../../types/check/" + base + ".json").rules;
  const exit = require("../../types/check/exit.json").rules;
  const facts = { code, seconds };
  if (rules.join || reader?.join) output = output.replace(/\r?\n +/g, " ");
  const parsed = fixture ?? figures(base, output, driver, code);
  if (!parsed || base === "tests" && !Object.hasOwn(parsed, "passed")) return unknown("No complete " + id + " report", facts);
  const find = { ...rules.find };
  for (const [key, pattern] of Object.entries(reader?.find ?? {})) {
    if (Object.hasOwn(find, key) && pattern === find[key]) continue;
    if (Object.hasOwn(find, key) || Object.hasOwn(facts, key) || Object.hasOwn(parsed, key) || key === "__proto__") return unknown("Reserved reader fact: " + key);
    find[key] = pattern;
  }
  const captured = Object.keys(find).length ? findFacts.runInNewContext({ find, output }, { timeout: 2000 }) : {};
  const values = { ...parsed, ...captured, ...facts };
  const run = source => compile(source).run(values);
  const unavailable = [exit.unknown, rules.unknown, reader?.unknown].filter(Boolean);
  if (unavailable.some(source => run(source) !== false)) return unknown("No conclusive result", values);
  const holds = [exit.holds, rules.holds, reader?.holds, rule].filter(Boolean);
  const failed = holds.find(source => run(source) === false);
  if (failed) return { result: "fail", facts: values, text: failed };
  return cut || holds.some(source => run(source) !== true)
    ? unknown(cut ? "Incomplete log" : "Missing evidence", values)
    : { result: "pass", facts: values, text: "" };
}

if (workerData?.readerJob && parentPort) {
  try { parentPort.postMessage(read(workerData.readerJob)); }
  catch (error) { parentPort.postMessage(unknown(error.message)); }
}

export const resultOf = (condition, row) => interpret(condition, row);
export const fixtureOf = (condition, row) => interpret(condition, row, row.facts);

async function interpret({ read = "exit", reader, rule, source }, row, fixture) {
  const { code, seconds, signal, state, driver = {} } = row;
  const data = source ? row.kept?.[source] : row.output ?? "";
  if (!Number.isInteger(code) || signal || ["lost", "stopped", "limited"].includes(state) || data == null)
    return unknown(row.why ?? "No result");
  const id = read.replace(/^check\/:?/, "").replace(/@\d+$/, "");
  const bytes = Buffer.byteLength(data), half = 25 * 1024 * 1024;
  const cut = bytes > half * 2 || !!row.cut;
  const log = bytes > half * 2 ? Buffer.from(data) : data;
  const output = bytes > half * 2 ? log.toString("utf8", 0, half) + "\n" + log.toString("utf8", bytes - half) : data.toString();
  const readerJob = { id, reader, rule, code, seconds, driver, output, cut, fixture };
  const worker = new Worker(new URL(import.meta.url), { workerData: { readerJob } });
  let timeout;
  try {
    return await new Promise(resolve => {
      worker.once("message", resolve);
      worker.once("error", error => resolve(unknown(error.message)));
      worker.once("exit", () => resolve(unknown("Reader stopped")));
      timeout = setTimeout(() => resolve(unknown("Reader timed out")), 2200);
    });
  } finally {
    clearTimeout(timeout);
    await worker.terminate();
  }
}
