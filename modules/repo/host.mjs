import { purpose } from "../../core/secret.mjs";
import { canDelete } from "./clean.mjs";
import { github, requiredChecks, signInRequired } from "./forge.mjs";
import { ancestor, branch, git as run, oid } from "./git.mjs";
import { inLine } from "./provenance.mjs";
import { storeOf, transport } from "./workplace.mjs";
import { wire } from "./wire.mjs";

export { purpose };

async function protectedMerge(row, intent, { request, store, git }, tip, state) {
  const refused = { tip, status: "refused", gated: false };
  const pending = { tip, status: state ? "unknown" : "absent", gated: false };
  const item = intent.groups.flat()[0];
  if (intent.groups.flat().length !== 1 || !Number.isSafeInteger(intent.pull) || intent.pull <= 0) return refused;
  const result = await request("pulls/" + intent.pull), pr = result.data;
  if (result.status !== 200) return { tip, status: "unknown" };
  if (pr.number !== intent.pull || pr.base?.repo?.full_name !== row.remote || pr.head?.repo?.full_name !== row.remote ||
      pr.head.sha !== item.head || pr.head.ref !== item.branch || pr.base.ref !== row.base) return refused;
  const shape = async commit => run(store.dir, ["show", "-s", "--format=%T %P", oid(commit)]);
  const parents = intent.tree + " " + intent.tip;
  if (pr.merged) {
    if (!["sending", "uncertain", "done"].includes(state)) return { tip, status: "unknown" };
    const actual = oid(pr.merge_commit_sha);
    if (!await inLine(store.dir, tip, intent.tip, actual)) return { tip, status: "unknown" };
    const expected = item.merge_mode === "merge" ? parents + " " + item.head : parents;
    if (await shape(actual) !== expected) return { tip, status: "unknown" };
    return { tip, actual, status: "confirmed", gated: true, base: intent.tip, head: item.head, trunk: row.base,
      pull: pr.number, repo: row.id };
  }
  if (tip !== intent.tip || pr.base.sha !== tip || pr.state !== "open" || state === "refused") return refused;
  if (state) return pending;
  const rules = await request("branches/" + encodeURIComponent(row.base) + "/protection");
  const required = rules.data?.required_status_checks;
  if (rules.status !== 200 || !rules.data.enforce_admins?.enabled || required?.strict !== true) return pending;
  if (pr.draft || pr.mergeable !== true || pr.mergeable_state !== "clean" || !pr.merge_commit_sha ||
    !await ancestor(store.dir, tip, item.head) || !await requiredChecks(request, item.head, required)) return pending;
  if (item.merge_mode === "rebase" && await shape(item.head) !== parents) return pending;
  const virtual = await git.read("pull/" + intent.pull + "/merge", null, pr.merge_commit_sha);
  if (await shape(virtual) !== parents + " " + item.head) return pending;
  return { tip, status: "absent", strict: true, gated: true };
}

export function credentialHost(hub, member = hub.modules.member, endpoint) {
  if (endpoint && (member === hub.modules.member || !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint))) throw new Error("Untrusted forge endpoint");
  async function secret(secretName, use) {
    if (!member?.getSecret) throw new Error("The credential host needs secret-use authorization");
    const value = await member.getSecret(hub, { secretName, ...use, person: "user" });
    if (!value) throw signInRequired();
    return value;
  }
  function access(row) {
    const config = hub.tables.repo.get(row.id);
    if (!config || row.remote_host !== (hub.ledger?.id ?? "here") || config.remote_host !== row.remote_host ||
      config.remote !== row.remote || config.zone !== row.zone || config.base !== row.base) {
      throw new Error("This machine is not the repository credential host");
    }
    const store = storeOf(hub, config);
    const token = async () => {
      try { return await secret("github", purpose(config, "github")); }
      catch (error) {
        if (error.status === 401 || error.status === 403 || error.code === "KEYCHAIN_UNAVAILABLE") throw signInRequired();
        throw error;
      }
    };
    const request = github(config.remote, { endpoint, now: hub.now, signal: hub.signal, authorize: async () => "Bearer " + await token() });
    const url = (endpoint ?? "https://github.com") + "/" + config.remote + ".git";
    return { store, request, git: wire(store, { url, token, signal: hub.signal }) };
  }
  return {
    webhook: secret,
    request: (path, args, row) => access(row).request(path, args),
    approve({ repo, task, ...request }) {
      const row = hub.tables.repo.get(repo);
      access(row);
      return transport(hub, row, task && hub.tables.task.get(task)).policy.approve(request);
    },
    fetch: row => access(row).git.read("heads/" + branch(row.base)),
    async fork(row, number, head) {
      if (!Number.isSafeInteger(number) || number <= 0) throw new Error("Invalid fork pull request");
      return access(row).git.read("pull/" + number + "/head", "refs/swarm/fork/PR-" + number, oid(head));
    },
    async branch(row, data) {
      if (data.branch === row.base || data.base !== row.base) throw new Error("Cannot publish a task to the target branch");
      const { git, request } = access(row), name = branch(data.branch);
      const path = "branches/" + encodeURIComponent(name);
      const repo = await request("");
      if (repo.status !== 200 || !repo.data.default_branch || repo.data.default_branch === name) throw new Error("Refusing the default branch");
      const result = await git.write(name, data.expected_sha, oid(data.head), oid(data.base_sha));
      if (result.status !== 200) throw new Error("The remote task branch changed");
      const actual = await request(path);
      return actual.status === 200 && actual.data.name === name ? actual.data.commit.sha : null;
    },
    async remove(row, local) {
      if (local.name === row.base || !local.swarm_owned || local.fork || local.state !== "landed") return false;
      const { request, git } = access(row);
      const name = branch(local.name);
      const [repo, current] = await Promise.all([request(""), request("branches/" + encodeURIComponent(name))]);
      if (repo.status !== 200 || current.status !== 200 || !repo.data.default_branch || current.data.name !== name ||
        current.data.protected !== false || !canDelete(local, { conditional: true, default: repo.data.default_branch, head: current.data.commit?.sha })) return false;
      return (await git.write(name, local.remote_head, null)).status === 200;
    },
    async advance(row, intent) {
      if (intent.repo !== row.id || intent.trunk !== row.base || intent.tip !== intent.expected_sha || Boolean(row.protected) !== Boolean(intent.protected)) {
        throw new Error("Remote publication policy changed");
      }
      const client = access(row);
      if (row.protected) {
        const tip = await client.git.read("heads/" + branch(row.base));
        const gate = await protectedMerge(row, intent, client, tip);
        if (!gate.gated || gate.status !== "absent") return { status: 409 };
        const item = intent.groups[0][0];
        const reply = await client.request("pulls/" + intent.pull + "/merge",
          { method: "PUT", body: { sha: item.head, merge_method: item.merge_mode } });
        return reply.status === 200 && !reply.data?.merged ? { status: 409 } : reply;
      }
      return client.git.write(row.base, oid(intent.tip), oid(intent.made), intent.tip);
    },
    async confirm(row, intent, state) {
      const client = access(row), { git, store } = client, tip = await git.read("heads/" + branch(row.base));
      if (row.protected) return protectedMerge(row, intent, client, tip, state);
      if (await inLine(store.dir, tip, intent.tip, intent.made)) return { tip, status: "confirmed" };
      if (tip !== intent.tip || state === "refused") return { tip, status: "refused" };
      return { tip, status: state ? "unknown" : "absent" };
    }
  };
}
