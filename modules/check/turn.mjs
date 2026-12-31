import { randomUUID } from "node:crypto";
import { receive } from "../task/save.mjs";
import { fail } from "../../core/answer.mjs";
import { need, through } from "../../core/rights.mjs";
import { advance, checkOf, definition, registerTask, report, touched, watchCode, zoneHome } from "./registry.mjs";
import { figures, retry } from "./steady.mjs";
import { digest, sheet, leaves, registered } from "./sheet.mjs";
import { rated } from "./worth.mjs";
import { challenge } from "./plant.mjs";
import { old, rubrics } from "./rubric.mjs";

export const taskFor = (hub, word) => hub.handles.get("task").find(hub, word);

function subjectOf(hub, c, caller) {
  if (!c.covers?.length && c.every && c.valid) return { kind: "world" };
  const window = caller ? through(hub, caller) : hub;
  const repos = window.read("repos", { zone: c.zone });
  const row = repos.length === 1 ? repos[0] : repos.find(r => r.name === "default");
  if (!row && repos.length > 1) fail("state", "Several repositories are bound here. Bind one as default for zone checks.");
  if (!row?.trunk_tip) fail("state", "No repository for this check");
  return { kind: "tree", repo: row.id, commit: row.trunk_tip };
}
function startCheck(hub, c, subject, kind, trigger, caller, on) {
  if (!c.allowed || c.allowed.digest !== digest(definition(c)) || c.state === "off" || c.state === "ahead") fail("state", "This check needs approval");
  if (c.needs.dollars > 0 && kind !== "look") fail("state", "Approve and book a paid execution individually");
  const { id, needs } = c;
  const line = { ...registered(c), weight: 1, must: true };
  if (on) line.needs = { ...needs, on };
  const s = { conditions: [line], pass: "must", until: null, wants: [] };
  const tainted = Boolean(caller?.origin?.n || caller?.origin?.incomplete);
  const pinned = tainted ? { ...subject, origin: 0 } : subject;
  return hub.modules.check.startProof(hub, { subject: pinned, kind, trigger, about: "check/" + id, by: caller?.name ?? "hub", zone: c.zone,
    person: caller ? caller.person ?? caller.name : c.person,
    sheet: { ...s, digest: digest(s) } });
}

export function trial(hub, row, current, nonce) {
  if (row.pending?.waiting || row.state === "ahead") return [];
  const c = row.pending?.allowed ? { ...row.pending.definition, allowed: row.pending.allowed, state: "new", id: row.id } : row;
  if (c.state !== "new" || !c.allowed || c.needs.dollars > 0) return [];
  const subject = current ?? subjectOf(hub, c);
  const tag = "trial/" + (c.allowed.grant ?? c.allowed.digest) + (nonce ? "/" + nonce : "");
  return Array.from({ length: 3 }, (_, i) => startCheck(hub, c, subject, "trial", tag + "/" + i));
}

function document(hub, path, rubric, caller, kind, trigger) {
  const entry = hub.modules.context.read(hub, path, caller);
  const zone = entry.path.split(":", 1)[0];
  need(hub, caller, "work", zone);
  const subject = { kind: "entry", entry: entry.id, place: entry.path, version: entry.version, digest: entry.digest, origin: entry.origin };
  const s = sheet(hub, ["rubric: " + rubric], { zone, caller });
  if (leaves(s).some(c => c.command)) fail("usage", "A document judgement needs a non-executable rubric");
  return hub.modules.check.startProof(hub, { subject, sheet: s, zone, kind, trigger, about: "file/" + entry.path,
    person: caller.person, by: caller.name, participants: [entry.by].filter(Boolean), private: !!entry.private });
}

const targets = args => Array.isArray(args.what) ? args.what : [args.what];
const stamp = t => digest([t.id, t.zone, t.owner, t.given?.work, t.round, t.branch, t.spec?.sheet?.digest, t.state]);

