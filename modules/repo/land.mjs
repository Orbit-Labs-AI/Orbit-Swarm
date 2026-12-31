import { ancestor, commitTree, git, oid, readRef, update } from "./git.mjs";
import { changed, integrate, mergeTree } from "./store.mjs";
import { bundle, quarantine } from "./bundle.mjs";
import { scan } from "./gate.mjs";
import { author, inLine, message } from "./provenance.mjs";

export async function joinItem(store, base, item, ssh) {
  const { head, base_sha, merge_mode: mode } = item;
  const text = message(item);
  if (mode === "merge" || mode === "squash") {
    return integrate(store, { base, commit: head, squash: mode === "squash", message: text, options: { author: author(item), ssh } });
  }
  if (mode !== "rebase" || !await ancestor(store.dir, base_sha, head)) throw new Error("Invalid replay range");
  const range = await git(store.dir, ["rev-list", "--reverse", "--parents", oid(base_sha) + ".." + oid(head)]);
  const sequence = range.split("\n").map(line => line.split(" "));
  if (sequence.some(row => row.length !== 2)) throw new Error("A non-linear range needs merge or squash");
  let commit = base, tree;
  for (const [i, [sha, parent]] of sequence.entries()) {
    const merged = await mergeTree(store, commit, sha, parent);
    if (merged.conflict) return merged;
    tree = merged.tree;
    const source = await git(store.dir, ["show", "-s", "--format=%an%x00%ae%x00%aI%x00%B", sha]);
    const [name, email, date, original] = source.split("\0");
    const body = original.split("\n").filter(line => !/^\s*(?:Swarm-[\w-]+|Signed-off-by)\s*:/i.test(line)).join("\n");
    const last = i === sequence.length - 1;
    commit = await commitTree(store.dir, tree, [commit], last ? text : body + "\n", {
      author: last && item.author_mode ? { ...author(item), date } : { name, email, date }, ssh });
  }
  return { base, commit, tree, files: await changed(store, base, commit) };
}

export async function assemble(store, tip, units, { policy, ssh } = {}) {
  let made = tip, tree;
  const groups = [], blocked = [], skipped = new Set();
  for (const unit of units) {
    const joined = [];
    let commit = made, failure;
    for (const item of unit) {
      if (item.needs?.some(id => skipped.has(id))) { failure = { why: "dependency" }; break; }
      const part = await joinItem(store, commit, item, ssh);
      if (part.conflict) { failure = { why: "conflict", files: part.conflict }; break; }
      try {
        await scan(store, { base: commit, commit: part.commit }, { ...policy, areas: item.areas, ref: "task/" + item.task, reviewed: [item] });
      } catch (error) {
        if (error.code !== "content") throw error;
        failure = { why: "gate_blocked", detail: error.message, secretLeak: Boolean(error.secretLeak), file: error.file ?? null, pushed: Boolean(error.pushed) };
        break;
      }
      joined.push({ ...item, prefix_commit: part.commit, prefix_tree: part.tree, landed_base: commit, files: part.files });
      commit = part.commit;
    }
    if (failure) {
      blocked.push({ ...failure, unit });
      for (const member of unit) skipped.add(member.task);
    } else {
      made = commit;
      tree = joined.at(-1).prefix_tree;
      groups.push(joined);
    }
  }
  return { made, tree, groups, blocked };
}

export async function undo(store, tip, intervals) {
  let commit = tip;
  for (const { landed_base, landed_commit } of intervals.toReversed()) {
    if (!await inLine(store.dir, tip, landed_base, landed_commit)) throw new Error("Cannot undo an unconfirmed interval");
    const result = await mergeTree(store, commit, landed_base, landed_commit);
    if (result.conflict) return { conflict: result.conflict };
    commit = await commitTree(store.dir, result.tree, [commit], "Undo landed work\n");
  }
  return { commit, files: await changed(store, tip, commit) };
}

