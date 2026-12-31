/** The owner hub opens Store (hub.lock), enforces SWARM_MODE/SWARM_SKIP, and exposes local endpoints. */
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { commandServer, pageServer, Program } from "./http.mjs";
import { MODULE_FILE } from "./frame.mjs";
import { Hub } from "./hub.mjs";
import { canonicalRoot, kept, recover } from "./keep-control.mjs";
import { reportCrashes } from "./crash.mjs";
import { applyMode, checkHighWater, classifyMode } from "./keep-policy.mjs";
import { MODULES } from "./modules.mjs";
import { prepareDoor } from "./door.mjs";
import { DB, PORT, SOCKET, SWARM_HOME, WEB } from "./paths.mjs";
import { checkFile, copiedMessage } from "./picture.mjs";
import { steps } from "./steps.mjs";
import { Store } from "./store.mjs";
import { languageOf } from "./words.mjs";

function readOrInitBoardMeta(hub, readOnly) {
  const board = hub.tables.board.first("ORDER BY life DESC");
  let boardId = board?.id;
  const life = board?.life ?? 1;
  const savedId = hub.store.value("SELECT value FROM setting WHERE name = 'board.id'");
  if (!boardId && savedId) {
    try { boardId = JSON.parse(savedId); } catch { boardId = String(savedId); }
  }
  if (!boardId && !readOnly) {
    boardId = randomBytes(16).toString("hex");
    hub.store.tx(() => {
      hub.store.run("INSERT OR IGNORE INTO setting (name,value) VALUES ('board.id',?)", JSON.stringify(boardId));
      hub.store.run("INSERT OR IGNORE INTO setting (name,value) VALUES ('userLanguage',?)", JSON.stringify(languageOf()));
      hub.store.run("INSERT OR IGNORE INTO group_setting (name,value) VALUES ('tz',?)", JSON.stringify(Temporal.Now.timeZoneId()));
    });
  }
  const savedHw = hub.store.value("SELECT value FROM setting WHERE name = 'hub.highWater'");
  const storedHw = savedHw !== undefined ? Number(JSON.parse(savedHw)) : 0;
  const durableSeq = Math.max(hub.seq, Number.isFinite(storedHw) ? storedHw : 0);
  return { boardId, life, durableSeq };
}

function createHighWaterFlusher(hub) {
  let pending = 0;
  let waiting = null;
  const flush = seq => {
    if (hub.readOnly || hub.trial || hub.closing || !Number.isSafeInteger(seq) || seq <= 0) return;
    const fence = hub.live?.far?.fence;
    if (fence) {
      if (seq > pending) pending = seq;
      if (!waiting) {
        waiting = fence.promise.finally(() => {
          waiting = null;
          const next = pending;
          pending = 0;
          if (next > 0 && !hub.closing) flush(next);
        });
      }
      return;
    }
    if (hub.live?.far?.full) return;
    try {
      const saved = hub.store.value("SELECT value FROM setting WHERE name = 'hub.highWater'");
      const prev = saved !== undefined ? Number(JSON.parse(saved)) : 0;
      if (seq > prev) {
        hub.store.run(
          "INSERT INTO setting (name, value) VALUES ('hub.highWater', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
          JSON.stringify(seq)
        );
      }
    } catch (error) {
      if (error?.errcode === 5 && hub.live?.far?.fence) {
        flush(seq);
        return;
      }
      if (!hub.closing) throw error;
    }
  };
  return flush;
}

async function loadUserModules(hub, dir) {
  if (!dir || !fs.existsSync(dir)) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch { return; }
  const files = entries.filter(e => e.isFile() && e.name.endsWith(".mjs")).map(e => e.name).sort();
  for (const file of files) {
    const fallback = file.slice(0, -4);
    let modName = fallback;
    try {
      const loaded = await import(pathToFileURL(path.join(dir, file)).href);
      const mod = loaded.default ?? loaded[fallback] ?? Object.values(loaded).find(v => v && typeof v === "object" && typeof v.name === "string");
      if (!mod || typeof mod !== "object" || typeof mod.name !== "string") throw Error("module must export an object with a name");
      modName = mod.name;
      if (Object.hasOwn(hub.modules, mod.name)) throw Error("cannot replace built-in module " + mod.name);
      const filePath = path.join(dir, file);
      if (!mod[MODULE_FILE]) Object.defineProperty(mod, MODULE_FILE, { value: filePath });
      hub.use(mod);
    } catch (error) {
      hub.resting.set(modName, error.message);
      hub.log("user module " + modName + " left out: " + error.message);
      console.error("warning: module " + modName + " left out: " + error.message);
    }
  }
}

