import { rescue } from "./repo/bundle.mjs";
import { due } from "./repo/maintenance.mjs";
import { keepPart, moduleHead } from "./repo/parts.mjs";
import { sql, tables } from "./repo/tables.mjs";
import { reads, rows } from "./repo/views.mjs";
import { alias, binding, cleanup, copyFile, get, localId, near, place, receive, save, set, storeOf } from "./repo/workplace.mjs";
import { change, changes, input, integrate, only, patched } from "./repo/store.mjs";
import { conditions, revise } from "./repo/conditions.mjs";
import { begin, freeze, retry, reverse, selectHead, start, stop, trunk, want } from "./repo/line.mjs";
import { connect, issue, pull, routes } from "./repo/sync.mjs";

const operation = fn => (hub, options) => fn(storeOf(hub, binding(hub, options)), options);
const events = Object.fromEntries([
  "repo.bound", "repo.place", "repo.landed", "repo.moved", "repo.conflict", "repo.failed", "repo.left", "repo.locked", "repo.gate",
  "repo.red", "repo.green", "repo.diagnosed", "repo.diverged", "repo.reverted", "pull.draft", "pull.open", "pull.merged",
  "pull.closed", "issue.opened", "issue.closed", "review.recorded",
].map(kind => [kind, { keep: ["repo.landed", "repo.reverted", "pull.merged", "review.recorded"].includes(kind) ? "ever" : "year" }]));

export const repo = {
  name: "repo", skill: "swarm-git", needs: ["task", "check", "run", "member", "guard", "human", "trouble", "post"], sql, tables, events, rows, reads, routes, due,
  copyFile, digests: ["repo_copy.digest", "landing.bundle", "landing.landed_bundle", "landing.notes_digest", "issue.body_digest", "pull_review.body_digest"],
  configured(hub, task) {
    return Boolean(task.zone && hub.tables.repo.get(localId(task.zone, alias(task) ?? "default")));
  },
  subject(hub, zone, repo = "default") {
    const row = hub.tables.repo.get(localId(zone, repo));
    return row?.zone === zone ? { kind: "tree", repo: row.id, commit: row.trunk_tip } : null;
  },
  save(hub, args) {
    const owned = hub.tables.place.first("WHERE session=? AND cwd=? AND role='work' AND state IN ('active','idle')", args.name, args.cwd);
    if (!owned) throw new Error("Rescue requires the assigned workplace");
    return rescue(args);
  },
  connect, place, trunk, handNear: near, receive, snapshot: save, cleanup, retry, selectHead, keepPart, moduleHead, conditions, revise,
  input: operation(input), only: operation(only), patched: operation(patched), change: operation(change), changes: operation(changes),
  join(hub, options) {
    if (options) return operation(integrate)(hub, options);
  },
  undo: reverse, want,
  verbs: {
    "repo.set": { at: "here", right: "admin", args: "<zone:zone> --name --path:local --subpath --base --into --remote --protected? --on:resource* --pulls:(none,draft,open)=none --merge:(merge,squash,rebase)=merge --before:rule --batch:int=8 --land-minutes:int=10 --author:(person,agent)=person --coauthor? --show-model? --sign --hook-secret --submodules? --lfs? --bisect:check --detection:num --probes:int --auto-revert?",
      eg: ["swarm repo set core --path ~/logbook --base main --remote orbit/logbook --merge squash"],
      about: { base: "Base branch name to branch from", on: "Resources allowed to run checks for this repository", merge: "How to integrate landed changes (merge, squash, or rebase)", before: "Rule required to pass before landing", batch: "Maximum changes to test together in one landing batch",
        bisect: "Select an approved free regression check for finding a broken landing",
        detection: "Minimum probability that an independent run catches the regression",
        probes: "Maximum number of fresh runs per diagnosis", "auto-revert": "Queue a checked undo only after an independent passing inverse" },
      say: "bind a zone to a local Git repository and its landing policy", waits: true, run: set },
    "repo.get": { at: "zone", right: "see", args: "<id:task> <folder:local>",
      eg: ["swarm repo get T12 ~/review-T12"],
      say: "export a standalone copy into a new folder", waits: true, run: get },
    "repo.pull": { at: "zone", right: "work", far: act => !!act.head, args: "<id:task> --draft? --title:text",
      eg: ["swarm repo pull T12 --draft"],
      say: "open or update a pull request", waits: true, async run(...args) { return pull(...args); } },
    "repo.issue": { at: "zone", right: "work", far: act => Object.hasOwn(act, "verdict"), args: "[n:int] --zone:zone --repo --task:task --title:text",
      eg: ["swarm repo issue 14 --zone core"],
      say: "link an issue to a task, or import an issue", waits: true, run: issue },
    "repo.land": { at: "zone", right: "lead", args: "<id:task> <why:text...>",
      eg: ["swarm repo land T12 \"checks green after rebase\""],
      say: "requeue a task for mandatory checks", may: "chief", run: begin },
    "repo.revert": { at: "zone", right: "lead", args: "<id:task> <why:text...>",
      eg: ["swarm repo revert T12 \"p95 regression on main\""],
      say: "submit a checked reversal of a landed task", may: "chief", waits: true,
      async run(hub, args, caller) { return reverse(hub, { ...args, by: caller.name, commit: caller.commit }); } },
    "repo.hold": { at: "zone", right: "lead", args: "<zone:zone> --repo <why:text...>",
      eg: ["swarm repo hold core \"release freeze\""],
      say: "freeze this repository's landing queue", may: "chief", run: freeze },
    "repo.free": { at: "zone", right: "lead", args: "<zone:zone> --repo",
      eg: ["swarm repo free core"],
      say: "resume a healthy landing queue", may: "chief", run: freeze },
  },
  start, stop,
};
