// From the windows of a board to one picture: photographs each window of a plate and joins them on a transparent ground.
import { fork } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { NOW } from "./harbour.mjs";
import { story } from "../../surface/story.mjs";
import { EDGE, place, social, WIDTH } from "./plates.mjs";
import { frame } from "./style.mjs";

const SCALE = 2.5, LIMIT = 500_000;

const freePort = () => new Promise((done, wrong) => { const probe = createServer().once("error", wrong).listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => done(port)); }); });

/** A board that plays the scene of LANGUAGE, with the way in and the names of what is in it. */
export async function board(language) {
  const port = await freePort(), child = fork(resolve(import.meta.dirname, "../../test/trial.mjs"), [join(import.meta.dirname, "harbour." + language + ".mjs"), String(port)], { stdio: ["ignore", "ignore", "inherit", "ipc"], env: { ...process.env, TZ: "UTC" } });
  const { promise, resolve: ready, reject } = Promise.withResolvers();
  child.once("message", ready).once("exit", () => reject(Error("The scene in " + language + " ended before it was ready.")));
  const { words } = await import("./harbour." + language + ".mjs");
  const kept = await promise, origin = "http://127.0.0.1:" + port;
  return { ...kept, language, words, now: NOW, origin, strange: () => strange(origin, kept.cookie), close: () => child.connected && child.disconnect() };
}

/** What the server itself ran into while its pictures were taken, on a busy machine for instance. It would stand in them, and the story knows nothing of it. */
async function strange(origin, cookie) {
  const { rows } = await (await fetch(origin + "/api/troubles", { headers: { cookie } })).json();
  return rows.filter((one) => one.class === "hub").map((one) => one.title);
}

/**
 * The board of `swarm demo` in LANGUAGE, as the reader of a tutorial has it before him; it knows the type that the last tutorial writes. SINCE waits until a question is open and one
 * test has failed and passed ("begun"), or until the first request is finished and waits for him ("finished"). The story is played faster than for a visitor.
 */
export async function demo(language) {
  const { startDemo } = await import("../../surface/demo.mjs"), { client, loginUrl, stop } = await startDemo({ open: false, language, pace: 0.4 }), { origin, hash } = new URL(loginUrl);
  const { headers } = await fetch(origin + "/enter", { method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify({ code: hash.slice(1) }) });
  const [, text] = /\x60{3}json\n([^]*?)\n\x60{3}/.exec(await readFile(resolve(import.meta.dirname, "../../docs/guide/types" + (language === "en" ? "" : ".zh-CN") + ".md"), "utf8"));
  await client.do("type.add", { file: { name: "walk.json", text } });
  const moments = { begun: Promise.withResolvers(), finished: Promise.withResolvers() }, all = Object.values(moments);
  for (const { promise } of all) promise.catch(() => {}); // whoever waits for it is told
  const follow = async () => {
    for await (const { kind, ref } of client.follow({ since: 0 }, { signal: AbortSignal.timeout(240_000) })) {
      if (kind === "task.landing" && ref === "task/coastline/zoom") moments.begun.resolve();
      if (kind === "task.done" && ref === "task/core-2") return moments.finished.resolve();
    }
  };
  follow().catch((error) => all.forEach(({ reject }) => reject(error)));
  return { origin, cookie: headers.get("set-cookie").split(";")[0], names: {}, language, words: await story(language), strange: () => strange(origin, headers.get("set-cookie").split(";")[0]), since: (moment) => moments[moment].promise, close: stop };
}

/** Waits until the page has its line to the board, and the sky its zones: what one writes before that, it can't ask about, and what one sees is empty. */
async function online(page) {
  const isOn = "(async () => (await import(new URL('store.js', document.querySelector('script[type=module]').src))).state.live && Boolean(document.querySelector('main button.zone') ?? !document.querySelector('.stage')))()";
  for (let left = 100; !(await page.ask(isOn)); left--) { if (!left) throw Error("the board does not answer"); await pause(100); }
  await page.settled();
}

