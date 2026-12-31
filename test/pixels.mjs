// Looks at every arrow, control, list and window of the page. It walks through the page by itself, as a person would with mouse and keyboard,
// measures what it meets, tries how things open and close, and lays enlarged cut-outs of each kind on sheets for the eye.
// node test/pixels.mjs OUT NAME=URL [NAME=URL …] [--widths 1440,390] [--browsers 6] [--seconds 120] [--from "#/tasks"] [--tips: only the tooltips] [--small: only the small print of every place]
// OUT/faults.txt says what is wrong, OUT/sheets shows every place, thing and window, OUT/cuts each thing by itself (NUMBER-WIDTH-LANGUAGE-LIGHT), OUT/pixels.json has it all.
import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { signInAt } from "./login.mjs";
import { lens } from "./pixels/lens.mjs";
const { openChrome } = await import(path.join(homedir(), ".agents/bin/chrome.mjs"));

const { values: wish, positionals: [out, ...given] } = parseArgs({ allowPositionals: true, options: { widths: { type: "string", default: "1440,390" }, browsers: { type: "string", default: "6" }, seconds: { type: "string", default: "120" }, from: { type: "string", default: "#/" }, tips: { type: "boolean" }, small: { type: "boolean" } } });
const WIDTHS = wish.widths.split(",").map(Number), END = Date.now() + 1000 * wish.seconds, VARIANTS = [["en", "light"], ["zh", "dark"]], PLACES = [["zh", "light"], ["en", "dark"], ["zh", "dark"], ["en", "light"]], STATES = { "en light": { hover: ["hover"], pressed: ["hover", "active"], focus: ["focus", "focus-visible"] }, "zh dark": { focus: ["focus", "focus-visible"] } };
const pause = (ms) => new Promise((done) => setTimeout(done, ms)), files = path.join(out, "cuts");
fs.rmSync(files, { recursive: true, force: true });
fs.mkdirSync(files, { recursive: true });
/** The login of each trial that is looked at; a hub that wants a link gives none. */
const LOGINS = new Map();
for (const one of given) { const { origin } = new URL(one.slice(one.indexOf("=") + 1)), cookie = await signInAt(origin); if (cookie) LOGINS.set(origin, cookie); }

