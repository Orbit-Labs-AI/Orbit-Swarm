/** Mutual undo detection for landings and row column flip-flops (section 4.7, S106). */
import { tell } from "../message.mjs";
import crypto from "node:crypto";

export function queueLanding(hub, e) {
  const { commit, repo } = e.data ?? {};
  if (!commit || !repo || !e.zone || !e.by || e.by === "hub" || !e.ref?.startsWith("task/")) return;
  const task = e.ref.slice(5);
  const item = hub.store.get("SELECT id,landed_base FROM landing_item WHERE task=? AND landed_commit=? AND state='landed'", task, commit);
  if (!item?.landed_base) return;
  hub.order("trouble.undo", { ref: e.ref, side: "undo/" + repo, key: item.id,
    data: { id: item.id, repo, task, commit, base: item.landed_base, at: e.at, by: e.by, zone: e.zone } });
}

export async function compareLanding(hub, { data }) {
  const { repo, task, commit, base, at, by, zone, id } = data;
  const visible = () => {
    const row = hub.tables.task.get(task);
    return row && !row.held && !row.private && !row.spec?.revert && !row.spec?.rollback &&
      row.zone === zone && !row.era && hub.mine("task/" + task);
  };
  if (!visible() || hub.tables.trouble_changes.get(id)) return;
  const files = await hub.modules.repo.changes(hub, { repo, zone, base, commit, lines: true });
  const sets = landingLineSets({ files });
  if (!visible() || hub.closing || sets.size < MIN_REVERSED_LINES) return;
  const current = { id: commit, task, at, by, zone, repo, files: files.map(({ path }) => ({ path })),
    out: [...sets.out], into: [...sets.into], size: sets.size };
  const recent = hub.store.all(`SELECT c.changes FROM trouble_changes c
    JOIN landing_item i ON i.id=c.id JOIN task t ON t.id=i.task
    WHERE c.repo=? AND c.zone=? AND c.at BETWEEN ? AND ? AND t.era IS NULL AND NOT coalesce(t.held,0)
      AND NOT coalesce(t.private,0) ORDER BY c.at,i.landing,i.seq`, repo, zone, at - UNDO_WINDOW_MS, at);
  const hit = detectMutualUndo(recent.map(r => {
    const v = JSON.parse(r.changes);
    return { ...v, _sets: { out: new Map(v.out), into: new Map(v.into), size: v.size } };
  }), { ...current, _sets: sets });
  hub.tx(() => {
    hub.store.run("DELETE FROM trouble_changes WHERE at<?", at - UNDO_WINDOW_MS);
    hub.store.run("INSERT INTO trouble_changes VALUES(?,?,?,?,?)", id, repo, zone, at, JSON.stringify(current));
    if (!hit) return;
    const names = hit.commits.map(c => c.slice(0, 12)).join(", ");
    const text = hub.setting("userLanguage") === "zh"
      ? `三次提交反复撤销了同一组改动（${names}）。请与协调员确认保留哪一版。`
      : `Three commits undid the same changes (${names}). Ask the coordinator which version to keep.`;
    hub.modules.trouble.take(hub, { kind: "trouble.reported", class: "repository", code: "undo", thing: "repo/" + repo,
      text, zone, by: "hub", level: 2, data: { commits: hit.commits } });
    for (const name of hit.authors) {
      const author = hub.tables.session.get(name);
      if (author?.zone === zone && !author.ended) tell(hub, name, text, { zone, urgent: true });
    }
  });
}

export const UNDO_WINDOW_MS = 48 * 3_600_000;
export const MIN_LINE_LEN = 12;
export const MAX_LINE_FREQ = 3;
export const MIN_REVERSED_LINES = 8;

const IGNORED_FILES = /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|go\.sum|.*\.min\.(?:js|css)|.*\.generated\.[a-z]+)$/i;

export function isIgnoredPath(filePath) {
  return Boolean(filePath && IGNORED_FILES.test(filePath));
}

export function normalizeLines(text) {
  if (typeof text !== "string") return [];
  return text.split("\n").map(l => l.replace(/\s+/g, "")).filter(l => l.length >= MIN_LINE_LEN);
}

function hashLine(norm) {
  return crypto.createHash("sha256").update(norm).digest("hex").slice(0, 16);
}

/**
 * Compute multiset of eligible line hashes for removed/added lines in a landing,
 * excluding lines occurring > 3 times in the file, whitespace-only diffs, and generated/lock files.
 */