async function previews(hub, args, caller) {
  const verified = new Map();
  for (const what of targets(args)) {
    if (/^C\d+$/.test(what)) continue;
    const t = taskFor(hub, what);
    if (!t || t.state !== "doing" || !t.spec?.sheet || t.owner !== caller.name || verified.has(t.id)) continue;
    need(hub, caller, "work", t.zone);
    if (caller.dry || !t.given?.work || t.private && t.person !== caller.person) continue;
    const place = hub.tables.place.first("WHERE task=? AND session=? AND role='work' AND state='active' ORDER BY created DESC", t.id, caller.name);
    if (!place) continue;
    const receipt = await receive(hub, t, {}, { ...caller, cwd: place.cwd }, { preview: true });
    if (receipt) verified.set(t.id, { stamp: stamp(t), subject: receipt.subject });
  }
  return verified;
}

export function run(hub, args, caller, verified) {
  const ids = [], trigger = args.again ? randomUUID() : undefined;
  for (const what of targets(args)) {
    if (/^C\d+$/.test(what)) {
      const c = checkOf(hub, what);
      need(hub, caller, "work", c.zone);
      const untainted = !caller?.origin?.n && !caller?.origin?.incomplete;
      const runKind = c.state === "new" && !c.pending && !(c.needs.dollars > 0) && untainted &&
        (!caller || (caller.person ?? caller.name) === c.person) ? "trial" : "look";
      ids.push(startCheck(hub, c, subjectOf(hub, c, caller), runKind, trigger, caller, args.on));
    } else {
      const t = taskFor(hub, what);
      if (!t) {
        if (!args.with) fail("usage", "Choose a rubric with --with");
        ids.push(document(hub, what, args.with, caller, "real", trigger));
        continue;
      }
      need(hub, caller, "work", t.zone);
      const preview = verified?.get(t.id);
      const subject = preview ? preview.stamp === stamp(t) && preview.subject : t.state !== "doing" && t.spec?.subject;
      if (!subject || !t.spec.sheet || t.private && t.person !== caller.person) fail("state", "No submitted subject");
      ids.push(hub.modules.check.startProof(hub, { subject, sheet: t.spec.sheet, zone: t.zone, person: caller.person,
        by: t.owner ?? caller.name, epoch: t.epoch, round: t.round, kind: "look", about: "task/T" + t.number, trigger }));
    }
  }
  return { ids };
}

function tryCheck(hub, { what, faults = 10 }, caller) {
  if (/^C\d+$/.test(what)) {
    const c = checkOf(hub, what);
    need(hub, caller, "work", c.zone);
    if (c.state !== "on" || c.needs.dollars > 0 || !c.allowed || faults < 1 || faults > 10) fail("usage", "Choose one to ten faults in an active unpaid check");
    const subject = subjectOf(hub, c, caller);
    if (subject.kind !== "tree" || !subject.commit) fail("state", "This check has no repository commit to plant faults on.");
    if (!c.covers?.length) fail("usage", `Choose which source files C${c.id} covers before trying planted faults: swarm check set C${c.id} --covers PATH`,
      { next: `swarm check set C${c.id} --covers src/` });
    const data = { id: c.id, version: c.version, subject, faults, person: caller.person ?? caller.name };
    const id = hub.order("check.plant", { key: randomUUID(), ref: "check/" + c.id, data }).id;
    return { id, say: `Planted-fault trial queued for C${c.id} (job ${id}).`, next: [`swarm check show C${c.id} --faults`] };
  }
  const entry = hub.modules.context.read(hub, what, caller);
  const zone = entry.path.split(":", 1)[0];
  need(hub, caller, "work", zone);
  const page = sheet(hub, ["rubric: " + (entry.path ?? what)], { zone, caller }).conditions[0];
  const paths = [...page.sheet.good, ...page.sheet.bad.map(b => b.path)];
  if (!page.sheet.good.length || !page.sheet.bad.length) fail("usage", "Give good and bad examples");
  const trigger = randomUUID();
  return { ids: paths.map(path => document(hub, path, page.rubric, caller, "trial", trigger)) };
}

