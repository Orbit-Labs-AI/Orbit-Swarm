import { fail } from "../../core/answer.mjs";
const windowMs = 14 * 86400000;
export function outcome(v, event, now) {
  if (v.took || v.void || v.own || v.why === "thin") return;
  if (v.result === "fail") {
    if (event.overturned) return "refused";
    if (event.repaired || event.abandoned || event.probe) return "found";
  }
  if (v.result === "pass") {
    const changed = event.reverted ?? event.repaired;
    if (event.probe || changed >= v.at && changed - v.at <= windowMs) return "missed";
    if (now >= v.at + windowMs) return "good";
  }
}

export function rates(rows) {
  const seen = new Set(), totals = { found: 0, missed: 0, good: 0, refused: 0 };
  for (const v of rows) {
    if (v.took || v.void || v.own || v.why === "thin" || !Object.hasOwn(totals, v.outcome)) continue;
    const key = JSON.stringify([v.proof, v.by, v.name]);
    if (seen.has(key)) continue;
    seen.add(key);
    ++totals[v.outcome];
  }
  const { found, missed, good, refused } = totals;
  return { n: seen.size, finds: (4 + found) / (6 + found + missed), refuses: (1 + refused) / (10 + refused + good) };
}

export function rated(rows, now) {
  return rates(rows.map(v => ({ ...v, outcome: v.outcome ?? outcome(v, {}, now) })));
}

function settle(hub, votes, event) {
  for (const v of votes) {
    if (v.how !== "agent" || v.outcome || v.took || v.void || v.own) continue;
    const value = outcome(v, event, hub.now());
    if (!value) continue;
    hub.tables.verdict.set(v.id, { outcome: value });
    if (value === "missed") {
      const p = hub.tables.proof.get(v.proof);
      hub.emit("judge.missed", { ref: "proof/" + p.id, zone: p.sheet.private ? null : p.zone,
        by: p.person, data: { class: v.class, name: v.name } });
    }
  }
}

export function learn(hub, p, state) {
  if (!p.about || !["real", "probe"].includes(p.kind)) return;
  const votes = hub.tables.verdict.all("WHERE proof=?", p.id);
  if (p.kind === "probe") {
    if (p.planted) {
      settle(hub, votes, { probe: true });
      hub.modules.message.tell(hub, p.planted.assignment.agent,
        "P" + p.id + " was a tester trial. A known fault was planted at " + p.planted.file + ":" + p.planted.line + ".", { zone: p.zone });
    }
    return;
  }
  if (state !== "met") return;
  const passed = new Set(votes.filter(v => v.result === "pass" && !v.void && !v.own && v.why !== "thin").map(v => v.digest));
  const overruled = new Set(votes.filter(v => v.how === "person" && v.result === "pass" && !v.void && v.why !== "thin").map(v => v.name));
  settle(hub, votes.filter(v => v.result === "fail" && overruled.has(v.name)), { overturned: true });
  const earlier = hub.tables.verdict.all(`WHERE proof IN (SELECT id FROM proof WHERE about=? AND zone=? AND person=?
    AND kind='real' AND state='unmet' AND round<?) AND result='fail' AND outcome IS NULL`, p.about, p.zone, p.person, p.round);
  settle(hub, earlier.filter(v => passed.has(v.digest)), { repaired: hub.now() });
}

export function revised(hub, { ref, zone }) {
  const t = hub.tables.task.get(ref.slice(5));
  if (!t || t.zone !== zone) return;
  const votes = hub.tables.verdict.all(`WHERE proof IN (SELECT id FROM proof WHERE about=? AND zone=? AND kind='real' AND state='met')
    AND result='pass' AND outcome IS NULL AND at>=?`, "task/T" + t.number, zone, hub.now() - windowMs);
  settle(hub, votes, { reverted: hub.now() });
}

export function abandoned(hub, id) {
  const t = hub.tables.task.get(id);
  if (t?.state !== "dropped") return;
  settle(hub, hub.tables.verdict.all(`WHERE proof IN (SELECT id FROM proof WHERE about=? AND zone=? AND kind='real')
    AND result='fail' AND outcome IS NULL`, "task/T" + t.number, t.zone), { abandoned: true });
}

export function worth(hub, group, zone) {
  const rows = hub.tables.verdict.all("WHERE class=? AND how='agent' AND took IS NULL" + (zone ? " AND zone=?" : ""),
    group, ...zone ? [zone] : []);
  return rated(rows, hub.now());
}

