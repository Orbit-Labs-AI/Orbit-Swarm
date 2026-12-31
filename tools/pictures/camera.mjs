// A browser without a window that photographs the board. Chrome is driven through a pipe, so it ends with this process, and no package is needed.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

const PLACES = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];

/** The other end of the pipe: orders with a number, answers with the same number, each closed by a zero byte. */
function wire(chrome) {
  const [, , , to, from] = chrome.stdio, waiting = new Map();
  let last = 0, rest = Buffer.alloc(0);
  from.on("data", (piece) => {
    rest = Buffer.concat([rest, piece]);
    for (let end; (end = rest.indexOf(0)) >= 0; rest = rest.subarray(end + 1)) {
      const { id, result, error } = JSON.parse(rest.subarray(0, end)), one = waiting.get(id);
      if (!one) continue;
      waiting.delete(id);
      if (error) one.reject(Error(one.method + ": " + error.message)); else one.resolve(result);
    }
  });
  chrome.once("exit", () => { for (const one of waiting.values()) one.reject(Error("Chrome has ended.")); });
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++last, { resolve, reject, method });
    to.write(JSON.stringify({ id: last, method, params, sessionId }) + "\0");
  });
}

/** Two pictures in a row that are equal show a page that stands still. A soft edge may be rounded anew in every picture; STEP says by how much two of them differ, and one step of 255 is no movement. */
async function still(shoot, step) {
  let before = await shoot();
  for (let left = 12; left; left--) {
    await pause(120);
    const now = await shoot();
    if (now === before || left < 9 && await step(before, now) <= 1) return Buffer.from(now, "base64");
    before = now;
  }
  throw Error("The page never stands still.");
}

/** Runs in the page: the largest difference of a color between TWO pictures. */
async function apart(two) {
  const [a, b] = await Promise.all(two.map(async (one) => {
    const image = await createImageBitmap(new Blob([Uint8Array.fromBase64(one)])), on = new OffscreenCanvas(image.width, image.height).getContext("2d");
    on.drawImage(image, 0, 0);
    return on.getImageData(0, 0, image.width, image.height).data;
  }));
  let most = 0;
  for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i]));
  return a.length === b.length ? most : 255;
}

export const CAMERA_FLAGS = Object.freeze([
  "--headless=new", "--remote-debugging-pipe", "--no-first-run", "--hide-scrollbars", "--mute-audio", "--disable-background-networking",
  "--force-color-profile=srgb",
  "--password-store=basic", "--use-mock-keychain", "--disable-sync", "--disable-default-apps", "--disable-domain-reliability",
  "--disable-breakpad", "--disable-crash-reporter", "--disable-crashpad-for-testing", "--metrics-recording-only", "--no-pings",
  "--disable-features=MediaRouter,OptimizationHints,Translate",
  "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows" // several windows at once, and none of them is the one in front
]);

export function cameraEnv(platform = process.platform, env = process.env) {
  return platform === "darwin" ? { ...env, HOME: userInfo().homedir } : env;
}