/** One browser: a page that can be reached, dressed, pressed, looked at and photographed. */
async function openEye() {
  const chrome = await openChrome(), { send, evaluate: ask, sessionId } = await chrome.page(), eye = { send, ask, at: "", width: 0, language: "", light: "", isDirty: true, errors: [], close: chrome.close };
  chrome.cdp.on(({ method, params, sessionId: from }) => {
    if (from !== sessionId) return;
    if (method === "Runtime.exceptionThrown") eye.errors.push(params.exceptionDetails.exception?.description?.split("\n").slice(0, 9).join(" ").replace(/http\S*\/([\w-]+\.js:\d+)\S*/g, "$1").replace(/\s+/g, " ") ?? params.exceptionDetails.text);
    if (method !== "Fetch.requestPaused") return;
    // What would change the trial swarm for the other browsers is refused; the page has to be able to say that something failed.
    const { request, requestId } = params, isOrder = request.method === "POST" && !/"dry":true/.test(request.postData ?? "");
    send(...(isOrder ? ["Fetch.fulfillRequest", { requestId, responseCode: 503, body: Buffer.from('{"error":"The hub is restarting."}').toString("base64") }] : ["Fetch.continueRequest", { requestId }])).catch(() => {});
  });
  for (const [origin, cookie] of LOGINS) { const [name, value] = cookie.split("="); await chrome.cdp.send("Storage.setCookies", { cookies: [{ name, value, url: origin, httpOnly: true, sameSite: "Lax", path: "/" }] }); }
  await Promise.all([send("DOM.enable").then(() => send("CSS.enable")), send("Fetch.enable", { patterns: [{ urlPattern: "*/api/*" }] }), send("Page.addScriptToEvaluateOnNewDocument", { source: "(" + lens + ")();" })]);

  eye.settled = (most) => ask("lens.settled(" + (most ?? "") + ")");
  eye.fit = async (width) => {
    if (eye.width === width) return;
    const isPhone = width < 700;
    await send("Emulation.setDeviceMetricsOverride", { width, height: isPhone ? 844 : 900, deviceScaleFactor: 2, mobile: isPhone });
    await send("Emulation.setTouchEmulationEnabled", { enabled: isPhone });
    Object.assign(eye, { width, isDirty: true });
  };
  eye.dress = async (language, light) => {
    if (eye.light !== light) await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: light }, { name: "prefers-reduced-motion", value: "reduce" }] });
    if (eye.language !== language) await ask("lens.say(" + JSON.stringify(language) + ")");
    if (eye.light !== light || eye.language !== language) await eye.settled(700);
    Object.assign(eye, { language, light });
  };
  eye.reach = async (url) => {
    if (eye.at === url && !eye.isDirty) return;
    const [place, hash] = url.split("#");
    if (eye.isDirty || eye.at.split("#")[0] !== place) { await send("Page.navigate", { url: "about:blank" }); await send("Storage.clearDataForOrigin", { origin: new URL(url).origin, storageTypes: "local_storage" }); await send("Page.navigate", { url }); for (let i = 0; i < 500 && !(await ask("Boolean(window.lens && document.querySelector('main')?.children.length)").catch(() => false)); i++) await pause(20); }
    else await ask("location.hash = " + JSON.stringify("#" + hash));
    Object.assign(eye, { at: url, isDirty: false });
    if (eye.light !== "light") await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }, { name: "prefers-reduced-motion", value: "reduce" }] });
    await ask("lens.say('en')");
    Object.assign(eye, { language: "en", light: "light" });
    await eye.settled();
  };
  const mouse = (type, { x, y }, more = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1, ...more });
  eye.point = (at) => mouse("mouseMoved", at);
  eye.press = async (at) => { await mouse("mouseMoved", at); await mouse("mousePressed", at); await mouse("mouseReleased", at); };
  eye.roll = (at, deltaY) => send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY });
  eye.key = async (key, more = {}) => { for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, End: 35, Home: 36 }[key], ...(key === "Enter" && type === "keyDown" ? { text: "\r" } : {}), ...more }); };
  /** Does a STEP of a person; says what stood in the way. */
  eye.act = async (step) => {
    eye.isDirty = true;
    await ask("lens.remember()");
    const at = await ask("lens.aim(" + JSON.stringify(step) + ")");
    if (!at || at.covered) return at ? "is covered by " + at.covered : "is gone";
    if (step.how === "hover") { await eye.point({ x: at.x - 3, y: at.y }); await eye.point(at); } else await eye.press(at);
    if (step.how === "type") { await send("Input.insertText", { text: "search" }); await pause(150); }
    await eye.settled();
    return "";
  };
  eye.shoot = async (name, clips, scale = 1.5) => {
    const cuts = [];
    for (const [i, clip] of (clips ?? []).filter((c) => c.width > 1 && c.height > 1).entries()) { // one after the other: Chrome mixes up pictures that are taken together
      const file = name + "-" + i + ".png", { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false, optimizeForSpeed: true, clip: { ...clip, scale } });
      fs.writeFileSync(path.join(files, file), Buffer.from(data, "base64"));
      cuts.push({ file, wide: Math.round(clip.width * 2 * scale), high: Math.round(clip.height * 2 * scale) });
    }
    return cuts;
  };
  /** The whole of a place, as far as two screens go: a drawer grows with the window. */
  eye.shootPlace = async (name) => {
    const { tall, top, isDrawer } = await ask("lens.tall()"), high = Math.min(eye.width < 700 ? 1688 : 1800, tall), size = (height) => send("Emulation.setDeviceMetricsOverride", { width: eye.width, height, deviceScaleFactor: 2, mobile: eye.width < 700 });
    if (isDrawer) { await size(high); await pause(120); }
    const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: !isDrawer, clip: { x: 0, y: top, width: eye.width, height: high, scale: 0.5 } });
    if (isDrawer) await size(eye.width < 700 ? 844 : 900);
    fs.writeFileSync(path.join(files, name + ".png"), Buffer.from(data, "base64"));
    return [{ file: name + ".png", wide: eye.width, high }];
  };
  eye.force = async (id, states) => {
    const { result } = await send("Runtime.evaluate", { expression: "lens.element(" + id + ")" });
    await send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await send("DOM.requestNode", { objectId: result.objectId });
    await send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: states });
  };
  return eye;
}

