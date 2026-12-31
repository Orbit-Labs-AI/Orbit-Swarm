const LIKE = { а:"a", е:"e", о:"o", с:"c", р:"p", і:"i", ј:"j", х:"x", у:"y", ѕ:"s", к:"k", т:"t", в:"b", н:"h", м:"m",
  α:"a", ε:"e", ο:"o", ρ:"p", ι:"i", κ:"k", χ:"x", τ:"t", ν:"v", "。":".", "∕":"/", "⁄":"/", "−":"-", "‐":"-" };
const ENTITY = { amp:"&", lt:"<", gt:">", quot:'"', apos:"'", nbsp:" ", colon:":", equals:"=", commat:"@", period:".",
  sol:"/", bsol:"\\", lowbar:"_", hyphen:"-", tab:" ", newline:"\n", zerowidthspace:"" };
const numeric = (n) => n <= 0x10ffff ? String.fromCodePoint(n) : "";
/** Every character that LIKE has a letter for, in both cases: a page of Chinese would otherwise ask it for each of its characters. */
const ALIKE = new RegExp("[" + Object.keys(LIKE).flatMap(c => [c, c.toUpperCase()]).map(c => RegExp.escape(c)).join("") + "]", "gu");

export function fold(text) {
  if (/^[\x20-\x7e\n\r\t]*$/.test(text)) return text;
  return text.normalize("NFKD").replace(/[\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\0-\x08\x0b-\x1f]+/gu, "")
    .replace(ALIKE, c => LIKE[c.toLowerCase()]);
}

function decoded(text) {
  if (text.includes("%")) text = text.replace(/(?:%[\da-f]{2})+/gi, value => Buffer.from(value.replaceAll("%", ""), "hex").toString());
  if (text.includes("&")) text = text.replace(/&(?:#x([\da-f]{1,6});?|#(\d{1,7});?|([a-z]{2,18});)/gi,
    (all, hex, n, word) => word ? ENTITY[word.toLowerCase()] ?? all : numeric(hex ? parseInt(hex, 16) : Number(n)));
  if (text.includes("\\")) text = text.replace(/\\(?:u([\da-f]{4})|x([\da-f]{2})|u\{([\da-f]{1,6})\}|([ \x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]))/gi,
    (_, u, x, long, c) => c ?? numeric(parseInt(u ?? x ?? long, 16)));
  return fold(text);
}

export function plain(text) {
  return text.replace(/<[^<>\n]{1,512}>/g, "").replace(/\]\([^()\n]{0,1024}\)/g, "")
    .replace(/[\x60*\[\]~]|_{2,}/g, "").replace(/^[ \t]{0,12}(?:>[ \t]*|\d+[ \t]*[|:][ \t]*)/gm, "");
}

function* views(text) {
  let view = fold(text);
  yield view;
  if (!/[\\&%]/.test(view)) return;
  for (let i = 0; i < 3; i++) {
    const next = decoded(view);
    if (view === next) return;
    yield view = next;
  }
}

export function* readings(text) {
  let view;
  for (view of views(text)) yield [view];
  if (/[<\x60*[\]~\r\n]/.test(view) || view.includes("__")) {
    const visible = plain(view).replace(/[\r\n]+/g, "");
    if (visible !== view) yield [visible, true];
  }
  if (!/[A-Za-z\d+/_-]{8}/.test(view)) return;
  for (const [word] of view.matchAll(/[A-Za-z\d+/_-]{8,}={0,2}/g)) {
    if (!/[A-Z\d+/=]/.test(word)) continue;
    const data = Buffer.from(word, "base64").toString();
    if (!/[\uFFFD\0-\x08]/.test(data)) yield [decoded(data)];
  }
}
