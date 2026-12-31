import { hash } from "node:crypto";
import { merge } from "./merge.mjs";
import { fail } from "../../core/answer.mjs";
import { check } from "../../core/guard.mjs";

function bad() { fail("content", "invalid entry address: use up to 8 parts of at most 80 characters each"); }
export function screenAddress(hub, row, caller) {
  const result = check(hub, { text: row.place, from: caller, where: "path", zone: row.zone, place: row.zone });
  if (result.forced === "full") fail("content", result.say);
  if (result.action !== "pass" && (result.hits.length || result.action !== "hold" || result.forced === "timeout"))
    fail("content", "the guard refused this entry address; choose a descriptive name");
}
export const fold = text => text.normalize().toLowerCase().normalize();
export function address(word, zone = null) {
  if (typeof word !== "string" || word.length > 2048) bad();
  const [where, ...heading] = word.split("#"), info = {};
  if (heading.length) info.part = heading.join("#") || bad();
  const source = where.replace(/@(\d+)$/, (_, n) => {
    if (!Number.isSafeInteger(+n) || +n < 1) bad();
    info.n = +n;
    return "";
  });
  if (/^A\d+$/.test(source)) {
    const id = +source.slice(1);
    if (!Number.isSafeInteger(id) || id < 1) bad();
    return { id, ...info };
  }
  const colon = source.indexOf(":"), key = source.slice(colon + 1);
  if (colon !== -1) {
    const vault = source.slice(0, colon);
    if (/^@[-\w.]+(?:\/[-\w.]+)?$/.test(vault)) info.session = vault.slice(1);
    else if (/^T\d+$/.test(vault)) info.task = vault;
    else if (/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(vault)) zone = vault === "swarm" ? null : vault;
    else bad();
  }
  if (key.startsWith("/")) {
    if (info.task || info.session) bad();
    const parts = key === "/" ? [] : key.slice(1).replace(/\/$/, "").split("/");
    if (parts.length > 8 || parts.some(p => !p.trim() || p.startsWith(".") ||
      !/^[\p{L}\p{N} _.\-]{1,80}$/u.test(p.normalize()))) bad();
    return { zone, place: key, fold: fold(key), ...info };
  }
  if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(key)) bad();
  if (info.task || info.session) return { type: key, ...info };
  return colon < 0 ? { name: key, ...info } : { zone, type: key, ...info };
}

const beside = cause => ({ state: "beside", cause });
export function decide({ held, offline, head, base, digest, review, propose, effect, text }) {
  if (held) return beside("guard");
  if (offline && !base) return beside("unknown base");
  if (head && head.digest === digest && !effect && !propose) return { state: "same" };
  if (head && !base) fail("state", "read the current version first or give its number with --base");
  if (review || propose) return beside("review");
  if (!head || head.n === base.n) return { state: "head" };
  if ([text, base.text, head.text].some(t => typeof t !== "string")) return beside("clash");
  const result = merge(base.text, text, head.text);
  return result.places ? { ...beside("clash"), places: result.places } : { state: "head", merged: result.text };
}

export function outline(text) {
  const lines = text.split("\n"), out = [], open = [];
  let fence;
  for (let i = 0; i < lines.length; i++) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i])?.[1];
    if (fence) {
      if (mark?.startsWith(fence) && !lines[i].trim().slice(mark.length)) fence = undefined;
    } else if (mark) fence = mark;
    else {
      const m = /^(#{1,6})\s+(.+)/.exec(lines[i]);
      if (!m) continue;
      const level = m[1].length;
      while (open.at(-1)?.level >= level) open.pop().to = i;
      const item = { name: m[2].trim(), level, line: i + 1, to: lines.length };
      open.push(item);
      out.push(item);
    }
  }
  return out;
}

export function chapter(text, part) {
  const lines = text.split("\n"), range = /^(\d+)-(\d+)$/.exec(part);
  if (range && +range[1] > 0 && +range[2] >= +range[1] && +range[2] <= lines.length)
    return lines.slice(+range[1] - 1, +range[2]).join("\n");
  const hits = outline(text).filter(h => fold(h.name) === fold(part));
  if (!hits.length) fail("missing", "there is no such part");
  if (hits.length > 1) fail("usage", "choose a part: " + hits.map(h => h.line + "-" + h.to).join(", "));
  return lines.slice(hits[0].line - 1, hits[0].to).join("\n");
}

export function cohort(root, share) {
  if (!Number.isInteger(share) || share < 1 || share > 100) fail("usage", "share must be from 1 to 100");
  return hash("sha256", root, "buffer").readUInt32BE() % 100 < share;
}