/** Every kind of thing once, with how often it was met, how it measures and what is wrong with it. A kind keeps its number from run to run. */
const numbered = path.join(out, "numbers.json"), numbers = fs.existsSync(numbered) ? JSON.parse(fs.readFileSync(numbered, "utf8")) : {}, kinds = new Map(), windows = new Map(), sayings = new Map(), prints = new Map(), places = new Map(), faults = new Map(), states = new Set(), parts = new Map(), taken = new Map(), failures = [];
const numberOf = (kind) => (numbers[kind] ??= Math.max(0, ...Object.values(numbers)) + 1);
const whereOf = ({ hub, url, steps }) => hub + " " + (url.split("/").slice(3).join("/") || "/") + steps.map((s) => " › " + (s.says || s.way.split(" ").at(-1))).join("");
function fault(job, language, kind, name, says) {
  const key = job.width + " " + kind + " " + says.replace(/[\d.]+/g, "#"), known = faults.get(key);
  if (known) known.times++;
  else faults.set(key, { width: job.width, kind, name, says, language, where: whereOf(job), times: 1 });
}
const timesOf = ({ times }) => Math.max(times.en, times.zh);
function note(job, language, { list, wrong }) {
  const fresh = [];
  for (const thing of list) {
    const key = job.width + " " + thing.kind;
    let kind = kinds.get(key);
    if (!kind) { kinds.set(key, (kind = { n: numberOf(thing.kind), width: job.width, kind: thing.kind, part: thing.part, what: thing.what, name: thing.name, shape: thing.shape, isArrow: thing.isArrow, where: whereOf(job), times: { en: 0, zh: 0 }, off: [], edges: new Set(), high: new Set(), wrong: new Set(), cuts: {} })); fresh.push({ ...thing, home: kind }); }
    kind.times[language]++;
    if (thing.off !== undefined) kind.off.push(thing.off);
    if (thing.edges) kind.edges.add(thing.edges.join("/"));
    if (thing.high) kind.high.add(thing.high);
    for (const says of thing.wrong) { kind.wrong.add(says); fault(job, language, thing.kind, thing.name, says); }
  }
  for (const { kind, name, says } of wrong) fault(job, language, kind, name, says);
  return fresh;
}

/** How many states in a row that were reached by the same kind of button showed nothing new: after six the others of its kind are left out and counted. */
const quiet = new Map(), ENOUGH = 6;
let alike = 0;
const wayOf = ({ width, steps, url }) => { const step = steps.at(-1); return step ? width + step.way : width + " " + /[?&]open=(\w+)/.exec(url)?.[1]; };
const queue = [];
const ask = (job) => { const key = JSON.stringify([job.hub, job.width, job.url, job.steps]); if (!states.has(key)) { states.add(key); queue.push(job); } };
/** What one could do next. Of rows that are alike one of each look is enough, of buttons each one that says something else. */
function offer(job, acts) {
  const many = Map.groupBy(acts, (act) => act.how + act.way);
  for (const act of acts) {
    if (act.href === "elsewhere" || (act.how === "hover" && job.width < 700)) continue;
    const isRow = many.get(act.how + act.way).length > 14, tell = act.how === "hover" ? "" : isRow ? act.looks : act.says, key = [job.width, act.how, act.way, tell].join(), place = [job.width, act.how, act.way].join();
    if ((taken.get(key) ?? 0) >= (isRow ? 2 : 1) || (taken.get(place) ?? 0) >= 14) continue;
    for (const one of [key, place]) taken.set(one, (taken.get(one) ?? 0) + 1);
    const step = { way: act.way, says: act.says, nth: act.nth, how: act.how };
    if (act.href) ask({ ...job, url: act.href, steps: [], depth: job.depth + 1 });
    if (!act.href || (/[?&]open=/.test(act.href) && !taken.has(place + "pressed"))) { if (act.href) taken.set(place + "pressed", 1); ask({ ...job, steps: [...job.steps, step], depth: job.depth + 1 }); }
  }
}

