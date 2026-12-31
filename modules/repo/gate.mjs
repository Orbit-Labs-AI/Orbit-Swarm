import { posix } from "node:path";
import { hash } from "node:crypto";
import { links, pointer } from "./inputs.mjs";
import { mask } from "../../core/scrub.mjs";
import { ancestor, blobs, git, listTree, oid, raw } from "./git.mjs";

const sensitive = /(^|\/)(?:\.github\/workflows|\.gitlab-ci\.yml|\.githooks|\.gitmodules|\.gitattributes|(?:checks?|rubrics?|envs?|environments?)(?:\.|\/|$)|(?:post|pre)?install(?:\.|$)|package(?:-lock)?\.json|(?:yarn|pnpm|bun|cargo|poetry)[.-]lock)/i;
export const forbidden = /(^|\/)(?:\.env(?:\.[^/]*)?|[^/]*\.(?:pem|key)|id_ed25519|id_rsa)$/i;
export const maxBlob = 5 << 20;

function block(why, path, code = "content", extra = {}) {
  throw Object.assign(new Error("Content gate: " + why + (path ? " in " + JSON.stringify(mask(path)) : "")), { code, ...extra });
}

function highEntropy(text) {
  if (!text.includes("=") && !text.includes(":")) return false;
  for (const [, value] of text.matchAll(/\b[\w.-]{1,80}\s*[:=]\s*["']?([a-zA-Z0-9_+/-]{28,128})["']?(?=\s|[,;}]|$)/g)) {
    if (/^[0-9a-f]{40,64}$/i.test(value)) continue;
    const counts = new Map();
    for (const c of value) counts.set(c, (counts.get(c) ?? 0) + 1);
    let bits = 0;
    for (const n of counts.values()) bits -= n / value.length * Math.log2(n / value.length);
    if (bits > 4.5) return true;
  }
  return false;
}

export function hasSecret(text) {
  return mask(text) !== text || highEntropy(text);
}

async function notifyIfPushed(dir, sha, path, why, { remoteTips, onPushedSecret } = {}) {
  if (!sha || !remoteTips?.length) return false;
  for (const tip of remoteTips) {
    if (!tip) continue;
    try {
      if (await ancestor(dir, sha, tip)) {
        await onPushedSecret?.({ commit: sha, path: path ? mask(path) : null, reason: why });
        return true;
      }
    } catch {}
  }
  return false;
}

function secrets(text, path, ctx) {
  if (hasSecret(text)) {
    const why = "possible secret; remove it throughout the history";
    if (ctx) return { secret: true, why, path };
    block(why, path, "content", { secretLeak: true, file: path ? mask(path) : null });
  }
  return null;
}

function safePath(row, seen) {
  const path = row.path;
  let prefix = "";
  for (const part of path.split("/")) {
    prefix += "/" + part;
    const key = prefix.normalize("NFC").toUpperCase();
    if (seen.has(key) && seen.get(key) !== prefix) block("case or Unicode path collision", path);
    seen.set(key, prefix);
  }
}

async function checkBlob(row, bytes, ctx) {
  if (bytes.length > maxBlob) block("blob exceeds 5 MiB", row.path);
  const text = bytes.toString();
  const leak = secrets(text, row.path, ctx);
  if (leak) {
    const pushed = await notifyIfPushed(ctx.dir, ctx.sha, row.path, leak.why, ctx);
    block(leak.why, row.path, "content", { secretLeak: true, pushed, commit: ctx.sha, file: mask(row.path) });
  }
  if (/^(?:<{7}|>{7})(?:[ \t]|\r?$)/m.test(text)) block("unresolved conflict marker", row.path);
  if (pointer(text) === false) block("invalid LFS pointer", row.path);
  if (row.mode === "120000") {
    const target = posix.join(posix.dirname(row.path), text);
    if (!text || /^[\\/]|^[a-z]:/i.test(text) || text.includes("\\") || target === ".." || target.startsWith("../")) {
      block("escaping symlink", row.path);
    }
  }
}

export async function scan({ dir }, { base, commit }, { areas, approve, outbound, zone, ref, trunk, reviewed, submodules = false, remoteTips, onPushedSecret } = {}) {
  // Only the home-supplied trunk can advance the review boundary, never a base advertised by the author.
  if (trunk && trunk !== base && await git(dir, ["cat-file", "--batch-check=%(objecttype)"], { stdin: oid(trunk) + "\n" }) === "commit") {
    const { out, code } = await raw(dir, ["merge-base", oid(commit), trunk], { ok: [0, 1] });
    const common = !code && oid(out.toString().trim());
    if (common && common !== base && await ancestor(dir, base, common)) base = common;
  }
  const range = oid(base) + ".." + oid(commit);
  const [log, original, final] = await Promise.all([
    git(dir, ["log", "--no-show-signature", "--format=%H%x00%B%x00", range]),
    listTree(dir, base), listTree(dir, commit),
  ]);
  const logParts = log.split("\0");
  const commits = [];
  for (let i = 0; i + 1 < logParts.length; i += 2) {
    const sha = oid(logParts[i].trim()), body = logParts[i + 1] ?? "";
    commits.push(sha);
    if (hasSecret(body)) {
      const why = "possible secret; remove it throughout the history";
      const pushed = await notifyIfPushed(dir, sha, null, why, { remoteTips, onPushedSecret });
      block(why, null, "content", { secretLeak: true, pushed, commit: sha });
    }
  }
  if (!commits.length) commits.push(commit);
  const watched = new Set(), policyWatched = new Set(), outsideArea = new Set(), inspected = new Set();
  const baseline = new Map(original.map(r => [r.path, r.mode + " " + r.id]));
  const watch = path => {
    const isSensitive = sensitive.test(path);
    const isOutside = Boolean(areas?.length && !areas.some(a => path === a || path.startsWith(a.replace(/\/$/, "") + "/")));
    if (isSensitive) policyWatched.add(path);
    if (isOutside) outsideArea.add(path);
    if (isSensitive || isOutside) watched.add(path);
  };
  if (commits.length > 1) {
    // A side branch predates earlier siblings on a landing train. Only its own changes count
    // against its areas, including changes later reverted; still scan every introduced blob.
    const paths = await git(dir, ["log", "--format=", "--name-only", "-z", "--no-renames", "--root",
      "--no-ext-diff", "--no-textconv", "--diff-merges=first-parent", range]);
    for (const path of paths.split("\0")) if (path) watch(path);
  }
  for (const sha of commits) {
    const rows = sha === commit ? final : await listTree(dir, sha), seen = new Map(), present = new Set(), pending = [];
    if (submodules && rows.some(row => row.mode === "160000" || row.path === ".gitmodules")) {
      try { await links(dir, rows); }
      catch { block("unsupported submodule definition", ".gitmodules"); }
    }
    for (const row of rows) {
      safePath(row, seen);
      present.add(row.path);
      if (baseline.get(row.path) === row.mode + " " + row.id) continue;
      if (hasSecret(row.path)) {
        const why = "possible secret; remove it throughout the history";
        const pushed = await notifyIfPushed(dir, sha, row.path, why, { remoteTips, onPushedSecret });
        block(why, row.path, "content", { secretLeak: true, pushed, commit: sha, file: mask(row.path) });
      }
      if (forbidden.test(row.path)) {
        const why = "forbidden filename";
        const pushed = await notifyIfPushed(dir, sha, row.path, why, { remoteTips, onPushedSecret });
        block(why, row.path, "content", { secretLeak: true, pushed, commit: sha, file: mask(row.path) });
      }
      if (sha === commit) watch(row.path);
      if (row.type !== "blob") {
        if (!submodules || row.mode !== "160000" || !/^[a-f0-9]{40}$/.test(row.id)) block("unapproved submodule", row.path);
        continue;
      }
      if (row.mode === "120000" || !inspected.has(row.id)) pending.push(row);
      inspected.add(row.id);
    }
    if (sha === commit) for (const path of baseline.keys()) if (!present.has(path)) watch(path);
    for (let i = 0; i < pending.length; i += 128) {
      const part = pending.slice(i, i + 128);
      const data = await blobs(dir, part.map(r => r.id));
      for (const [j, row] of part.entries()) await checkBlob(row, data[j], { dir, sha, remoteTips, onPushedSecret });
    }
  }
  if (outbound) {
    const diff = await git(dir, ["log", "--no-ext-diff", "--no-textconv", "--no-renames", "--format=", "-p", "-m", range]);
    const added = diff.split("\n").filter(line => line.startsWith("+")).map(line => line.slice(1)).join("\n");
    const messages = log.split("\0").filter((_, i) => i % 2).join("\n");
    if (await outbound((messages + "\n" + added).trimEnd()) !== true) block("private details cannot leave this repository");
  }
  if (watched.size) {
    const paths = [...watched].sort();
    const diff = await git(dir, ["log", "--no-ext-diff", "--no-textconv", "--no-renames", "--diff-merges=first-parent", "-p", "--format=", range, "--", ...paths]);
    const after = new Map(final.map(r => [r.path, r.mode + " " + r.id]));
    const entries = paths.map(path => [path, baseline.get(path) ?? null, after.get(path) ?? null]);
    const change = hash("sha256", JSON.stringify(entries));
    const policyChange = policyWatched.size > 0;
    const request = { text: mask(paths.join("\n") + "\n" + diff), origin: 0, far: true, zone, ref, base, commit, paths, entries, change,
      policyChange, outsideArea: [...outsideArea].sort(), areas: areas ? [...areas] : [] };
    if (await approve?.(request, reviewed) !== true) {
      const reason = policyChange
        ? "policy change requires approval"
        : request.held
          ? "held content requires approval"
          : `change outside task Changes/areas (${areas.join(", ")}) requires approval; keep report files outside the checkout or adjust its areas`;
      block(reason, paths[0]);
    }
  }
  return { commit, inspected: inspected.size, watched: [...watched] };
}
