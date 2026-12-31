import { fail } from "../../core/answer.mjs";
import { localId } from "./workplace.mjs";

function visible(hub, view, zone) {
  if (hub.access) return hub.access.all || (hub.access.reach.get(zone) ?? 0) > 0;
  return Boolean(view.owner || view.zone === zone);
}

function project(hub, row, view) {
  const { sign_key, hook_secret, ...config } = row;
  const local = hub.tables.repo_local?.get(row.id);
  const admin = hub.access ? hub.access.human && (hub.access.all || hub.access.reach.get(row.zone) >= 5) : view.owner;
  const branches = hub.tables.branch.all("WHERE repo=? AND state!='deleted' ORDER BY updated DESC LIMIT 60", row.id);
  const count = hub.tables.landing.count("repo=? AND ended IS NULL", row.id);
  return { ...config, branches, count, trunk: "swarm/" + row.base,
    ...(admin && { user_path: local?.user_path, into_state: local?.into_state ?? null }),
    ...(local?.delivered && { delivered: local.delivered, hint: "git merge --ff-only refs/swarm/" + row.base }) };
}

function list(table) {
  return (hub, args = {}, view) => {
    const clauses = ["era IS ?"], values = [args.period ?? null];
    for (const field of ["zone", "repo", "state", "task"]) if (args[field]) {
      clauses.push(field === "repo" && !args.zone && !args.repo.includes("/") ? "repo IN (SELECT id FROM repo WHERE name=?)" : field + "=?");
      values.push(field === "repo" && args.zone ? localId(args.zone, args.repo) : args[field]);
    }
    if (args.page) { // the last row of the page before
      clauses.push(`(at,id) < (SELECT at,id FROM ${table} WHERE id=?)`);
      values.push(args.page);
    }
    clauses.push("at>=? AND at<?");
    values.push(args.since ?? args.from ?? 0, Math.min(args.until ?? args.to ?? Number.MAX_SAFE_INTEGER, args.before ?? Number.MAX_SAFE_INTEGER));
    const size = Math.max(1, Math.min(Number(args.limit) || 60, 300));
    const entries = hub.tables[table].all("WHERE " + clauses.join(" AND ") + " ORDER BY at DESC, id DESC LIMIT ?", ...values, size);
    return entries.filter(row => visible(hub, view, row.zone)).map(row => {
      if (table === "landing") {
        const { id, state, repo, trunk, at, ended, why, culprit } = row;
        const tasks = hub.tables.landing_item.all("WHERE landing=? ORDER BY seq", id).map(i => i.task);
        return { id, state, repo, trunk, tasks, at, ended, why, culprit, elapsed: (ended ?? hub.now()) - at };
      }
      return row.held ? { ...row, title: null, body_digest: null } : row;
    });
  };
}

function describeRepo(r, lang) {
  const zh = lang === "zh";
  const lines = [zh
    ? `${r.id}  分区 ${r.zone}  跟踪 ${r.base}（${r.trunk_state}）`
    : `${r.id}  zone ${r.zone}  tracks ${r.base} (${r.trunk_state})`];
  if (r.user_path) lines.push((zh ? "  路径: " : "  path: ") + r.user_path);
  const delivered = r.delivered ? (zh ? `（已送达 ${r.delivered.slice(0, 7)}）` : ` (delivered ${r.delivered.slice(0, 7)})`) : "";
  lines.push((zh ? "  目标引用: refs/" : "  ref: refs/") + r.trunk + delivered);
  if (r.local_into) {
    const merge = r.hint ?? "git merge --ff-only refs/" + r.trunk;
    const status = r.into_state === "checked_out"
      ? (zh ? `当前已检出，未自动推进；请运行 ${merge}` : `checked out, not advanced; run ${merge}`)
      : r.into_state === "diverged"
        ? (zh ? `已分叉，未自动推进；请手动与 refs/${r.trunk} 合并` : `diverged, not advanced; reconcile with refs/${r.trunk}`)
        : r.into_state === "missing"
          ? (zh ? "本地分支不存在，未自动推进" : "local branch missing, not advanced")
          : r.into_state === "advanced"
            ? (zh ? "已自动快进" : "advanced")
            : (zh ? "未检出时自动快进" : "fast-forwards when not checked out");
    lines.push((zh ? "  本地合入: " : "  into: ") + r.local_into + (zh ? "（" + status + "）" : " (" + status + ")"));
  } else if (r.hint) {
    lines.push((zh ? "  合并命令: " : "  merge: ") + r.hint);
  }
  if (r.remote) lines.push((zh ? "  远端: " : "  remote: ") + r.remote + (r.pulls && r.pulls !== "none" ? ` (pulls: ${r.pulls})` : ""));
  if (r.branches?.length) {
    const list = r.branches.slice(0, 8).map(b => `${b.name} (${b.state})`).join(", ");
    lines.push((zh ? "  分支: " : "  branches: ") + list + (r.branches.length > 8 ? ` +${r.branches.length - 8}` : ""));
  }
  return lines.join("\n");
}

export const reads = {
  repos: { right: "see", args: "--zone:zone --repo", command: "repo.show",
    words: (rows, lang) => {
      const list = Array.isArray(rows) ? rows : rows ? [rows] : [];
      if (!list.length) return lang === "zh" ? "未配置代码库。" : "No repository is configured.";
      return list.map(r => describeRepo(r, lang)).join("\n\n");
    },
    say: "Show the configured repository and branches", eg: ["swarm repo show --zone core"], run(hub, args, view) {
    const bindings = args.zone ? hub.tables.repo.all("WHERE zone=?", args.zone) : hub.tables.repo.all();
    return bindings.filter(r => visible(hub, view, r.zone) && (!args.repo || r.id === localId(r.zone, args.repo)))
      .map(r => project(hub, r, view));
  } },
  landings: { right: "see", args: "FILTERS --repo --state:(joining,gating,checking,isolating,moving,pushing,landed,split,failed,superseded)", command: "landing.list",
    say: "List landing batches", eg: ["swarm landing list --zone core"], run: list("landing") },
  landing: { right: "see", args: "<id:int>", command: "landing.show",
    say: "Show the verified commits in a landing", eg: ["swarm landing show 1"], run(hub, args, view) {
    const row = hub.tables.landing.get(args.id);
    if (!row || !visible(hub, view, row.zone)) fail("missing", "No such landing. Use swarm landing list to choose a visible landing.");
    const { journal, ...data } = row;
    return { ...data, items: hub.tables.landing_item.all("WHERE landing=? ORDER BY seq", args.id) };
  } },
  pulls: { right: "see", args: "FILTERS --repo --task:task --state:(draft,open,merged,closed)", command: "pull.list",
    say: "List linked pull requests", eg: ["swarm pull list --zone core"], run: list("pull") },
  issues: { right: "see", args: "FILTERS --repo --task:task --state:(open,closed)", command: "issue.list",
    say: "List linked issues", eg: ["swarm issue list --zone core"], run: list("issue") },
};

export const rows = {
  pull(hub, id, view) {
    const row = hub.tables.pull.get(id);
    if (row && visible(hub, view, row.zone)) return row.held ? { ...row, title: null } : row;
  },
};