/** Opens and closes it the way people do, and says what doesn't work. */
async function tryOut(eye, job, layer) {
  const facts = await eye.ask("lens.opened(" + layer.id + ")"), { wrong } = facts, step = job.steps.at(-1), isDrawer = /aside/.test(layer.kind), at = { x: facts.x, y: facts.y };
  if (!step || step.how !== "click") return facts;
  const again = async () => { eye.isDirty = true; await eye.reach(job.url); for (const one of job.steps) if (await eye.act(one)) return undefined; return (await eye.ask("lens.look()")).layers.find((one) => one.isNew)?.id; };
  const behind = await eye.ask("lens.scrolls(" + layer.id + ")");
  for (let i = 0; i < 3; i++) await eye.roll(at, 1400);
  await pause(120);
  if ((await eye.ask("lens.scrolls(" + layer.id + ")")) !== behind) wrong.push("the page behind it scrolls along");
  await eye.key("Escape");
  await eye.settled(600);
  if (await eye.ask("lens.isOpen(" + layer.id + ")")) { wrong.push("Esc does not close it"); return facts; }
  const lost = await eye.ask("lens.hasFocus()");
  if (lost) wrong.push("after Esc the focus is on " + lost + ", not on what opened it");
  if (isDrawer) return facts;
  let id = await again();
  if (id === undefined) { wrong.push("does not open a second time"); return facts; }
  const spot = await eye.ask("lens.beside(" + id + ")");
  if (spot) { await eye.press(spot); await eye.settled(600); if (await eye.ask("lens.isOpen(" + id + ")")) { wrong.push("a press beside it does not close it"); await eye.key("Escape"); } } else await eye.key("Escape");
  eye.isDirty = true;
  await eye.reach(job.url);
  for (const one of job.steps.slice(0, -1)) await eye.act(one);
  eye.isDirty = true;
  await eye.ask("lens.remember(); lens.aim(" + JSON.stringify(step) + "); lens.press()");
  await eye.key("Enter");
  await eye.settled(600);
  [id] = (await eye.ask("lens.look()")).layers.filter((one) => one.isNew).map((one) => one.id);
  if (id === undefined) { wrong.push("does not open with the keyboard"); return facts; }
  if (facts.isList) {
    const first = await eye.ask("document.activeElement.textContent");
    await eye.key("ArrowDown");
    if ((await eye.ask("document.activeElement.textContent")) === first && facts.entries > 1) wrong.push("the arrow keys do not walk through it");
  } else if (facts.isModal) for (let i = 0; i < 24; i++) { await eye.key("Tab"); if (await eye.ask("!lens.element(" + id + ").contains(document.activeElement) && document.activeElement !== document.body")) { wrong.push("the Tab key leaves it for the page behind"); break; } }
  return facts;
}
/** Rests on everything that has something to say, and looks whether it does and where. */
async function rest(eye, job, tips, language, light) {
  for (const { id, kind, home } of tips) {
    const at = await eye.ask("lens.restAt(" + id + ")");
    if (!at) continue;
    await pause(45); // the scroll has to be over: it closes every tooltip
    let found = null;
    for (let turn = 0; turn < 3 && !found; turn++) { // more than once, because a scroll that ends late closes it: then one has to come anew
      if (turn) { await eye.point({ x: 1, y: 1 }); await pause(150); }
      const spot = turn ? await eye.ask("lens.restAt(" + id + ")") : at;
      if (!spot) break;
      await eye.point(spot);
      for (let i = 0; i < 24 + 20 * turn && !(found = await eye.ask("lens.tip(" + id + ")")); i++) await pause(25);
    }
    if (!found) { if (!home.wrong.has("nothing opens when one rests on it")) { home.wrong.add("nothing opens when one rests on it"); fault(job, language, kind, home.name, "nothing opens when one rests on it"); } continue; }
    home.text[language] = found.text;
    for (const says of found.wrong) { home.wrong.add(says); fault(job, language, kind, home.name, says); }
    home.cuts[language + " " + light] = await eye.shoot([home.n, job.width, language, light, "tip"].join("-"), found.clips, 0.75);
  }
  await eye.point({ x: 1, y: 1 });
  await pause(30);
  if (tips.length && (await eye.ask("Boolean(lens.tip(" + tips[0].id + "))"))) fault(job, language, tips[0].kind, tips[0].home.name, "its tooltip stays when one goes away");
}
/** Comes near each control and looks what that moves. */
async function comeNear(eye, job, things) {
  for (const { id, home } of things) {
    if (home.what === "arrow" || home.what === "head") continue;
    await eye.point({ x: 1, y: 1 });
    const at = await eye.ask("lens.near(" + id + ")");
    if (!at) continue;
    await eye.point(at);
    await pause(30);
    for (const says of await eye.ask("lens.moved()")) { home.wrong.add(says); fault(job, eye.language, home.kind, home.name, says); }
  }
  await eye.point({ x: 1, y: 1 });
}
/** Walks from control to control with the Tab key and looks whether one always sees where one is. */
async function tabThrough(eye, job) {
  eye.isDirty = true;
  await eye.ask("lens.forget()");
  for (let i = 0; i < 45; i++) {
    await eye.key("Tab");
    const { unseen, ring, away, isOut } = await eye.ask("lens.stop()");
    if (unseen) fault(job, "en", unseen.way, unseen.name, "one cannot see that it has the focus");
    for (const one of [ring, away]) if (one) fault(job, "en", one.way, one.name, one.says);
    if (isOut && i) break;
  }
}

