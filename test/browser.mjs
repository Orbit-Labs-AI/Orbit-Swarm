/** Just enough of a browser to load the modules of the page in Node. What needs a real one is in page.mjs and pixels.mjs. */
import fs from "node:fs";
import path from "node:path";

const nothing = () => {};
Object.assign(globalThis, {
  document: { documentElement: { lang: "en", dataset: {}, addEventListener: nothing }, addEventListener: nothing, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, createElement: () => ({ style: {}, dataset: {}, getContext: () => null }), hidden: false },
  location: { hash: "#/tasks", search: "", pathname: "/" }, history: { pushState: nothing, replaceState: nothing }, localStorage: { getItem: () => null, setItem: nothing, removeItem: nothing },
  CSS: { escape: String }, matchMedia: () => ({ matches: false, addEventListener: nothing }), addEventListener: nothing, dispatchEvent: nothing, innerWidth: 1440, innerHeight: 900, scrollY: 0,
});
export const WEB = path.join(import.meta.dirname, "../web");
export const speak = (language) => { document.documentElement.lang = language === "zh" ? "zh-CN" : "en"; };
/** Every element of a drawing, and all of its words. */
export const nodes = (tree) => [tree].flat(Infinity).flatMap((one) => (one?.children ? [one, ...nodes(one.children)] : one === null || one === undefined || one === false || one === "" ? [] : [one]));
export const wordsIn = (tree) => nodes(tree).filter((one) => typeof one !== "object").join(" ");

/** A tree without a browser, as far as render() (dom.js) touches one: `words` is all that stands in it. */
class Leaf {
  nodeType = 3;
  constructor(data) { this.data = data; }
  get words() { return String(this.data); }
  remove() { const all = this.parent?.childNodes; all?.splice(all.indexOf(this), 1); this.parent = undefined; }
}
class Branch extends Leaf {
  nodeType = 1; childNodes = []; attributes = {};
  constructor(tag) { super(); this.localName = tag; }
  get words() { return this.childNodes.map((node) => node.words).join(" "); }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  getContext() { return null; }
  insertBefore(node, before) { node.remove(); node.parent = this; this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node); }
}
/** Something to render into. */
export function ground() {
  document.createElement = (tag) => new Branch(tag);
  document.createTextNode = (data) => new Leaf(data);
  return new Branch("main");
}

/** The strings and the marks of a script in their order, {text, at, end, isMark}: enough to find what is said in it. Comments, expressions and the still parts of templates are passed over. */
export function tokens(source) {
  const found = [];
  let i = 0, last = "";
  const template = () => {
    for (i++; source[i] !== "`";) if (source[i] === "\\") i += 2; else if (source.startsWith("${", i)) { found.push({ text: "{", at: ++i, end: i + 1, isMark: true }); i++; code(true); } else i++;
    i++;
  };
  const expression = () => {
    let isSet = false;
    const from = i;
    for (i++; source[i] !== "/" || isSet; i++) if (i >= source.length) throw new Error("what begins here as a regular expression has no end: " + source.slice(from, from + 60)); else if (source[i] === "\\") i++; else if (source[i] === "[") isSet = true; else if (source[i] === "]") isSet = false;
    i++;
  };
  function code(isInner) {
    for (let depth = 0; i < source.length;) {
      const c = source[i], at = i;
      if (source.startsWith("//", i)) { i = source.indexOf("\n", i); if (i < 0) i = source.length; continue; }
      if (source.startsWith("/*", i)) { i = source.indexOf("*/", i) + 2; continue; }
      if (c === '"' || c === "'") {
        for (i++; source[i] !== c; i++) if (source[i] === "\\") i++;
        found.push({ text: Function("return " + source.slice(at, ++i))(), at, end: i });
      } else if (c === "`") template();
      else if (c === "/" && (/[(,=:[!&|?{};+>\n]/.test(last) || !last || /\breturn\s*$/.test(source.slice(Math.max(0, i - 8), i)))) expression();
      else {
        i++;
        if ("([{,)]}".includes(c)) found.push({ text: c, at, end: i, isMark: true });
        if ("([{".includes(c)) depth++;
        if (")]}".includes(c) && depth-- === 0 && isInner) { last = c; return; }
      }
      if (/\S/.test(c)) last = c;
    }
  }
  code(false);
  return found;
}
/** The tokens between the bracket that opens at AT and the one that closes it, up to the first comma of its own when only the first part is asked for. */
export function inside(all, at, isFirst = false) {
  const start = all.findIndex((one) => one.isMark && one.at === at), within = [];
  for (let i = start + 1, depth = 0; i < all.length; i++) {
    const { text, isMark } = all[i];
    if (isMark && depth === 0 && (")]}".includes(text) || (isFirst && text === ","))) return { within, end: all[i].at };
    if (isMark) depth += "([{".includes(text) ? 1 : ")]}".includes(text) ? -1 : 0;
    within.push(all[i]);
  }
  throw new Error("nothing closes what opens at " + at);
}
/** The one file that others have written; it stands here as they gave it out. */
export const FOREIGN = "xterm.js";
export const scripts = () => fs.readdirSync(WEB).filter((file) => file.endsWith(".js") && file !== FOREIGN).map((file) => ({ file, source: fs.readFileSync(path.join(WEB, file), "utf8") }));
/** The words that each module brings, and its source without them. */
export const taught = () => scripts().map(({ file, source }) => {
  const words = [];
  for (;;) {
    const all = tokens(source), at = [...source.matchAll(/(?<![.\w])learn\(\{/g)].map((m) => m.index + 6).find((open) => all.some((one) => one.isMark && one.at === open));
    if (at === undefined) break;
    const { end } = inside(all, at);
    words.push(...Object.entries(Function("return " + source.slice(at, end + 1))()));
    source = source.slice(0, at - 6) + source.slice(end + 1);
  }
  return { file, words, source };
});
/** What a script says to people, as far as it stands in it: whatever begins like a sentence or a name, and whatever is handed to t(). */
export function phrases(source) {
  const all = tokens(source), found = new Set(all.filter((one) => !one.isMark && /^[A-Z“][a-z]/.test(one.text)).map((one) => one.text));
  for (const m of source.matchAll(/(?<![.\w])(?:t|say)\(/g)) {
    if (!all.some((one) => one.isMark && one.at === m.index + m[0].length - 1)) continue;
    for (const { text, isMark, at } of inside(all, m.index + m[0].length - 1, true).within) if (!isMark && /[a-z]{2}/i.test(text) && !/[=!]==? ?$/.test(source.slice(at - 5, at))) found.add(text);
  }
  return found;
}