export async function openCamera() {
  const program = PLACES.find((one) => one && existsSync(one));
  if (!program) throw Error("No Chrome was found. Set CHROME_PATH to its program.");
  const profile = await mkdtemp(join(tmpdir(), "swarm-camera-"));
  const chrome = spawn(program, [...CAMERA_FLAGS, "--user-data-dir=" + profile, "about:blank"], { env: cameraEnv(), stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const gone = once(chrome, "exit"), order = wire(chrome);

  /** A window of its own: SCALE pixels for each px, at the time NOW, with the cookie of a board if it shows one. */
  async function page({ width, height, scale, dark = false, now, cookie, origin, keep = {}, touch = width < 760 }) {
    const { browserContextId } = await order("Target.createBrowserContext");
    const { targetId } = await order("Target.createTarget", { url: "about:blank", browserContextId, width, height });
    const { sessionId } = await order("Target.attachToTarget", { targetId, flatten: true });
    const send = (method, params) => order(method, params, sessionId);
    const ask = async (expression) => {
      const { result, exceptionDetails: wrong } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (wrong) throw Error(wrong.exception?.description ?? wrong.text);
      return result.value;
    };
    const fit = (size) => send("Emulation.setDeviceMetricsOverride", { deviceScaleFactor: scale, mobile: touch, width, height, ...size });
    await send("Page.enable");
    await fit({});
    await send("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (touch) await send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }, { name: "prefers-reduced-motion", value: "reduce" }] });
    await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    if (now) await send("Page.addScriptToEvaluateOnNewDocument", { source: `{ const Real = Date; Date = class extends Real { constructor(...at) { super(...(at.length ? at : [${now}])); } static now() { return ${now}; } }; }` });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: "addEventListener('DOMContentLoaded', () => document.head.append(Object.assign(document.createElement('style'), { textContent: '* { caret-color: transparent !important; }' })));" });
    // how many questions to the board are still open
    await send("Page.addScriptToEvaluateOnNewDocument", { source: "{ const ask = window.fetch; window.asked = 0; window.fetch = async (...at) => { window.asked++; try { const answer = await ask(...at); await answer.clone().arrayBuffer().catch(() => {}); return answer; } finally { setTimeout(() => window.asked--, 50); } }; }" });
    if (Object.keys(keep).length) await send("Page.addScriptToEvaluateOnNewDocument", { source: "for (const [name, value] of Object.entries(" + JSON.stringify(keep) + ")) localStorage.setItem(name, value);" });
    if (cookie) await send("Network.setCookie", { url: origin, name: cookie.slice(0, cookie.indexOf("=")), value: cookie.slice(cookie.indexOf("=") + 1), httpOnly: true });
    /** Letters and pictures are there, the board has answered whatever the page asked, and for a fifth of a second it has said nothing new. A board that is at work goes on talking: it gets three seconds. */
    const settled = () => ask(`(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((one) => one.decode().catch(() => {})));
      let before, same = 0, heard = 0;
      for (let left = 400; same < 4 && heard < 60; left--) {
        if (!left) throw Error("The page is still loading.");
        const isLoading = window.asked > 0 || Boolean(document.querySelector(".empty.later")?.checkVisibility()), now = document.body.innerText + document.body.getElementsByTagName("*").length;
        heard += isLoading ? 0 : 1;
        same = !isLoading && now === before ? same + 1 : 0;
        before = now;
        await new Promise((done) => setTimeout(done, 50));
      }
    })()`);
    return {
      ask, send, fit, settled,
      async go(url) {
        await send("Page.navigate", { url });
        for (let left = 160; !(await ask("Boolean(document.querySelector('main')?.children.length)").catch(() => false)); left--) { if (!left) throw Error("Nothing appears at " + url); await pause(50); }
        await settled();
      },
      /** Brings the part of the page with the heading WORDS to the top, as soon as the board has sent it. */
      async reach(words) {
        const reached = () => ask(`(async () => { const { t } = await import(new URL("say.js", document.querySelector("script[type=module]").src)), one = [...document.querySelectorAll("h2, h3")].find((node) => node.textContent.startsWith(t(${JSON.stringify(words)}))); one?.scrollIntoView({ block: "start" }); return Boolean(one); })()`);
        for (let left = 50; !(await reached()); left--) { if (!left) throw Error("No heading " + words); await pause(100); }
        await settled();
      },
      async draw(html) { const { frameTree } = await send("Page.getFrameTree"); await send("Page.setDocumentContent", { frameId: frameTree.frame.id, html }); await settled(); },
      /** Presses what SELECTOR finds and WORDS stand on; words of the program are given in English and found in the language of the page. */
      async press(selector, words = "") {
        const pressed = () => ask(`(async () => { const { t } = await import(new URL("say.js", document.querySelector("script[type=module]").src)), words = ${JSON.stringify(words)}, wanted = [words, t(words)], one = [...document.querySelectorAll(${JSON.stringify(selector)})].find((node) => node.checkVisibility() && wanted.some((word) => node.textContent.includes(word))); one?.focus({ focusVisible: false }); one?.click(); return Boolean(one); })()`);
        for (let left = 30; !(await pressed()); left--) { if (!left) throw Error("Nothing to press: " + selector + " " + words); await pause(100); }
        await settled();
      },
      write: (text) => send("Input.insertText", { text }),
      /** Waits for what the board answers: SELECTOR finds it then. */
      async until(selector) { for (let left = 100; !(await ask("Boolean(document.querySelector(" + JSON.stringify(selector) + "))")); left--) { if (!left) throw Error("It never comes: " + selector); await pause(100); } await settled(); },
      /** One picture of the page, or of CLIP, once it stands still; a page that MOVES by itself is taken as it is. */
      async shoot(clip, format = "png", quality, moves = false) {
        const take = async () => (await send("Page.captureScreenshot", { format, quality, optimizeForSpeed: true, ...(clip && { clip: { scale: 1, ...clip } }) })).data;
        return moves ? Buffer.from(await take(), "base64") : still(take, (...two) => ask("(" + apart + ")(" + JSON.stringify(two) + ")"));
      },
      close: () => order("Target.disposeBrowserContext", { browserContextId })
    };
  }
  async function close() { chrome.kill(); await gone; await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  return { page, close };
}
