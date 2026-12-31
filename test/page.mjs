// Uses the page as a person does and says what doesn't hold: node test/page.mjs [URL] [PART…]. With the address of a hub it only reads there; without one it starts a pretended
// swarm of its own (trial.mjs), on which it also writes, breaks the line and mends it; WRITES=1 says that the address given is such a trial. Every part has a browser of its own, three at a time (MANY=1 on a busy Mac). Ends with 1 when something fails.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { signInAt } from "./login.mjs";
import { trackFolder, trackProcess } from "./cleanup.mjs";
const { openChrome } = await import(path.join(homedir(), ".agents/bin/chrome.mjs"));
const given = process.argv[2]?.startsWith("http") ? process.argv[2].replace(/[?#].*$/, "") : undefined, wanted = process.argv.slice(given ? 3 : 2), found = [], pause = (ms) => new Promise((done) => setTimeout(done, ms));
const freePort = () => new Promise((done) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });

/** A pretended swarm, ready to be looked at: {url, root, stop, start}. */
async function trial(scene, name) {
  const port = await freePort(), root = path.join(tmpdir(), "swarm-page-" + process.pid + "-" + name), url = "http://127.0.0.1:" + port + "/";
  let child;
  let releaseChild, releaseDir = trackFolder(root);
  const start = () => new Promise((done, wrong) => {
    child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(import.meta.dirname, "trial.mjs"), scene, String(port), root], { stdio: ["ignore", "pipe", "inherit"] });
    releaseChild = trackProcess(child, null, { group: false });
    child.stdout.on("data", (data) => /ready/.test(data) && done());
    child.once("exit", (code) => wrong(new Error("the pretended swarm ended with " + code)));
  });
  /** With STAYS its board goes on where it was with the next start. */
  const stop = ({ stays = false } = {}) => new Promise((done) => { releaseChild?.(); child.removeAllListeners("exit"); child.once("exit", done); child.kill("SIGKILL"); if (stays) return; releaseDir?.(); fs.rmSync(root, { recursive: true, force: true }); });
  await start();
  return { url, root, stop, start };
}

/** The login of each swarm that is looked at, for the browsers and for what is read beside them. */
const logins = new Map(), cookieAt = (address) => { const { origin } = new URL(address); if (!logins.has(origin)) logins.set(origin, signInAt(origin)); return logins.get(origin); };
/** One page in a browser of its own, or in the one of another page BESIDE it, with hands: until, click, key, move, type. */
async function open(address, { w = 1440, h = 900, language = "en", motion = "on", touch = false, beside } = {}) {
  const chrome = beside?.chrome ?? await openChrome(), p = await chrome.page(), wrong = [], ev = (js) => p.evaluate(js);
  chrome.cdp.on((m) => { if (m.method === "Runtime.exceptionThrown") wrong.push(m.params.exceptionDetails.exception?.description?.split("\n").slice(0, 3).map((line) => line.replace(/http\S*\/w\/\w+/, "")).join(" < ")); });
  await p.send("Page.addScriptToEvaluateOnNewDocument", { source: "if (location.protocol !== 'about:') localStorage.setItem('swarm language','" + language + "'), localStorage.setItem('swarm motion','" + motion + "')" });
  await p.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
  if (touch) await p.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const cookie = address.startsWith("http") && !beside && (await cookieAt(address))?.split("=");
  if (cookie) await chrome.cdp.send("Storage.setCookies", { cookies: [{ name: cookie[0], value: cookie[1], url: new URL(address).origin, httpOnly: true, sameSite: "Lax", path: "/" }] });
  /** What one asks while the browser goes from one page to the next can get lost and never has an answer: then it is asked once more. */
  const asked = (js) => Promise.race([ev(js).catch(() => false), pause(1500)]);
  const until = async (js, ms = 6000) => { for (const end = Date.now() + ms; Date.now() < end; await pause(40)) if (await asked(js)) return true; return false; };
  const go = async (to) => { if ((await asked("location.href")) !== "about:blank") { await p.send("Page.navigate", { url: "about:blank" }); await pause(120); /* a page asked for in the moment in which the browser leaves the last one never comes */ } if (to === "about:blank") return; await p.send("Page.navigate", { url: to }); await until("document.querySelector('main')?.children.length > 1 && !/^(Loading\\.|载入中…)$/m.test(document.querySelector('main').innerText)"); await pause(150); };
  const middle = (js) => ev("(() => { const n = " + js + "; n.scrollIntoView({ block: 'nearest' }); const b = n.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()");
  /** Nobody clicks at what still moves: a list that has just opened is placed with the next drawing. */
  const still = async (js) => { for (let last, i = 0; i < 25; i++) { const now = await ev("(() => { const b = (" + js + ")?.getBoundingClientRect(); return b && [b.x, b.y, b.width, b.height].join(); })()"); if (now && now === last) return; last = now; await pause(30); } };
  const move = async (js) => { if (typeof js === "string") await still(js); const [x, y] = typeof js === "string" ? await middle(js) : js; await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }); return [x, y]; };
  const click = async (js) => { const [x, y] = await move(js); for (const type of ["mousePressed", "mouseReleased"]) await p.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }); };
  const CODES = { Enter: 13, Escape: 27, Tab: 9, Home: 36, End: 35, ArrowDown: 40, ArrowUp: 38 };
  const key = async (name, more = {}) => { for (const type of ["keyDown", "keyUp"]) await p.send("Input.dispatchKeyEvent", { type, key: name, code: CODES[name] ? name : "Key" + name.toUpperCase(), windowsVirtualKeyCode: CODES[name] ?? name.toUpperCase().charCodeAt(0), ...(type === "keyDown" && !more.modifiers && (name.length === 1 || name === "Enter") && { text: name === "Enter" ? "\r" : name }), ...more }); await pause(60); };
  const type = (text) => p.send("Input.insertText", { text });
  await go(address);
  return { p, cdp: chrome.cdp, ev, until, go, front: () => p.send("Page.bringToFront"), move, click, key, type, wrong, chrome, close: () => chrome.close() };
}
const scrollTo = (y) => "document.querySelector('.pane').scrollTop = " + y;
const windowText = "document.querySelector('dialog[open]')?.innerText.replace(/\\s+/g, ' ').slice(-150) ?? ''", chosen = "[...document.querySelectorAll('.views-list [aria-selected=true]')].map((n) => n.textContent).join()", tip = "(() => { const n = document.querySelector('.tooltip'); return n?.matches(':popover-open') ? n.textContent : ''; })()";

/** Every piece of text that something else lies over, as {text} under {what}, but for a place under the page that was opened from it: measured in the middle of each line, as far as the panes that scroll let it through. */
const covered = `() => {
  const still = document.head.appendChild(Object.assign(document.createElement("style"), { textContent: "* { pointer-events: auto !important }" })), found = [], walk = document.createTreeWalker(document.getElementById("app"), NodeFilter.SHOW_TEXT);
  for (let node; (node = walk.nextNode());) {
    const own = node.parentElement;
    if (!node.data.trim() || !own.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || own.closest("svg, dialog, [popover]")) continue;
    const range = document.createRange(); range.selectNodeContents(node);
    let box = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let up = own; up; up = up.parentElement) if (getComputedStyle(up).overflow !== "visible") { const r = up.getBoundingClientRect(); box = { left: Math.max(box.left, r.left), top: Math.max(box.top, r.top), right: Math.min(box.right, r.right), bottom: Math.min(box.bottom, r.bottom) }; }
    for (const r of range.getClientRects()) {
      const left = Math.max(r.left, box.left), right = Math.min(r.right, box.right), top = Math.max(r.top, box.top), bottom = Math.min(r.bottom, box.bottom);
      if (right - left < 4 || bottom - top < r.height / 2) continue;
      const over = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2).find((one) => one.checkVisibility({ opacityProperty: true }));
      if (over && !own.contains(over) && !over.contains(own) && !(over.closest(".views") && !own.closest(".views")) && !(over.closest(".sheet") && own.closest(".pane"))) found.push(node.data.trim().slice(0, 24) + " under " + over.localName + "." + (over.getAttribute("class") ?? "") + " " + (over.textContent ?? "").trim().slice(0, 16));
    }
  }
  still.remove();
  return found;
}`;

/** Each part: what it needs, and what it does with say(what holds, whether, more). NEW parts write and run only on a swarm of their own. */
/** Whatever a person does happens once, wherever the line breaks and whenever the page closes (S/pages.md 3.7): what the parts below need for that. */
const from = (name) => "import([...document.scripts].map((s) => s.src).find((s) => s.endsWith('app.js')).replace('app.js', '" + name + "'))", nothingWaits = from("act.js") + ".then((m) => document.querySelector('main') && !m.waiting().length)";
const written = (o, words) => o.ev("fetch('/api/messages?limit=100&type=vote').then((r) => r.json()).then((all) => (all.rows ?? all).filter((m) => m.text === " + JSON.stringify(words) + ").length)");
async function vote(o, words) {
  await o.until(from("act.js") + ".then((m) => m.verbs.size > 0)");
  await o.ev(from("compose.js") + ".then((m) => { Object.assign(m.draftOf('new'), { type: 'vote', to: ['@lead-1', '@core/*', '@user'], text: " + JSON.stringify(words) + ", data: { options: ['Reader', 'Splitter'] } }); m.openCompose(); })");
  await o.until("document.querySelector('dialog[open] [type=submit]:not(:disabled)')"); await o.click("document.querySelector('dialog[open] [type=submit]')");
}
/** Decides about each request that sends: TAKE gets "leaves" before the hub has it or "answer" when the hub has done it, and says "cut", "hold" (until the page is gone) or nothing. */
async function watchSending(o, take) {
  const met = [];
  o.chrome.cdp.on(({ method, params, sessionId }) => {
    if (method !== "Fetch.requestPaused" || sessionId !== o.p.sessionId) return;
    const { requestId, request, responseStatusCode } = params, step = responseStatusCode === undefined ? "leaves" : "answer", isSending = request.url.includes("/do/send") && !/"dry":true/.test(request.postData ?? ""), does = isSending ? take(step, met.push(step + (responseStatusCode ? " " + responseStatusCode : ""))) : undefined;
    if (does !== "hold") o.p.send(does ? "Fetch.failRequest" : "Fetch.continueRequest", { requestId, ...(does && { errorReason: "ConnectionReset" }) }).catch(() => {});
  });
  await o.p.send("Fetch.enable", { patterns: ["Request", "Response"].map((requestStage) => ({ urlPattern: "*/do/*", requestStage })) });
  return met;
}
async function sendsOnce(name, take, closes, { url, open, say }) {
  const words = "Which name when " + name + ", try " + process.pid + "?", o = await open(url + "#/messages", { motion: "off" }), met = await watchSending(o, take);
  await vote(o, words);
  const isMet = async (n) => { for (const end = Date.now() + 5000; met.length < n && Date.now() < end;) await pause(20); };
  await isMet(closes || 1);
  if (closes) { await o.go("about:blank"); await o.p.send("Fetch.disable"); await o.go(url + "#/messages"); }
  const isOver = await o.until(nothingWaits, 9000), n = await written(o, words);
  say("it is sent once when " + name, isOver && n === 1, n + " times, " + (isOver ? "nothing waits" : "still waiting") + ", met " + met.join(", "));
}