export function tick(hub, row) {
  const c = checkOf(hub, row.id);
  if (!c.every || c.next !== row.next || !["on", "aside"].includes(c.state)) return;
  const next = c.next + c.every * Math.max(1, 1 + Math.floor((hub.now() - c.next) / c.every));
  hub.tables.checks.set(c.id, { next });
  if (c.needs.dollars > 0 || c.covers?.length && !c.dirty) return;
  const subject = subjectOf(hub, c);
  startCheck(hub, c, subject, "scheduled", "every/" + c.next);
  if (c.dirty) hub.tables.checks.set(c.id, { dirty: 0 });
}

export function moved(hub, { zone, data, kind, ref }) {
  if (!data?.commit || !data.repo) return;
  const repo = hub.tables.repo.get(data.repo);
  const commit = kind === "repo.landed" ? repo?.trunk_tip ?? data.commit : data.commit;
  const subject = { kind: "tree", repo: data.repo, commit };
  hub.tx(() => {
    if (kind === "repo.landed" && ref?.startsWith("task/")) {
      const id = ref.slice(5), task = hub.tables.task.get(id), number = task?.number;
      if (task?.zone === zone) registerTask(hub, task);
      for (const c of advance(hub, number ? "T" + number : id, zone)) trial(hub, c, subject);
    }
    watchCode(hub, zone, subject, data.files ?? []);
    const broken = new Set(repo?.trunk_state === "red" ? repo.health?.broken : []);
    const checks = new Map(touched(hub, zone, data.files ?? [], true).map(c => [c.id, c]));
    // The file which triggered the failure need not be part of the eventual repair.
    for (const id of broken) {
      const c = hub.tables.checks.get(id);
      if (c?.zone === zone && c.state === "on") checks.set(id, c);
    }
    for (const c of checks.values()) {
      if (c.every && !broken.has(c.id)) {
        if (c.covers?.length) hub.tables.checks.set(c.id, { dirty: 1 });
        continue;
      }
      if (kind === "repo.landed" && c.turn === "land" && !broken.has(c.id) || c.needs.dollars > 0) continue;
      startCheck(hub, c, subject, "behind", "tip/" + commit);
    }
  });
}

export async function again(hub, proof, check, { joined, tip }) {
  const p = hub.tables.proof.get(proof), row = checkOf(hub, check);
  const failed = hub.tables.verdict.first("WHERE proof=? AND [check]=? AND result='fail' AND took IS NULL", proof, row.id);
  if (!failed?.envd || p.zone !== row.zone || failed.digest !== row.digest || p.subject.commit !== joined ||
      row.needs.dollars > 0 || row.state === "off" || row.allowed?.digest !== digest(definition(row))) return "undecided";
  const samples = hub.tables.verdict.all("WHERE [check]=? AND digest=? AND envd=? AND took IS NULL AND void IS NULL ORDER BY id DESC LIMIT 100",
    row.id, row.digest, failed.envd).flatMap(v => {
      const run = hub.tables.run.get(v.run);
      return run?.person === p.person && run.repo === p.subject.repo ? [{ ...v, commit: run.commit, seed: run.seed }] : [];
    });
  const branch = samples.filter(s => s.commit === joined && s.id === failed.id);
  if (!branch.length || joined === tip || !tip) return "undecided";
  const controls = samples.filter(s => s.commit === tip && (s.until == null || s.until > hub.now())).reverse();
  const c = leaves(p.sheet).find(item => item.check === row.id && item.digest === failed.digest);
  if (!c) return "undecided";
  const comparison = {};
  const cause = await retry(row, branch, controls, tip, async commit => {
    const key = digest({ retry: failed.id, check, commit });
    const existing = hub.tables.run.first("WHERE key=?", key);
    const r = existing ?? await hub.modules.run.job(hub, { ...c, key, times: 1, origin: p.origin, about: p.about,
      zone: p.zone, person: p.person, proof, subject: { kind: "tree", repo: p.subject.repo, commit } });
    const result = r.state === "passed" ? "pass" : r.state === "failed" ? "fail" : "unknown";
    const sample = { commit, run: r.id, seed: r.seed, digest: row.digest, envd: r.envd, result };
    if (r.ended == null || r.envd !== failed.envd || r.proof !== proof || r.commit !== commit || r.person !== p.person ||
        !r.envd || r.seed == null || r.seed === branch[0].seed || checkOf(hub, check).digest !== row.digest) return { result: "unknown" };
    hub.tx(() => {
      if (hub.tables.verdict.first("WHERE proof=? AND run=?", proof, r.id)) return;
      hub.modules.check.record(hub, p, c, { how: "command", by: "hub", input: r.input, envd: r.envd, result, run: r.id,
        facts: r.facts, at: r.ended, why: commit === joined ? "retry" : "control" });
      if (commit === joined && result === "pass") report(hub, row.id, { ...sample, flip: true, at: r.ended, input: p.input, version: row.version });
    });
    return sample;
  }, comparison);
  hub.tx(() => {
    const initial = hub.tables.verdict.get(failed.id);
    if (initial && !initial.void && !initial.facts?.comparison)
      hub.tables.verdict.set(failed.id, { facts: { ...initial.facts, comparison } });
  });
  return cause;
}

