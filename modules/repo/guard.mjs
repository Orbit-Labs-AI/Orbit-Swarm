import { watch } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ancestor, branch, git, readRef, update } from "./git.mjs";
import { changed } from "./store.mjs";

export function splitChecks(checks, minutes, selected) {
  const land = [], behind = [];
  for (const check of checks) {
    const optional = !check.mandatory && !check.required;
    const slow = (check.minutes ?? check.needs?.minutes) > minutes;
    const delayed = slow || selected != null && selected === check.id || check.state === "aside";
    (optional && check.turn === "behind" && delayed ? behind : land).push(check);
  }
  return { land, behind };
}

export function health(current, event, now) {
  const repo = { ...current }, effects = [], result = { repo, effects };
  const { tip, kind, proof, check } = event;
  if (kind === "advance") {
    if (repo.trunk_tip === tip) return result;
    if (!event.forward) {
      repo.trunk_state = "diverged";
      repo.trunk_why = "Trunk history changed";
      effects.push({ kind: "human", displaced: event.displaced, tip });
      return result;
    }
    repo.trunk_tip = tip;
    repo.failures = [];
    effects.push({ kind: "touched", files: event.files }, { kind: "rejoin", tip });
    return result;
  }
  if (kind === "due") {
    if (repo.trunk_state === "red" && !repo.notified && now >= repo.red_at + 1_800_000) {
      repo.notified = true;
      effects.push({ kind: "human", tip: repo.trunk_tip });
    }
    return result;
  }
  if (tip !== repo.trunk_tip || !proof || !["green", "red"].includes(repo.trunk_state)) return result;
  const previous = repo.failures?.find(f => f.check === check);
  if (previous?.proof === proof || previous?.seen.includes(proof)) return result;
  repo.failures = (repo.failures ?? []).filter(f => f.check !== check);
  if (kind === "met") {
    if (event.sample) repo.good = { ...repo.good, [check]: event.sample };
    repo.broken = (repo.broken ?? []).filter(id => id !== check);
    if (repo.trunk_state === "red" && !repo.broken.length) {
      Object.assign(repo, { trunk_state: "green", trunk_why: null, red_at: null, notified: false });
      effects.push({ kind: "green", tip });
    }
    return result;
  }
  if (kind !== "unmet") return result;
  const comparable = previous?.tip === tip && (!event.sample || previous.sample?.digest === event.sample.digest && previous.sample?.envd === event.sample.envd);
  repo.failures.push({ check, proof, tip, sample: event.sample, seen: [...(previous?.seen ?? []), proof].slice(-2) });
  if (!comparable) {
    effects.push({ kind: "confirm", check, tip });
    return result;
  }
  repo.broken = [...new Set([...(repo.broken ?? []), check])];
  if (repo.trunk_state !== "red") {
    Object.assign(repo, { trunk_state: "red", trunk_why: "Two failed checks on the same tip", red_at: now, notified: false });
    effects.push({ kind: "fix", priority: 0, check, tip }, { kind: "coordinator", tip }, { kind: "due", at: now + 1_800_000 });
  }
  return result;
}

export async function refresh(store, source, records) {
  const tip = await readRef(store.dir, store.ref);
  const moved = async actual => {
    const displaced = [];
    for (const item of records) if (!actual || !await ancestor(store.dir, item.landed_commit, actual)) displaced.push(item.task);
    return { kind: "advance", tip: actual, forward: false, displaced };
  };
  if (!tip || store.tip !== tip && !await ancestor(store.dir, store.tip, tip)) return moved(tip);
  let actual;
  if (typeof source === "function") actual = await source();
  else {
    const name = branch(store.base), ref = "refs/swarm/source/" + name;
    const [previous, current] = await Promise.all([readRef(store.dir, ref), readRef(source, "refs/heads/" + name)]);
    if (!current) return moved(null);
    actual = current;
    if (previous !== current) {
      await git(store.dir, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance",
        pathToFileURL(source).href, "+refs/heads/" + name + ":" + ref], { file: true });
      actual = await readRef(store.dir, ref);
      if (previous && !await ancestor(store.dir, previous, actual)) return moved(actual);
    }
    if (await ancestor(store.dir, actual, tip)) actual = tip;
  }
  if (actual !== tip) {
    if (!await ancestor(store.dir, tip, actual)) return moved(actual);
    await update(store, store.ref, actual, tip);
  }
  const files = actual === store.tip ? undefined : await changed(store, store.tip, actual);
  return { kind: "advance", forward: true, tip: actual, files };
}

export async function follow(source, base, signal, wake, fault) {
  const dir = await git(source, ["rev-parse", "--path-format=absolute", "--git-common-dir"], { signal });
  if (signal.aborted) return;
  for (const [folder, name, recursive] of [[dir, "packed-refs", false], [join(dir, "refs"), "heads/" + base, true]]) {
    watch(folder, { recursive, signal, persistent: false }, (_, file) => {
      if (!signal.aborted && (!file || file === name)) wake();
    }).on("error", fault);
  }
}