export function landingLineSets(landing) {
  const out = new Map();
  const into = new Map();
  if (!landing || landing.revert || landing.rollback) return { out, into, size: 0 };

  for (const file of landing.files ?? []) {
    if (isIgnoredPath(file.path)) continue;
    // Count line frequencies in the file content if available to drop boilerplate occurring > 3 times.
    const freq = new Map();
    if (typeof file.content === "string") {
      for (const line of normalizeLines(file.content)) freq.set(line, (freq.get(line) ?? 0) + 1);
    }
    const remNorm = normalizeLines(Array.isArray(file.removed) ? file.removed.join("\n") : (file.removed ?? ""));
    const addNorm = normalizeLines(Array.isArray(file.added) ? file.added.join("\n") : (file.added ?? ""));

    // Skip whitespace-only changes (normalized removed multiset equals normalized added multiset)
    const remCounts = new Map();
    for (const l of remNorm) remCounts.set(l, (remCounts.get(l) ?? 0) + 1);
    const addCounts = new Map();
    for (const l of addNorm) addCounts.set(l, (addCounts.get(l) ?? 0) + 1);

    for (const [l, n] of remCounts) {
      if ((freq.get(l) ?? n) > MAX_LINE_FREQ) continue;
      const net = n - (addCounts.get(l) ?? 0);
      if (net > 0) {
        const h = hashLine(file.path + "\0" + l);
        out.set(h, (out.get(h) ?? 0) + net);
      }
    }
    for (const [l, n] of addCounts) {
      if ((freq.get(l) ?? n) > MAX_LINE_FREQ) continue;
      const net = n - (remCounts.get(l) ?? 0);
      if (net > 0) {
        const h = hashLine(file.path + "\0" + l);
        into.set(h, (into.get(h) ?? 0) + net);
      }
    }
  }
  const sum = m => { let total = 0; for (const v of m.values()) total += v; return total; };
  return { out, into, size: sum(out) + sum(into) };
}

function commonCount(a, b) {
  let total = 0;
  for (const [k, v] of a) {
    const bv = b.get(k);
    if (bv) total += Math.min(v, bv);
  }
  return total;
}

/** Check whether landing `b` undoes landing `a` by another author. */
export function undoes(a, b) {
  if (!a || !b || a.by === b.by) return false;
  if (a.revert || a.rollback || b.revert || b.rollback) return false;
  if (a.repo && b.repo && a.repo !== b.repo) return false;
  if (a.zone && b.zone && a.zone !== b.zone) return false;
  const setA = a._sets ?? landingLineSets(a);
  const setB = b._sets ?? landingLineSets(b);
  if (setB.size === 0) return false;
  const back = commonCount(setA.out, setB.into) + commonCount(setA.into, setB.out);
  return back >= MIN_REVERSED_LINES && back >= setB.size / 2;
}

/**
 * Given recent landings within 48 h (chronological) and a new landing `c`:
 * One correction (b undoes a) is normal; the second reversal back (c undoes b where b undid a by c's author)
 * returns { detected: true, commits: [a, b, c], authors: [c.by, b.by], files }.
 */
export function detectMutualUndo(recentLandings, latest, { windowMs = UNDO_WINDOW_MS } = {}) {
  if (!latest || latest.revert || latest.rollback) return null;
  const cutoff = (latest.at ?? Date.now()) - windowMs;
  const eligible = recentLandings
    .filter(l => l && !l.revert && !l.rollback && (l.at ?? 0) >= cutoff && l.id !== latest.id)
    .map(l => l._sets ? l : { ...l, _sets: landingLineSets(l) });
  const c = latest._sets ? latest : { ...latest, _sets: landingLineSets(latest) };
  if (c._sets.size < MIN_REVERSED_LINES) return null;

  for (let i = eligible.length - 1; i >= 0; i--) {
    const b = eligible[i];
    if (!undoes(b, c)) continue;
    for (let j = i - 1; j >= 0; j--) {
      const a = eligible[j];
      if (a.by === c.by && undoes(a, b)) {
        const files = [...new Set([
          ...(a.files ?? []).map(f => f.path),
          ...(b.files ?? []).map(f => f.path),
          ...(c.files ?? []).map(f => f.path)
        ].filter(p => p && !isIgnoredPath(p)))];
        return {
          detected: true,
          commits: [a.id, b.id, c.id],
          authors: [a.by, b.by],
          files
        };
      }
    }
  }
  return null;
}
