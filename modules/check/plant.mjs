import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { checkOf, definition } from "./registry.mjs";
import { digest, sheet } from "./sheet.mjs";
import { covered } from "./honest.mjs";

const swap = { ">=": "<", "<=": ">", ">": "<=", "<": ">=", "==": "!=", "!=": "==", "===": "!==", "!==": "===",
  true: "false", false: "true", "&&": "||", "||": "&&", and: "or", or: "and", "+ 1": "" };

export function faults(file, text, added, limit = 10) {
  const lines = text.split("\n"), changes = [];
  for (const line of added ?? lines.keys().map(i => i + 1)) {
    if (changes.length >= Math.min(10, limit)) break;
    const index = line - 1, source = lines[index];
    if (!source || /^\s*(?:#|\/\/)/.test(source)) continue;
    const changed = source.replace(/===|!==|>=|<=|==|!=|>|<|&&|\|\||\b(?:true|false|and|or)\b|\+ 1\b/, word => swap[word]);
    const value = changed === source ? source.replace(/\breturn\s+[^;]+/, "return") : changed;
    if (value !== source) changes.push({ file, line, text: lines.with(index, value).join("\n") });
  }
  return changes;
}

export async function plant(hub, { check, subject, changes, budget = 600000 }, signal) {
  if (check.needs.dollars > 0) throw Error("No planted faults for a paid check");
  const started = hub.now(), missed = [];
  let found = 0, dead = 0, probe;
  for (const { file, line, text } of changes) {
    signal?.throwIfAborted();
    if (hub.now() - started >= budget) break;
    const commit = await hub.modules.repo.patched(hub, { zone: check.zone, repo: subject.repo, commit: subject.commit, file, text });
    const remaining = budget - (hub.now() - started);
    if (remaining <= 0) break;
    const args = { ...check, check: check.id, times: 1, subject: { ...subject, commit, tree: undefined, change: undefined },
      needs: { ...check.needs, minutes: Math.min(remaining / 60000, 3 * check.needs.minutes) }, about: "check/" + check.id, origin: 0 };
    const result = await hub.modules.run.job(hub, args, { signal });
    const ran = !/(?:^|:)(?:tests|junit)(?:@|$)/.test(check.read) || result.facts?.failed > 0 || result.facts?.passed > 0;
    if (!ran || !["passed", "failed"].includes(result.state)) ++dead;
    else if (result.state === "failed") {
      ++found;
      probe ??= { repo: subject.repo, commit, file, line };
    }
    else missed.push(file + ":" + line);
  }
  return { found, dead, missed, probe, strength: found + missed.length ? found / (found + missed.length) : null };
}

async function changesIn(hub, check, subject, limit, added) {
  const paths = added ? Object.keys(added) : check.covers;
  if (!paths?.length || !subject.commit) throw Error("Choose the covered source files");
  const place = await hub.modules.repo.place(hub, { zone: check.zone, repo: subject.repo, commit: subject.commit, reads: paths, role: "verify" });
  const changes = [];
  try {
    const root = await realpath(place.cwd);
    const toRead = [...paths];
    for (let n = 0; n < toRead.length && n < 100 && changes.length < limit; ++n) {
      const file = toRead[n], path = await realpath(resolve(root, file));
      if (!path.startsWith(root + sep)) throw Error("Outside the check export");
      const info = await stat(path);
      if (info.isDirectory()) {
        for (const child of await readdir(path)) toRead.push(file.replace(/\/$/, "") + "/" + child);
      } else if (info.isFile() && info.size <= 1024 * 1024) {
        const text = await readFile(path, "utf8");
        if (!text.includes("\0")) changes.push(...faults(file, text, added?.[file], limit - changes.length));
      }
    }
  } finally { await place.drop(); }
  return changes;
}

const unpaid = c => c.state === "on" && c.allowed?.digest === digest(definition(c)) && !(c.needs.dollars > 0);

export function challenge(hub, check, subject, seconds) {
  if (!unpaid(check) || !check.made || !(seconds > 0) || subject.kind !== "tree") return;
  const task = hub.modules.task.resolve(hub, check.made.slice(5));
  const { base, repo } = task.spec?.subject ?? {};
  if (!base || repo !== subject.repo || task.zone !== check.zone || task.spec.private) return;
  const data = { id: check.id, version: check.version, subject: { ...subject, base }, faults: 10,
    usual: seconds, budget: Math.min(600000, 5000 * seconds) };
  hub.order("check.plant", { key: digest(data), ref: "check/" + check.id, data });
}

export function probe(hub, p, a, result) {
  if (p.kind !== "real" || p.sheet.private || a.how !== "agent" || !a.class || result === "unknown") return;
  const every = hub.setting("probe");
  if (!Number.isSafeInteger(every) || every <= 0) return;
  const n = hub.tables.verdict.count(`class=? AND zone=? AND how='agent' AND took IS NULL AND own=0 AND void IS NULL
    AND why IS NOT 'thin' AND result!='unknown' AND proof IN (SELECT id FROM proof WHERE kind='real')`, a.class, p.zone);
  if (!n || n % every) return;
  const tester = hub.tables.session.get(a.agent);
  if (!tester || (tester.person ?? "user") !== p.person || tester.ended != null) return;
  const c = hub.tables.checks.all("WHERE zone=? AND person=? AND state='on' AND faults IS NOT NULL ORDER BY id DESC", p.zone, p.person)
    .find(row => row.faults.probe && row.by !== a.agent && unpaid(row));
  if (!c) return;
  const { repo, commit, file, line } = c.faults.probe;
  const assignment = { agent: a.agent, family: a.family, class: a.class, person: p.person, epoch: a.epoch };
  const id = hub.modules.check.startProof(hub, { zone: p.zone, kind: "probe", person: p.person, private: true,
    subject: { kind: "tree", repo, commit }, participants: [c.by], by: "hub", about: "check/" + c.id,
    sheet: sheet(hub, ["correct: The change preserves the behaviour checked by " + c.name]),
    planted: { file, line, assignment }, trigger: digest({ proof: p.id, invite: a.invite, n }) });
  hub.modules.message.tell(hub, a.agent, "Check P" + id + ": does the change preserve the expected behaviour?", { zone: p.zone });
}

export const planting = {
  died: "leave", limit: "10m", tries: [],
  async run(hub, { data }, signal) {
    const { id, subject, faults, budget, usual } = data;
    const check = checkOf(hub, id);
    if (check.version !== data.version || !unpaid(check)) throw Error("No approved unpaid check");
    let added;
    if (usual) {
      const diff = await hub.modules.repo.changes(hub, { ...subject, zone: check.zone });
      added = Object.fromEntries(diff.filter(c => c.added.length && !covered(check.code ?? [], c.path) &&
        (!check.covers?.length || covered(check.covers, c.path))).map(c => [c.path, c.added]));
      if (!Object.keys(added).length) return { found: 0, dead: 0, missed: [], strength: null };
      check.needs = { ...check.needs, minutes: usual / 60 };
    }
    const changes = await changesIn(hub, check, subject, faults, added);
    return plant(hub, { check: { ...check, person: data.person ?? check.person }, subject, changes, budget }, signal);
  },
  done(hub, { data }, result) {
    const row = checkOf(hub, data.id);
    if (row.version !== data.version || !unpaid(row)) return;
    if (data.person && data.person !== row.person) {
      const { probe, ...figures } = result;
      return figures;
    }
    hub.tables.checks.set(row.id, { strength: result.strength, faults: result });
    if (result.strength < 0.5 && result.found + result.missed.length >= 8) {
      if (row.by && row.by !== "hub") hub.modules.message.tell(hub, row.by,
        "C" + row.id + " missed changes at " + result.missed.join(", "), { zone: row.zone });
      hub.emit("check.weak", { zone: row.zone, ref: "check/" + row.id, by: "hub",
        data: { name: row.name, found: result.found, missed: result.missed.length, places: result.missed } });
    }
    const { probe, ...figures } = result;
    return figures;
  }
};
