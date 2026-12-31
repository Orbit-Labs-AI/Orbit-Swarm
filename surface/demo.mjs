import { execFile } from "node:child_process";
import { existsSync, readFileSync, watch } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { isProblem, problemOf } from "../core/answer.mjs";
import { pathsFor } from "../core/paths.mjs";
import { languageOf, say } from "../core/words.mjs";
import { linuxWallHint, probeLinuxWall } from "../modules/env/walls.mjs";
import { harbour } from "./harbour.mjs";
import { openDesks } from "./desks.mjs";
import { story } from "./story.mjs";

async function available(port) {
  if (!port) return 0;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Choose a port between 1 and 65535.");
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", error => error.code === "EADDRINUSE" ? resolve(0) : reject(error));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(port)));
  });
}

export function isHeadlessEnv(env = process.env, platform = process.platform) {
  return Boolean(env.SSH_CONNECTION || env.SSH_TTY || platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY);
}

async function launch(url) {
  try { await promisify(execFile)(process.platform === "darwin" ? "open" : "xdg-open", [url], { timeout: 5000 }); }
  catch { throw Error("Could not open a browser. Run swarm demo --no-open instead."); }
}

async function delivered({ git, repo }, previous, signal) {
  const dir = join(repo, ".git", "refs"), ref = join(dir, "swarm", "main");
  const seen = Promise.withResolvers();
  const check = () => {
    try {
      if (existsSync(ref) && readFileSync(ref, "utf8").trim() !== previous) seen.resolve();
    } catch (error) { seen.reject(error); }
  };
  const watcher = watch(dir, { recursive: true }, (_, name) => { if (name === "swarm/main") check(); });
  watcher.once("error", seen.reject);
  const timer = setTimeout(() => seen.reject(Error("The checked commit was not delivered to the local repository.")), 8000);
  const cancel = () => seen.reject(signal.reason);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    check();
    await seen.promise;
    return await git("rev-parse", "refs/swarm/main");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    watcher.close();
  }
}

function stopwatch() {
  let at = performance.now();
  const steps = [];
  return {
    steps,
    mark(name) {
      const now = performance.now();
      steps.push({ name, ms: Math.round(now - at) });
      at = now;
    }
  };
}

const zoom = "task/coastline/zoom", pins = "task/coastline/pins";
const phases = ["repository", "plan", "first hand-in", "failed unit check", "repair", "independent review", "land", "revert"];

async function openQuay({ client }, pace, { language, board, crew }, zh) {
  const set = (name, value) => client.do("set", { name, value: String(value) });
  await Promise.all([set("sleepAfter", Math.max(0.1, pace / 2)), set("userLanguage", language)]);
  await set("boardTitle", board.title);
  await set("boardDescription", board.about);
  await set("most", 14);
  await set("dispatch", false);
  const task = await client.do("task.add", { title: crew.ada, type: "research", zone: "quay", ...(zh && { line: ["zh: " + zh.crew.ada] }) });
  const hire = name => client.do("agent.start", { name, zone: "quay", title: crew[name], text: crew[name],
    harness: "play", task: name === "ada" ? task.id : undefined });
  await Promise.all(["ada", "ben", "cora"].map(hire));
  await hire("pilot");
  await set("dispatch", true);
}

async function show(world, request, { check, pace, clock, signal, words, zh }) {
  const { swarm, client, git } = world;
  const done = new Set();
  const start = performance.now();
  const deadline = check ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : signal;
  const waitUntil = seconds => delay(Math.max(0, start + seconds * pace * 1000 - performance.now()), undefined, { signal: deadline });
  const next = () => clock.mark(phases[clock.steps.length]);
  let attempt = 0, landing, schedule;
  const queue = new Set();
  if (!check) await waitUntil(1);
  const copyReady = !check && await openDesks(client, deadline, words, zh);
  for await (const e of client.follow({ since: 0 }, { signal: deadline })) {
    if (check && ["hub.fault", "session.failed", "repo.failed", "task.held", "session.waiting"].includes(e.kind))
      throw Error(e.kind + " " + e.ref + ": " + e.text);
    if (e.kind === "plan.loaded" && e.ref === "task/" + request.id) next();
    if (e.ref === zoom && e.kind === "task.verify") {
      if (++attempt > 2) throw Error("The repair did not pass.");
      next();
    }
    if (e.ref === zoom && e.kind === "task.round" && attempt === 1) {
      const proof = await client.read("proof", { what: "coastline/zoom" });
      if (!proof.verdicts.some(v => v.how === "command" && v.result === "fail")) throw Error("Expected a failing scale test.");
      next();
    }
    if (e.kind === "task.landing" && [zoom, pins].includes(e.ref)) {
      queue.add(e.ref);
      if (queue.size === 2) {
        next();
        await waitUntil(78);
        await swarm("repo", "free", "core");
      }
    }
    if (e.kind === "task.done") done.add(e.ref);
    if (!landing && done.has("task/" + request.id)) {
      if (attempt !== 2 || !done.has(zoom) || !done.has(pins)) throw Error("The plan did not reach a paired landing.");
      landing = await delivered(world, undefined, deadline);
      next();
      if (!check) {
        schedule = await world.call("/do/order", { key: "sailing", args: { text: words.tides.order, zone: "tides" } });
        continue;
      }
      await swarm("set", "dispatch", "false");
      await swarm("repo", "revert", "coastline/zoom", words.repo.back);
    }
    if (schedule && (e.kind === "task.done" || e.kind === "message.closed") && await copyReady(e, done) && done.has("task/" + schedule.id)) {
      await client.do("set", { name: "restFor", value: "0.2" });
      const { rows: open } = await client.read("sessions", { open: true, limit: 200 });
      const doneSessions = open.filter(s => s.state !== "visited" && s.task && done.has("task/" + s.task)).map(s => s.name);
      if (doneSessions.length) await client.do("agent.close", { names: doneSessions, why: "its work is done" });
      await swarm("say", "@ben " + words.quay.again, "--urgent", "--at", "15s", "--every", "2m", "--most", "60");
      return { id: request.id, schedule: schedule.id, landing };
    }
    if (check && e.kind === "repo.reverted" && e.ref === zoom) {
      const reverted = await delivered(world, landing, deadline);
      await git("diff", "--exit-code", "main", reverted, "--", "map.mjs");
      if (landing === reverted) throw Error("The private reference did not move.");
      next();
      const { steps } = clock;
      return { task: "coastline/zoom", steps, landing, reverted, repaired: true,
        say: steps.map(s => s.name + ": " + s.ms + " ms").join("\n") };
    }
  }
  throw Error("The board closed before the chart was ready.");
}

