import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const web = path.join(import.meta.dirname, "../web"), read = (name) => fs.readFileSync(path.join(web, name), "utf8");
const names = fs.readdirSync(web), type = read("type.css"), others = names.filter((name) => name.endsWith(".css") && !["type.css", "xterm.css"].includes(name)), scripts = names.filter((name) => name.endsWith(".js") && name !== "xterm.js");
/** Every declaration of a file with its line, without comments. */
const declared = (name) => read(name).replace(/\/\*[^]*?\*\//g, (text) => text.replace(/[^\n]/g, " ")).split("\n").flatMap((line, i) => [...line.matchAll(/(?<![\w-])([a-z-]+)\s*:\s*([^;{}]+)(?=[;}])/g)].map(([, property, value]) => ({ at: `${name}:${i + 1}`, property, value: value.trim() })));
const every = others.flatMap(declared), wrong = (is) => every.filter(is).map(({ at, property, value }) => `${at} ${property}: ${value}`);

test("six sizes, three weights and the height of a line stand in type.css and nowhere else", () => {
  const root = type.slice(type.indexOf(":root {"), type.indexOf("\n}"));
  assert.deepEqual([...root.matchAll(/--(\w+): (\d+)px; +\/\*/g)].map(([, name, px]) => [name, Number(px) >= 13]), ["small", "text", "large", "head", "title", "figure"].map((name) => [name, true]));
  assert.deepEqual(wrong(({ property, value }) => property === "font-size" && !/^(var\(--(small|text|large|head|title|figure)\)|inherit|0)$/.test(value)), []);
  assert.deepEqual(wrong(({ property, value }) => property === "font-weight" && !/^(var\(--(regular|medium|bold)\)|inherit)$/.test(value)), []);
  assert.deepEqual(wrong(({ property, value }) => (property === "font" && value !== "inherit") || property === "letter-spacing" || (property === "font-family" && !/^var\(--(face|code)\)$/.test(value))), []);
  assert.deepEqual(wrong(({ at, property, value }) => property === "line-height" && value !== "0" && !at.startsWith("wake.css")), []);
  for (const name of scripts) assert.doesNotMatch(read(name), /font(-size|Size)?\s*[:=]\s*["'`][^"'`]*\d+px|"Source Sans"|"font-size"|"font-weight"/, name + " sets letters of its own");
});

test("P33 a hair and seven steps of four are all distances there are, and no other file has one of its own", () => {
  const steps = [...type.matchAll(/--(hair|s\d+): (\d+)px/g)].map(([, name, px]) => [name, Number(px)]);
  assert.deepEqual(steps, [["hair", 2], ...[4, 8, 12, 16, 24, 32, 48].map((n) => ["s" + n, n])]);
  assert.deepEqual(wrong(({ property, value }) => /^((row-|column-)?gap|(padding|margin)(-.+)?)$/.test(property) && /\d(px|r?em)\b/.test(value)), []);
});

test("every color comes from type.css, and none of the old green and violet is left", () => {
  const plain = /#[\da-f]{3,8}\b|\b(rgba?|hsla?|oklch|oklab|lab|lch)\(|\b(white|black|red|green|blue|purple|violet|orange|gold|gray|grey)\b/i;
  assert.deepEqual(wrong(({ property, value }) => !/mask/.test(property) && plain.test(value.replace(/var\([^)]*\)/g, ""))), []);
  for (const name of scripts) assert.doesNotMatch(read(name), /["'`(\s]#[\da-f]{6}\b|\b(rgba?|hsla?)\(\s*\d/i, name + " paints with a color of its own");
  const hue = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)), max = Math.max(r, g, b), d = max - Math.min(r, g, b); return d < 28 ? null : (60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4)); };
  for (const [hex] of type.matchAll(/#[\da-f]{6}\b/g)) { const h = hue(hex); assert.ok(h === null || !((h > 75 && h < 170) || (h > 245 && h < 325)), hex + " is green or violet"); }
});

test("both looks have the same names, and in each words are at least 4.5 to every ground they stand on, signs 3", () => {
  const blockOf = (start) => type.slice(type.indexOf(start), type.indexOf("\n}", type.indexOf(start))), read_ = (text) => Object.fromEntries([...text.replace(/\/\*[^]*?\*\//g, "").matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value]));
  const paper = read_(blockOf(":root {")), navy = read_(blockOf('[data-look="navy"] {'));
  assert.deepEqual(Object.keys(navy).filter((name) => !(name in paper)), []);
  const light = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const [look, values] of Object.entries({ paper, navy: { ...paper, ...navy } })) for (const theme of [0, 1]) {
    const of = (name) => { const value = values[name].replace(/^var\(--([\w-]+)\)$/, (_, other) => values[other]), hexes = value.match(/#[\da-f]{6}/g); return hexes[theme] ?? hexes[0]; };
    const least = (n, over, under) => assert.ok(contrast(of(over), of(under)) >= n, [look, theme ? "night" : "day", over, "on", under, contrast(of(over), of(under)).toFixed(2)].join(" "));
    for (const ground of ["ground", "raised"]) {
      for (const name of ["ink", "soft", "ai", "good-text", "warn", "bad"]) least(4.5, name, ground);
      for (const name of ["good", ...Array.from({ length: 8 }, (_, i) => "series-" + (i + 1))]) least(3, name, ground);
    }
    least(4.5, "on-good", "good-area");
    least(3, "tick", "good-area");
    least(4.5, "on-bad", "bad");
  }
});

test("the letters are one file under 30 KB and carry their license", () => {
  assert.ok(fs.statSync(path.join(web, "fonts/funnel.woff2")).size < 30_000);
  assert.match(read("fonts/OFL.txt"), /Funnel Project Authors/);
});

test("#36883 mobile CSS keeps .headline compact on one row and keeps .row.job.loan title/icon visible with col-3 button", () => {
  const ops = read("operations.css"), style = read("style.css");
  assert.match(ops, /\.row\.job > \.soft:not\(\.title, \.who, \[data-sign\]\)\s*\{\s*display:\s*none;/);
  assert.match(ops, /\.row\.loan > \.button\s*\{\s*grid-area:\s*1 \/ 3 \/ span 2;/);
  const slim = style.slice(style.indexOf("@container pane (max-width: 759px)"));
  assert.match(slim, /\.headline > \.away, \.headline\.long > :is\(p, \.compose-line\)\s*\{\s*grid-area:\s*2 \/ 1 \/ auto \/ -1;/);
  assert.doesNotMatch(slim, /\.headline > :is\(\.away, p\)/);
});