export async function intent(store, row, io) {
  const { tip, made, id } = row;
  if (!Number.isSafeInteger(id) || !row.proof || !row.groups.length || made === tip || !await io.valid(row)) {
    throw new Error("Missing or expired landing proof");
  }
  const ref = "refs/swarm/land/" + id;
  const pinned = await readRef(store.dir, ref);
  if (!pinned) await update(store, ref, made);
  else if (pinned !== made) throw new Error("A different landing candidate is already pinned");
  const key = await bundle(store.dir, { base: tip, commit: made, ref }, io);
  await quarantine(store, { base: tip, commit: made, bundle: key }, io, async incoming => {
    if (!await inLine(incoming.dir, made, tip, made)) throw new Error("Unverified landing interval");
  });
  const pending = { ...row, state: row.remote ? "pushing" : "moving", bundle: key };
  await io.persist(pending);
  return pending;
}

async function confirmed(store, row, io, actual, key) {
  const groups = row.groups.map(group => group.map(item => ({ ...item, landed_commit: row.protected ? actual : item.prefix_commit })));
  const landed = { ...row, state: "landed", groups, actual, landed_bundle: key };
  await io.finish(landed);
  return landed;
}

async function competing(store, row, tip) {
  const forward = await ancestor(store.dir, row.tip, tip);
  return { ...row, state: forward ? "superseded" : "diverged", competing: tip };
}

// Never infer publication from the local mirror. An unknown write remains pending until the host reconciles it.
async function publish(store, row, io) {
  let facts = await io.remote(row);
  if (!facts?.tip || facts.status === "unknown") return row;
  if (facts.tip === row.tip && facts.status === "absent") {
    if (row.protected && (!facts.strict || !facts.gated)) return { ...row, state: "held", why: "Exact candidate protection required" };
    if (io.halted?.()) return { ...row, paused: true };
    if (!await io.valid(row)) return { ...row, state: "superseded" };
    await io.push(row);
    facts = await io.remote(row);
  }
  if (!facts?.tip || !["confirmed", "refused"].includes(facts.status)) return row;
  if (facts.status === "refused") return facts.tip === row.tip ? { ...row, state: "held", why: "Remote publication refused", refused: true } : competing(store, row, facts.tip);
  let actual = row.made, key = row.bundle;
  if (row.protected) {
    if (!facts.gated || !facts.actual || facts.head !== row.groups[0][0].head || facts.base !== row.tip ||
        facts.repo !== row.repo || facts.pull !== row.pull || facts.trunk !== row.trunk ||
        await git(store.dir, ["rev-parse", oid(facts.actual) + "^{tree}"]) !== row.tree) return row;
    actual = facts.actual;
  }
  if (!await inLine(store.dir, facts.tip, row.tip, actual)) return row;
  if (actual !== row.made) {
    const ref = "refs/swarm/result/" + row.id;
    if (await readRef(store.dir, ref) !== actual) await update(store, ref, actual);
    key = await bundle(store.dir, { base: row.tip, commit: actual, ref }, io);
  }
  const mirror = await readRef(store.dir, store.ref);
  if (mirror === row.tip) await update(store, store.ref, facts.tip, mirror);
  else if (mirror !== facts.tip) return row;
  return confirmed(store, row, io, actual, key);
}

export async function move(store, row, io) {
  if (io.halted?.()) return { ...row, paused: true };
  if (row.state === "pushing") return publish(store, row, io);
  if (row.state !== "moving") return row;
  const { tip, made } = row;
  let current = await readRef(store.dir, store.ref);
  if (current === tip) {
    if (io.halted?.()) return { ...row, paused: true };
    if (!await io.valid(row)) return { ...row, state: "superseded" };
    try { await update(store, store.ref, made, tip); }
    catch (error) {
      current = await readRef(store.dir, store.ref);
      if (current === tip) throw error;
    }
    current = await readRef(store.dir, store.ref);
  }
  if (!await inLine(store.dir, current, tip, made)) return competing(store, row, current);
  return confirmed(store, row, io, made, row.bundle);
}