// The story ends before the operator leaves. Signals alone do not keep Node's event loop open.
export async function waitForDemo({ root, finished, told }, interrupted) {
  const { state, hubDown } = pathsFor({ root });
  const stopped = Promise.withResolvers();
  const check = () => { if (existsSync(hubDown)) stopped.resolve(); };
  const watcher = watch(state, check).once("error", stopped.reject);
  try {
    check();
    // Whoever looks around may halt, hold or break something. That can end the story, never his board.
    finished.catch(error => console.error(say(told.stopped, { why: error.message })));
    await Promise.race([stopped.promise, interrupted]);
  } finally { watcher.close(); }
}

export async function startDemo({ port = 0, open = true, check = false, keep = false, pace = 1,
  env = process.env, language = languageOf(env), platform = process.platform, openBrowser = launch, probeWall = probeLinuxWall } = {}) {
  const controller = new AbortController(), clock = stopwatch(), words = await story(language), { told } = words;
  const zh = language === "zh" ? null : await story("zh"); // beside the titles of another language, for whoever turns the page to Chinese
  let world;
  try {
    if (platform === "linux") {
      const wall = await probeWall({ env });
      if (!wall?.ok) throw problemOf("state", linuxWallHint(wall, language));
    }
    const interactive = check ? {} : {
      crew: true,
      cast: { ada: [{ ask: words.quay.may }] },
      zones: ["quay", "tides"]
    };
    world = await harbour({ port: await available(port), keep, language, pace: check ? 0 : pace, search: env.PATH, tmpDir: env.TMPDIR, ...interactive });
    if (!check) await openQuay(world, pace, words, zh);
    clock.mark(phases[0]);
    const request = await world.begin(30000);
    const { stop, client, origin, dir, root, socket } = world;
    const options = { check, pace: check ? 0 : pace, clock, signal: controller.signal, words, zh };
    if (check) {
      const checkResult = await show(world, request, options);
      if (keep) {
        checkResult.work = world.repo;
        checkResult.say += "\nKept in " + dir;
      }
      await stop();
      return { ok: true, dir: keep ? dir : null, checkResult, stop };
    }
    const { url: loginUrl } = await client.do("open", { browser: false });
    const headless = isHeadlessEnv(env, platform), chosen = Number(new URL(origin).port);
    const command = 'SWARM_HOME="' + join(dir, "home") + '" SWARM_ROOT="' + root + '" swarm ';
    const scopedCmds = { top: command + "top", attach: command + "attach ada" };
    const printed = [
      say(told.open, { url: loginUrl }),
      ...(headless ? [say(told.ssh, { command: "ssh -L " + chosen + ":127.0.0.1:" + chosen + " host" })] : []),
      say(told.top, { command: scopedCmds.top }),
      say(told.attach, { command: scopedCmds.attach }),
      keep ? say(told.kept, { dir }) : told.gone
    ].join("\n");
    if (open && !headless && env.SWARM_NO_OPEN !== "1") await openBrowser(loginUrl);
    const finished = show(world, request, options).catch(error => {
      if (!controller.signal.aborted || error.name !== "AbortError") throw error;
    });
    async function close() {
      controller.abort();
      await Promise.allSettled([finished]);
      await stop();
    }
    return { ok: true, dir, root, socket, client, url: origin + "/", loginUrl, port: chosen, headless, scopedCmds, say: printed, told, finished, stop: close };
  } catch (cause) {
    await world?.stop();
    if (isProblem(cause)) throw cause;
    throw Object.assign(Error((phases[clock.steps.length] ?? "demo") + ": " + cause.message, { cause }), { dir: world?.dir ?? cause.dir });
  }
}