export function estimate(prior, testers) {
  if (!(prior > 0 && prior < 1)) return;
  const seen = new Set();
  let odds = prior / (1 - prior), n = Infinity;
  for (const t of testers) {
    if (!t.family || seen.has(t.family)) continue;
    seen.add(t.family);
    n = Math.min(n, t.n);
    odds *= (1 - t.refuses) / (1 - t.finds);
  }
  if (seen.size) return { chance: odds / (1 + odds), n };
}

export function extra(level, required, sure) {
  const threshold = { open: 0.85, hard: 0.9, security: 0.95 }[level];
  return sure?.n >= 20 && required < 3 && sure.chance < threshold ? 1 : 0;
}

const wording = text => text.replace(/\p{N}+/gu, "").replace(/\s+/g, " ").trim();
export function thin(text, saw, evidence, previous) {
  if (!saw.length) fail("usage", "A pass says what you did. Add --saw or --file");
  if (!evidence.worked || previous.filter(w => wording(w) === wording(text)).length >= 3) return true;
  return saw.some(ref => !supports(ref, evidence));
}

function supports(ref, evidence) {
  if (/^R\d+$/.test(ref)) return evidence.runs.includes(ref);
  if (ref.startsWith("sha256:")) return evidence.objects.includes(ref);
  const m = /^(.+):([1-9]\d*)$/.exec(ref);
  return m && +m[2] <= evidence.lines[m[1]];
}

export function assessPass(hub, p, invitation, text, saw, checked) {
  const lines = checked?.lines ?? {}, runs = [], objects = checked?.objects ?? [];
  if (p.subject.kind === "entry" && p.about?.startsWith("task/") && p.subject.place === p.about) {
    const task = hub.modules.task.resolve(hub, p.about.slice(5));
    if (task.round === p.round && task.spec?.proof === p.id && task.spec.said && task.spec.subject?.digest === p.subject.digest)
      lines.result = task.spec.said.split("\n").length;
  }
  const previous = hub.tables.verdict.all(`WHERE zone=? AND (by=? OR how='agent' AND class=?) AND result='pass'
    AND took IS NULL AND void IS NULL AND why IS NOT 'thin' ORDER BY id DESC LIMIT 100`,
    p.zone, invitation.agent, invitation.how === "agent" ? invitation.class ?? null : null)
    .filter(v => v.proof !== p.id || v.text !== text || !saw.some(ref => ref.startsWith("sha256:") && v.saw?.includes(ref)))
    .map(v => v.text ?? "");
  for (const ref of saw) {
    if (/^R\d+$/.test(ref)) {
      const row = hub.tables.run.get(+ref.slice(1));
      if (!row || row.zone !== p.zone || row.ended == null || !["passed", "failed"].includes(row.state)) continue;
      const tree = p.subject.kind === "tree" && !!p.subject.commit && !!p.subject.repo;
      if (tree && (row.commit !== p.subject.commit || row.repo !== p.subject.repo)) continue;
      if (row.proof === p.id || row.proof == null && tree && (!p.sheet?.private || row.person === p.person)) runs.push(ref);
    }
  }
  const session = hub.tables.session?.get(invitation.agent);
  const worked = invitation.how === "person" || session?.origin === "own" || session?.stepAt > invitation.at && !/proof[ .]show/.test(session.step ?? "");
  const evidence = { lines, runs, objects, worked };
  if (checked && invitation.how === "agent" && saw.some(ref => !supports(ref, evidence)))
    fail("usage", "Cite a run or line from this revision with --saw. Attach other evidence with --file.");
  return thin(text, saw, evidence, previous);
}

export function agreement(pairs) {
  const values = pairs.map(([a, b], i) => ({ a, b, i })).filter(v => typeof v.a === "boolean" && typeof v.b === "boolean").slice(-30);
  const n = values.length;
  if (!n) return { n, send: [] };
  const wrong = values.filter(v => v.a !== v.b);
  const p = values.reduce((sum, { a, b }) => sum + Number(a) + Number(b), 0) / (2 * n);
  const chance = 2 * p * (1 - p);
  const ac1 = (1 - wrong.length / n - chance) / (1 - chance);
  const warn = n >= 10 && wrong.length >= 3 && wrong.length * 5 > n && ac1 < 0.6;
  return { n, ac1, send: warn ? wrong.slice(0, 3).map(v => v.i) : [] };
}

export function tried(page, results) {
  if (!page.good.length || !page.bad.length) return false;
  const pairs = (path, met, names = []) => {
    const rows = results.filter(r => r.path === path);
    return new Set(rows.map(r => r.family)).size >= 2 && rows.every(r => r.met === met && names.every(name => r.failed?.includes(name)));
  };
  return page.good.every(path => pairs(path, true)) && page.bad.every(b => pairs(b.path, false, b.names));
}