export function measurements(hub, c, verdict) {
  const run = hub.tables.run.get(verdict.run);
  if (!run?.machine || !verdict.envd) return verdict;
  const supply = hub.tables.resource.get(run.machine);
  const machineClass = JSON.stringify([supply?.have?.chip ?? run.machine, supply?.have?.cores, verdict.envd]);
  const rows = hub.tables.verdict.all(`WHERE [check]=? AND digest=? AND class=? AND how='command' AND result='pass'
    AND took IS NULL AND void IS NULL AND own=0 AND proof IN (SELECT id FROM proof WHERE kind IN ('scheduled','behind') AND state='met')
    ORDER BY id DESC LIMIT 10`, c.check, c.digest, machineClass);
  const points = rows.map(row => ({ ...row, machineClass }));
  return { ...verdict, class: machineClass, facts: { ...verdict.facts, ...figures(points, machineClass) } };
}

export function closed(hub, p, v) {
  if (!v?.check || !v.run || v.took || !["behind", "scheduled", "trial", "look"].includes(p.kind)) return;
  const run = hub.tables.run.get(v.run);
  if (!run) return;
  const before = checkOf(hub, v.check);
  if (p.kind === "look" && (before.person !== p.person || before.state !== "on" || p.subject.kind !== "tree" ||
      hub.tables.repo.get(p.subject.repo)?.trunk_tip !== p.subject.commit || run.commit !== p.subject.commit)) return;
  report(hub, v.check, { ...v, version: p.sheet.conditions[0].version, seed: run.seed, commit: p.subject.commit, input: p.input ?? run.input ?? (p.subject.kind === "world" && digest(p.subject)) });
  const after = checkOf(hub, v.check);
  if (before.state === "new" && after.state === "on") challenge(hub, after, p.subject, run.seconds);
}

function displayed(row) {
  if (row.kind === "probe") return { ...row, planted: undefined, kind: "real" };
  if (!row.faults?.probe) return row;
  const { probe, ...faults } = row.faults;
  return { ...row, faults };
}

export function list(window, args, table) {
  const parts = [], params = [];
  for (const key of ["zone", "state", "about"]) if (args[key]) { parts.push(key + "=?"); params.push(args[key]); }
  if (args.task) { parts.push("made=?"); params.push("task/T" + taskFor(window, args.task)?.number); }
  const where = parts.length ? "WHERE " + parts.join(" AND ") : "";
  return { rows: window.tables[table].all(where + " ORDER BY id DESC LIMIT ?", ...params, Math.max(1, Math.min(args.limit ?? 50, 200))).map(displayed) };
}

export function show(window, { what }, view) {
  const task = taskFor(window, what);
  const p = task ? window.tables.proof.first("WHERE about=? ORDER BY id DESC", "task/T" + task.number) :
    window.tables.proof.get(Number(String(what).replace(/^P/, "")));
  if (!p) fail("missing", "No such proof");
  let verdicts = window.tables.verdict.all("WHERE proof=? ORDER BY id", p.id);
  const viewer = view?.name ?? view?.caller?.name ?? window.access?.caller?.name ?? null;
  if (p.ended == null && viewer) {
    const pending = new Set();
    for (const a of p.asked ?? []) {
      if (a.void || a.agent !== viewer) continue;
      for (const n of a.names ?? []) if (!(a.done ?? []).includes(n)) pending.add(n);
    }
    const isVerifier = view?.role === "verify" || window.tables.session?.get?.(viewer)?.role === "verify";
    if (isVerifier) {
      for (const c of leaves(p.sheet)) {
        if (!verdicts.some(v => !v.void && !v.own && v.name === c.name && v.by === viewer)) pending.add(c.name);
      }
    }
    if (pending.size) verdicts = verdicts.filter(v => !(v.own === 1 && v.by !== viewer && pending.has(v.name)));
  }
  return { ...displayed(p), verdicts, old: old(window, p), rubrics: rubrics(window, p) };
}

