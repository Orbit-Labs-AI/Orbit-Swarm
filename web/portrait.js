import { deed } from "./deed.js";
import { h } from "./dom.js";
import { learn, t } from "./say.js";
import { changed } from "./store.js";
import { percent } from "./words.js";

learn({
  "Save a picture": "保存图片", "A still picture": "静态图", "2,560 × 1,440 pixels, PNG": "2560 × 1440 像素，PNG", "A loop of eight seconds": "8 秒循环动图", "1,280 × 720 pixels, WebP": "1280 × 720 像素，WebP",
  "Write the names of the zones into it": "写上分区名称", "It will say: {names}": "图上会写：{names}", "Nobody can tell from it whose swarm it is.": "图上没有任何名称。", Save: "保存", "Drawing, {share}": "正在绘制，{share}", "This browser can't make a moving picture; Chrome and Edge can.": "此浏览器无法生成动图，可改用 Chrome 或 Edge。",
});
const WIDE = 1280, HIGH = 720, FRAMES = 15, SECONDS = 8, BLEND = 0.5; // pixels, pixels, a second, seconds, seconds

const LITTLE = (value, bytes) => Array.from({ length: bytes }, (_, i) => (value >>> (8 * i)) & 255), NAME = (text) => [...text].map((c) => c.charCodeAt(0));
/** A chunk of a RIFF file: its name, how long it is, and its content, which always ends on an even byte. */
const chunk = (name, ...parts) => { const size = parts.reduce((n, part) => n + part.length, 0); return [Uint8Array.from([...NAME(name), ...LITTLE(size, 4)]), ...parts.map((part) => Uint8Array.from(part)), ...(size % 2 ? [new Uint8Array(1)] : [])]; };
/** The picture itself out of a WebP file, without what surrounds it there. */
export function imageIn(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  for (let at = 12; at + 8 <= bytes.length;) {
    const name = String.fromCharCode(...bytes.subarray(at, at + 4)), size = view.getUint32(at + 4, true), end = at + 8 + size + (size % 2);
    if (name === "VP8 " || name === "VP8L") return bytes.subarray(at, end);
    at = end;
  }
  throw new Error("the browser gave no WebP picture");
}
/** One WebP file that shows FRAMES, each a WebP picture of WIDTH by HEIGHT, for MS each, over and over. It says nothing but the pictures. */
export function animated(frames, { width, height, ms }) {
  const parts = [chunk("VP8X", [2, 0, 0, 0, ...LITTLE(width - 1, 3), ...LITTLE(height - 1, 3)]), chunk("ANIM", [0, 0, 0, 255, 0, 0]),
    ...frames.map((bytes) => chunk("ANMF", [0, 0, 0, 0, 0, 0, ...LITTLE(width - 1, 3), ...LITTLE(height - 1, 3), ...LITTLE(ms, 3), 2], imageIn(bytes)))].flat();
  const size = parts.reduce((n, part) => n + part.length, 4), file = new Uint8Array(8 + size);
  file.set([...NAME("RIFF"), ...LITTLE(size, 4), ...NAME("WEBP")]);
  let at = 12;
  for (const part of parts) { file.set(part, at); at += part.length; }
  return file;
}
/** What frame N of the loop is made of: how many seconds after the beginning, and, while the end runs over into the beginning, how much of the time SECONDS later still lies over it. */
export const mixOf = (n) => { const at = n / FRAMES; return { at, over: Math.max(0, 1 - at / BLEND) }; };