async function visit(eye, job) {
  await eye.fit(job.width);
  await eye.reach(job.url);
  for (const step of job.steps) { const stopped = await eye.act(step); if (stopped) { if (!/gone|html|body/.test(stopped)) fault(job, "en", step.way, step.says, stopped); return; } }
  const sights = await eye.ask("lens.look()"), fresh = note(job, "en", sights), news = sights.layers.filter((one) => one.isNew && !windows.has(job.width + " " + one.kind + one.title));
  for (const layer of news) windows.set(job.width + " " + layer.kind + layer.title, { n: numberOf("window " + layer.kind + layer.title), width: job.width, kind: layer.kind + layer.title, name: layer.name, wide: Math.round(layer.wide), high: Math.round(layer.high), where: whereOf(job), wrong: [], cuts: {} });
  const [, view = "", args = ""] = /#\/?([\w-]*)\/?[^?]*\??(.*)$/.exec(await eye.ask("location.hash")) ?? [], asked = new URLSearchParams(args), place = [job.width, view || "overview", asked.get("show") ?? asked.get("view") ?? asked.get("tab"), asked.get("open")?.split("/")[0]].filter(Boolean).join(" ");
  const isPlace = !prints.has(place);
  if (isPlace) prints.set(place, await eye.ask("lens.print()"));
  if (wish.small) return offer(job, sights.acts.filter((act) => act.href || (/views-list|tabs/.test(act.way) && job.steps.length < 2)));
  const tips = !wish.tips || job.width < 700 ? [] : (await eye.ask("lens.tips()")).filter((one) => !sayings.has(job.width + " " + one.kind));
  for (const one of tips) sayings.set(job.width + " " + one.kind, (one.home = { n: numberOf(one.kind), width: job.width, kind: one.kind, name: one.name, where: whereOf(job), text: {}, wrong: new Set(), cuts: {} }));
  if (wish.tips) {
    for (const [language, light] of tips.length ? VARIANTS : []) { await eye.dress(language, light); await rest(eye, job, tips, language, light); }
    return fresh.length || tips.length || job.depth < 2 ? offer(job, sights.acts) : undefined;
  }
  if (isPlace) { const [language, light] = PLACES[places.size % 4]; await eye.dress(language, light); places.set(place, { n: places.size + 1, kind: "place", name: place, width: job.width, where: whereOf(job), wrong: [], cuts: { [language + " " + light]: await eye.shootPlace([language, light, "place", places.size].join("-") + "-" + job.width) } }); await eye.dress("en", "light"); }
  if (job.width >= 700) await comeNear(eye, job, fresh);
  const views = [...news.map((layer) => ({ id: layer.id, home: windows.get(job.width + " " + layer.kind + layer.title) })), ...fresh.filter((one) => one.what === "canvas")], small = fresh.filter((one) => one.what !== "canvas");
  for (const [language, light] of VARIANTS) {
    if (!(views.length || small.length) && language === "en") continue;
    await eye.dress(language, light);
    if (language === "zh") small.push(...note(job, "zh", await eye.ask("lens.look()")).filter((one) => one.what !== "canvas")); // what only the Chinese page has
    const variant = language + " " + light, name = ({ n }) => [n, job.width, language, light].join("-");
    for (const { id, home } of views) home.cuts[variant] = await eye.shoot(name(home), await eye.ask("lens.whole(" + id + ")"), 0.75);
    for (const { id, home } of small) {
      home.cuts[variant] = await eye.shoot(name(home), await eye.ask("lens.frame(" + id + ")"));
      if (home.what === "arrow" || home.what === "head" || job.width < 700 || !STATES[variant] || (parts.get(home.part) ?? home) !== home) continue;
      parts.set(home.part, home);
      for (const [state, classes] of Object.entries(STATES[variant])) { await eye.force(id, classes); home.cuts[state + " " + light] = await eye.shoot(name(home) + "-" + state, await eye.ask("lens.frame(" + id + ")")); }
      await eye.force(id, []);
    }
  }
  quiet.set(wayOf(job), fresh.length || news.length || isPlace ? 0 : (quiet.get(wayOf(job)) ?? 0) + 1);
  if (fresh.length || news.length || job.depth < 2) offer(job, sights.acts);
  if (job.width >= 700 && !job.steps.length && fresh.length > 2) { await eye.dress("en", "light"); await tabThrough(eye, job); }
  for (const layer of news.slice(0, 1)) { const home = windows.get(job.width + " " + layer.kind + layer.title); if (job.steps.length) await eye.dress("en", "light"); const facts = await tryOut(eye, job, layer); Object.assign(home, { wide: facts.wide, high: facts.high, entries: facts.entries, isTried: job.steps.length > 0 }); home.wrong.push(...facts.wrong); for (const says of facts.wrong) fault(job, "en", "window " + layer.kind + layer.title, layer.name, says); }
  for (const text of eye.errors.splice(0)) fault(job, eye.language, "script", "", text);
}