function judges(window, args) {
  const rows = window.tables.verdict.all("WHERE class IS NOT NULL AND how='agent'" + (args.zone ? " AND zone=?" : "") + " ORDER BY id DESC LIMIT 10000",
    ...args.zone ? [args.zone] : []);
  return { rows: [...Map.groupBy(rows, v => v.class)].map(([group, batch]) => ({ class: group, ...rated(batch, window.now()) })) };
}

function whatZone(hub, what, caller) {
  if (/^C\d+$/.test(what)) return checkOf(hub, what).zone;
  const task = taskFor(hub, what);
  if (task) return task.zone;
  return hub.modules.context.read(hub, what, caller).path.split(":", 1)[0];
}

function atWhat(hub, args, caller) {
  const homes = new Set(targets(args).map(what => zoneHome(hub, whatZone(hub, what, caller))));
  if (homes.size !== 1) fail("place", "Run checks on one machine at a time");
  return homes.values().next().value;
}

function startedProofs(r, lang) {
  if (r.say) return r.say;
  const list = (r.ids ?? []).map(id => "P" + id);
  if (!list.length) return lang === "zh" ? "未启动任何验证。" : "No proofs started.";
  return lang === "zh"
    ? `已启动验证 ${list.join("、")}。查看：swarm proof show ${list[0]}`
    : `Started ${list.length === 1 ? "proof" : "proofs"} ${list.join(", ")}. See: swarm proof show ${list[0]}`;
}

export const actions = {
  "check.run": { about: { with: "Rubric or check file to judge with" }, args: "<what:check|task|file...> --with:file --on:resource --again?", right: "work", at: atWhat, say: "Judge a check, task or document", eg: ["swarm check run C4"], validate: previews, words: startedProofs, run },
  "check.try": { about: { faults: "Number of planted faults to test against" }, args: "<what:check|file> --faults:int=10 --times:int=20", right: "work", at: atWhat, say: "Try planted faults or judge a rubric's examples", eg: ["swarm check try C4"], words: startedProofs, run: tryCheck }
};
const checkRow = c => ["C" + c.id, c.name, c.state, c.turn, c.zone];
const proofRow = p => ["P" + p.id, p.state, p.about ?? p.zone, "round " + p.round];

function proofTarget(p) {
  if (p.about?.startsWith("task/")) return p.about.slice(5);
  if (p.about?.startsWith("file/")) return p.about.slice(5);
  if (p.about?.startsWith("check/")) return p.about.slice(6);
  return "P" + p.id;
}

function missingLine(kind, p, lang) {
  const target = proofTarget(p), zh = lang === "zh";
  if (kind === "harness") return zh
    ? `没有可用的验证者。请运行 swarm harness check，启用模型（或用 swarm enter --role verify 接入测试者），再运行：swarm check run ${target} --again`
    : `No verifier is available. Run swarm harness check, enable a model (or enter a tester with swarm enter --role verify) and repeat: swarm check run ${target} --again`;
  if (kind === "family") return zh
    ? `这次试验需要另一个模型家族。请启用后再运行：swarm check try ${target}`
    : `This trial needs another model family. Enable one and repeat: swarm check try ${target}`;
  if (kind === "policy") return zh
    ? `没有验证者同时符合模型规则和预算。请检查偏好和支出上限，再运行：swarm check run ${target} --again`
    : `No verifier fits the model rules and budget. Check the preferences and spending limits, then repeat: swarm check run ${target} --again`;
  return null;
}