async function photograph(camera, { width, height, at, css, act, draw, parts, moves, touch = false }, ground, { language, words, origin, cookie, names, now }) {
  const page = await camera.page({ width, height, scale: SCALE, dark: ground === "dark", now, cookie, origin, touch, keep: { "swarm language": language } });
  try {
    if (draw) { await page.draw(draw(names, words)); return { picture: await page.shoot(), width, height }; }
    await page.go(origin + "/" + at(names));
    await online(page);
    await act?.(page, words);
    if (css) await page.ask("document.head.append(Object.assign(document.createElement('style'), { textContent: " + JSON.stringify(css) + " })), 0");
    await page.settled();
    if (parts) { // a part may still grow, by what the board answers to the words just written into it
      let clip, same = 0;
      for (let left = 24; same < 4; left--) {
        if (!left) throw Error("It keeps changing its size.");
        const now = await page.ask("(" + around + ")(" + JSON.stringify(parts) + ")");
        same = JSON.stringify(now) === JSON.stringify(clip) ? same + 1 : 0;
        clip = now;
        await pause(250);
      }
      const { above, beside } = await page.ask("(" + cutThrough + ")(" + JSON.stringify(clip) + ")");
      refuse(above, beside);
      return { picture: await page.shoot(clip), ...clip };
    }
    const { above, below, beside } = await page.ask("(" + cutThrough + ")()");
    refuse(above, beside);
    const isWhole = !css, isPhone = width < 760; // a page with its navigation: that goes on below the edge, except on a phone, where it is the bar at the foot
    if (isWhole ? !isPhone : below.length) await page.ask("(" + fade + ")()");
    return { picture: await page.shoot(undefined, "png", undefined, moves), width, height };
  } finally { await page.close(); }
}

/** Runs in the page: the rectangle around all PARTS, with room at every side; a dialog is a window by itself and brings its own. */
async function around(parts) {
  const { t } = await import(new URL("say.js", document.querySelector("script[type=module]").src));
  const boxes = parts.map((part, i, [first]) => {
    if (part.until) { const { left, width } = document.querySelector(first).getBoundingClientRect(); return new DOMRect(left, document.querySelector(part.until).getBoundingClientRect().top - 12, width, 0); }
    const one = part.heading ? [...document.querySelectorAll("h2, h3")].find((node) => node.textContent.startsWith(t(part.heading)))?.closest("section") : document.querySelector(part);
    if (!one?.checkVisibility()) throw Error("There is no " + (part.heading ?? part));
    return one.getBoundingClientRect();
  });
  const [across, along] = parts.includes("dialog[open]") ? [0, 0] : [20, 12];
  const left = Math.min(...boxes.map((box) => box.left)) - across, top = Math.min(...boxes.map((box) => box.top)) - along, right = Math.max(...boxes.map((box) => box.right)) + across, bottom = Math.max(...boxes.map((box) => box.bottom)) + along;
  if (bottom > innerHeight || top < 0) throw Error("The window is too low for it: " + Math.round(top) + " to " + Math.round(bottom) + " of " + innerHeight);
  const x = Math.max(0, Math.floor(left)), y = Math.floor(top);
  return { x, y, width: Math.min(innerWidth, Math.ceil(right)) - x, height: Math.ceil(bottom) - y };
}

function refuse(above, beside) { for (const [edge, words] of [["upper", above], ["right", beside]]) if (words.length) throw Error("the " + edge + " edge cuts through " + words.map((one) => "“" + one + "”").join(", ")); }
/** Runs in the page: the words that the upper, the lower and the right edge of the window cut through, as far as they lie in the part that is taken. What the page itself lets fade at its end (.tail) isn't cut. */
function cutThrough({ x = 0, y = 0, width = innerWidth, height = innerHeight } = {}) {
  const above = new Set(), below = new Set(), beside = new Set(), main = document.querySelector(".pane, main")?.getBoundingClientRect(), floor = Math.min(innerHeight, main?.bottom ?? innerHeight), walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), range = document.createRange();
  for (let node; (node = walk.nextNode());) {
    const { parentElement: owner } = node;
    if (!node.data.trim() || !owner.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    range.selectNodeContents(node);
    const row = owner.closest(".views-list, .tabs")?.getBoundingClientRect(); // a row that has been scrolled cuts its first word
    for (const { left, right, top, bottom } of range.getClientRects()) {
      if (row && left < row.left - 3 && right > row.left + 3 && top < y + height && bottom > y) beside.add(node.data.trim().slice(0, 30));
      if (bottom < y || top > y + height || right < x || left > x + width || !document.elementsFromPoint(Math.min(left + 1, innerWidth - 2), Math.min(Math.max(top, y) + 1, innerHeight - 2)).includes(owner)) continue;
      if (top < y - 3 && bottom - y > 0.4 * (bottom - top)) above.add(node.data.trim().slice(0, 30));
      if (left < innerWidth && top < floor - 1 && bottom > floor - 6) below.add(node.data.trim().slice(0, 30));
      if (top < innerHeight && left < innerWidth - 1 && right > innerWidth + 3 && !owner.closest(".tail")) beside.add(node.data.trim().slice(0, 30));
    }
  }
  return { above: [...above].slice(0, 4), below: [...below], beside: [...beside].slice(0, 4) };
}
/** Runs in the page: where it goes on below the edge, its last lines fade, in the navigation as well as in the place beside it. */
function fade() {
  for (const part of [document.querySelector("nav"), document.querySelector(".pane, main") ?? document.body]) {
    if (!part?.checkVisibility()) continue;
    const { left, width, height, bottom } = part.getBoundingClientRect(), under = Math.max(0, innerHeight - bottom);
    if (part.matches("nav") && height < width) continue; // on a phone it is the bar above
    let ground = part;
    while (ground && getComputedStyle(ground).backgroundColor === "rgba(0, 0, 0, 0)") ground = ground.parentElement;
    const bar = !part.matches("nav") && document.querySelector(".deed-of"), lift = bar && getComputedStyle(bar).position === "fixed" ? Math.ceil(bar.getBoundingClientRect().height) : 0;
    const color = getComputedStyle(ground ?? document.body).backgroundColor, veil = document.createElement("div");
    veil.style.cssText = "position:fixed;z-index:9999;pointer-events:none;height:64px;left:" + (left + 1) + "px;width:" + (width - 2) + "px;bottom:" + (under + lift + (under ? 1 : 0)) + "px;border-radius:" + (lift ? "0" : "0 0 14px 14px") + ";background:linear-gradient(to bottom, transparent, " + color + " 80%)";
    document.body.append(veil);
  }
}