let busy = 0;
async function worker() {
  let eye = await openEye();
  while (Date.now() < END) {
    const near = queue.findIndex((job) => job.width === eye.width && job.url === eye.at), job = queue.splice(near < 0 ? 0 : near, 1)[0];
    if (!job) { if (!busy) break; await pause(40); continue; }
    if (job.depth && (quiet.get(wayOf(job)) ?? 0) >= ENOUGH) { alike++; continue; }
    busy++;
    try { await Promise.race([visit(eye, job), pause(30_000).then(() => { throw new Error("no answer for 30 s"); })]); } catch (error) { failures.push(whereOf(job) + " at " + job.width + ": " + error.message.split("\n")[0]); eye.close(); eye = await openEye(); }
    busy--;
  }
  eye.close();
}

/** What is laid on the sheets: every place, then every thing with its number, its measures and two looks, which show both languages and both lights. */
const safe = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;"), LOOKS = [["en light", "light"], ["zh dark", "dark"]], WIDE = 390, SHEET = 1500;
const STYLE = "<!doctype html><meta charset=utf-8><style>body{margin:0;padding:0 12px;width:1576px;font:15px/1.25 -apple-system,'PingFang SC';background:#fff;color:#111}body{display:grid;grid-template-columns:repeat(var(--many),minmax(0,1fr));gap:0 10px}section{padding:8px 0 0;min-width:0}p{margin:0 0 2px;white-space:nowrap;overflow:hidden}b{font-size:17px}.bad{color:#c00}div{display:grid;gap:6px;align-items:start;grid-template-columns:repeat(var(--looks,2),minmax(0,1fr))}span{display:flex;gap:3px;min-height:20px;overflow:hidden}.dark{background:#131316}.light{background:#f5f4f0}img{display:block;height:auto}</style>";
const cells = (cuts, looks, shrink = 1) => '<div style="--looks:' + looks.length + '">' + looks.map(([key, light]) => '<span class="' + light + '">' + (cuts[key] ?? []).map(({ file, wide }) => '<img src="cuts/' + file + '" style="width:' + Math.round(wide * shrink) + 'px">').join("") + "</span>").join("") + "</div>";
const middle = (list) => list.toSorted((a, b) => a - b)[list.length >> 1];
const headed = (one, facts, wrong) => "<p><b>" + one.n + "</b> " + one.width + " " + safe(one.kind.replace(/ \| (icon|dot) .*/, " | $1")) + " “" + safe(one.name) + "” " + facts + (wrong.length ? ' <i class="bad">' + safe(wrong.join("; ")) + "</i>" : "") + "</p>";
const factsOf = (kind) => [kind.off.length && "off " + [...new Set([Math.min(...kind.off), middle(kind.off), Math.max(...kind.off)])].join(" … "), kind.edges.size && "edges " + [...kind.edges].slice(0, 3).join(", "), kind.high.size && "high " + [...kind.high].slice(0, 3).join(", "), timesOf(kind) + "×"].filter(Boolean).join(" | ");
const byKind = (a, b) => a.kind.localeCompare(b.kind) || b.width - a.width;
const SHEETS = {
  places: () => [...places.values()].sort((a, b) => a.name.localeCompare(b.name)).map((one) => "<p><b>" + safe(one.name) + "</b></p>" + Object.values(one.cuts).flat().map(({ file, wide }) => '<img src="cuts/' + file + '" style="width:' + (wide < 700 ? 306 : 783) + 'px">').join("")),
  things: () => [...kinds.values()].filter((k) => k.what !== "canvas" && k.cuts["zh dark"]).sort(byKind).map((k) => headed(k, factsOf(k), [...k.wrong].slice(0, 2)) + cells(k.cuts, LOOKS)),
  states: () => [...kinds.values()].filter((k) => k.cuts["hover light"]).sort(byKind).map((k) => headed(k, "hover, pressed, focus, focus in the dark", []) + cells(k.cuts, [["hover light", "light"], ["pressed light", "light"], ["focus light", "light"], ["focus dark", "dark"]])),
  windows: () => [...windows.values(), ...[...kinds.values()].filter((k) => k.what === "canvas")].filter((w) => w.cuts["en light"]?.length).map((w) => ({ w, wide: Math.max(...Object.values(w.cuts).flat().map((c) => c.wide)) })).sort((a, b) => a.wide - b.wide).map(({ w, wide }) => headed(w, w.high && !(w.high instanceof Set) ? w.wide + " × " + w.high + (w.entries ? ", " + w.entries + " entries" : "") + (w.isTried ? ", tried" : "") : "", [...w.wrong]) + cells(w.cuts, LOOKS, Math.min(1, WIDE / wide))),
};
SHEETS.tips = () => [...sayings.values()].filter((one) => one.cuts["en light"] || one.cuts["zh dark"]).sort(byKind).map((one) => headed(one, "", [...one.wrong]) + "<div>" + ["zh dark", "en light"].map((key) => '<span class="' + key.slice(3) + '" style="grid-column:span 2">' + (one.cuts[key] ?? []).map(({ file, wide }) => '<img src="cuts/' + file + '" style="width:' + Math.min(780, wide) + 'px">').join("") + "</span>").join("") + "</div>");
async function layOut(name, rows) {
  if (!rows.length) return [name, 0];
  const chrome = await openChrome(), { send, evaluate } = await chrome.page(), page = path.resolve(out, name + ".html");
  const many = { places: Math.min(...WIDTHS) < 700 ? 5 : 2, things: 2, windows: 2, states: 1, tips: 1 }[name];
  fs.writeFileSync(page, STYLE + "<style>body{--many:" + many + "}</style>" + rows.map((row) => "<section>" + row + "</section>").join(""));
  await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: "file://" + page });
  await evaluate("new Promise(done => { const wait = () => document.readyState === 'complete' && [...document.images].every(i => i.complete) ? done() : setTimeout(wait, 20); wait(); })");
  const ends = await evaluate("(() => { const all = [...document.querySelectorAll('section')].map(s => Math.ceil(s.getBoundingClientRect().bottom)), rows = []; for (let i = 0; i < all.length; i += " + many + ") rows.push(Math.max(...all.slice(i, i + " + many + "))); return rows; })()");
  let top = 0, n = 0;
  for (let i = 0; i < ends.length; i++) {
    if (i < ends.length - 1 && ends[i + 1] - top <= SHEET) continue;
    const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: top, width: 1600, height: ends[i] - top, scale: 1 } });
    fs.writeFileSync(path.join(out, "sheets", name + "-" + String(++n).padStart(2, "0") + ".png"), Buffer.from(data, "base64"));
    top = ends[i];
  }
  fs.rmSync(page);
  chrome.close();
  return [name, n];
}

