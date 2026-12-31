/** How wide words are in the small letters of the page, so that whatever holds them can leave them room. Without a browser it is a fair guess. */
const known = new Map(), pens = new Map();
globalThis.document?.fonts?.ready.then(() => { known.clear(); pens.clear(); });

function penOf(weight) {
  if (!pens.has(weight)) {
    const pen = document.createElement?.("canvas").getContext?.("2d") ?? null;
    if (pen) { const style = getComputedStyle(document.documentElement), of = (name) => style.getPropertyValue(name); pen.font = `${of("--" + weight)} ${of("--small")} ${of("--face")}`; }
    pens.set(weight, pen);
  }
  return pens.get(weight);
}
export function wideOf(text, weight = "regular") {
  const key = weight + text;
  if (!known.has(key)) {
    const pen = penOf(weight), seams = text.match(/[\u3400-\u9fff](?=[\w])|[\w](?=[\u3400-\u9fff])/g)?.length ?? 0; // text-autospace sets an eighth of an em there
    if (known.size > 4000) known.clear();
    known.set(key, (pen ? pen.measureText(text).width : [...text].reduce((sum, letter) => sum + (letter > "\u2e80" ? 13 : 7), 0)) + 1.9 * seams);
  }
  return known.get(key);
}