/** The page with a function of one of its modules that throws as soon as it is called. TOLD are the regions that say so, MANY that a list stands there. */
const TOLD = "[...document.querySelectorAll('.failed')].filter((n) => n.checkVisibility())", MANY = "document.querySelectorAll('main :is(.row, .node)').length > 3";
const planter = ({ url, open }) => async (file, name, place) => {
    const o = await open("about:blank");
    o.cdp.on(async ({ method, params }) => {
      if (method !== "Fetch.requestPaused") return;
      const { requestId, request } = params;
      if (!request.url.endsWith("/" + file + ".js")) return void o.p.send("Fetch.continueRequest", { requestId });
      const source = (await (await fetch(request.url)).text()).replace(new RegExp("export (function " + name + "\\([^\\n]*\\) \\{|const " + name + " = [^\\n]*=>)"), (head) => head + (head.endsWith("{") ? " throw new Error('planted');" : " { throw new Error('planted'); }; const unused = () =>"));
      await o.p.send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "text/javascript" }], body: Buffer.from(source).toString("base64") });
    });
    await o.p.send("Fetch.enable", { patterns: [{ urlPattern: "*/w/*.js" }] });
    await o.p.send("Page.navigate", { url: url + place });
    return o;
};
/** Three at a time. */
const inThree = (tries) => Promise.all([0, 1, 2].map(async () => { for (let one; (one = tries.shift());) await one(); }));