const began = Date.now();
for (const width of WIDTHS) for (const one of given) { const [hub, url] = [one.slice(0, one.indexOf("=")), one.slice(one.indexOf("=") + 1)]; ask({ hub, width, url: url.replace(/\/?$/, "/") + wish.from, steps: [], depth: 0 }); }
await Promise.all(Array.from({ length: Number(wish.browsers) }, worker));
const walked = Math.round((Date.now() - began) / 1000), left = queue.length;
fs.writeFileSync(numbered, JSON.stringify(numbers, null, 1));
const plain = (map) => [...map.values()].map((one) => ({ ...one, edges: one.edges && [...one.edges], high: one.high instanceof Set ? [...one.high] : one.high, off: one.off && [Math.min(...one.off), middle(one.off), Math.max(...one.off)], times: one.times && timesOf(one), wrong: [...one.wrong], cuts: undefined }));
fs.writeFileSync(path.join(out, "pixels.json"), JSON.stringify({ kinds: plain(kinds), windows: plain(windows), tips: plain(sayings), prints: Object.fromEntries(prints), faults: [...faults.values()], failures, left }, null, 1));
/** One line for each fault, windows first, alike ones of the same thing together. */
const lines = new Map();
for (const one of faults.values()) { const kind = one.kind.replace(/ \| (icon|dot) .*/, " | $1"), key = kind + one.says.replace(/[\d.]+/g, "#"), known = lines.get(key); if (known) known.times += one.times; else lines.set(key, { ...one, kind }); }
fs.writeFileSync(path.join(out, "faults.txt"), [...lines.values()].sort((a, b) => b.kind.startsWith("window ") - a.kind.startsWith("window ") || a.kind.localeCompare(b.kind)).map((one) => one.times + "× " + one.language + " " + one.kind + " “" + one.name.slice(0, 30) + "”: " + one.says + " @ " + one.where.slice(0, 160)).join("\n") + "\n");
fs.rmSync(path.join(out, "sheets"), { recursive: true, force: true });
fs.mkdirSync(path.join(out, "sheets"), { recursive: true });
const sheets = Object.fromEntries(await Promise.all(Object.entries(SHEETS).map(([name, rows]) => layOut(name, rows())))), sum = (what) => { const all = [...kinds.values()].filter((k) => what(k)); return new Set(all.map((k) => k.n)).size + " kinds, " + all.reduce((n, k) => n + timesOf(k), 0) + " met"; };
console.log([states.size - left - alike + " states in " + walked + " s, " + alike + " left out as alike, " + left + " not reached, " + failures.length + " failed", "arrows: " + sum((k) => k.isArrow), "controls: " + sum((k) => k.what === "control"), "lists: " + sum((k) => k.what === "list"), "windows and open lists: " + windows.size, "tooltips: " + sayings.size, "small print on the first screen: " + (() => { const all = [...prints.values()].filter(Boolean), sum = (key) => all.reduce((n, one) => n + one[key], 0); return Math.round((100 * sum("firstSmall")) / (sum("first") || 1)) + "% of the letters of " + all.length + " places, " + all.reduce((n, one) => n + one.sentences.length, 0) + " sentences in it"; })(), "faults: " + faults.size, "sheets: " + JSON.stringify(sheets), ...failures.slice(0, 8)].join("\n"));
process.exit(0);