const own = { kind: "still", isNamed: false, share: undefined, says: "" };
const canvasOf = (dots) => { const canvas = Object.assign(document.createElement("canvas"), { width: WIDE * dots, height: HIGH * dots }); return [canvas, canvas.getContext("2d", { alpha: false })]; };
/** Paints what FRAME gives onto a sheet with the ground of the page, what comes LATER over it as far as it counts, and the names if they are wanted. */
function sheetOf(frame, dots) {
  const [sheet, ctx] = canvasOf(dots), [next, over_] = canvasOf(dots), probe = document.body.appendChild(document.createElement("i"));
  const ink = Object.fromEntries(["ground", "ink", "soft"].map((name) => { probe.style.color = `var(--${name})`; return [name, getComputedStyle(probe).color]; })), size = parseFloat(getComputedStyle(probe).fontSize), family = getComputedStyle(probe).fontFamily;
  probe.remove();
  const lay = (to, picture) => { to.fillStyle = ink.ground; to.fillRect(0, 0, sheet.width, sheet.height); to.drawImage(picture, 0, 0); };
  return { sheet, draw(at, isLive, share = 0) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    lay(ctx, frame.paint(at, isLive));
    if (share) { lay(over_, frame.paint(at + SECONDS)); ctx.globalAlpha = share; ctx.drawImage(next, 0, 0); }
    if (!own.isNamed) return;
    ctx.setTransform(dots, 0, 0, dots, 0, 0);
    ctx.globalAlpha = 1;
    Object.assign(ctx, { textAlign: "center", textBaseline: "top", shadowColor: ink.ground, shadowBlur: 6 * dots });
    for (const { x, y, title, facts } of frame.names) for (const [text, weight, tone, dy] of [[title, 600, ink.ink, 0], [facts, 400, ink.soft, 1.45 * size]]) { Object.assign(ctx, { font: `${weight} ${size}px ${family}`, fillStyle: tone }); ctx.fillText(text, x, y + dy); }
    ctx.shadowBlur = 0;
  } };
}
const blobOf = (canvas, type, quality) => new Promise((done) => canvas.toBlob(done, type, quality));
function hand(blob, end) {
  const two = (n) => String(n).padStart(2, "0"), at = new Date(), link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `sky-${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}.${end}` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
/** Draws the picture and gives it to whoever asked. FRAMED is the sky in a frame of its own (stage.js). */
async function save(framed) {
  const isLoop = own.kind === "loop", dots = isLoop ? 1 : 2, frame = framed(WIDE, HIGH, dots), { sheet, draw } = sheetOf(frame, dots);
  Object.assign(own, { share: 0, says: "" });
  changed();
  try {
    if (!isLoop) { draw(0, true); return hand(await blobOf(sheet, "image/png"), "png"); }
    const frames = [], many = SECONDS * FRAMES;
    for (let n = 0; n < many; n++) {
      const { at, over } = mixOf(n);
      draw(at, false, over);
      const blob = await blobOf(sheet, "image/webp", 0.86);
      if (blob?.type !== "image/webp") { own.says = "This browser can't make a moving picture; Chrome and Edge can."; return; }
      frames.push(new Uint8Array(await blob.arrayBuffer()));
      if (n % 6 === 0) { own.share = n / many; changed(); }
    }
    hand(new Blob([animated(frames, { width: WIDE, height: HIGH, ms: Math.round(1000 / FRAMES) })], { type: "image/webp" }), "webp");
  } finally {
    frame.end();
    own.share = undefined;
    changed();
  }
}

/** The way to a picture of the sky for a document or a page. Nothing in it says whose it is unless one wants the names, and then one reads them first. */
export function portrait(framed) {
  const kind = (id, name, says) => h("label", { key: id }, h("input", { type: "radio", name: "portrait", checked: own.kind === id, onchange: () => { own.kind = id; changed(); } }), h("span", null, h("b", null, t(name)), h("small", null, t(says)))), isBusy = own.share !== undefined;
  return [deed("picture", "Save a picture", undefined, { popovertarget: "portrait", "aria-haspopup": "dialog" }),
    h("div", { id: "portrait", key: "portrait", class: "menu portrait", popover: "auto", role: "dialog", "aria-label": t("Save a picture"), ontoggle: (event) => { own.isOpen = event.newState === "open"; if (own.isOpen) { const frame = framed(WIDE, HIGH, 0.1); own.names = frame.names.map(({ title }) => title); frame.end(); } changed(); } },
      own.isOpen ? [kind("still", "A still picture", "2,560 × 1,440 pixels, PNG"), kind("loop", "A loop of eight seconds", "1,280 × 720 pixels, WebP"),
        own.names?.length ? h("label", { key: "names" }, h("input", { type: "checkbox", checked: own.isNamed, onchange: (event) => { own.isNamed = event.target.checked; changed(); } }), h("span", null, h("b", null, t("Write the names of the zones into it")), h("small", null, own.isNamed ? t("It will say: {names}", { names: own.names.join(", ") }) : t("Nobody can tell from it whose swarm it is.")))) : null,
        h("button", { key: "save", type: "button", class: "button main", disabled: isBusy, onclick: () => void save(framed) }, isBusy ? t("Drawing, {share}", { share: percent(own.share) }) : t("Save")), own.says ? h("p", { key: "says", role: "status" }, t(own.says)) : null] : null)];
}