const PARTS = {
  back: { async run({ url, open, say }) {
    const o = await open(url + "#/overview"), words = "document.querySelector('main.overview .head')?.innerText.trim().length > 5", met = [];
    await o.until(words);
    await o.ev("window.sky_ = document.querySelector('canvas.sky')");
    for (const place of ["tasks", "messages", "tasks", "team"]) {
      await o.ev("location.hash = '#/" + place + "'");
      await o.until("document.querySelector('main." + place + "')");
      await o.ev("location.hash = '#/overview'");
      const began = Date.now();
      met.push(await o.until(words, 1500) ? Date.now() - began : NaN);
    }
    say("whoever comes back to the Overview finds it there at once, each time", met.every((ms) => ms < 500), met.join(", ") + " ms");
    say("and it is the same picture, not another one", await o.ev("document.querySelector('canvas.sky') === sky_"));
  } },
  space: { async run({ url, open, say }) {
    const o = await open(url + "#/overview"), ready = "Boolean(document.querySelector('.stage.ready .zone') && !document.querySelector('.stage .start-stop').disabled)";
    await o.until(ready); await pause(900);
    /** Paints the sky with nothing in it but one star or one planet at a time, and tells how far from where the page points it is seen, in pixels, for MANY of each. */
    const drawn = (many) => "(async () => {" + from("stage.js").replace("import", "window.stage_ ??= await import") + ";" + `
      const view = stage_.theView(), { beads, orbits, plan } = view, sky = document.querySelector("canvas.sky"), dots = sky.width / plan.width, copy = new OffscreenCanvas(sky.width, sky.height).getContext("2d", { willReadFrequently: true }), stars = beads.rows.data, planets = orbits.rows.data, kept = [stars.slice(), planets.slice()], clock = performance.now, held = performance.now();
      performance.now = () => held; // nothing twinkles between two pictures
      const paint = () => { dispatchEvent(new Event("motion")); copy.clearRect(0, 0, sky.width, sky.height); copy.drawImage(sky, 0, 0); return copy.getImageData(0, 0, sky.width, sky.height).data; };
      // a body covers what lies behind it, its glow and the gas hardly: so its middle is that of all it covers, and where it covers nothing at its place it stands elsewhere
      const away = (before, now, [x, y], wide) => { const found = [], mx = Math.round(x * dots), my = Math.round(y * dots), half = Math.ceil(dots * (wide + 5)); for (let b = Math.max(0, my - half); b < Math.min(sky.height, my + half); b++) for (let a = Math.max(0, mx - half); a < Math.min(sky.width, mx + half); a++) { const at = 4 * (b * sky.width + a) + 3, more = now[at] - before[at]; if (more > 24) found.push([a + 0.5, b + 0.5, more]); } const most = Math.max(0, ...found.map((one) => one[2])), body = found.filter((one) => one[2] > 0.5 * most), sum = (n) => body.reduce((all, one) => all + one[n], 0) / body.length; return body.length > 0.25 * Math.PI * (wide * dots) ** 2 ? Math.hypot(sum(0) / dots - x, sum(1) / dots - y) : 99; };
      const isSeen = ([x, y, large]) => large && x > 60 && y > 130 && x < plan.free - 60 && y < plan.height - 60, found = { stars: [], planets: [] };
      try {
        for (let i = 0; i < beads.count; i++) stars[16 * i + 14] = 0;
        for (let i = 0; i < orbits.count; i++) planets[16 * i + 2] = 1e9;
        beads.all(); orbits.renew();
        const empty = paint(), some = (count, work) => { const step = Math.max(1, Math.floor(count / ${many})); for (let i = 0; i < count; i += step) work(i); };
        const isTold = (z) => view.eye.z - z > 0.45 * (view.eye.z - view.eye.near); // what one flies past and what lies in another zone is too faint to be measured
        some(beads.count, (i) => { const at = beads.placeOf(i, view), place = view.toScreen(...at); if (!isTold(at[2]) || view.shown(beads.placeIn(i)) < 0.5 || !view.scene.bodies.has(beads.tasks[i].id) || beads.stateOf(i) < 2 || !isSeen(place) || (view.dim > 0.4 && kept[0][16 * i + 11] < 0.5)) return; stars[16 * i + 14] = 1.1; beads.all(); const far = away(empty, paint(), place, beads.radiusOf(i, view) * place[2]); stars[16 * i + 14] = 0; found.stars.push(far); });
        stars.set(kept[0]);
        stars.set(kept[0]); beads.all(); const full = paint();
        some(orbits.count, (i) => { const one = orbits.all[i], at = orbits.place(one, view), place = view.toScreen(...at), star = one.task ? beads.indexOf(one.task) : -1, sun = star >= 0 && view.toScreen(...beads.placeOf(star, view)); if (!isTold(at[2]) || view.shown(one.place) < 0.5 || (sun && Math.hypot(place[0] - sun[0], place[1] - sun[1]) < beads.radiusOf(star, view) * sun[2] + 14) || one.from > view.scene.second || one.isShadow || (one.task && !view.scene.bodies.has(one.task)) || !isSeen(place) || view.isClose === false && one.task || view.dim > 0.4 && kept[1][16 * i + 12] < 0.5) return; planets[16 * i + 2] = kept[1][16 * i + 2]; orbits.renew(); const far = away(full, paint(), place, 1.4); planets[16 * i + 2] = 1e9; found.planets.push(far); });
      } finally { performance.now = clock; stars.set(kept[0]); planets.set(kept[1]); beads.all(); orbits.renew(); dispatchEvent(new Event("motion")); }
      return found; })()`;
    const aside = from("stage.js") + ".then((m) => { const view = m.theView(); view.hand = [0.4, -0.35]; view.aside = [37, -22]; })", go = (ref) => from("stage.js") + ".then((m) => m.go(" + JSON.stringify(ref) + "))", most = (list) => Math.max(0, ...list);
    const zone = await o.ev(from("stage.js") + ".then((m) => { const { spots } = m.theView(); return spots.filter((s) => s?.galaxy).sort((a, b) => b.galaxy.count - a.galaxy.count)[0].id; })"), task = await o.ev(from("stage.js") + ".then((m) => { const { orbits, film, scene } = m.theView(), many = Map.groupBy(orbits.all.filter((one) => one.task && scene.bodies.has(one.task)), (one) => one.task); return [...many].sort((a, b) => b[1].length - a[1].length)[0][0]; })");
    for (const [name, ref, isStar] of [["from far"], ["in one zone", "zone/" + zone], ["beside one star", "task/" + task, true]]) {
      if (ref) { await o.ev(go(ref)); await pause(1900); }
      await o.ev(aside);
      const { stars, planets } = await o.ev(drawn(isStar ? 400 : 36));
      say("what one points at is what is drawn there, " + name + ", with the eye leaning aside", stars.length + planets.length > (isStar ? 0 : 2) && most([...stars, ...planets]) < 2, stars.length + " stars, " + planets.length + " planets, at most " + most([...stars, ...planets]).toFixed(2) + " px apart");
    }
  } },
  same: { async run({ url, open, say }) {
    const places = from("stage.js") + ".then((m) => Object.fromEntries(m.theView().spots.filter((s) => s && !s.isModule).map((s) => [s.id, [...s.hub, s.grain, s.galaxy?.shape.form ?? '', s.galaxy?.count ?? 0]])))", ready = "Boolean(document.querySelector('.stage.ready .zone') && !document.querySelector('.stage .start-stop').disabled)";
    const look = async (o) => { await o.until(ready); await pause(1650); return o.ev(places); }, far = (a, b) => Math.max(...Object.keys(a).filter((id) => b[id]).map((id) => Math.hypot(...[0, 1, 2].map((i) => a[id][i] - b[id][i])))), o = await open(url + "#/overview");
    const first = await look(o), other = await open(url + "#/overview"), second = await look(other), isSame = Object.keys(first).every((id) => first[id][5] === second[id]?.[5]);
    say("two who come for the first time see the same sky", !isSame || far(first, second) < 1, isSame ? far(first, second).toFixed(2) + " px" : "the board has gone on between the two");
    const grown = await o.ev(places), more = Object.values(grown).reduce((n, one) => n + one[5], 0) - Object.values(first).reduce((n, one) => n + one[5], 0);
    await o.go(url + "#/overview");
    const again = await look(o);
    const read = await o.ev("(async () => { const { film, spots } = (await " + from("stage.js") + ").theView(), kept = Object.entries(localStorage).flatMap(([name, text]) => (name.startsWith('swarm sky ') ? [name.slice(10), text] : [])).join(' '); return { long: kept.length, words: [...film.tasks.keys(), ...film.zones, ...spots.filter(Boolean).map((one) => one.title)].filter((word) => word?.length > 3 && kept.includes(word)) }; })()");
    say("and what the browser keeps for this says nothing of the board", read.long > 100 && !read.words.length, read.long + " characters, " + (read.words.slice(0, 5).join(", ") || "no name in them"));
    say("a reload finds everything where it lay, also what has grown meanwhile", far(grown, again) < 1 && Object.keys(grown).every((id) => again[id]?.[4] === grown[id][4]), more + " tasks more, " + far(grown, again).toFixed(2) + " px");
  } },
  point: { async run({ url, open, say }) {
    const o = await open(url + "#/overview", { motion: "off" }), near = from("stage.js") + ".then((m) => { const { near, lit } = m.theView(); return near ? near.ref + (lit?.task || lit?.names?.size ? \" lit\" : \"\") : \"\"; })";
    await o.until("document.querySelectorAll('.lately .row').length > 0 && !document.querySelector('.stage .start-stop').disabled");
    for (const [name, rows] of Object.entries({ "what waits": ".needs li", "what was said": ".said-lately .row", "what happened": ".lately .row" })) {
      const met = [];
      for (let i = 0, n = await o.ev("document.querySelectorAll('" + rows + ":not(.beyond)').length"); i < n; i++) { await o.move("document.querySelectorAll('" + rows + "')[" + i + "]"); await pause(80); met.push(await o.ev(near)); }
      say("whoever points at " + name + " sees whom or what it is about in the sky", met.length > 0 && met.some((one) => / lit$/.test(one)), met.join(", "));
    }
    await o.move([4, 450]); await pause(80);
    say("whoever leaves the lists has the whole sky again", (await o.ev(near)) === "");
    const picker = "document.querySelector('.head [popovertarget=pick-zones]')", second = "[...document.querySelectorAll('#pick-zones [role=option]')][1]", name = "[...document.querySelectorAll('.names button.zone')].find((n) => n.querySelector('b').textContent === chosen_)", home = "location.hash === '#/overview'", way = [];
    await o.click(picker); await o.until("document.querySelector('#pick-zones').matches(':popover-open')");
    await o.ev("window.stays_ = document.querySelector('canvas.sky'), window.chosen_ = " + second + ".children[1].textContent");
    await o.click(second); await o.until("!(" + home + ")"); way.push(await o.ev("location.search + location.hash"));
    say("the menu enlarges the zone and leaves the page as it is", await o.until("stays_.isConnected && document.querySelector('.head h1').textContent === chosen_"), way[0]);
    await o.click("document.querySelector('.head .back')"); say("and the way back leads to the whole", await o.until(home));
    await o.until(name); await pause(300);
    await o.click(name); await o.until("!(" + home + ")"); way.push(await o.ev("location.search + location.hash"));
    await o.click("document.querySelector('.head .back')"); await o.until(home);
    await o.ev("document.querySelector('.figures.zones').scrollIntoView()");
    await o.click("[...document.querySelectorAll('.figures.zones th button')].find((n) => n.textContent === chosen_)"); await o.until("!(" + home + ")"); way.push(await o.ev("location.search + location.hash"));
    say("the name in the picture and the table below it lead to the same place", new Set(way).size === 1, way.join(" "));
    say("and the table goes up to the picture", await o.until("document.querySelector('.pane').scrollTop === 0"));
    await o.go(url + "?zone=" + way[0].split("zoom=")[1] + "#/overview");
    say("a page that is cut to one zone says so and leads back", await o.until("document.querySelector('.head .back')") && (await o.click("document.querySelector('.head .back')"), await o.until("location.search === '' && document.querySelectorAll('.names button.zone').length > 1")));
  } },
  near: { async run({ url, open, say }) {
    const o = await open(url + "#/overview"), ready = "Boolean(document.querySelector('.stage.ready .zone') && !document.querySelector('.stage .start-stop').disabled)", held = from("stage.js") + ".then((m) => { const { star, cam, plan, beads } = m.theView(); if (!star) return null; const [x, y] = m.theView().toScreen(...beads.placeOf(beads.indexOf(star), m.theView())); return { star, k: cam.k, isIn: x > 0 && y > 0 && x < plan.free && y < plan.height }; })";
    const turn = async ([x, y], deltaY, times) => { for (let i = 0; i < times; i++) { await o.p.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY, modifiers: 2 }); await pause(16); } await pause(600); };
    await o.until(ready); await pause(900);
    const lies = "(() => { const card = document.querySelector('.star-card')?.getBoundingClientRect(); return card && [...document.querySelectorAll('.stage .head > :is(h1, p, .back)')].filter((one) => { const range = document.createRange(); range.selectNodeContents(one); const r = range.getBoundingClientRect(); return r.left < card.right && r.right > card.left && r.top < card.bottom && r.bottom > card.top; }).length; })()";
    for (const at of [[660, 330], [980, 640], [300, 660]]) { // in the middle, where often nothing is, and in two corners
      await turn(at, -60, 13); const there = await o.ev(held);
      await turn(at, -60, 4); const after = await o.ev(held);
      say("whoever turns the wheel on and on at " + at.join() + " arrives at a star and stays there, and its card lies on none of the words above", there?.isIn && after?.star === there.star && after.isIn && Math.abs(after.k / there.k - 1) < 0.02 && (await o.ev(lies)) === 0, JSON.stringify([there, after]));
      await turn(at, 60, 10);
      say("and the wheel leads back to the whole", await o.until("location.hash === '#/overview'"));
    }
    // the hand holds the picture near one zone, and then an address leads to a star in another one
    const [there, star] = await o.ev(from("stage.js") + ".then((m) => { const v = m.theView(), zoneOf = (i) => v.film.zones[v.film.zoneIn(v.beads.placeIn(i))], here = zoneOf(0), i = v.beads.tasks.findIndex((_, i) => zoneOf(i) && zoneOf(i).split('.')[0] !== here.split('.')[0]); location.hash = '#/overview?zoom=' + here; return [zoneOf(i), v.beads.tasks[i].id]; })"); await pause(900);
    await o.ev("document.querySelector('canvas.sky').focus()"); for (let i = 0; i < 3; i++) { await o.key("+"); await pause(120); }
    await o.ev("location.hash = '#/overview?zoom=" + there + "&near=" + encodeURIComponent("task/" + star) + "'"); await pause(1600); const arrived = await o.ev(held);
    say("an address leads away from where the hand has held the picture, and the card lies on none of the words above", arrived?.star === star && arrived.isIn && (await o.ev(lies)) === 0, JSON.stringify(arrived));
    const night = from("stage.js") + ".then((m) => m.theView().colors.isDark)", wear = (value) => o.p.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] }), met = [];
    for (const value of ["dark", "light", "dark", "light"]) { await wear(value); await pause(400); met.push(await o.ev(night)); }
    say("when the system turns dark or light, the sky turns with it", met.join() === "true,false,true,false", met.join());
  } },
  old: { async run({ url, open, say }) {
    const o = await open(url + "#/overview"), said = "document.body.innerText.trim()";
    await o.p.send("Page.addScriptToEvaluateOnNewDocument", { source: "delete Iterator.prototype.filter" });
    for (const [language, words] of [["en", /^This browser is too old for the board\. It needs Safari 18\.4/], ["zh", /^这个浏览器版本过旧/]]) {
      await o.p.send("Page.addScriptToEvaluateOnNewDocument", { source: "if (location.protocol !== 'about:') localStorage.setItem('swarm language', '" + language + "')" });
      await o.p.send("Page.navigate", { url: "about:blank" }); await pause(120); await o.p.send("Page.navigate", { url: url + "#/overview" });
      await o.until("document.readyState === 'complete' && " + said, 3000); await pause(150);
      const text = await o.ev(said);
      say("a browser that is too old says so instead of staying empty", words.test(text) && !(await o.ev("Boolean(document.querySelector('main, #app, script[type=module]'))")), text);
    }
  } },
  search: { async run({ url, open, say }) {
    const o = await open(url + "#/tasks");
    await o.key("/"); say("/ opens it", await o.until("document.querySelector('dialog.search')?.open"));
    const word = await o.ev("(() => { const names = [...document.querySelectorAll('.node b, .row .words')].map((n) => n.textContent.match(/[A-Za-z]{5,}/)?.[0]).filter(Boolean); return names[0] ?? 'the'; })()");
    await o.type(word); say("it finds what stands on the page", await o.until("document.querySelectorAll('#found button').length > 0"), word);
    await o.key("ArrowDown"); say("the arrow keys choose", await o.until("document.querySelectorAll('#found button').length < 2 || document.querySelector('#found-1')?.getAttribute('aria-selected') === 'true'"));
    await o.key("Enter"); say("Enter opens it beside the place", await o.until("!document.querySelector('dialog.search').open && document.querySelector('.sheet h2')"));
    await o.key("Escape"); say("Escape closes what was opened", await o.until("!document.querySelector('.sheet')"));
    await o.key("k", { modifiers: 4 }); say("Command K opens it", await o.until("document.querySelector('dialog.search')?.open"));
    await o.ev("document.querySelector('.asking input').select()"); await o.type("zzqqxx"); say("nothing found is said", await o.until("/zzqqxx/.test(document.querySelector('#found').textContent)"));
    await o.ev("document.querySelector('dialog.search input').select()"); await o.type("@alice"); say("somebody of the board is found by his name", await o.until("/^Alice/.test(document.querySelector('#found-0')?.innerText ?? '')"), await o.ev("document.querySelector('#found')?.innerText.slice(0, 60)"));
    await o.key("Escape"); say("Escape closes it", await o.until("!document.querySelector('dialog.search').open"));
  } },
  scope: { async run({ url, open, say }) {
    const o = await open(url + "#/tasks?show=list"), picker = name => `document.querySelector('main [popovertarget="pick-${name}"]')`;
    const zones = "[...document.querySelectorAll('#pick-zones [role=option]')]", first = zones + ".slice(1).find(b => +b.querySelector('small').textContent > 0)";
    const openZones = async page => {
      await page.click(picker("zones"));
      return page.until("document.querySelector('#pick-zones').matches(':popover-open') && Boolean(" + first + ")");
    };
    say("the zone menu lives on the page and counts every zone", await openZones(o) &&
      await o.ev("!document.querySelector('nav .rail-part') && " + zones + ".length > 2 && " + zones + ".every(b => b.querySelector('small'))"));
    const name = await o.ev(first + ".children[1].textContent");
    await o.click(first);
    say("a zone narrows the list in place", await o.until("/zone=/.test(location.search) && /show=list/.test(location.hash) && " +
      picker("zones") + ".textContent.includes(" + JSON.stringify(name) + ")"), name);
    say("its rows are only of this zone", await o.until("document.querySelector('.row.task') && !document.querySelector('.row.task .where')"));
    say("other zones stay in reach with their numbers", await openZones(o) && await o.ev(zones + ".length > 2"));
    await o.click(zones + "[0]");
    say("the first choice goes back to all", await o.until("location.search === '' && document.querySelector('.row.task .where')"));
    await o.click(picker("task-cluster")); await pause(250); // the clusters of the whole swarm come with an answer of their own
    await o.click("document.querySelectorAll('#pick-task-cluster [role=option]')[1]");
    say("a cluster narrows the same view", await o.until("/of=/.test(location.hash) && /show=list/.test(location.hash) && " +
      picker("task-cluster") + ".classList.contains('on')"));
    await o.ev("history.back()");
    say("Back undoes just this cluster", await o.until("location.hash === '#/tasks?show=list' && !" + picker("task-cluster") + ".classList.contains('on')"));
    await o.go(url + "#/overview");
    const title = "document.querySelector('.stage .head h1')?.textContent", near = "document.querySelector('.stage').classList.contains('near')";
    await openZones(o);
    const its = await o.ev(first + ".children[1].textContent");
    await o.click(first);
    say("a zone in the Overview header opens that zone", await o.until(near + " && " + title + " === " + JSON.stringify(its)), its);
    await openZones(o); await o.click(zones + "[0]");
    say("and out of it again, to the whole", await o.until("!" + near + " && " + title + " !== " + JSON.stringify(its)));
    await o.click("document.querySelector('.names .zone')");
    say("a zone in the picture opens from near", await o.until(near));
    await o.click("document.querySelector('.stage .back')");
    say("and the way back leads to the whole", await o.until("!" + near));
    await o.click("document.querySelector('.rail-time')");
    say("time and machine open from the card", await o.until("document.querySelector('#scope').matches(':popover-open') && document.querySelectorAll('#scope button').length > 4"));
    await o.key("Escape");
    const small = await open(url + "#/tasks?show=list", { w: 390, h: 800, touch: true });
    await small.click("document.querySelector('main [popovertarget=cuts]')"); await small.until("document.querySelector('#cuts:popover-open')"); // where there is little room all cuts stand behind one button
    say("the zone menu is on the page on a phone too", await openZones(small));
    await small.click(first);
    say("and cuts the page down as well", await small.until("/zone=/.test(location.search)"));
    await o.go(url + "#/messages"); const n = await o.ev("document.querySelectorAll('.row.message').length"), all = Number(await o.ev("document.querySelector('.views-list small').textContent.replace(/\\D/g, '')"));
    if (all > n) { await o.ev(scrollTo("1e6")); say("a long list goes on by itself", await o.until("document.querySelectorAll('.row.message').length > " + n), n + " of " + all); }
    await o.ev(scrollTo(0)); if (n) { await o.click("document.querySelector('.row.message')"); say("a message opens with its discussion", await o.until("/message/.test(location.hash) && document.querySelector('.sheet')"), await o.ev("location.hash")); }
  } },
  choices: { async run({ url, open, say }) {
    const o = await open(url + "#/team?who=all"), select = "document.querySelector('.headline .button.select')", list = "document.querySelector('.options:popover-open')", bare = (text) => text.replace(/[\d,.KM\s]/g, "");
    await o.until("Boolean(" + select + ")"); await o.ev(select + ".focus()"); await o.key("Enter"); say("Enter opens a list, and the focus is in it", await o.until("Boolean(" + list + "?.contains(document.activeElement))"));
    await o.key("Home"); await o.key("ArrowDown"); const on = await o.ev("document.activeElement.textContent"); await o.key("Enter");
    say("the arrow keys and Enter choose", await o.until("!" + list) && bare(await o.ev(select + ".querySelector('span').textContent")) === bare(on), on);
    say("the focus comes back to the button", /select/.test(await o.ev("document.activeElement.className")));
    await o.key("Enter"); await o.key("Escape"); say("Escape closes it without a choice", await o.ev("!" + list + " && /select/.test(document.activeElement.className)"));
    await o.go(url + "#/tasks"); const was = await o.ev(chosen); await o.click("[...document.querySelectorAll('.views-list button')].at(-1)"); say("a view is one click away and stands in the address", await o.until(chosen + " !== " + JSON.stringify(was)) && /only=/.test(await o.ev("location.hash")));
  } },
  chain: { async run({ url, open, say }) {
    const o = await open(url + "#/tasks?show=graph", { motion: "off" }), kept = "document.querySelector('.node.kept')", held = kept + " && document.querySelector('.graph.keeps .node.far') && document.querySelector('.chain-bar p span')", hash = "decodeURIComponent(location.hash)";
    const one = "[...document.querySelectorAll('.chains .node.waiting')].find((node) => node.querySelector('.node-name').getClientRects().length < 3 && node.getBoundingClientRect().left > 400)", topOf = (node) => o.ev(node + ".getBoundingClientRect().top"), free = "!" + kept + " && !/chain=/.test(" + hash + ")";
    await o.ev(one + ".scrollIntoView({ block: 'center', inline: 'nearest' })"); const id = await o.ev(one + ".key"), sign = "[...document.querySelectorAll('.node')].find((node) => node.key === " + JSON.stringify(id) + ").querySelector('.sign')", title = sign.replace(".sign", ".node-name"), was = await topOf(sign);
    const pointed = "new Promise((done) => { const button = document.querySelector('.views-list button'), was = button.onclick; document.querySelector('.graph').dispatchEvent(new PointerEvent('pointerleave')); " + sign + ".dispatchEvent(new PointerEvent('pointerover', { bubbles: true })); requestAnimationFrame(() => requestAnimationFrame(() => done(button.onclick === was && Boolean(document.querySelector('.node.near') && document.querySelector('.node.far'))))); })";
    say("pointing at a card shows its chain and draws nothing anew", await o.until(pointed, 800)); // more than one try: a swarm that lives draws the page by itself
    await o.click(sign); say("a click on a card keeps its chain in sight, in the address and in words", await o.until(held) && (await o.ev(hash)).includes("chain=" + id));
    say("what one pressed stays under the pointer", Math.abs(await topOf(sign) - was) < 2, await topOf(sign) - was);
    await o.click(sign); say("the same card again lets it go", await o.until(free));
    await o.click(sign); await o.until(held); await o.key("Escape"); say("so does Escape", await o.until(free));
    await o.click(sign); await o.until(held); await o.ev("(() => { const all = document.querySelector('.graph'), at = all.getBoundingClientRect(); all.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: at.right - 4, clientY: at.bottom - 4 })); })()"); say("and the empty ground", await o.until(free));
    await o.ev(title + ".focus()"); await o.key(" "); say("Space on the name does the same as the click", await o.until(held));
    const { ids } = await o.ev("fetch('/api/chain?id=" + id + "').then((r) => r.json()).then((one) => ({ ids: [" + JSON.stringify(id) + ", ...one.before, ...one.after] }))");
    const over = await o.ev(from("store.js") + ".then((m) => " + JSON.stringify(ids) + ".filter((id) => !m.state.tasks.has(id)).length)"); // what is finished isn't at hand and comes with an answer of its own
    await o.click("document.querySelector('.chain-bar button')"); const alone = "[...document.querySelectorAll('.node')].map((node) => node.key)";
    say("a chain alone shows its tasks and no others, finished ones too", await o.until("/only=chain/.test(" + hash + ") && document.querySelectorAll('.node" + (over ? ".done" : "") + "').length > 0") && (await o.ev(alone)).every((one) => ids.includes(one)), (await o.ev(alone)).length + " of " + ids.length);
    say("its task stands in sight", await o.until("(() => { const at = " + kept + ".getBoundingClientRect(); return at.left > 240 && at.right < innerWidth && at.top > 0 && at.bottom < innerHeight; })()"));
    await o.click("document.querySelectorAll('.chain-bar button')[1]"); say("Cancel goes back to all tasks", await o.until(free + " && !/only=/.test(" + hash + ")"));
    await o.click(await o.ev("(() => { " + title + ".scrollIntoView({ block: 'nearest' }); const { x, y, width, height } = " + title + ".getClientRects()[0]; return [x + width / 2, y + height / 2]; })()")); say("the name opens the task", await o.until("document.querySelector('.sheet h2')") && !(await o.ev(hash)).includes("chain=") && (await o.ev(hash)).includes("open=task/" + id));
    await o.move([5, 5]); say("and its chain stays in sight as long as it is open", await o.until("document.querySelector('.node.near') && document.querySelector('.node.far')", 800));
    await o.key("Escape"); await o.ev("document.activeElement.blur()"); say("then all stand as before", await o.until("!document.querySelector('.sheet h2') && !document.querySelector('.node.far')"));
  } },
  ways: { async run({ url, open, say }) {
    const heads = "[...document.querySelectorAll('.graph h3 > span')].map((node) => node.firstChild.textContent)", all = ["zone", "module", "agent", "state"], seen = new Set();
    await Promise.all([all.slice(0, 2), all.slice(2)].map(async (some) => {
      const o = await open(url + "#/tasks?show=graph", { motion: "off" }); // what fades out would still be counted
      for (const by of some) {
        const before = JSON.stringify((await o.ev(heads)).join("|")), isOther = !(await o.ev("location.hash")).includes("by=" + by) && by !== "zone";
        await o.click("document.querySelector('[popovertarget=pick-group-by]')"); await o.until("document.querySelector('#pick-group-by').matches(':popover-open')"); await o.click("document.querySelectorAll('#pick-group-by [role=option]')[" + all.indexOf(by) + "]");
        await o.until(by === "zone" ? "!/by=/.test(location.hash)" : "/by=" + by + "/.test(location.hash)"); if (isOther) await o.until(heads + ".join('|') !== " + before, 2000); await pause(150);
        const now = await o.ev(heads), address = await o.ev("location.href"); seen.add(now.join("|"));
        await o.go(address); await o.until(heads + ".length > 1"); const again = await o.ev(heads); // a swarm that lives may have lost or got one meanwhile
        say("the address brings back the tasks by " + by, now.length > 1 && again.filter((one) => now.includes(one)).length >= 0.5 * now.length, again.slice(0, 3).join(", ") || address + " shows " + await o.ev("location.hash + ' ' + document.querySelector('main')?.className + ' ' + document.querySelector('main')?.innerText.slice(0, 90).replace(/\\s+/g, ' ')"));
      }
    }));
    say("each way puts others together", seen.size === 4, seen.size);
  } },
  tooltips: { async run({ url, open, say }) {
    const o = await open(url + "#/tasks?show=list");
    await o.move([700, 5]); await o.move("document.querySelector('.places a small:not(:empty)')"); await pause(150); const early = await o.ev(tip); say("a tooltip waits for rest, then says a sentence", !early && await o.until(tip + ".length > 5", 900), await o.ev(tip));
    say("it lies beside what it explains, inside the window", await o.ev("(() => { const t = document.querySelector('.tooltip').getBoundingClientRect(), a = document.querySelector('.places a small:not(:empty)').getBoundingClientRect(); return (t.bottom <= a.top || t.top >= a.bottom) && t.left >= 0 && t.right <= innerWidth && t.top >= 0 && t.bottom <= innerHeight; })()"));
    await o.move("document.querySelector('.row time')"); say("the next one comes at once", await o.until(tip + ".length > 5", 200));
    await o.key("Escape"); say("Escape takes it away", await o.ev("!" + tip));
    await o.go(url + "#/tasks?show=list&only=all"); await o.ev("document.querySelector('.rail-time').focus()"); await o.key("Tab"); await o.key("Tab", { modifiers: 8 }); say("the keyboard gets it too", await o.until(tip + ".length > 5", 1200), await o.ev(tip));
    say("the browser's own titles are gone", await o.ev("!document.querySelector('nav [title], main [title]')"));
    const label = "document.querySelector('.row .title .words, .row .title:not(.marked)')";
    const full = await o.ev(`(() => { const el = ${label}; el.style.maxWidth = '36px'; return el.textContent.trim(); })()`);
    say("only an overflowing label fades", await o.until(`getComputedStyle(${label}).maskImage !== 'none'`));
    await o.move(label);
    say("resting on the fade reveals all the words", await o.until(tip + ".includes(" + JSON.stringify(full) + ")", 1100), await o.ev(tip));
    await o.key("Escape"); await o.move([700, 5]); await o.ev(label + ".closest('a, button').focus()"); await o.key("Tab"); await o.key("Tab", { modifiers: 8 });
    say("the keyboard on its row reveals them too", await o.until(tip + ".includes(" + JSON.stringify(full) + ")", 1100), await o.ev(tip));
    await o.ev(`${label}.style.maxWidth = ''`);
    say("the fade leaves when the label fits", await o.until(`getComputedStyle(${label}).maskImage === 'none'`));
  } },
  key: { async run({ url, open, say }) {
    const o = await open(url + "#/tasks", { language: "zh" });
    for (const place of ["tasks", "tasks?show=list&only=all", "team?who=all", "operations?show=log", "stats"]) {
      await o.go(url + "#/" + place); await o.click("document.querySelector('.views .deed[aria-haspopup]')"); const isOpen = await o.until("document.querySelector('.key:popover-open')"); await pause(150);
      const shown = await o.ev("(() => { const drawn = new Set([...document.querySelectorAll('main [data-sign]')].filter((n) => !n.closest('.key') && n.checkVisibility()).flatMap((n) => n.dataset.sign.split(' '))), told = new Set([...document.querySelectorAll('.key [data-sign]')].map((n) => n.dataset.sign)); const list = [...document.querySelectorAll('.key dd b')]; return { drawn: drawn.size, told: list.length, chinese: [...document.querySelectorAll('.key dd span')].every((n) => /\\p{Script=Han}/u.test(n.textContent)) }; })()");
      say("the key of " + place + " explains exactly the signs one sees", isOpen && shown.told === shown.drawn && shown.chinese, JSON.stringify(shown));
    }
    const said = "document.querySelector('#aloud').textContent", tab = "[...document.querySelectorAll('.views-list [role=tab]')].at(-1)";
    await o.go(url + "#/messages"); await o.until(said + ".length > 0"); await o.click(tab);
    const waits = await o.ev("Number(document.querySelector('nav [href*=\"#/notices\"] small')?.textContent ?? 0)");
    say("the title counts what waits for one's word", waits > 0 && (await o.ev("document.title")).startsWith("(" + waits + ") "), waits + ": " + await o.ev("document.title"));
    say("another view is said aloud, with its name", await o.until(said + ".includes(" + tab + ".firstChild.textContent.trim())"), await o.ev(said));
  } },
  lines: { async run({ url, open, say }) {
    // P31 P42 P43: the name with what cuts the place down, the views, and right below them what one came for; all of it on one left edge
    const o = await open(url + "#/tasks", { language: "zh" }), look = "(() => { const all = [...document.querySelectorAll('main > *')].filter((n) => n.checkVisibility() && n.offsetHeight), lines = all.filter((n) => n.matches('.headline, .views')), below = all.find((n) => !lines.includes(n)), left = (n) => { const range = document.createRange(); range.selectNodeContents(n); return Math.round(range.getBoundingClientRect().left); }; return { lines: lines.length, high: Math.round(below.getBoundingClientRect().top - document.querySelector('main').getBoundingClientRect().top), lefts: [...new Set([left(document.querySelector('main h1')), left(document.querySelector('.views-list button')), Math.round(document.querySelector('.views-list').getBoundingClientRect().left)])] }; })()";
    for (const place of ["notices", "tasks", "tasks?show=list", "messages", "messages?show=held", "library", "library?show=kit", "library?show=types", "team", "team?show=zones", "operations", "operations?show=troubles", "operations?show=log", "stats", "stats?tab=machines"]) { await o.go(url + "#/" + place); await pause(150); const { lines, high, lefts } = await o.ev(look); say("two lines and then the content: " + place, lines === 2 && high <= 152 && Math.max(...lefts) - Math.min(...lefts) <= 1, lines + " lines, " + high + " px, at " + lefts); }
  } },
  sizes: { async run({ url, open, say }) {
    await Promise.all([[1920, "zh"], [1024, "en"], [820, "zh"], [390, "zh"], [360, "en"]].map(async ([w, language]) => {
      const o = await open(url, { w, h: w < 700 ? 800 : 950, language, touch: w < 1100 }), wide = [], small = [], under = [];
      for (const place of ["overview", "notices", "tasks", "tasks?show=list", "messages", "library", "team", "operations", "operations?show=log", "stats"]) {
        await o.go(url + "#/" + place); await pause(150);
        const over = await o.ev("document.documentElement.scrollWidth - document.documentElement.clientWidth"); if (over > 0) wide.push(place + " by " + over);
        under.push(...await o.ev("[...document.querySelectorAll('.places a, nav > button')].filter((n) => { const b = n.getBoundingClientRect(); return n.checkVisibility() && !n.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)); }).map((n) => n.textContent.trim().slice(0, 12))"));
        if (w < 700) small.push(...await o.ev("[...document.querySelectorAll('nav :is(a, button), .views button, .headline :is(.button, .tabs button)')].filter((n) => n.checkVisibility() && !n.closest('[popover]')).map((n) => [n.textContent.trim().slice(0, 12), Math.round(n.getBoundingClientRect().height)]).filter(([, h]) => h < 40).map(([name, h]) => name + ' ' + h)"));
      }
      say("nothing lies over the places and buttons of the rail at " + w, !under.length, [...new Set(under)].join(", ")); say("nothing runs out at the side at " + w, !wide.length, wide.join(", ")); if (w < 700) say("a finger hits every control at " + w, !small.length, [...new Set(small)].slice(0, 6).join(", "));
    }));
  } },
  panes: { async run({ url, open, say }) {
    const get = async (name) => (await fetch(url + "api/" + name, { headers: { Cookie: await cookieAt(url) } })).json(), [boot, messages, files, troubles, over] = await Promise.all(["boot", "messages?limit=60", "artifacts?limit=20", "troubles?state=all", "tasks?state=done&limit=1"].map(get)), { tasks, sessions } = boot;
    const refs = { task: over[0]?.id ?? tasks[0]?.id, session: sessions.find((s) => s.state === "working")?.name ?? sessions[0]?.name, message: messages[0]?.id, artifact: files[0]?.id, trouble: troubles[0]?.id };
    const ways = [["overview", "session"], ["tasks", "task"], ["tasks?show=list&only=all", "task"], ["messages", "message"], ["library", "artifact"], ["team?who=all", "session"], ["operations", "trouble"]].filter(([, kind]) => refs[kind]);
    const list = "document.querySelector('.pane')", page = "document.querySelector('aside.sheet')";
    await Promise.all([[1920, 390], [1440, 820], [1280, 1024]].map(async (sizes) => {
      const o = await open(url + "#/tasks", { language: "zh" });
      for (const w of sizes) {
        await o.p.send("Emulation.setDeviceMetricsOverride", { width: w, height: w < 700 ? 800 : 900, deviceScaleFactor: 1, mobile: w < 700 }); const wrong = [];
        for (const [place, kind] of ways) {
          await o.ev("(() => { location.hash = '#/" + place + (place.includes("?") ? "&" : "?") + "open=" + kind + "/' + encodeURIComponent(" + JSON.stringify(String(refs[kind])) + "); })()");
          if (!await o.until(page + "?.querySelector('h2') && !/载入|Loading/.test(" + page + ".innerText.slice(0, 60)) && document.querySelector('main').className === '" + place.split("?")[0] + "'", 5000)) { wrong.push(place + " did not open"); continue; }
          await pause(420);
          wrong.push(...(await o.ev("(" + covered + ")()")).map((text) => place + ": " + text));
          const figures = await o.ev("[...document.querySelectorAll('.sheet :is(.story-sums dd, .share-parts p > span, .hours-name b)')].map((n) => [n.textContent.trim(), n.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(n).lineHeight)])");
          if (!figures.length && ["task", "session"].includes(kind)) wrong.push(place + ": no figure was looked at");
          for (const [text] of figures.filter(([, isWrapped]) => isWrapped)) wrong.push(place + ": " + text + " is broken into two lines");
        }
        say("no word lies under anything at " + w + ", whatever is open", !wrong.length, wrong.slice(0, 3).join("; "));
        const isOver = w >= 760, stands = await o.ev("(() => { const a = " + list + ".getBoundingClientRect(), b = " + page + ".getBoundingClientRect(); return { place: Math.round(a.width), free: Math.round(b.left - a.left), right: Math.round(a.right - b.right), inside: b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight, shown: " + list + ".checkVisibility({ visibilityProperty: true }), home: document.querySelector('.way-home')?.checkVisibility() ?? false }; })()");
        say(isOver ? "the page lies over the right part of its place at " + w : "the page takes the whole window at " + w + ", with a way back", stands.inside && (isOver ? stands.shown && stands.free >= 56 && stands.right === 0 && !stands.home : !stands.shown && stands.home), JSON.stringify(stands));
      }
    }));
  } },
  broken: { async run({ url, open, say }) {
    const plant = planter({ url, open });
    await inThree([
      ...["overview", "notices", "tasks", "messages", "library", "operations", "stats"].map((name) => async () => {
        const o = await plant(name, name, "#/" + name), isSaid = await o.until(TOLD + ".length === 1 && document.querySelector('main .failed button') && document.querySelectorAll('.places a').length > 5");
        await o.ev("location.hash = " + JSON.stringify(name === "library" ? "#/tasks" : "#/library"));
        say("when the place " + name + " breaks, it says so itself and the others go on", isSaid && await o.until("!" + TOLD + ".length && " + MANY), "said " + isSaid);
        o.close();
      }),
    ]);
  } },
  regions: { async run({ url, open, say }) {
    const plant = planter({ url, open }), { rows: [{ id }] } = await (await fetch(url + "api/tasks?state=done&limit=1", { headers: { cookie: await cookieAt(url) } })).json(), open_ = "&open=task/" + encodeURIComponent(id);
    await inThree([
      async () => {
        const o = await plant("task-page", "taskPage", "#/tasks?show=list&only=all" + open_), isSaid = await o.until("document.querySelector('.sheet .failed') && " + MANY);
        if (isSaid) await o.click("document.querySelector('.sheet .shuts')");
        say("a page that breaks can be put away, and its place stands", isSaid && await o.until("!document.querySelector('.sheet')"), "said " + isSaid);
      },
      async () => { const o = await plant("rail", "rail", "#/tasks?show=list&only=all"); say("without its rail the page still shows its place", await o.until("document.querySelector('nav .failed') && " + MANY)); },
      async () => { const o = await plant("parts", "eventRow", "#/overview"); say("one column of the Overview breaks alone", await o.until("document.querySelector('.beside .failed') && document.querySelector('.stage canvas') && document.querySelector('.figures.zones')", 9000), await o.ev("['.beside .failed', '.stage canvas', '.figures.zones'].filter((one) => !document.querySelector(one)).join()")); },
    ]);
  } },
  over: { async run({ url, open, say }) {
    const list = "document.querySelector('.pane')", page = "document.querySelector('aside.sheet')", chosen = "document.querySelector('main a[aria-current]')", form = "(() => { const p = " + list + "; return [p.clientWidth, p.scrollTop, p.scrollHeight].join(); })()";
    const o = await open(url + "#/tasks?show=list&only=all", { language: "zh" }), rows = "[...document.querySelectorAll('.row.task')].filter((n) => n.getBoundingClientRect().top > 300)"; await o.until("(" + scrollTo(600) + ", document.querySelector('.pane').scrollTop === 600)"); await pause(80); // as soon as there are so many rows
    const was = await o.ev(form), first = rows + "[0]", words = (row) => o.ev(row + ".querySelector('.words').textContent.slice(0, 12)"), isOpen = (name) => o.until(page + "?.querySelector('h2')?.textContent.includes(" + JSON.stringify(name) + ") && " + chosen + "?.textContent.includes(" + JSON.stringify(name) + ")");
    const name = await words(first); await o.click(first); say("a click opens the page over the place and marks the row", await isOpen(name), name); await pause(300);
    say("the place stays as it was", (await o.ev(form)).split(",").slice(0, 2).join() === was.split(",").slice(0, 2).join(), was + " and " + await o.ev(form));
    const next = await words(rows + "[1]"); await o.key("ArrowDown"); say("the arrow keys go on through the list, and the page follows", await isOpen(next), next); await o.key("ArrowUp"); say("and back", await isOpen(name));
    await o.key("Enter"); say("Enter leads into the page", await o.ev("document.activeElement.matches('.sheet .inside')")); const ref = await o.ev(chosen + ".href");
    await o.key("Escape"); say("Escape puts it away", await o.until("!" + page)); say("the row that was open has the focus", await o.until("document.activeElement.href === " + JSON.stringify(ref)));
    await o.click(first); await o.until(page); await pause(300); const beside = await o.ev("(() => { const p = " + list + ".getBoundingClientRect(); for (let y = p.top + 80; y < p.bottom; y += 6) { const n = document.elementFromPoint(p.left + 14, y); if (n && !n.closest('a, button')) return [p.left + 14, y]; } })()");
    if (beside) { await o.move(beside); for (const type of ["mousePressed", "mouseReleased"]) await o.p.send("Input.dispatchMouseEvent", { type, x: beside[0], y: beside[1], button: "left", clickCount: 1 }); } say("a touch beside it puts it away as well", await o.until("!" + page), String(beside));
  } },
  trouble: { isNew: true, async run({ url, open, say }) {
    const o = await open(url + "#/operations?show=troubles&state=all"), field = (name) => "document.querySelector('dialog.sure[open] [data-field=" + name + "] :is(input, textarea)')", said = () => o.ev("(document.querySelector('.sheet') ?? document.querySelector('dialog[open]') ?? document.body).innerText.replace(/\\s+/g, ' ').slice(0, 260)");
    const press = (name) => o.click("[...document.querySelectorAll('.acts .deed, .views .deed')].find((b) => b.textContent.trim() === " + JSON.stringify(name) + ")"), sheet = (words) => o.until("document.querySelector('.sheet')?.innerText.includes(" + JSON.stringify(words) + ")", 4000);
    const fillIn = async (name, words) => { if (!(await o.until(field(name), 2000))) return false; await o.click(field(name)); await o.type(words); await o.click("document.querySelector('dialog.sure[open] [type=submit]')"); return o.until("!document.querySelector('dialog.sure')?.open", 1500); };
    await o.until(from("act.js") + ".then((m) => m.verbs.size > 0)"); await o.until("document.querySelectorAll('.row.issue').length > 0");
    await press("Report a trouble");
    say("a person has to say no more than what doesn't work", await fillIn("what", "The printer on the third floor is out of paper"), await said());
    await o.move([4, 450]); // while the pointer rests in a list, what is new waits above it
    const own = "[...document.querySelectorAll('.row.issue')].find((r) => r.textContent.includes('third floor'))", isThere = await o.until("Boolean(" + own + ")", 5000);
    say("what he reports stands in the list", isThere);
    if (!isThere) return;
    await o.click(own); await o.until("document.querySelector('.sheet .acts .deed')"); await pause(350); // a page that comes in takes no click before it stands
    await press("Add what you know");
    say("what somebody adds stands on its page", await fillIn("text", "There is paper in the cellar.") && await sheet("There is paper in the cellar."), await said());
    await press("Try it again"); say("it can be tried again from its page", await sheet("Retry requested for it."), await said());
    await press("Set it aside"); await fillIn("why", "The printer is sold.");
    say("and set aside with a reason, which stands at its head", await o.until("/Set aside/.test(document.querySelector('.sheet .facts-line')?.textContent) && document.querySelector('.sheet .standing')?.textContent.includes('The printer is sold.')", 4000), await said());
  } },
  narrow: { async run({ url, open, say }) {
    const o = await open(url + "#/operations?show=connect", { w: 360, h: 800, touch: true }), out = "[...document.querySelectorAll('.pane *')].filter((n) => n.checkVisibility() && !n.closest('.views, .headline') && n.getBoundingClientRect().right > innerWidth + 0.5).map((n) => n.localName + '.' + n.className + ' ' + n.textContent.trim().slice(0, 20))";
    for (const show of ["connect", "machines", "limits", "tests", "repo", "troubles", "log", "server"]) { await o.ev("location.hash = '#/operations?show=" + show + "'"); await o.until("/show=" + show + "/.test(location.hash) && !/Loading\\./.test(document.querySelector('main').innerText)", 3000); await pause(250); const met = await o.ev(out); say(show + " has everything on a narrow phone", met.length === 0, met.slice(0, 4).join(", ")); }
    const menu = "document.querySelector('#more-places').matches(':popover-open')";
    await o.click("document.querySelector('.more-places')"); const isOpen = await o.until(menu);
    await o.p.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    say("what was opened on a phone doesn't stand over a wide page", isOpen && await o.until("!" + menu));
  } },
  machines: { isNew: true, async run({ url, open, say }) {
    const o = await open(url + "#/operations?show=machines"), button = (name) => "[...document.querySelectorAll('.machine .button')].find((b) => b.textContent.trim() === " + JSON.stringify(name) + ")", dialog = "document.querySelector('dialog.sure[open] ", send = () => o.click(dialog + "[type=submit]')"), line = "document.querySelector('.machine-line').innerText";
    await o.until(from("act.js") + ".then((m) => m.verbs.size > 0)"); await o.until("Boolean(" + button("Set limits") + ")");
    await o.click(button("Set limits")); await o.until(dialog + "[data-field=cores] input')");
    await o.ev("(() => { const n = " + dialog + "[data-field=cores] input'); n.value = '4'; n.dispatchEvent(new Event('input', { bubbles: true })); })()"); await send();
    say("the owner says how much of his machine the swarm may take", await o.until("/at most 4 cores/.test(" + line + ")", 7000), await o.ev(line + ".replace(/\\s+/g, ' ')"));
    await o.click(button("Take it back")); await o.until(dialog + "[type=submit]')"); await send();
    say("and takes back what he had lent", await o.until("!document.querySelector('.row.loan')", 7000));
  } },
  log: { async run({ url, open, say }) {
    const o = await open(url + "#/operations?show=log&level=0"), lines = "document.querySelectorAll('.log-line').length", isWell = "!/This did not come/.test(document.querySelector('main').innerText)";
    await o.until(lines + " > 0");
    const first = await o.ev(lines);
    for (let i = 0; i < 2; i++) { const n = await o.ev(lines); await o.ev(scrollTo(1e7)); await o.until(lines + " > " + n, 3000); await pause(150); }
    const seqs = await o.ev(from("log-view.js") + ".then(() => { const met = [...document.querySelectorAll('.log-line')].map((l) => l.querySelector('time').textContent + l.textContent); return { n: met.length, isWell: " + isWell + " }; })");
    say("the log goes on two pages down", seqs.isWell && seqs.n >= first + 100, first + " then " + seqs.n);
    for (const area of ["task", "message", "run", "trouble"]) { await o.ev("location.hash = '#/operations?show=log&level=0&area=" + area + "'"); say("the log shows what is about a " + area + " when one asks for it", await o.until(lines + " > 0 && " + isWell + " && document.querySelector('.headline .button.select.on')", 3000)); }
  } },
  motion: { isNew: true, async run({ url, open: openAt, say }) {
    const open = async (...how) => { const o = await openAt(...how); await o.until("document.querySelectorAll('.list .row').length > 6"); return o; }; // the list comes with an answer of its own
    const follow = "(async () => { const list = document.querySelector('.list'), first = list.querySelector('.row'), start = first.getBoundingClientRect().top, seen = []; for (const end = performance.now() + 12000; performance.now() < end;) { await new Promise(requestAnimationFrame); const y = Math.round(first.getBoundingClientRect().top - start); if (y || seen.length) { seen.push(y); if (seen.length > 26) break; } } return [...new Set(seen)]; })()";
    await Promise.all([
      (async () => { const o = await open(url + "#/messages"); await o.move([40, 700]); const places = await o.ev(follow); say("the others make room for a new row, without a jump", places.length > 5 && places.every((y, i) => !i || y > places[i - 1]), places.join(" ")); })(),
      (async () => { const o = await open(url + "#/messages", { motion: "off" }); await o.move([40, 700]); const places = await o.ev(follow); say("with the switch off it simply stands there", places.length < 4, places.join(" ")); })(),
      (async () => {
        const o = await open(url + "#/messages"), third = "document.querySelectorAll('.list .row')[3].href", was = await o.ev(third); let isStill = true;
        for (let i = 0; i < 26; i++) { await o.move([520 + (i % 2) * 3, 420]); await pause(120); isStill &&= await o.ev(third) === was; }
        say("nothing moves under the pointer", isStill); await o.move([40, 700]); say("and it comes when the pointer has left", await o.until(third + " !== " + JSON.stringify(was), 9000));
      })(),
      (async () => {
        const o = await open(url + "#/messages"); await o.move([40, 700]); await o.ev(scrollTo(900)); await pause(200); const place = "(() => { const r = [...document.querySelectorAll('.list .row')].find((n) => n.getBoundingClientRect().top > 200); return r.href + Math.round(r.getBoundingClientRect().top); })()", was = await o.ev(place);
        say("while one reads further down, what is new is only told", await o.until("document.querySelector('.news')", 12000) && await o.ev(place) === was); await o.click("document.querySelector('.news button')"); say("a click leads to it", await o.until("scrollY < 250 && !document.querySelector('.news')", 5000));
      })(),
    ]);
  } },
  stop: { isNew: true, async run({ url, open, say }) {
    const sign = "[...document.querySelectorAll('.rail-stop')].find((n) => n.checkVisibility())", yes = "document.querySelector('dialog.sure[open] [type=submit]')", o = await open(url + "#/messages"); await o.until(from("act.js") + ".then((m) => m.verbs.size > 0)");
    for (const [name, width, height] of [["a phone", 390, 844], ["a tablet", 900, 1000], ["a desk", 1440, 900], ["a desk without the card", 1440, 900]]) {
      await o.p.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 700 }); if (/without/.test(name)) await o.ev(from("rail.js") + ".then((m) => m.turnCard())");
      const isThere = await o.until("Boolean(" + sign + ")", 2500), isOne = isThere && await o.ev("[...document.querySelectorAll('.rail-stop')].filter((n) => n.checkVisibility()).length === 1"); if (isThere) await o.click(sign);
      say("on " + name + " the first press asks and the second stops everything", isOne && await o.until("Boolean(" + yes + ")", 2500)); if (!/without/.test(name)) { await o.key("Escape"); await o.until("!" + yes); }
    }
    await o.click(yes); say("then a band says so on every page", await o.until("document.querySelector('.halt')?.checkVisibility()", 5000));
    await o.click("[...document.querySelectorAll('.halt button')].at(-1)"); say("and one press lets everybody go on", await o.until("!document.querySelector('.halt')", 5000));
  } },
  still: { async run({ url, open, say }) {
    const o = await open(url + "#/tasks", { motion: "off" }), found = new Set(), moving = "(() => { const lasts = (text) => text.split(', ').some((one) => parseFloat(one) > 0); return [...new Set([...[...document.querySelectorAll('body *')].flatMap((n) => [null, '::before', '::after'].filter((part) => lasts(getComputedStyle(n, part).transitionDuration)).map((part) => n.localName + '.' + n.className + (part ?? ''))), ...document.getAnimations().filter((a) => a.timeline === document.timeline && a.playState === 'running' && a.effect.getTiming().duration > 0).map((a) => a.animationName ?? 'one of a script')])].slice(0, 5); })()";
    for (const place of ["tasks", "messages", "stats", "overview", "tasks?show=list&only=all"]) { await o.ev("location.hash = '#/" + place + "'"); await o.until("document.querySelector('main." + place.split("?")[0] + "')?.children.length > 1"); await pause(300); for (const name of await o.ev(moving)) found.add(place + " " + name); }
    say("where no movement is wanted nothing has any", !found.size, [...found].join(", "));
    await o.ev("localStorage.removeItem('swarm motion')"); const still = "'still' in document.documentElement.dataset"; // and without a choice of his own the system decides
    await o.p.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }); const isStill = await o.until(still, 1500);
    await o.p.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] }); say("the system is asked where he hasn't chosen himself", isStill && await o.until("!(" + still + ")", 1500));
  } },
  unseen: { async run({ url, open, say }) {
    const o = await open(url + "#/messages"); await o.until("document.querySelectorAll('.list .row').length > 6");
    await o.ev("(() => { globalThis.away_ = true; globalThis.drawn_ = 0; Object.defineProperty(document, 'hidden', { configurable: true, get: () => away_ }); document.dispatchEvent(new Event('visibilitychange')); requestAnimationFrame(() => new MutationObserver((all) => { drawn_ += all.length; }).observe(document.getElementById('app'), { childList: true, subtree: true, characterData: true })); })()");
    await pause(4400); const drawn = await o.ev("drawn_"); await o.ev("(() => { away_ = false; document.dispatchEvent(new Event('visibilitychange')); })()"); say("a page that nobody sees draws nothing, and is up to date with the first look at it", drawn === 0 && await o.until("drawn_ > 0", 1500), drawn + " changes while it was hidden");
  } },
  live: { isNew: true, async run({ url, open, say }) {
    const o = await open(url + "#/overview"), counts = "document.querySelector('.places').innerText", n = await o.ev(counts); // a message comes every seven seconds or so, something that counts every other one
    say("the page follows the swarm", await o.until(counts + " !== " + JSON.stringify(n), 12000));
    await o.go(url + "#/tasks"); await o.key("n"); say("N opens the field for an order", await o.until("document.activeElement.localName === 'textarea'")); const words = "Find every note about tea " + Date.now(); await o.type(words); await o.key("Enter", { modifiers: 4 }); say("an order arrives and says where it went", await o.until("!document.querySelector('dialog[open]') && /Request handed in\\s*Look at it/.test(document.body.innerText)", 5000), await o.ev(windowText));
  } },
  rest: { isNew: true, scene: "empty", async run({ url, open, say }) {
    const o = await open(url + "#/overview"); await pause(1200);
    const drawn = await o.ev("(async () => { let n = 0; const raw = CanvasRenderingContext2D.prototype.clearRect; CanvasRenderingContext2D.prototype.clearRect = function (...a) { n++; return raw.apply(this, a); }; await new Promise((r) => setTimeout(r, 2500)); CanvasRenderingContext2D.prototype.clearRect = raw; return n; })()");
    say("a swarm at rest draws nothing or nearly nothing", drawn <= 5, drawn + " pictures in 2.5 s");
    for (const place of ["tasks", "messages", "library", "team", "operations", "stats", "notices"]) { await o.go(url + "#/" + place); const text = await o.ev("document.querySelector('main').innerText"); say("an empty place says so: " + place, text.replace(/\s/g, "").length > 25 && !/undefined|NaN|null/.test(text), JSON.stringify(text.slice(-90))); }
  } },
  first: { isNew: true, scene: "empty", async run({ url, open, say }) {
    const o = await open(url + "#/overview"), title = "document.querySelector('.head h1')?.textContent";
    say("a board that nobody has used yet says that nothing is open", await o.until(title + " === 'Nothing is open'"), await o.ev(title));
    const small = await open(url + "#/overview", { w: 390, h: 844, touch: true }), seen = "[...document.querySelectorAll('main *')].filter((n) => n.checkVisibility() && n.matches('canvas, .time, .empty')).length";
    say("a phone shows no empty sky there, but what waits and what one does next", await small.until("/Nothing waits for you[^]*New request/.test(document.querySelector('main').innerText)") && await small.ev(seen) === 0, await small.ev("document.querySelector('main').innerText.replace(/\\s+/g, ' ')")); small.close();
    await o.until(from("act.js") + ".then((m) => m.verbs.size > 0)");
    await o.ev(from("act.js") + ".then((m) => m.act('order', { text: 'Print the map of the harbour in two sizes' }))");
    say("and as soon as something is asked for it says that instead", await o.until(title + " === '1 open request'"), await o.ev(title));
  } },
  line: { isNew: true, scene: "small", async run({ url, open, say, swarm }) {
    const o = await open(url + "#/tasks"); await o.ev("globalThis.stays = true"); await swarm.stop({ stays: true });
    await pause(5000); say("a gap is no cut: for some seconds nothing is said", await o.ev("/Live/.test(document.querySelector('.fresh').textContent) && !document.querySelector('.toast')"));
    say("a broken line is told in the rail", await o.until("/Offline/.test(document.querySelector('.fresh').textContent)", 12000)); say("and where one looks, with a way to try at once", await o.until("document.querySelector('.toast button')", 9000));
    await swarm.start(); await o.ev("document.querySelector('.toast button')?.click()"); say("it goes on by itself, without loading anew", await o.until("/Live/.test(document.querySelector('.fresh').textContent) && !document.querySelector('.toast')", 16000) && await o.ev("globalThis.stays === true"));
  } },
  cut: { isNew: true, run: (on) => Promise.all([
    sendsOnce("the line is cut before it leaves", (step, n) => step === "leaves" && n <= 2 && "cut", 0, on),
    sendsOnce("the answer is lost on its way", (step, n) => step === "answer" && n <= 4 && "cut", 0, on)
  ]) },
  closed: { isNew: true, run: (on) => Promise.all([
    sendsOnce("the page closes while it leaves", (step) => step === "leaves" && "hold", 1, on),
    sendsOnce("the page closes before the answer has come", (step) => step === "answer" && "hold", 2, on),
    sendsOnce("the page closes with the answer in its hand", () => undefined, 2, on)
  ]) },
  windows: { isNew: true, async run({ url, open, say }) {
    const a = await open(url + "#/messages", { motion: "off" }), b = await open(url + "#/messages", { motion: "off", beside: a }), words = "Which name with two windows, try " + process.pid + "?"; // B lies over A now
    await Promise.all([a, b].map((o) => watchSending(o, (step, n) => step === "leaves" && n <= 1 && "cut")));
    await a.front(); await vote(a, words); await b.front(); await b.until(nothingWaits, 9000); await a.front(); await a.until(nothingWaits, 9000);
    say("it is sent once with two windows open", (await written(a, words)) === 1, (await written(a, words)) + " times");
    const draft = async (o, text) => { await o.front(); await o.ev(from("compose.js") + ".then(async (m) => { const d = m.draftOf('new'); d.text = " + JSON.stringify(text) + "; (await " + from("keep.js") + ").write(d); })"); await pause(500); };
    await draft(a, "words of the first window"); await draft(b, "words of the second"); await b.ev(from("compose.js") + ".then((m) => m.openCompose())");
    say("whoever writes second in the same place sees the words of the first and keeps his own", await b.until("/words of the first window/.test(document.querySelector('dialog[open] .other')?.innerText ?? '') && document.querySelector('dialog[open] textarea').value === 'words of the second'"));
  } },
  chapter: { isNew: true, scene: "small", async run({ url, open, say }) {
    const o = await open(url + "#/tasks?show=list"), menu = async (name) => { await o.click("document.querySelector('.rail-time')"); await o.until("document.querySelector('#scope').contains(document.activeElement)"); await o.click("[...document.querySelectorAll('#scope button')].find((b) => " + name + ".test(b.textContent))"); };
    await menu("/Close off/"); say("the window says what goes into the chapter", await o.until("/Goes into the chapter/.test(document.querySelector('dialog[open] .takes')?.innerText)"));
    await o.ev("(() => { const i = document.querySelector('dialog[open] input[type=text]'); i.value = 'Tea'; i.dispatchEvent(new Event('input', { bubbles: true })); })()"); await o.click("document.querySelector('dialog[open] [type=submit]')"); say("it is closed off", await o.until("!document.querySelector('dialog[open]')"), await o.ev(windowText));
    await menu("/^Tea/"); say("the chapter can be read", await o.until("/period=Tea/.test(location.search) && document.querySelectorAll('.row.task').length > 0"));
    await menu("/Join/"); say("joining it again asks first", await o.until("/Tea/.test(document.querySelector('dialog[open] h2')?.textContent)")); await o.click("document.querySelector('dialog[open] [type=submit]')"); say("and it is back in the present", await o.until("location.search === '' && !document.querySelector('dialog[open]') && document.querySelectorAll('.row.task, .node').length > 0"));
  } },
};

