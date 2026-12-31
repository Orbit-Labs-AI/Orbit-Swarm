import { digest, leaves } from "./sheet.mjs";
import { matchesGlob } from "node:path";

const testFile = path => /(?:^|\/)tests?\/|\.(?:spec|test)\./.test(path);

export function control(row) {
  if (row.state === "failed" && row.facts?.failed > 0) return "pass";
  if (row.state === "passed" && row.facts?.passed > 0 && row.facts.failed === 0) return "fail";
  return "unknown";
}

export const covered = (files, path) => files.some(f => path === f || path.startsWith(f.endsWith("/") ? f : f + "/"));
export function protectedChanges(changes, tests = [], support = []) {
  const launcher = /(^|\/)(?:package\.json|Makefile|Cargo\.toml|pyproject\.toml|(?:vitest|jest|playwright|pytest)\.config\.[^/]+|\.github\/workflows\/|\.gitlab-ci\.yml|\.githooks\/|types\/(?:env|check)\/|rubrics\/)|\.(?:lean|dfy|tla|smt2)$/i;
  const dirOf = p => {
    const i = p.lastIndexOf("/");
    return i < 0 ? "" : p.slice(0, i);
  };
  const tlaDirs = new Set(
    [...changes.map(c => c.path), ...tests, ...support]
      .filter(p => typeof p === "string" && /\.tla$/i.test(p))
      .map(dirOf)
  );
  const pairedTlaCfg = p => /\.cfg$/i.test(p) && tlaDirs.has(dirOf(p));
  return changes.filter(({ path, removed, added, created }) => launcher.test(path) || pairedTlaCfg(path) || covered(support, path) ||
    support.some(pattern => matchesGlob(path, pattern)) ||
    ((removed > 0 || !created && Array.isArray(added) && !added.length) && (covered(tests, path) || testFile(path)))).map(c => c.path);
}

export function inspect(hub, p) {
  const { kind, base, commit } = p.subject;
  if (kind !== "tree" || !base || base === commit || p.sheet.only ||
      !(p.kind === "land" || p.kind === "real" && p.about?.startsWith("task/"))) return false;
  const data = { proof: p.id, input: p.input };
  hub.tables.proof.set(p.id, { sheet: { ...p.sheet, inspection: { waiting: true } } });
  hub.order("check.inspect", { data, key: digest(data), ref: "proof/" + p.id });
  return true;
}

async function inspectTree(hub, { data }) {
  const p = hub.tables.proof.get(data.proof);
  if (!p || p.ended != null || p.input !== data.input) return {};
  const { repo, commit, base } = p.subject, zone = p.zone;
  const changes = await hub.modules.repo.changes(hub, { zone, repo, commit, base });
  const commands = leaves(p.sheet).filter(c => c.command);
  const definitions = hub.tables.checks.all("WHERE zone=? AND state IN ('on','aside')", zone);
  const code = [...(p.sheet.code ?? []), ...[...commands, ...definitions].flatMap(c => c.code ?? [])];
  const support = new Set();
  for (const env of new Set([...commands, ...definitions].map(c => c.env))) {
    const declaration = hub.modules.env.environment(hub, env, zone);
    for (const pattern of declaration.from ?? []) support.add(pattern);
    for (const command of declaration.setup ?? []) for (const { path } of changes)
      if (command.includes(path)) support.add(path);
  }
  const paths = protectedChanges(changes, code, [...support]);
  const tests = changes.map(c => c.path).filter(path => covered(code, path) || testFile(path));
  const restored = paths.length && commands.length ? await hub.modules.repo.only(hub, { zone, repo, base: commit, from: base, paths }) : null;
  return { paths, tests, restored };
}

function inspected(hub, { data }, inspection) {
  const p = hub.tables.proof.get(data.proof);
  if (!p || p.ended != null || p.input !== data.input || !p.sheet.inspection?.waiting) return;
  const s = { ...p.sheet, inspection };
  if (inspection.paths?.length) {
    const text = "The test edits preserve the previous checks";
    s.gates = [...s.gates ?? [], { name: "tests_changed", text, by: "agent", system: true, must: true, weight: 0,
      digest: digest({ text, paths: inspection.paths, input: p.input }) }];
  }
  hub.tables.proof.set(p.id, { sheet: s });
  hub.modules.check.decide(hub, p.id);
}

export const inspection = { run: inspectTree, done: inspected, died: "repeat", tries: [], limit: "1m",
  failed(hub, job, error) { inspected(hub, job, { problem: error.message }); } };

export async function firstFails(hub, p, c, run) {
  const check = c.check && hub.tables.checks.get(c.check);
  const paths = check?.code ?? c.code ?? p.sheet.code ?? p.sheet.inspection?.tests;
  if (!paths?.length || !p.subject.base || c.needs?.dollars > 0 || !/(?:^|:)(?:tests|junit)(?:@|$)/.test(c.read)) return "unknown";
  const { repo, base, commit: from } = p.subject;
  const commit = await hub.modules.repo.only(hub, { zone: p.zone, repo, base, from, paths });
  const row = await run({ ...p.subject, commit, tree: undefined, change: undefined }, "first");
  return control(row);
}
