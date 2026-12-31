// The repositories of the trial swarms, as GitHub and the hub's own gate would have left them: one with a sound main line, one whose main line fails, one that somebody holds.
const M = 60_000, HOUR = 60 * M;
const OUTSIDE = [["Search finds nothing in a vault on a network drive", "open", "ferry-reader"], ["The list of results is empty after an update", "closed", "tide-table"]];
const PULLS = [["Read scanned pages from the right side", "open", { ci: false, failed: 2 }, 0, 0], ["Keep the index right when two devices write at once", "open", { ci: true, failed: 0 }, 2, 0], ["搜索结果按最近打开排序", "open", { ci: null, failed: 0 }, 0, 1],
  ["Say how far the first index is", "draft", null, 0, 0], ["Skip what the vault ignores", "merged", { ci: true, failed: 0 }, 1, 0], ["Highlight what was found", "closed", { ci: false, failed: 1 }, 0, 1]];
const slug = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "change";

/** Puts them on the board of HUB for the first three of ZONES at the time REAL: branches for what is being worked on, and for what is done the batches in which it joined. */
export function repositories(hub, { zones, real }) {
  const { repo, branch, landing, landing_item: item, pull, issue, task } = hub.tables, sha = (n) => (n * 2654435761 >>> 0).toString(16).padStart(8, "0").repeat(5);
  zones.slice(0, 3).forEach(([zone], z) => {
    const id = zone + "/default", remote = z === 1 ? undefined : "harbour/" + ["search", "", "guide"][z], works = task.all("WHERE zone=? AND kind NOT IN ('request','module','decision') ORDER BY number DESC", zone), tip = sha(z + 1);
    repo.put({ id, zone, name: "default", store_id: "trial-" + zone, base: "main", remote, remote_host: remote && "github.com", pulls: remote ? "open" : "none", trunk_tip: tip, updated: real - (4 + 9 * z) * M,
      ...[{ trunk_state: "green" }, { trunk_state: "red", trunk_why: "Two failed checks on the same tip" }, { trunk_state: "held", trunk_why: "The guide is being printed; what joins now would be missing in it" }][z] });
    works.filter((one) => ["doing", "verify", "landing"].includes(one.state)).slice(0, 6).forEach((one, i) => {
      const name = "swarm/T" + one.number + "-" + slug(one.title);
      branch.put({ id: id + ":" + name, repo: id, name, zone, task: one.id, base: "main", base_sha: tip, head: sha(10 * z + i + 7), ahead: 1 + i, behind: (3 * i) % 7, conflict: z === 0 && i === 1 ? ["modules/index.mjs", "web/list.js"] : null, state: one.state === "doing" ? "open" : one.state === "verify" ? "handed" : "landing", updated: real - (2 + 11 * i) * M });
    });
    branch.put({ id: id + ":try-another-font", repo: id, name: "try-another-font", zone, base: "main", base_sha: tip, head: sha(z + 90), ahead: 2, behind: 14, swarm_owned: 0, state: "open", updated: real - 26 * HOUR });
    const done = works.filter((one) => one.state === "done"), batches = Array.from({ length: Math.min(9, Math.ceil(done.length / 2)) }, (_, i) => done.slice(2 * i, 2 * i + 1 + (i % 2)));
    batches.reverse().forEach((batch, i) => {
      const how = i === batches.length - 1 && z === 0 ? { state: "checking" } : i === 3 ? { state: "failed", why: "gate_blocked" } : i === 5 ? { state: "split", culprit: batch[0]?.id } : { state: "landed" }, at = real - (batches.length - i) * 47 * M;
      if (!batch.length) return;
      const made = landing.add({ at, zone, repo: id, store_id: "trial-" + zone, trunk: "swarm/main", tip, ...how, ended: how.state === "checking" ? null : at + (2 + i) * M });
      batch.forEach((one, seq) => item.put({ id: made + ":" + seq, landing: made, seq, task: one.id, zone, branch: "swarm/T" + one.number, head: sha(made * 7 + seq), merge_mode: "merge", state: how.state, at }));
    });
    if (!remote) return;
    const url = "https://github.com/" + remote;
    (z ? [["Print the guide in large type", "open", { ci: null, failed: 0 }, 1, 0]] : PULLS).forEach(([title, state, checks, approved, refused], i) => pull.put({ id: id + "#" + (41 - i), repo: id, zone, number: 41 - i, task: works[i]?.id, branch: "swarm/" + slug(title), base: "main", head: sha(i + 30), title, state, checks, approved, refused, url: url + "/pull/" + (41 - i), at: real - (1 + 5 * i) * HOUR }));
    if (!z) OUTSIDE.forEach(([title, state, author], i) => issue.put({ id: id + "!" + (17 - i), repo: id, zone, number: 17 - i, title, author, state, url: url + "/issues/" + (17 - i), at: real - (3 + 20 * i) * HOUR }));
  });
}
