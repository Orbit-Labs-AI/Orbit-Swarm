import { problemOf } from "../../core/answer.mjs";
import { compile } from "../../core/rule.mjs";

export function requireForge(config, git) {
  if (!config.remote && (git.issue || git.pull && git.pull !== "none" || git.protected)) {
    throw problemOf("state", "Configure a forge remote before requiring pull requests, issues or branch protection");
  }
}

export function beforeRule(source) {
  try {
    return compile(source, { gives: "flag", shape(path) {
      const key = path.join(".");
      if (["ci", "conflict"].includes(key)) return "flag";
      if (["ci.failed", "approved", "refused", "behind"].includes(key)) return "number";
      throw Error("Unknown Git condition: " + key);
    } });
  } catch (error) { throw problemOf("usage", "{why}", { why: error.message }); }
}

export function conditions(task, { branch, pull, issue, landed }) {
  const head = task.head ?? branch?.head;
  const exact = Boolean(head && pull?.head === head && !pull.held && !pull.fork);
  const managed = exact && Boolean(pull.body_hash || pull.comment_head === head);
  const current = landed?.confirmed && landed.head === head;
  const facts = { ci: exact ? { is: pull.checks?.ci ?? undefined, failed: pull.checks?.failed } : undefined,
    approved: exact ? pull.approved : undefined,
    refused: exact ? pull.refused : undefined, behind: branch?.behind, conflict: branch && Boolean(branch.conflict) };
  const required = task.pull && task.pull !== "none";
  const present = !required || managed && (pull.state === "open" || current && pull.state === "merged");
  const rule = !task.before || beforeRule(task.before).run(facts) === true;
  const closed = !task.issue || issue?.number === Number(String(task.issue).replace(/^#/, "")) &&
    issue.state === "closed" && Boolean(issue.closed_commit) && issue.closed_commit === landed?.landed_commit;
  return { before: Boolean(present && rule && !branch?.conflict && (!required || task.pull !== "draft")),
    after: Boolean(current && closed), facts };
}

export function revise(original, fields, evidence, caller) {
  for (const field of Object.keys(fields)) {
    if (!["repo", "branch", "into", "pull", "merge", "before", "issue", "with"].includes(field)) throw problemOf("usage", "Unknown Git condition");
    if (original[field] != null && fields[field] !== original[field] && !caller.owner && !caller.lead) {
      throw problemOf("right", "Only the owner or lead can revise Git requirements");
    }
  }
  const task = { ...original, ...fields }, { before, after } = conditions(task, evidence);
  return { task, reopen: original.state === "done" && !(before && after), before, after };
}