export async function begin({
  db = DB,
  socket = SOCKET,
  port = PORT,
  web = WEB,
  mode = classifyMode(process.env.SWARM_MODE ?? (process.argv.includes("--rest") ? "rest" : "normal")),
  skip = (process.env.SWARM_SKIP ?? "").split(",").map(s => s.trim()).filter(Boolean)
} = {}) {
  const stateDir = path.dirname(db);
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  await using opening = new AsyncDisposableStack();

  const readOnly = mode === "read";
  // Store owns hub.lock; wait briefly for a draining predecessor before failing closed.
  let store;
  const deadline = performance.now() + 1500;
  while (true) {
    try {
      store = new Store(db, { readOnly });
      break;
    } catch (error) {
      if (error.code !== "away" || performance.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  opening.defer(() => store.close());
  if (readOnly) {
    store.declare = () => {};
    store.tx = task => task();
  }

  const hub = new Hub(store).use(...MODULES);
  if (mode !== "trial") {
    const dirs = [path.join(SWARM_HOME, "modules")];
    const rootModules = path.join(path.dirname(stateDir), "modules");
    if (path.resolve(rootModules) !== path.resolve(dirs[0])) dirs.push(rootModules);
    for (const dir of dirs) await loadUserModules(hub, dir);
  }
  if (readOnly) {
    store.tx = () => {
      throw Object.assign(new Error("database is in read-only mode (broken); restore a verified backup"), { code: "broken" });
    };
  }
  if (!readOnly && mode !== "trial" && !checkFile(hub)) hub.log(copiedMessage(hub.live.copied));
  if (hub.rest && mode === "normal") mode = "rest";
  const meta = readOrInitBoardMeta(hub, readOnly || Boolean(hub.live.copied));
  let hw;
  if (db !== ":memory:" && !readOnly && mode !== "trial" && !hub.live.copied) {
    const prev = kept(path.join(stateDir, "keeper.json"));
    hw = checkHighWater({
      boardId: meta.boardId, life: meta.life, durableSeq: meta.durableSeq,
      lastHeartbeat: prev.seq != null ? { board: prev.board, seq: prev.seq, life: prev.life ?? 1 } : null
    });
    // Opening jobs must not advance the cursor past an unreviewed gap.
    const marker = path.join(stateDir, "rest"), history = "history\n";
    const gap = hw.status === "gap" && prev.board === meta.boardId;
    const prior = fs.lstatSync(marker, { throwIfNoEntry: false });
    const hasHistory = Boolean(prior && prior.isFile() && prior.size === history.length && fs.readFileSync(marker, "utf8") === history);
    if (gap && !hasHistory) {
      if (!prior) fs.writeFileSync(marker, history, { flag: "wx", mode: 0o600, flush: true });
      else if (prior.isFile()) {
        const tmp = `${marker}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
        fs.writeFileSync(tmp, history, { flag: "wx", mode: 0o600, flush: true });
        fs.renameSync(tmp, marker);
      }
    }
    if (gap || hasHistory) {
      hub.live.reviewHistory = true;
      mode = "rest";
    }
  }
  applyMode(hub, { mode, skip });
  const bumpHighWater = createHighWaterFlusher(hub);
  let metaSeq = -1, cachedBoard = meta.boardId, cachedLife = meta.life;
  hub.boardMeta = () => {
    const seq = Math.max(hub.seq, meta.durableSeq);
    const advanced = seq > meta.durableSeq;
    if (advanced && !hub.live.copied) {
      meta.durableSeq = seq;
      bumpHighWater(seq);
    }
    if (advanced || metaSeq !== meta.durableSeq) {
      metaSeq = meta.durableSeq;
      const current = hub.tables.board.first("ORDER BY life DESC");
      const gen = hub.peer?.own?.generation;
      cachedBoard = current?.id ?? gen?.board ?? meta.boardId;
      cachedLife = current?.life ?? gen?.life ?? meta.life;
    }
    return { board: cachedBoard, life: cachedLife, seq: meta.durableSeq };
  };

  if (!readOnly && mode !== "trial" && !hub.live.copied) {
    const unsub = hub.listen(() => {
      const seq = hub.seq;
      if (seq > meta.durableSeq) {
        meta.durableSeq = seq;
        bumpHighWater(seq);
      }
    });
    opening.defer(unsub);
  }

  if (db !== ":memory:" && !readOnly) {
    const ring = steps(path.join(stateDir, "steps"));
    opening.defer(() => ring.close());
    hub.step = (label, trace, sum) => {
      ring.write(label, trace, sum);
    };
  }

  if (import.meta.main && process.send) {
    hub.track = (job, active) => {
      if (process.connected) process.send({ job, active });
    };
  }

  await prepareDoor(socket);
  const commands = commandServer(hub);
  await once(commands.listen(socket), "listening");
  opening.use(commands);
  opening.defer(() => commands.closeAllConnections());
  fs.chmodSync(socket, 0o600);

  hub.live.instance = randomBytes(12).toString("hex");
  hub.live.root = db === ":memory:" ? null : canonicalRoot(path.dirname(stateDir));
  const page = port === null ? undefined : pageServer(hub, { program: new Program(web), owner: true });
  if (page) {
    opening.defer(page.shut);
    try {
      await once(page.server.listen(port, "127.0.0.1"), "listening");
    } catch (error) {
      if (error?.code === "EADDRINUSE" && !readOnly && !hub.closing) {
        const machine = hub.ledger?.id ?? "here";
        try {
          hub.emit("machine.port.taken", {
            ref: "machine/" + machine, by: "hub", level: 3, class: "machine", code: "port.taken",
            thing: "machine/" + machine,
            text: `Port ${port} is already in use on ${machine}.`,
            data: { port, code: "port.taken" }
          });
        } catch {}
      }
      throw error;
    }
    hub.live.port = page.server.address()?.port ?? null;
  }

  let lastAliveSavedSeq = -1, lastAliveSavedOffset = 0, lastAliveSavedAt = 0;
  const saveAlive = (force = false) => {
    if (readOnly || mode === "trial" || hub.live.copied || hub.store.failure) return;
    const seq = hub.seq, offset = hub.clock?.offset ?? 0, now = hub.now();
    // Skip idle 10s heartbeat writes; keeper tracks real-time lastAliveAt via IPC and passes SWARM_LAST_ALIVE on crash.
    if (!force && seq === lastAliveSavedSeq && offset === lastAliveSavedOffset &&
        (!offset || now - lastAliveSavedAt < 60_000)) return;
    try {
      hub.store.run("INSERT INTO setting(name,value) VALUES('hub.lastAlive',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value", JSON.stringify(now));
      lastAliveSavedSeq = seq;
      lastAliveSavedOffset = offset;
      lastAliveSavedAt = now;
    } catch {}
  };
  hub.live.saveAlive = saveAlive;
  const preStart = db !== ":memory:" && !readOnly && mode !== "trial" && !hub.live.copied ? (() => {
    const priorStarted = hub.store.value("SELECT max(at) FROM event WHERE kind='hub.started'");
    const savedAliveRaw = hub.store.value("SELECT value FROM setting WHERE name='hub.lastAlive'");
    const savedAlive = savedAliveRaw !== undefined ? Number(JSON.parse(savedAliveRaw)) : 0;
    const lastEventAt = hub.store.value("SELECT max(at) FROM event") ?? 0;
    return { priorStarted, savedAlive, lastEventAt };
  })() : null;
  opening.defer(() => { saveAlive(true); return hub.close(); });
  if (mode === "normal") {
    await hub.start();
    if (hub.rest) {
      mode = "rest";
      applyMode(hub, { mode, skip });
    }
  } else if (mode === "rest" && !hub.live.copied) {
    await hub.modules.session?.restore?.(hub, { rest: true });
  }

  if (hw) {
    if (hw.status === "different_board") {
      hub.emit("hub.started", {
        by: "hub",
        ref: "machine/server",
        level: 2,
        class: "data",
        text: `opened a different board (${hw.actual}) than last heartbeat (${hw.expected})`,
        data: { after: "start", mode, expectedBoard: hw.expected, actualBoard: hw.actual }
      });
    } else if (hw.status === "gap") {
      const machine = hub.ledger?.id ?? "here";
      hub.emit("hub.started", {
        by: "hub",
        ref: "machine/" + machine,
        level: 3,
        class: "data",
        code: "disk.lies",
        thing: "store/" + machine,
        text: `durable sequence (${hw.actual}) is behind last heartbeat (${hw.expected}) by ${hw.missing}`,
        data: { after: "crash", mode, gap: hw.missing, durableSeq: hw.actual, heartbeatSeq: hw.expected, code: "disk.lies" }
      });
    } else {
      const { priorStarted, savedAlive, lastEventAt } = preStart;
      const envAlive = Number(process.env.SWARM_LAST_ALIVE) || 0;
      const now = hub.now();
      const nearReal = Math.abs(now - Date.now()) < 60_000;
      const lastAlive = Math.max(savedAlive || 0, lastEventAt || 0, nearReal ? envAlive : 0);
      const awayMs = priorStarted != null && lastAlive > 0 && now > lastAlive ? now - lastAlive : 0;
      reportCrashes(hub, { stateDir, after: hw.status === "different_life" ? "restore" : "start", awayMs, skipped: [...hub.skipped] });
      saveAlive(true);
    }
  }

  const shut = () => {
    hub.clock.close();
    hub.reactions.close();
    try { commands.close(); commands.closeAllConnections(); } catch {}
    try { page?.server?.close(); page?.server?.closeAllConnections?.(); } catch {}
  };
  const running = opening.move();
  return { hub, page, end: () => running.disposeAsync(), shut };
}

export function watchFlushFailure(hub, { shut, exit = code => process.exit(code), write = text => fs.writeSync(2, text) } = {}) {
  let triggered = false;
  const failFast = () => {
    if (triggered || !hub.store.failure) return;
    triggered = true;
    const error = hub.store.failure;
    try { shut?.(); } catch {}
    try { write("flush failed; exiting immediately: " + (error?.message || String(error)) + "\n"); } catch {}
    exit(1);
  };
  if (hub.store.failure) failFast();
  else hub.signal.addEventListener("abort", failFast, { once: true });
  return () => hub.signal.removeEventListener("abort", failFast);
}

if (import.meta.main) {
  const mode = classifyMode(process.env.SWARM_MODE ?? (process.argv.includes("--rest") ? "rest" : "normal"));
  const { hub, end, shut } = await begin({ mode });
  let leaving = false;
  watchFlushFailure(hub, { shut: () => { leaving = true; shut(); } });
  if (process.send) {
    hub.beat = () => {
      if (!process.connected || hub.store.failure || hub.closing) return;
      hub.live.saveAlive?.();
      const mem = process.memoryUsage();
      const { board, life, seq } = hub.boardMeta();
      process.send({
        alive: hub.mode === "read" ? 0 : seq,
        ...((hub.live.reviewHistory || hub.mode === "read") && { holdSeq: true }),
        board,
        life,
        rssMb: Math.round(mem.rss / 1048576),
        heapMb: Math.round(mem.heapUsed / 1048576)
      });
    };
    if (hub.rest) hub.clock.start();
    const customBeat = Number(process.env.SWARM_BEAT_MS);
    if (Number.isFinite(customBeat) && customBeat >= 50 && customBeat < 10_000) {
      const pulseBeat = () => {
        if (hub.closing || hub.store.failure || !process.connected) return;
        hub.beat?.();
        hub.clock.later("keep.beat", customBeat, pulseBeat, false);
      };
      hub.clock.later("keep.beat", customBeat, pulseBeat, false);
    }
  }
  process.send?.("ready");

  const leave = async signal => {
    if (leaving) return;
    leaving = true;
    const deadlineMs = signal === "disconnect" || signal === "SIGHUP" ? 1200 : 5000;
    await Promise.race([end(), new Promise(resolve => setTimeout(resolve, deadlineMs))]);
    if (signal === "disconnect") await recover();
    process.exit(0);
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP", "disconnect"]) process.once(signal, () => leave(signal));
}
