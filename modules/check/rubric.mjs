import { local } from "../../core/rights.mjs";
import { assess, diff, leaves, sheet } from "./sheet.mjs";
import { agreement, tried } from "./worth.mjs";

function pages(s) {
  return s.conditions.flatMap(c => c.sheet ? [c, ...pages(c.sheet)] : []);
}

function examples(window, c, zone) {
  const rows = [], seen = new Set();
  let batch;
  for (const p of window.tables.proof.all("WHERE zone=? AND kind='trial' AND about LIKE 'file/%' ORDER BY id DESC LIMIT 200", zone)) {
    const root = p.sheet.conditions[0];
    if (root.rubric !== c.rubric || root.digest !== c.digest) continue;
    batch ??= p.sheet.trigger;
    if (batch !== p.sheet.trigger || seen.has(p.subject.place)) continue;
    if (p.ended == null || p.state === "void" || old(window, p)) return [];
    seen.add(p.subject.place);
    const votes = window.tables.verdict.all("WHERE proof=? AND how='agent' AND void IS NULL AND took IS NULL AND own=0", p.id);
    for (const [family, answers] of Map.groupBy(votes, v => v.family)) {
      const facts = {};
      for (const v of answers) {
        if (v.why === "thin" || v.result === "unknown" || v.until != null && v.until <= window.now()) continue;
        facts[v.name.slice(root.name.length + 1)] = { is: v.result === "pass", value: v.value };
      }
      if (!family || leaves(c.sheet).some(leaf => !facts[leaf.name])) continue;
      rows.push({ path: p.subject.place, family, met: assess(c.sheet, facts).met,
        failed: Object.keys(facts).filter(key => !facts[key].is) });
    }
  }
  return rows;
}

export function old(window, p) {
  return !!p.subject.entry && window.tables.artifact.get(p.subject.entry)?.version !== p.subject.version;
}

export function rubrics(window, p) {
  return pages(p.sheet).map(c => {
    const recent = window.events.first("WHERE ref=? AND kind='proof.revised' AND json_extract(data,'$.rubric')=? ORDER BY seq DESC",
      "proof/" + p.id, c.rubric)?.data;
    return { rubric: c.rubric, tried: tried(c.sheet, examples(window, c, p.zone)), changed: recent?.changed,
      why: recent?.why, version: recent?.version };
  });
}

export function disagreement(hub, p, condition) {
  if (p.sheet.private || !condition.name.includes(".")) return;
  let s = p.sheet, page;
  for (const label of condition.name.split(".").slice(0, -1)) {
    page = s.conditions.find(c => c.name === label);
    if (!page?.sheet) return;
    s = page.sheet;
  }
  if (!page?.author || page.author === "hub") return;
  const rows = hub.tables.verdict.all(`WHERE zone=? AND digest=? AND how='agent' AND result IN ('pass','fail') AND why IS NOT 'thin'
    AND took IS NULL AND void IS NULL AND own=0 AND input IS NOT NULL AND proof IN
    (SELECT id FROM proof WHERE kind IN ('real','trial') AND coalesce(json_extract(sheet,'$.private'),0)=0)
    ORDER BY id DESC LIMIT 180`, p.zone, condition.digest);
  const pairs = [], ids = [];
  for (const [proof, votes] of Map.groupBy(rows, row => row.proof)) {
    const first = votes[0], other = votes.find(v => v.by !== first.by && v.family !== first.family && v.input === first.input);
    if (!other) continue;
    if (proof === p.id && votes.length !== 2) return;
    ids.push(proof);
    pairs.push([first.result === "pass", other.result === "pass"]);
    if (pairs.length === 31) break;
  }
  if (ids[0] !== p.id) return;
  const { send } = agreement(pairs.slice(0, 30));
  if (!send.length || agreement(pairs.slice(1)).send.length) return;
  const links = send.map(i => "P" + ids[i]).join(", ");
  hub.modules.message.tell(hub, page.author, "Testers disagree on " + condition.name + " in " + links + ". Please clarify " + page.rubric + ".", { zone: p.zone });
}

export function changed(hub, { zone, data, ref }) {
  if (!data?.path || !data.version || data.new) return;
  for (const p of hub.tables.proof.all("WHERE about=? AND zone=?", "file/" + data.path, zone)) {
    if (p.subject.version >= data.version) continue;
    if (p.ended == null) hub.modules.check.stopProof(hub, p.id, "document changed");
    for (const v of hub.tables.verdict.all("WHERE proof=? AND void IS NULL", p.id)) hub.tables.verdict.set(v.id, { void: "document changed" });
  }
  if (data.type !== "rubric") return;
  const version = data.version, latest = data.path + "@" + version;
  let fresh, why;
  try { fresh = sheet(hub, ["rubric: " + latest], { zone, caller: local }).conditions[0].sheet; }
  catch (error) { why = error.message; }
  const sent = new Set();
  for (const p of hub.tables.proof.all("WHERE zone=? AND ended IS NULL", zone)) for (const c of pages(p.sheet)) {
    if (c.version >= version || c.rubric.replace(/@\d+$/, "") !== data.path) continue;
    const key = "proof/" + p.id;
    if (hub.events.first("WHERE ref=? AND kind='proof.revised' AND json_extract(data,'$.rubric')=? AND json_extract(data,'$.version')=?",
      key, c.rubric, version)) continue;
    const changed = fresh && diff(c.sheet, fresh);
    hub.emit("proof.revised", { ref: key, zone: p.sheet.private ? null : zone, by: p.person, data: { rubric: c.rubric, changed, version, why } });
    const author = hub.tables.artifact.get(Number(ref.slice(9)))?.by ?? c.author;
    for (const name of new Set([author, hub.tables.zone.get(zone)?.chief])) {
      if (!name || sent.has(name) || name === "hub") continue;
      hub.modules.message.tell(hub, name, latest + (why ? ": " + why : " changed: " + (changed.join(", ") || "scoring or examples")) +
        ". Existing proofs keep " + c.rubric + ".", { zone });
      sent.add(name);
    }
  }
}
