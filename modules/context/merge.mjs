
import { diff } from "node:util";
/** Lines; a line above 200 characters falls into its sentences. Joined they give the text back. */
export const units = text => text.split(/(?<=\n)/).flatMap(line => line.length > 200 ? line.split(/(?<=[.!?]["')\]]?\s+|[。！？；])(?=\S)/u) : [line]);
export const MOST = 2000;
export function changes(from, to) {
  let a = 0, z = 0;
  while (a < from.length && a < to.length && from[a] === to[a]) a++;
  while (z < from.length - a && z < to.length - a && from.at(-1 - z) === to.at(-1 - z)) z++;
  const mid = from.slice(a, from.length - z), put = to.slice(a, to.length - z);
  if (!mid.length && !put.length) return [];
  if (mid.length > MOST || put.length > MOST) return undefined;
  const out = []; let at = a, open;
  for (const [op, value] of mid.length && put.length ? diff(put, mid) : [...mid.map(v => [-1, v]), ...put.map(v => [1, v])]) {
    if (op === 0) { at++; open = undefined; continue; }
    if (!open) out.push(open = { from: at, to: at, put: [] });
    if (op === 1) open.put.push(value); else open.to = ++at;
  }
  // Among equal units a change could stand in several places. Put it at the last, so that the same change on both sides is seen as one.
  for (const [i, h] of out.entries()) {
    const end = out[i + 1]?.from ?? from.length;
    if (!h.put.length) while (h.to < end && from[h.from] === from[h.to]) { h.from++; h.to++; }
    else if (h.from === h.to) while (h.to < end && h.put[0] === from[h.to]) { h.put.push(h.put.shift()); h.from++; h.to++; }
  }
  return out;
}
const trim = text => text.replace(/\r?\n$/, "");
/** Where a place lies in the joined text, for whoever puts other words there: from AT on SIZE characters are those of LEFT, and ENDS says for each side whether its line ends with it. */
const spot = (at, left, right) => ({ at, size: left.length, ends: [left, right].map(text => text.endsWith("\n")) });
function piece(base, group, from, to) {
  let at = from, text = "";
  for (const h of group) {
    text += base.slice(at, h.from).join("") + h.put.join("");
    at = h.to;
  }
  return text + base.slice(at, to).join("");
}

export function merge(base, mine, theirs) {
  const b = units(base), a = changes(b, units(mine)), c = changes(b, units(theirs));
  if (!a || !c) return { text: mine, places: [{ line: 1, lines: mine.split("\n").length, mine: trim(mine), theirs: trim(theirs), ...spot(0, mine, theirs) }], joined: 0 };
  const all = [...a.map(h => ({ ...h, side: 0 })), ...c.map(h => ({ ...h, side: 1 }))].sort((x, y) => x.from - y.from || x.to - y.to);
  const places = [];
  let at = 0, joined = 0, text = "", marked = "", line = 1;
  for (let i = 0; i < all.length;) {
    const from = all[i].from, group = [[], []];
    let to = all[i].to;
    while (i < all.length && all[i].from <= to) {
      const h = all[i++];
      group[h.side].push(h);
      to = Math.max(to, h.to);
    }
    const before = b.slice(at, from).join("");
    line += before.split("\n").length - 1;
    const left = piece(b, group[0], from, to), right = piece(b, group[1], from, to);
    const chosen = group[0].length ? left : right;
    text += before + chosen;
    if (group[0].length && group[1].length && left !== right) {
      places.push({ line, lines: left ? trim(left).split("\n").length : 0, mine: trim(left), theirs: trim(right), ...spot(text.length - chosen.length, left, right) });
      marked += before + "<<<<<<< head\n" + trim(left) + "\n=======\n" + trim(right) + "\n>>>>>>> other\n";
    } else {
      joined++;
      marked += before + chosen;
    }
    line += chosen.split("\n").length - 1;
    at = to;
  }
  const rest = b.slice(at).join("");
  return { text: text + rest, joined, ...(places.length ? { places, marked: marked + rest } : {}) };
}
