import { readFileSync, readdirSync } from "node:fs";
import { compareSemver, parseSemver } from "../../core/release.mjs";
import { renameState } from "../../core/wire.mjs";

export function releases() {
  return readdirSync(import.meta.dirname).filter(file => /^\d+\.\d+\.\d+\.json$/.test(file))
    .map(file => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")))
    .sort((a, b) => compareSemver(a.version, b.version));
}

const choices = arg => /^\(.*\)$/.test(arg.kind) ? arg.kind.slice(1, -1).split(",") : [];
const renamed = (fn, name) => fn.was?.find(entry => entry.name === name);

export function promises(before, after) {
  if (parseSemver(before.version).major !== parseSemver(after.version).major) return [];
  const issues = [];
  for (const old of before.functions) {
    const fn = after.functions.find(f => f.name === old.name) ?? after.functions.find(f => renamed(f, old.name));
    if (!fn) { issues.push("removed " + old.name); continue; }
    const report = message => issues.push(fn.name + ": " + message);
    for (const alias of old.was ?? []) {
      if (renameState(alias, after.version, Date.parse(after.at)) !== "gone" && !renamed(fn, alias.name)) report("removed " + alias.name);
    }
    for (const current of fn.args) {
      const prior = old.args.find(p => p.name === current.name || renamed(fn, "--" + p.name)?.to === "--" + current.name);
      if (current.must && !prior?.must) report(current.name + " is now required");
    }
    for (const prior of old.args) {
      const alias = renamed(fn, "--" + prior.name);
      const current = fn.args.find(p => p.name === prior.name || alias?.to === "--" + p.name);
      if (!current) { report("removed " + prior.name); continue; }
      for (const value of choices(prior)) {
        if (!choices(current).includes(value) && !fn.was?.some(w => w.option === current.name && w.name === value)) {
          report(prior.name + " lost " + value);
        }
      }
    }
    for (const field of Object.keys(old.example ?? {})) if (!Object.hasOwn(fn.example ?? {}, field)) report("removed " + field);
  }
  return issues;
}
