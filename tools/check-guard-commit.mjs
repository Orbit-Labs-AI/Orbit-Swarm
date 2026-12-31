#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { checkCommitFiles } from "../test/guard/measure.mjs";

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function lines(out) {
  return out.split(/\r?\n/).filter(Boolean);
}

function parentsOf(ref) {
  const parts = git("rev-list", "--parents", "-n", "1", ref).trim().split(/\s+/);
  return parts.slice(1);
}

function commitFiles(ref, parents = parentsOf(ref)) {
  if (parents.length && commitExists(parents[0])) {
    return lines(git("diff", "--name-only", parents[0], ref));
  }
  return lines(git("diff-tree", "--no-commit-id", "--name-only", "-r", "--root", ref));
}

function commitExists(sha) {
  try {
    execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function rangeDiffFiles(range) {
  const triple = range.includes("...") ? range : range.replace("..", "...");
  try {
    return lines(git("diff", "--name-only", triple));
  } catch {
    return lines(git("diff", "--name-only", range));
  }
}

export function verifyGuardCommit(files) {
  return checkCommitFiles(files);
}

export function collectSets(args) {
  if (args.includes("--staged")) {
    return [{ label: "staged", files: lines(git("diff", "--cached", "--name-only")) }];
  }
  const target = args.find(a => !a.startsWith("-"));
  if (target && target.includes("..")) {
    const revArgs = target.includes("...") ? ["rev-list", "--right-only", target] : ["rev-list", target];
    const sets = [];
    for (const sha of lines(git(...revArgs))) {
      sets.push({ label: sha.slice(0, 12), files: commitFiles(sha) });
    }
    sets.push({ label: target, files: rangeDiffFiles(target) });
    return sets;
  }
  const ref = target || "HEAD";
  const parents = parentsOf(ref);
  const sets = [{ label: ref, files: commitFiles(ref, parents) }];
  if (parents.length > 1 && commitExists(parents[0])) {
    for (const parent of parents.slice(1)) {
      if (!commitExists(parent)) continue;
      for (const sha of lines(git("rev-list", `${parents[0]}..${parent}`))) {
        sets.push({ label: sha.slice(0, 12), files: commitFiles(sha) });
      }
    }
  }
  return sets;
}

if (import.meta.main) {
  const sets = collectSets(process.argv.slice(2));
  for (const { label, files } of sets) {
    const result = verifyGuardCommit(files);
    if (!result.ok) {
      console.error(result.say);
      console.error("Checked:", label);
      console.error("Rule files:", result.rules.join(", "));
      console.error("Sealed files:", result.sealed.join(", "));
      process.exit(1);
    }
  }
}