const swarms = new Map(), begun = Date.now(), queue = Object.entries(PARTS).filter(([name, part]) => (wanted.length ? wanted.includes(name) : true) && !(given && part.isNew && !process.env.WRITES));
const swarmFor = (name, part) => { const id = part.scene ? name : "lively"; if (!swarms.has(id)) swarms.set(id, trial(part.scene ?? "lively", id)); return swarms.get(id); };
async function work() {
  for (let next; (next = queue.shift());) {
    const [name, part] = next, pages = [], from = Date.now(), say = (what, holds, more = "") => { const line = (holds ? "ok   " : "FAIL ") + name + ": " + what + (more !== "" ? "  (" + String(more).slice(0, 160) + ")" : ""); found.push(line); console.log(line); }; // told at once, so that a run that is ended says how far it came
    try {
      const swarm = given ? { url: given } : await swarmFor(name, part), openHere = async (...args) => { const o = await open(...args); pages.push(o); return o; };
      await part.run({ url: swarm.url, swarm, open: openHere, say });
      const wrong = [...new Set(pages.flatMap((o) => o.wrong))]; say("no script error", !wrong.length, wrong.join("; "));
    } catch (error) { say("it ran through", false, error.message); }
    for (const o of pages) o.close();
    console.log("     " + name + " took " + Math.round((Date.now() - from) / 1000) + " s");
  }
}
await Promise.all(Array.from({ length: Number(process.env.MANY) || 3 }, work));
for (const one of await Promise.allSettled(swarms.values())) if (one.value) await one.value.stop(); // one that never began has been told by its part
console.log(found.sort((a, b) => a.slice(5).localeCompare(b.slice(5))).join("\n"));
const bad = found.filter((one) => one.startsWith("FAIL")).length;
console.log("\n" + found.length + " looked at, " + bad + " wrong, " + Math.round((Date.now() - begun) / 1000) + " s");
process.exit(bad ? 1 : 0);