function describe(p, lang) {
  const zh = lang === "zh", lines = [proofRow(p).join("  ") + (p.old ? "  superseded" : "")];
  if (p.state === "undecided" && p.facts?.missingJudge) {
    const line = missingLine(p.facts.missingJudge, p, lang);
    if (line) lines.push(line);
  } else if (p.state === "asking" && !p.asked?.some(a => !a.void && a.names?.some(n => !a.done?.includes(n)))) {
    const target = proofTarget(p);
    const take = p.about?.startsWith("task/") ? (zh ? `并执行 swarm task take ${target}` : ` and run swarm task take ${target}`) : "";
    lines.push(zh
      ? `正在等待验证者。请运行 swarm connect 启用模型，或运行 swarm enter --role verify --zone ${p.zone} 接入测试者${take}。`
      : `Waiting for a verifier. Run swarm connect to enable a model, or enter a tester with swarm enter --role verify --zone ${p.zone}${take}.`);
  }
  for (const c of leaves(p.sheet)) {
    const votes = p.verdicts.filter(v => v.name === c.name);
    lines.push(c.name + ": " + (c.text ?? c.command));
    for (const v of votes) lines.push("  " + [v.result, v.void ?? v.why, v.by, v.run && "R" + v.run, v.text,
      v.saw?.join(", "), v.facts?.show].filter(Boolean).join("  "));
    if (!c.command && ["running", "asking", "undecided"].includes(p.state) && !votes.some(v => !v.void)) {
      lines.push(zh
        ? `  判定: swarm check judge P${p.id} ${c.name} pass "<检查结论>" --saw <R#|路径:行号>`
        : `  Verdict: swarm check judge P${p.id} ${c.name} pass "<what you checked>" --saw <R#|path:line>`);
    }
  }
  for (const r of p.rubrics) lines.push(r.rubric + (r.tried ? "  tried" : "  untried"));
  return lines.join("\n");
}

export const reads = {
  checks: { command: "check.list", row: checkRow, right: "see", args: "FILTERS --task:task --state", say: "List recorded checks", eg: ["swarm check list"], run: (w, args) => list(w, args, "checks") },
  check: { command: "check.show", words: (c, lang) => {
    const zh = lang === "zh";
    const faultLine = c.faults
      ? (zh ? `${c.faults.found} 处检出，${c.faults.dead} 处未运行，漏掉：${c.faults.missed.join("、") || "无"}`
            : `${c.faults.found} found, ${c.faults.dead} did not run, missed: ${c.faults.missed.join(", ") || "none"}`)
      : c.faults === null
        ? (c.covers?.length
            ? (zh ? "尚未完成植入缺陷试验。" : "No planted-fault trial has finished yet.")
            : (zh ? "尚未完成植入缺陷试验（需先通过 --covers 指定源文件，再运行 swarm check try）。"
                  : "No planted-fault trial has finished yet (set --covers on the check before running swarm check try)."))
        : null;
    return [checkRow(c).join("  "), c.command, c.covers?.join(", "), faultLine].filter(Boolean).join("\n");
  }, right: "see", about: { faults: "Include planted-fault trial results" }, args: "<id:check> --faults?", say: "Inspect one check", eg: ["swarm check show C4"], run(w, { id, faults }) {
    const { faults: history, ...c } = displayed(checkOf(w, id));
    return { ...c, faults: faults ? (history ?? null) : undefined };
  } },
  proofs: { command: "proof.list", row: proofRow, right: "see", args: "FILTERS --about --state", say: "List proofs", eg: ["swarm proof list"], run: (w, args) => list(w, args, "proof") },
  proof: { command: "proof.show", words: describe, right: "see", args: "<what:task|proof>", say: "Inspect a proof and its verdicts", eg: ["swarm proof show P8"], run: show },
  judges: { command: "check.judges", row: r => [r.class, r.n + " known", r.n < 20 ? "uncalibrated" :
    "finds " + Math.round(100 * r.finds) + "%, refuses " + Math.round(100 * r.refuses) + "%"], right: "see", args: "FILTERS", say: "Compare recorded judgements", eg: ["swarm check judges"], run: judges }
};