/** A picture of interfaces keeps every dot; one that would be too large, as a sky is, is pressed a little. */
async function joined(camera, { width: whole = WIDTH, height, windows }, pictures, ground, qualities = [1, 0.92, 0.86, 0.8]) {
  const page = await camera.page({ width: whole, height, scale: SCALE, touch: false });
  try {
    await page.draw("<!doctype html><style>html, body { margin: 0; background: none; } img { position: absolute; " + frame(ground) + " }</style>" + windows.map(({ x, y, width, height }, i) =>
      `<img src="data:image/png;base64,${pictures[i].toString("base64")}" style="left:${x}px;top:${y}px;width:${width}px;height:${height}px">`).join(""));
    const png = await page.shoot();
    await page.ask("window.whole = createImageBitmap(new Blob([Uint8Array.fromBase64('" + png.toString("base64") + "')], { type: 'image/png' })).then((image) => { const on = new OffscreenCanvas(image.width, image.height); on.getContext('2d').drawImage(image, 0, 0); return on; }), 0");
    for (const quality of qualities) {
      const picture = Buffer.from(await page.ask("window.whole.then((on) => on.convertToBlob({ type: 'image/webp', quality: " + quality + " })).then(async (blob) => new Uint8Array(await blob.arrayBuffer()).toBase64())"), "base64");
      if (picture.length < LIMIT) return { picture, quality, size: [whole * SCALE, height * SCALE] };
    }
    throw Error("it stays above " + LIMIT / 1000 + " KB");
  } finally { await page.close(); }
}

/** The picture for links, 1280 x 640 and twice as sharp. */
export async function card(camera, { language, origin, cookie }) {
  const { width, height, css, words } = social, page = await camera.page({ width, height, scale: 2, dark: true, now: NOW, cookie, origin, touch: false, keep: { "swarm language": language } });
  try {
    await page.go(origin + "/");
    const look = css + ".card { position: fixed; inset: 0; z-index: 9999; display: grid; align-content: center; justify-items: start; gap: 24px; padding: 0 0 0 88px; color: var(--ink); background: linear-gradient(90deg, rgb(6 8 14 / .95), rgb(6 8 14 / .86) 42%, transparent 74%); } .card img { width: 112px; height: 112px; } .card b { font-size: 76px; line-height: 84px; font-weight: 600; } .card span { width: 560px; font-size: 30px; line-height: 42px; text-wrap: balance; }";
    await page.ask("(async () => { const at = document.querySelector('script[type=module]').src, card = document.createElement('div'); card.className = 'card'; card.innerHTML = '<img src=\"' + new URL('mark.svg', at) + '\"><b>Orbit Swarm</b><span></span>'; card.lastChild.textContent = " + JSON.stringify(words[language]) + "; document.head.append(Object.assign(document.createElement('style'), { textContent: " + JSON.stringify(look) + " })); document.body.append(card); dispatchEvent(new Event('resize')); })()");
    await page.settled();
    return await page.shoot(undefined, "jpeg", 88);
  } finally { await page.close(); }
}

/** The part of a window that a step of a tutorial shows, in the frame of a plate and as wide as it is on the page. */
export async function cut(camera, one, ground, stage) {
  const { picture, width, height } = await photograph(camera, one, ground, stage);
  return joined(camera, { width: width + 2 * EDGE, height: height + 2 * EDGE, windows: [{ x: EDGE, y: EDGE, width, height }] }, [picture], ground, [0.9, 0.8]); // there are many of them
}

/** The plate that LAYOUT describes, from the board of STAGE, on GROUND, "light" or "dark". */
export async function develop(camera, { layout }, ground, stage) {
  const plan = place(layout);
  return joined(camera, plan, await Promise.all(plan.windows.map((one) => photograph(camera, one, ground, stage).then(({ picture }) => picture, (error) => { throw Error("window " + one.name + ": " + error.message, { cause: error }); }))), ground);
}
