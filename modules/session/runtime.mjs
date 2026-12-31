import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { AGENTS, CODE, HOME, ROOT, TMP, INSTALL_FILE, PI_DIR } from "../../core/paths.mjs";
import { effectiveTrustedKeys, readJsonSafe, verifyManifestTree } from "../../core/release.mjs";
import { claudeOAuthEnv, keyEnvFor, listKeys } from "../../host/key.mjs";
import { mask } from "../../core/scrub.mjs";
import { read as readSource } from "../../core/origin.mjs";
import { adapter, check as checkHarness, effectiveGood, offers, unrecognized } from "../../harness/index.mjs";
import { enforce, lacks, prepare as kitFor } from "../../harness/kit.mjs";
import { recoverFailed, sweepArchives } from "./rescue.mjs";
import { Shifts, wake } from "./shift.mjs";
import { charge, measure, pressure, finish } from "./care.mjs";
import { localZone } from "../zone.mjs";
import { back } from "./visit.mjs";
import { tryHarness } from "./trial.mjs";
import { local } from "../../core/rights.mjs";
import { alive, bootID, UncertainIdentity } from "../../host/identity.mjs";
import { openDoor } from "../../core/door.mjs";
import * as http from "../../core/http.mjs";
import { createServerHost } from "../../host/server.mjs";
import { priceOf } from "../price.mjs";
import { familyOf, MODELS } from "./models.mjs";
import { CLASSES, mapAdapterFault } from "../trouble/codes.mjs";
import { scheduled } from "../../core/frame.mjs";
import { saveSession } from "../task/save.mjs";
import { stateDirOf } from "../../core/move.mjs";
import { sweepShiftFolders } from "../../host/shift-folder.mjs";

const localMachine = hub => hub.ledger?.id ?? "here";
const ref = s => ({ session: s.name, n: s.shift });
export const isPlay = hub => !!hub.live.play || process.env.SWARM_DEMO === "1";

function allowed(hub, s, row) {
  if (!s || s.ended || s.held || s.after || s.machine !== localMachine(hub) || hub.modules.human?.halted?.(hub, s)?.length) return false;
  if (row?.request?.kitApprovals && !hub.modules.context.approved(hub, s.person, row.request.kitApprovals)) return false;
  if (s.harness === "play" && !isPlay(hub)) return false;
  if (s.harness === "play" && row?.lease?.startsWith("play/")) return true;
  if (!row?.lease) return true;
  const lease = hub.tables.lease.get(row.lease);
  return lease?.state === "held" && lease.session === s.name && (!lease.until || lease.until > hub.now()) &&
    (!row.epoch || JSON.stringify(row.epoch) === JSON.stringify(lease.epoch));
}

export function putKit(folder, files) {
  const root = path.join(folder, "kit");
  for (const [name, body] of Object.entries(files ?? {})) {
    const parts = name.split("/");
    if (parts.some(p => !p || p === "." || p === "..") || name.includes("\0")) throw Error("invalid kit path");
    const target = path.join(root, name);
    let dir = folder;
    for (const part of ["kit", ...parts.slice(0, -1)]) {
      dir = path.join(dir, part);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
      if (!fs.lstatSync(dir).isDirectory()) throw Error("invalid kit directory");
    }
    const temp = target + "." + randomUUID();
    fs.writeFileSync(temp, body, { flag: "wx", mode: 0o600 });
    fs.renameSync(temp, target);
  }
}

const shiftDoor = (hub, row) => doorFor(hub, row.session, row.request.predecessor && (row.request.handoff ?? row.key));

export async function doorFor(hub, name, bindingKey) {
  const file = hub.door(name), doors = hub.live.agentDoors ??= new Map();
  if (!doors.has(name)) {
    const close = await openDoor(hub, name, file, http.handler(hub), bindingKey, () => {
      if (doors.get(name) === close) doors.delete(name);
    });
    doors.set(name, close);
  }
  return file;
}

async function releasePlace(hub, s, row) {
  const name = s?.name ?? row?.session;
  if (!name) return;
  const close = hub.live.agentDoors?.get(name);
  if (close) {
    await close();
    hub.live.agentDoors.delete(name);
  }
  if (row && Number.isSafeInteger(row.n)) await hub.live.serverHost?.stopShift(name, row.n);
  if (row) await hub.modules.env.drop(hub, { session: s ?? { name }, shift: row, lease: row.lease });
}

async function modelEnvironment(session, program, kit) {
  if (session.harness !== "pi" || !program || session.person && session.person !== "user") return {};
  const provider = session.model?.split("/")[0];
  if (!provider || !listKeys().some(k => k.name === session.account && k.provider === provider && !k.service)) return {};
  const install = readJsonSafe(INSTALL_FILE);
  if (!install?.pi_version || !/^\d+\.\d+\.\d+$/.test(install.pi_version)) throw Error("install built-in Pi before using a model key");
  const dir = path.join(PI_DIR, install.pi_version);
  if (!fs.realpathSync(program).startsWith(fs.realpathSync(dir) + path.sep)) throw Error("only built-in Pi can receive this key");
  verifyManifestTree(dir, { trustedKeys: effectiveTrustedKeys(install), expectedVersion: install.pi_version });
  kit.read.push(dir);
  return keyEnvFor({ name: session.account, provider });
}

function resolveProgram(name) {
  if (!name || typeof name !== "string") return null;
  if (path.isAbsolute(name)) return fs.statSync(name, { throwIfNoEntry: false })?.isFile() ? name : null;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      if (fs.statSync(candidate).isFile()) { fs.accessSync(candidate, fs.constants.X_OK); return candidate; }
    } catch {}
  }
  return null;
}

export function installation(a, configured, personal, configDir = null, { homeDir = HOME, hostHome = os.homedir(), oauthEnv = claudeOAuthEnv } = {}) {
  const id = typeof a === "string" ? a : a.id;
  const read = [], write = [], env = {}, options = {};
  let program = configured;
  if (personal) {
    const home = fs.realpathSync(homeDir);
    // Never follow symlinks inside agent-writable harness dirs; mount only fixed non-symlink paths.
    const grant = (name, to = write) => {
      const file = path.join(home, name);
      if (!fs.existsSync(file)) return;
      if (fs.lstatSync(file).isSymbolicLink() || fs.realpathSync(file) !== file) throw Error("a linked harness home needs a dedicated installation");
      to.push(file);
      return file;
    };
    const grantFixed = (name, to = read) => {
      const file = path.join(home, name);
      const st = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!st || st.isSymbolicLink()) return;
      try { if (fs.realpathSync(file) !== file) return; } catch { return; }
      to.push(file);
      return file;
    };
    const grantDir = rawDir => {
      if (!rawDir || !fs.existsSync(rawDir)) throw Error("harness configuration folder does not exist");
      const folder = fs.realpathSync(rawDir);
      if (!fs.statSync(folder).isDirectory()) throw Error("harness configuration folder must be a directory");
      write.push(folder);
      return folder;
    };
    if (id === "pi") {
      const custom = configDir || process.env.PI_CODING_AGENT_DIR;
      options.piHome = custom ? grantDir(custom) : grant(".pi/agent");
      const bin = options.piHome && path.join(options.piHome, "bin", "pi");
      if (!program && bin && fs.existsSync(bin)) program = bin;
    } else if (id === "codex") {
      const custom = configDir || process.env.CODEX_HOME;
      const folder = custom ? grantDir(custom) : grant(".codex");
      if (folder) env.CODEX_HOME = folder;
    } else if (id === "claude") {
      const custom = configDir || process.env.CLAUDE_CONFIG_DIR;
      if (custom) {
        env.CLAUDE_CONFIG_DIR = grantDir(custom);
        // Optional shared subdirectories under ~/.claude when multi-account dirs link there (never ~/.claude.json).
        for (const rel of [".claude/projects", ".claude/file-history"]) grantFixed(rel, write);
        for (const rel of [".claude/settings.json", ".claude/plugins", ".claude/skills", ".claude/hooks"]) grantFixed(rel, read);
      } else {
        grant(".claude");
        grant(".claude.json");
      }
      grant(".local/share/claude", read);
      env.HOME = home;
      if (process.env.USER) env.USER = process.env.USER;
      if (process.platform === "darwin" && !process.env.ANTHROPIC_API_KEY && !process.env.CLAUDE_CODE_OAUTH_TOKEN) {
        try {
          if (home === fs.realpathSync(hostHome)) Object.assign(env, oauthEnv(env.CLAUDE_CONFIG_DIR ?? null));
        } catch {}
      }
    } else if (id === "agy") {
      const bin = path.join(home, ".local", "bin", "agy");
      if (!program && fs.existsSync(bin)) program = bin;
      grant(".gemini");
      env.HOME = home;
    } else if (id === "dsh") {
      const folder = grant(".dsh");
      if (folder) env.DSH_HOME = folder;
    } else if (id === "opencode") {
      grant(".config/opencode");
      grant(".local/share/opencode");
      grant(".local/state/opencode");
      grant(".cache/opencode");
      env.HOME = home;
      env.XDG_CONFIG_HOME = path.join(home, ".config");
      env.XDG_DATA_HOME = path.join(home, ".local", "share");
      env.XDG_STATE_HOME = path.join(home, ".local", "state");
      env.XDG_CACHE_HOME = path.join(home, ".cache");
      if (process.env.OPENCODE_DISABLE_MODELS_FETCH) env.OPENCODE_DISABLE_MODELS_FETCH = process.env.OPENCODE_DISABLE_MODELS_FETCH;
    } else if (id === "copilot") {
      grant(".copilot");
      grant(".config/github-copilot");
      grant(".cache/copilot");
      if (process.platform === "darwin") grant("Library/Caches/copilot");
      env.HOME = home;
      if (process.env.USER) env.USER = process.env.USER;
    } else if (id === "qwen") {
      grant(".qwen");
      env.HOME = home;
    } else if (id === "kimi") {
      const folder = grant(".kimi-code");
      if (folder) env.KIMI_CODE_HOME = folder;
      grant(".kimi");
    } else if (id === "goose") {
      grant(".config/goose");
      grant(".local/share/goose");
      grant(".local/state/goose");
      env.HOME = home;
      env.XDG_CONFIG_HOME = path.join(home, ".config");
      env.XDG_DATA_HOME = path.join(home, ".local", "share");
      env.XDG_STATE_HOME = path.join(home, ".local", "state");
      if (process.env.GOOSE_DISABLE_KEYRING) env.GOOSE_DISABLE_KEYRING = process.env.GOOSE_DISABLE_KEYRING;
    }
  }
  if (!program && typeof a === "object" && a.program && id !== "play") program = resolveProgram(a.program);
  if (program) {
    if (!fs.statSync(program).isFile()) throw Error("the harness program must be a file");
    read.push(program);
    const realProg = fs.realpathSync(program);
    const parts = realProg.split(path.sep);
    const nmIdx = parts.lastIndexOf("node_modules");
    if (nmIdx > 0) read.push(parts.slice(0, nmIdx + 1).join(path.sep));
  }
  return { read, write, env, program, options };
}

async function prepare(hub, s, row, signal) {
  const a = adapter(hub, row.harness), test = a.id === "play";
  if (test && !isPlay(hub)) throw Error("play is available only in the isolated example");
  const folder = path.join(AGENTS, s.name);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(folder).isDirectory()) throw Error("invalid session folder");
  const isolatedTrial = test && (row.request.trial || hub.live.play && !row.lease);
  const proofSubject = !s.cwd && !s.task && !isolatedTrial && row.request?.proof
    ? hub.tables.proof?.get(row.request.proof)?.subject
    : null;
  const place = s.cwd || isolatedTrial ? {}
    : s.task ? await hub.modules.repo.place(hub, s)
    : proofSubject?.kind === "tree" && proofSubject.commit && proofSubject.repo
      ? await hub.modules.repo.place(hub, { ...s, role: "verify", repo: proofSubject.repo, commit: proofSubject.commit, epoch: row.epoch })
      : {};
  signal?.throwIfAborted();
  const cwd = row.cwd ?? s.cwd ?? place.cwd ?? path.join(TMP, s.name);
  fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const here = fs.realpathSync(cwd);
  const placed = { ...s, cwd: here, branch: place.branch ?? s.branch };
  const remote = row.lease && hub.tables.lease.get(row.lease)?.request.remote;
  const raw = remote || isolatedTrial || row.request.trial && !row.request.kit ? {} : hub.modules.context.refresh(hub, placed);
  const kit = await kitFor(hub, { ...s, folder }, raw);
  kit.read = [...new Set([CODE, ...kit.read ?? []])];
  const owner = hub.modules.resource.isOwner(hub, s.person ?? "user", remote);
  let installed = hub.tables.harness.get(a.id);
  let fallbackProgram = null;
  if (row.n > 1 && !test && !row.request.trial && installed) {
    const binPath = installed.path ?? resolveProgram(a.program);
    const binMtime = binPath ? fs.statSync(binPath, { throwIfNoEntry: false })?.mtimeMs ?? 0 : 0;
    if (installed.state === "new" || (binMtime && binMtime > (installed.checked ?? 0))) {
      await checkHarness(hub, a.id);
      installed = hub.tables.harness.get(a.id);
      if (installed && installed.state === "new" && installed.version && installed.version !== installed.good?.version) {
        try {
          await tryHarness(hub, { id: a.id, model: s.model, spend: Boolean(installed.proof?.live || installed.good) }, local);
        } catch {}
        installed = hub.tables.harness.get(a.id);
      }
      if (installed && installed.state !== "good") {
        const eff = effectiveGood(installed);
        if (eff?.fallback) fallbackProgram = eff.path;
        else throw Error("harness version changed and failed trial");
      }
    }
  }
  if (!fallbackProgram && !test && !row.request.trial && installed && installed.state !== "good") {
    const eff = effectiveGood(installed);
    if (eff?.fallback) fallbackProgram = eff.path;
    else if (installed.state === "bad" && !row.request.native) throw Error("harness version changed and failed trial");
  }
  const limits = { walled: !isolatedTrial, isolated: !!s.boundary, home: owner && !s.boundary && installed?.home !== 0 };
  enforce(a, kit, s.trust, limits);
  hub.tables.session.set(s.name, { lacks: lacks(a, kit), waits: kit.waits?.map(part => part.name) ?? [] });
  if (row.kit && raw.digest !== row.kit) throw Error("kit changed or waits for permission");
  if (!allowed(hub, hub.tables.session.get(s.name), row)) throw Error("launch no longer authorized");
  const brief = remote ? s.told : hub.modules.context.brief(hub, placed, s.told, { skills: kit.skills });
  const file = path.join(folder, "brief.md");
  fs.writeFileSync(file, brief, { flag: fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, mode: 0o600 });
  hub.tables.session.set(s.name, { dir: folder, cwd: here, branch: placed.branch });
  if (s.task && place.branch && s.role !== "verify") {
    hub.modules.task?.setBranch?.(hub, s.task, place.branch);
  }
  const env = { PATH: process.env.PATH, SWARM_ROOT: ROOT };
  if (isolatedTrial) return { cwd: here, folder, kit, env, lease: "play/" + s.name + "/" + row.n };
  if (!test && s.account && owner) {
    hub.modules.resource.provide(hub, { harness: s.harness, account: s.account, model: s.model });
  }
  const reserved = hub.tables.lease.first("WHERE session=? AND state='held'", s.name);
  const taskRow = s.task && hub.tables.task.get(s.task);
  const activeForTask = Boolean(s.task && (row.slot || row.request?.slot
    || taskRow?.state === "doing" && (taskRow.owner === s.name || s.parent && taskRow.owner === s.parent)
    || taskRow?.state === "verify" && taskRow.verifier === s.name));
  const lease = row.lease ?? reserved?.id ?? (await hub.modules.resource.claim(hub, {
    ...hub.modules.resource.agentTerms(s, row.request), session: s.name, task: activeForTask ? s.task : undefined, zone: s.zone,
    account: test ? row.request.account : s.account, byHand: Boolean(row.request?.byHand), queue: row.request.trial ? 15000 : 65000, epoch: row.epoch }, { signal })).lease;
  if (!wake(hub, s.name, lease)) throw Object.assign(Error("the account has no room to resume"), { noEffect: true, code: "WAKE_UNAVAILABLE" });
  if (!row.lease && lease) {
    hub.store.run("UPDATE shift SET lease=? WHERE session=? AND n=? AND lease IS NULL", lease, s.name, row.n);
  }
  try {
    signal?.throwIfAborted();
    if (!allowed(hub, hub.tables.session.get(s.name), { ...row, lease })) throw Error("launch grant changed");
    const door = await shiftDoor(hub, row);
    const app = installation(a, fallbackProgram ?? installed?.path, limits.home && !test, installed?.dir);
    kit.read.push(...app.read);
    const modelEnv = row.request.native ? {} : await modelEnvironment(s, app.program, kit);
    const placeObjects = place.objects ?? (() => {
      const rec = hub.tables.place?.first("WHERE session=? AND cwd=? AND state IN ('active','idle') ORDER BY created DESC", s.name, here);
      if (!rec?.store_id || !/^[a-f0-9]{64}$/.test(rec.store_id)) return undefined;
      const obj = path.join(ROOT, "state", "repos", rec.store_id + ".git", "objects");
      return fs.existsSync(obj) ? obj : undefined;
    })();
    const plan = await hub.modules.env.make(hub, { session: { ...s, dir: folder }, shift: row, cwd: here, door, lease, kit, store: placeObjects, write: app.write }, signal);
    const host = hub.live.serverHost ??= createServerHost(hub);
    try {
      await host.startForShift({ session: s.name, shift: row.n, zone: s.zone, person: s.person, cwd: here, servers: kit.bridged });
    } catch (kitError) {
      const kitName = kit.bridged?.[0]?.name ?? s.harness;
      try {
        hub.emit("session.failed", {
          ref: "session/" + s.name, zone: s.zone, by: "hub", level: 3,
          class: "crash", code: "kit.broken", thing: "kit/" + kitName,
          text: `Kit component ${kitName} failed to start for ${s.name}: ${mask(kitError.message || String(kitError))}`,
          data: { who: s.name, kit: kitName, code: "kit.broken" }
        });
      } catch {}
      throw kitError;
    }
    return { cwd: plan.cwd, folder, kit, door, lease, limits: { ...limits, ...app.options }, program: app.program,
      wrap: plan.wrap, env: { ...env, ...plan.vars, ...app.env, ...modelEnv } };
  } catch (error) {
    await releasePlace(hub, s, { ...row, lease });
    if (!row.lease && !reserved) await hub.modules.resource.release(hub, lease, { clean: true, why: "launch failed" });
    throw error;
  }
}

export function report(hub, s, r, row) {
  const { session, usage, message } = hub.modules;
  const ctxUsed = r.context?.used ?? s.used ?? null, ctxWindow = r.context?.window ?? s.window ?? null;
  const samples = r.used.map((item, idx) => ({
    ...item, task: row.task, zone: s.zone, role: s.role,
    ...(idx === r.used.length - 1 && item.context == null && ctxUsed != null && ctxWindow > 0 ? { context: ctxUsed, window: ctxWindow } : {})
  }));
  const booked = usage.book(hub, { ...s, task: row.task }, samples);
  if (row.account && r.limits?.length) {
    const windows = r.limits.filter(w => w.window && Number.isFinite(w.used) && w.used >= 0);
    if (windows.length) hub.modules.allowance.noted(hub, row.account, windows, r.at);
  }
  if (r.openedSkills?.length) scheduled(() => hub.modules.surface?.openedSkills(hub, s, r.openedSkills));
  for (const via of r.from) readSource(hub, s, { via, zone: s.zone });
  if (r.heard.length) {
    const names = [s.name, ...hub.modules.post.predecessors(hub, s.name)];
    const marks = names.map(() => "?").join(",");
    const readers = new Map();
    for (const id of r.heard) {
      for (const { reader } of hub.store.all(`SELECT reader FROM unread WHERE message=? AND reader IN (${marks})`, id, ...names)) {
        if (!readers.has(reader)) readers.set(reader, []);
        readers.get(reader).push(id);
      }
    }
    for (const [reader, ids] of readers) message.arrived(hub, reader, ids, s.name);
  }
  const now = r.at, fields = { moved: now, turns: (s.turns ?? 0) + r.turns };
  if (row.opened) fields.opened = row.opened;
  if (r.context) {
    fields.used = r.context.used;
    fields.window = r.context.window;
    fields.context = fields.window && fields.used != null ? 100 * fields.used / fields.window : null;
  }
  if (r.step?.text) {
    fields.step = mask(r.step.text);
    fields.stepAt = now;
  }
  const record = (kind, text, ok = null, ms = null) => {
    hub.store.run("INSERT INTO spoken(session,shift,zone,at,kind,text,ok,ms) VALUES(?,?,?,?,?,?,?,?)",
      s.name, row.n, s.zone, now, kind, mask(text), ok == null ? null : Number(ok), ms);
  };
  if (r.said) record("said", r.said);
  if (r.step?.text) record("step", r.step.text, r.step.ok, r.step.ms);
  if (r.ask !== undefined) fields.ask = r.ask;
  if (r.ended || r.final) fields.ask = null;
  if (r.ended?.how === "done" && !r.faults.length) {
    const emptyTurn = !(r.said && r.said.trim()) && !r.step?.text;
    const emptyAnswers = emptyTurn ? (s.noted?.emptyAnswers ?? 0) + 1 : 0;
    fields.noted = { ...s.noted, failures: 0, until: null, emptyAnswers };
    fields.why = null;
    if (!row.request?.trial) hub.count("turn.done", 1, { zone: s.zone });
    if (s.task) hub.modules.task?.clearStartFailures?.(hub, s.task);
    if (!row.request?.trial && emptyAnswers >= 2) {
      const machine = s.machine ?? localMachine(hub);
      hub.emit("session.waiting", {
        ref: "session/" + s.name, zone: s.zone, by: "hub", level: 2,
        class: "provider", code: "answer.empty", thing: `provider/${s.harness}@${machine}`,
        text: `${s.name} received ${emptyAnswers} consecutive empty turns from ${s.harness}.`,
        data: { who: s.name, harness: s.harness, emptyAnswers, code: "answer.empty" }
      });
    }
  } else if (r.ended?.how === "refused") {
    if (!row.request?.trial) hub.count("turn.failed", 1, { zone: s.zone });
    hub.emit("session.refused", {
      ref: "session/" + s.name, zone: s.zone, by: s.name, level: 2,
      class: "refusal", code: "declined", thing: "session/" + s.name,
      text: r.ended.text ? mask(r.ended.text) : `Model declined the request for ${s.name}.`,
      data: { who: s.name, harness: s.harness, model: s.model, code: "declined" }
    });
  } else if (!row.request?.trial && (r.ended?.how === "fault" || r.faults.length > 0)) {
    hub.count("turn.failed", 1, { zone: s.zone });
  }
  if (!row.request?.trial && r.odd > 0) {
    const tracker = (hub.live.harnessLines ??= new Map());
    const stat = tracker.get(s.harness) ?? { odd: 0, total: 0, reported: false };
    stat.odd += r.odd;
    stat.total += r.odd + r.turns + (r.said ? 1 : 0) + (r.step ? 1 : 0) + r.states.length + r.faults.length;
    tracker.set(s.harness, stat);
    if (stat.total >= 20 && stat.odd / stat.total > 0.01 && !stat.reported) {
      stat.reported = true;
      const machine = s.machine ?? localMachine(hub);
      hub.emit("session.waiting", {
        ref: "session/" + s.name, zone: s.zone, by: "hub", level: 3,
        class: "provider", code: "format.new", thing: `harness/${s.harness}@${machine}`,
        text: `Harness ${s.harness} emitted ${stat.odd} unrecognized lines out of ${stat.total} (>1%).`,
        data: { who: s.name, harness: s.harness, odd: stat.odd, total: stat.total, code: "format.new" }
      });
    }
  }
  if (r.said) fields.facts = { ...s.facts, said: mask(r.said).slice(-2000) };
  if (r.faults.length) {
    fields.why = r.faults.at(-1).class;
    for (const f of r.faults) {
      const account = row.account ?? s.account ?? s.harness;
      const mapped = mapAdapterFault(f.class, {
        machine: s.machine ?? localMachine(hub), account, provider: s.harness,
        harness: s.harness, session: s.name, code: f.code
      });
      const cls = mapped?.class ?? (CLASSES.includes(f.class) ? f.class : "provider");
      const code = typeof f.code === "string" && f.code.trim() && f.code.length <= 40 && !mapped ? f.code.trim()
        : mapped?.code ?? "unknown";
      const thing = typeof f.thing === "string" && f.thing.trim() ? f.thing.trim()
        : mapped?.thing ?? ("harness/" + s.harness);
      const sent = ["no", "yes", "maybe"].includes(f.sent) ? f.sent
        : f.sent === true ? "maybe" : f.sent === false ? "no" : undefined;
      scheduled(() => hub.modules.trouble?.take?.(hub, {
        kind: cls === "allowance" ? "limit.hit" : "session.waiting",
        level: 2,
        class: cls,
        code,
        thing,
        ref: "session/" + s.name,
        zone: s.zone,
        by: s.name,
        text: f.text || code || cls,
        data: {
          session: s.name, task: row.task ?? s.task, harness: s.harness, account,
          ...(f.until != null ? { until: f.until } : {}),
          ...(sent !== undefined ? { sent } : {}),
          code, thing
        }
      }));
    }
  }
  if (r.compacted) hub.emit("session.compacted", { ref: "session/" + s.name, zone: s.zone, data: { who: s.name } });
  const moving = !s.ended && !s.held && s.state !== "visited";
  if (moving) {
    for (const [, state] of r.states) session.change(hub, s.name, { state, ask: fields.ask, why: fields.why });
    if (r.final && !row.why) fields.state = "lost";
  }
  session.change(hub, s.name, fields, {
    progress: !r.faults.length && r.ended?.how !== "fault" && !!(r.step || r.said),
    trial: Boolean(row.request?.trial)
  });
  const allowanceFault = r.faults.find(f => f.class === "allowance");
  if (allowanceFault && moving && !row.request?.trial) {
    const until = allowanceFault.until ?? (hub.now() + 30 * 60_000);
    if (row.account) hub.modules.allowance.noted(hub, row.account, [{ window: "allowance", used: 1, resets: allowanceFault.until ?? null }], r.at);
    const cur = hub.tables.session.get(s.name);
    if (cur) hub.tables.session.set(s.name, { noted: { ...cur.noted, until } });
    hub.after(() => handleAllowanceFault(hub, s.name, until));
  }
  const workTrack = trackActiveWork(hub, s, r, row, now);
  if (s.origin === "hub" && !row.request?.trial && (r.turns || booked.length)) {
    let cost = 0;
    for (const item of booked) {
      if (!item.unpriced) cost += Number(item.nano) / 1e9;
      else {
        const sample = samples.find(x => String(x.id) === item.id);
        if (!sample) continue;
        const family = familyOf(item.model);
        const direct = [item.model, item.model?.split("/").at(-1)].filter(Boolean).map(id => priceOf(hub.store, id, item.at));
        const rates = [...direct, ...Object.values(MODELS).filter(m => family && m.family === family)
          .map(m => priceOf(hub.store, m.id, item.at))];
        const estimate = pressure(sample, rates);
        if (estimate != null) cost += estimate;
      }
    }
    const reportedMs = r.used.reduce((sum, item) => {
      const ms = item.ms ?? item.durationMs;
      return Number.isFinite(ms) && ms >= 0 ? sum + ms : sum;
    }, 0);
    const hasReportedMs = r.used.some(item => {
      const ms = item.ms ?? item.durationMs;
      return Number.isFinite(ms) && ms >= 0;
    });
    const hours = Math.max(0, hasReportedMs ? reportedMs : workTrack.workMs) / 3600000;
    row.seen = { ...row.seen, charged: now, workingSince: workTrack.workingSince, workingSteady: workTrack.workingSteady, workMs: 0 };
    const { events } = charge(hub, s.name, { cost, hours, turns: r.turns });
    for (const event of events) {
      if (event.action === "hold") holdForCeiling(hub, event, s.zone);
      else hub.emit("session.ceiling", { ref: "session/" + event.name, zone: hub.tables.session.get(event.name)?.zone ?? s.zone, data: { who: event.name, share: event.share } });
    }
  } else if (workTrack.changed) {
    row.seen = { ...row.seen, workingSince: workTrack.workingSince, workingSteady: workTrack.workingSteady, workMs: workTrack.workMs };
  }
  if (r.odd) unrecognized(hub, s.harness, r.odd, row.seen?.lines ?? 0);
  if ((r.ended || r.step || r.states.some(([, state]) => state === "working")) && moving && !row.request.trial) hub.after(() => session.care(hub, s.name));
}

function workSpanMs(hub, since, sinceSteady, endWall, now, steadyNow) {
  const wall = Math.max(0, endWall - since);
  if (sinceSteady != null && steadyNow != null && endWall === now) {
    const steady = Math.max(0, steadyNow - sinceSteady);
    if (Math.abs(wall - steady) > 5000) return Math.min(wall, steady);
  }
  if (hub.live.lastWake != null && hub.live.lastWake > since && hub.live.lastWake <= endWall) {
    return Math.max(0, endWall - hub.live.lastWake);
  }
  return wall;
}

function trackActiveWork(hub, s, r, row, now) {
  const prevSince = row.seen?.workingSince ?? null;
  const prevSteady = row.seen?.workingSteady ?? null;
  const prevMs = row.seen?.workMs ?? 0;
  let workingSince = prevSince;
  let workingSteady = prevSteady;
  let workMs = prevMs;
  const steadyNow = hub.clock?.steady?.() ?? null;
  if (workingSince == null && s.state === "working" && r.states.length && r.states[0][1] !== "working") {
    workingSince = row.seen?.charged ?? row.started ?? row.began ?? now;
    workingSteady = null;
  }
  for (const [at, state] of r.states) {
    const ts = Number.isFinite(at) ? at : now;
    if (state === "working") {
      if (workingSince == null) {
        workingSince = ts;
        workingSteady = ts === now ? steadyNow : null;
      }
    } else if (workingSince != null) {
      workMs += workSpanMs(hub, workingSince, workingSteady, ts, now, steadyNow);
      workingSince = null;
      workingSteady = null;
    }
  }
  if (r.final && workingSince != null) {
    workMs += workSpanMs(hub, workingSince, workingSteady, now, now, steadyNow);
    workingSince = null;
    workingSteady = null;
  } else if ((r.turns || r.used?.length) && workingSince != null) {
    workMs += workSpanMs(hub, workingSince, workingSteady, now, now, steadyNow);
    workingSince = now;
    workingSteady = steadyNow;
  }
  const changed = workingSince !== prevSince || workingSteady !== prevSteady || workMs !== prevMs;
  return { workingSince, workingSteady, workMs, changed };
}

function describeCeiling(hit, spent, ceiling, zh) {
  const keys = hit.length ? hit : ["hours"];
  return keys.map(k => {
    if (k === "cost") return `$${Number(spent.cost ?? 0).toFixed(2)} / $${ceiling.cost}`;
    if (k === "turns") return `${spent.turns ?? 0} / ${ceiling.turns} ${zh ? "轮" : "turns"}`;
    return `${Number(spent.hours ?? 0).toFixed(1)} / ${ceiling.hours} ${zh ? "小时" : "h"}`;
  }).join(zh ? "、" : ", ");
}

function holdForCeiling(hub, event, fallbackZone) {
  const heldSession = hub.tables.session.get(event.name);
  const zone = heldSession?.zone ?? fallbackZone;
  const { ceiling, spent } = measure(hub, event.name);
  const hit = ["cost", "turns", "hours"].filter(k => ceiling[k] > 0 && spent[k] / ceiling[k] >= 1);
  hub.emit("session.ceiling", {
    ref: "session/" + event.name, zone,
    data: { who: event.name, share: event.share, held: true, hit, spent, ceiling, task: heldSession?.task ?? null }
  });
  hub.modules.session.hold(hub, event.name, "ceiling");
  const doing = hub.tables.task?.all("WHERE owner = ? AND state = 'doing' AND era IS NULL", event.name) ?? [];
  const verifying = hub.tables.task?.all("WHERE verifier = ? AND state = 'verify' AND era IS NULL", event.name) ?? [];
  const activeTasks = [...doing, ...verifying];
  const zh = hub.setting("userLanguage") === "zh";
  const limitsText = describeCeiling(hit, spent, ceiling, zh);
  const enLimitsText = describeCeiling(hit, spent, ceiling, false);
  const cmd = `swarm agent go ${event.name} --more 2`;
  const waitLine = `${event.name} reached its session ceiling (${enLimitsText}); run ${cmd} to continue`;
  for (const t of activeTasks) {
    if (!localZone(hub, t.zone)) continue;
    hub.modules.task.move(hub, t.id, "held", "hub", { lacks: "ceiling", waits: waitLine, text: waitLine });
  }
  if (!hub.modules.human?.raise || !hub.tables.notice) return;
  const source = "ceiling/" + event.name, cause = "ceiling:" + event.name;
  const person = heldSession?.person || "user";
  const priv = activeTasks.some(t => Boolean(t.private || t.spec?.private));
  const to = priv || person !== "user" ? [person] : (hub.owner ? ["user"] : [person]);
  const taskRef = activeTasks.map(t => "T" + t.number).join(", ");
  const title = zh
    ? (taskRef ? `${event.name} 已达会话上限（${taskRef} 已暂停）` : `${event.name} 已达会话上限`)
    : (taskRef ? `${event.name} reached its session ceiling (${taskRef} paused)` : `${event.name} reached its session ceiling`);
  const why = zh
    ? `${event.name} 已达到会话上限（${limitsText}）${taskRef ? `，${taskRef} 已暂停` : ""}。请运行 ${cmd} 提高上限并继续，或运行 swarm agent close ${event.name} 结束会话。`
    : `${event.name} reached its session ceiling (${limitsText})${taskRef ? `; ${taskRef} is paused` : ""}. Run ${cmd} to double the ceiling and continue, or swarm agent close ${event.name} to end it.`;
  const about = ["session/" + event.name, ...activeTasks.map(t => "task/" + t.id)];
  const existing = hub.tables.notice.first(
    "WHERE (cause=? OR source=?) AND era IS NULL AND state IN ('below','open','back')", cause, source
  );
  if (existing) {
    const mergedAbout = [...new Set([...(existing.about ?? []), ...about])];
    hub.tables.notice.set(existing.id, { title, why, detail: why, about: mergedAbout, changed: hub.now() });
    return;
  }
  hub.modules.human.raise(hub, {
    type: "news", source, cause, zone: zone ?? null, to, orderer: person,
    requiredRight: "see", about, title, why, detail: why
  });
}

export function retryAfterHalt(hub, s) {
  if (!hub.modules.human.halted(hub, s).length) return false;
  hub.tables.session.set(s.name, { noted: { ...s.noted, retryAfterHalt: true } });
  return true;
}

async function release(hub, row) {
  const before = row.ended != null && row.kind !== "visit" ? hub.tables.session.get(row.session) : null;
  if (before && !before.after) await saveSession(hub, before.name, { allowHeld: true });
  if (row.request?.native && row.lease?.startsWith("play/")) {
    await hub.live.agentDoors?.get(row.session)?.();
    hub.live.agentDoors?.delete(row.session);
  }
  if (row.lease && !row.lease.startsWith("play/")) {
    const original = row.kind === "visit" && row.request?.program ?
      runtime(hub).get({ session: row.session, n: row.request.program }) : row;
    await releasePlace(hub, hub.tables.session.get(row.session), original);
    const liveSession = row.kind !== "visit" ? hub.tables.session.get(row.session) : null;
    const leaseRow = hub.tables.lease.get(row.lease);
    if (liveSession && !liveSession.ended && !liveSession.after &&
        (leaseRow?.request.remote || row.why === "the account has no room to resume"))
      hub.modules.resource.rest(hub, row.lease);
    else await hub.modules.resource.release(hub, row.lease, { clean: true, why: row.why });
  }
  if (row.ended == null) return;
  if (row.kind === "visit") return;
  const s = hub.tables.session.get(row.session);
  if (!s || s.shift !== row.n) return;
  const pendingSuccessor = hub.modules.post.pendingSuccessor(hub, s);
  if (s.ended) {
    if (pendingSuccessor) hub.modules.session.handoff(hub, s.name);
    else if (!s.after) finish(hub, s.name);
    hub.emit("session.gone", { ref: "session/" + s.name, zone: s.zone, data: { who: s.name } });
    return;
  }
  if (pendingSuccessor) {
    hub.modules.session.handoff(hub, s.name);
    return;
  }
  if (row.why === "handover" && !s.noted?.pendingGo) return;
  if (s.noted?.pendingGo && !s.ended && !s.held && !s.after) {
    const { text, more } = s.noted.pendingGo;
    hub.tables.session.set(s.name, { noted: { ...s.noted, pendingGo: null } });
    hub.modules.session.go(hub, s.name, text, more);
    return;
  }
  if (s.state !== "lost") hub.emit("session.asleep", { ref: "session/" + s.name, zone: s.zone, data: { who: s.name } });
  if (s.state === "held" && s.task && s.why?.startsWith("Paused work on T")) {
    const work = hub.tables.task.get(s.task);
    if (work?.state === "doing" && work.owner === s.name) {
      hub.after(() => { try { hub.modules.session.go(hub, s.name, "T" + work.number + " was released. Continue from where you stopped."); } catch {} });
    }
  }
  if (!row.request?.trial) checkMemoryKill(hub, s, row);
  if (s.state === "lost" && !row.request?.trial && s.noted?.pendingRecover) {
    const { pendingRecover: _pr, ...noted } = s.noted;
    hub.tables.session.set(s.name, { noted });
    hub.after(() => hub.modules.session.recover(hub, s.name, "session.lost"));
  } else if (!row.request?.trial && ["working", "starting"].includes(s.state) &&
      ["program ended", "unconfirmed pipe write"].includes(row.why)) {
    hub.after(() => {
      const cur = hub.tables.session.get(s.name);
      if (cur && cur.shift === row.n && !cur.ended && !cur.held && !cur.after && ["working", "starting"].includes(cur.state)) {
        const sh = runtime(hub).get({ session: s.name, n: row.n });
        if (sh?.ended != null && sh.released != null) resumeStopped(hub, s.name);
      }
    });
  }
}

function armAllowanceRetry(hub, name, until) {
  if (until == null || !Number.isFinite(until)) return;
  const delay = Math.max(0, until - hub.now());
  hub.later("allowance/" + name, delay, () => {
    const cur = hub.tables.session.get(name);
    if (cur && !cur.ended && !cur.held && !cur.after && cur.state === "waiting" && cur.why === "allowance") {
      hub.modules.session.recover(hub, name);
    }
  });
}

function handleAllowanceFault(hub, name, until) {
  const s = hub.tables.session.get(name);
  if (!s || s.ended || s.held || s.after || s.state !== "waiting") return;
  const alts = offers(hub, { zone: s.zone, person: s.person, not: s.account ? [s.account] : [] })
    .filter(o => o.account !== s.account);
  if (alts.length) {
    try {
      const alt = alts[0];
      hub.modules.session.succeed(hub, name, { harness: alt.harness, model: alt.model, account: alt.account, by: "hub" });
      return;
    } catch {}
  }
  armAllowanceRetry(hub, name, until);
}

export function checkMemoryKill(hub, s, row) {
  if (!hub || !s || !row || hub.closing || hub.store?.readOnly || hub.rest) return null;
  const isSigkill = row.code === 137 || row.code === -9 || row.signal === "SIGKILL" || /SIGKILL|signal\s+9/i.test(String(row.why ?? ""));
  if (!isSigkill) return null;
  const latest = hub.store.get("SELECT free, memory, pressure FROM sample WHERE machine='here' ORDER BY at DESC LIMIT 1");
  const underPressure = Boolean(hub.live.machine?.memory) || (latest && ((latest.pressure ?? 1) > 1 || (latest.memory > 0 && latest.free / latest.memory < 0.2)));
  if (!underPressure) return null;
  return hub.emit("session.lost", {
    ref: "session/" + s.name, zone: s.zone, by: "hub", level: 2,
    class: "crash", code: "killed.memory", thing: "session/" + s.name,
    text: `Session ${s.name} was killed by SIGKILL under memory pressure.`,
    data: { who: s.name, code: "killed.memory", exitCode: row.code ?? null, pressure: latest?.pressure ?? null }
  });
}

export function checkStreamSlow(hub, s, { firstByteMs = 0, silentMs = 0 } = {}) {
  if (!hub || !s || hub.closing || hub.store?.readOnly || hub.rest) return null;
  if (firstByteMs < 120_000 && silentMs < 60_000) return null;
  const machine = s.machine ?? localMachine(hub);
  const thing = `provider/${s.harness}@${machine}`;
  return hub.emit("session.waiting", {
    ref: "session/" + s.name, zone: s.zone, by: "hub", level: 2,
    class: "provider", code: "slow", thing,
    text: firstByteMs >= 120_000
      ? `Provider ${s.harness} gave no first token for ${Math.round(firstByteMs / 1000)} s.`
      : `Provider ${s.harness} stream went silent for ${Math.round(silentMs / 1000)} s.`,
    data: { who: s.name, harness: s.harness, firstByteMs, silentMs, code: "slow" }
  });
}

export function runtime(hub) {
  return hub.live.shifts ??= new Shifts(hub, { home: hub.live.writerHome,
    prepare: (s, row, signal) => scheduled(() => prepare(hub, s, row, signal)),
    allowed: (s, row) => scheduled(() => allowed(hub, s, row)),
    take: (s, r, row) => scheduled(() => report(hub, s, r, row)),
    release: row => scheduled(() => release(hub, row)) });
}

export const stopped = {
  find(hub, limit) {
    return hub.store.all(`SELECT s.name FROM session s JOIN shift x ON x.session=s.name AND x.n=s.shift
    WHERE s.origin='hub' AND s.machine=? AND s.ended IS NULL AND s.after IS NULL AND s.era IS NULL
      AND NOT coalesce(s.held,0) AND s.state IN ('working','starting','blocked')
      AND x.kind='program' AND x.ended IS NOT NULL AND x.released IS NOT NULL
      AND x.why IN ('program ended','unconfirmed pipe write','no ready in 60 seconds','ended') LIMIT ?`, localMachine(hub), limit);
  },
  mend(hub, rows) {
    for (const { name } of rows) resumeStopped(hub, name);
  }
};

function resumeStopped(hub, name) {
  const s = hub.tables.session.get(name), task = s.task && hub.tables.task.get(s.task);
  if (s.before && !s.opened) {
    const prior = hub.tables.session.get(s.before);
    if (prior && !prior.after && !prior.held && prior.noted?.target === s.name) {
      if (!hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", prior.name))
        hub.modules.session.handoff(hub, prior.name, { retry: true });
      return;
    }
    hub.modules.session.close(hub, name, "handover cancelled");
    return;
  }
  const parent = s.parent && hub.tables.session.get(s.parent);
  const assigned = task?.state === "doing" ? task.owner : task?.state === "verify" ? task.verifier : null;
  const active = assigned === name || parent && assigned === parent.name && parent.task === s.task &&
    !parent.ended && !parent.held && !parent.after && !s.noted?.reported;
  hub.modules.session.change(hub, name, { state: active ? "lost" : "idle", ask: null });
}

export function restore(hub, opts = {}) {
  return scheduled(() => restoreInner(hub, opts));
}

async function restoreInner(hub, { rest = false } = {}) {
  const shifts = runtime(hub);
  const isAlive = row => {
    try { return alive(row); }
    catch (error) {
      if (error instanceof UncertainIdentity && fs.existsSync(path.join(shifts.folder(row), "end"))) return false;
      throw error;
    }
  };
  for (const { session } of hub.store.all("SELECT e.session FROM external e JOIN session s ON s.name=e.session WHERE s.ended IS NULL")) await doorFor(hub, session);
  for (const ref of hub.store.all(`SELECT x.session, x.n FROM shift x LEFT JOIN session s ON s.name = x.session
      WHERE x.ended IS NULL OR x.released IS NULL
      ORDER BY (x.ended IS NULL), (x.state != 'closing'), (s.ended IS NULL), (s.before IS NOT NULL), x.session, x.n`)) {
    const { session: name, n } = ref;
    try {
      const row = shifts.get(ref);
      if (!row) continue;
      if (row.ended != null) {
        if (!rest) await shifts.close(row);
      } else if (row.kind === "visit") {
        const active = row.pid ? (row.boot === bootID() && isAlive(row)) : (!row.boot || row.boot === bootID());
        if (active) {
          await doorFor(hub, name);
          continue;
        }
        if (!rest) await back(hub, { name, shift: n }, local);
      } else if (row.pid) {
        const running = isAlive(row);
        if (!row.lease?.startsWith("play/") && running) await shiftDoor(hub, row);
        if (rest) {
          if (running && fs.existsSync(path.join(shifts.folder(row), "out"))) {
            shifts.watch(row);
            shifts.drain(row);
          }
        } else {
          await shifts.resume(row);
        }
      }
    } catch (error) { hub.fault("session.restore", error); }
  }
  if (rest) return;
  for (const row of stopped.find(hub, -1)) hub.tx(() => stopped.mend(hub, [row]));
  for (const s of hub.tables.session.all(`WHERE origin='hub' AND machine=? AND ended IS NULL AND after IS NULL AND era IS NULL
      AND NOT coalesce(held,0) AND state='starting' AND opened IS NULL AND before IS NOT NULL`, localMachine(hub))) {
    const prior = hub.tables.session.get(s.before);
    const openShift = hub.store.get("SELECT session, n, pid FROM shift WHERE session=? AND ended IS NULL ORDER BY n DESC LIMIT 1", s.name);
    if (prior && !prior.after && !prior.held && prior.noted?.target === s.name) {
      if (!openShift) {
        if (!hub.store.value("SELECT 1 FROM shift WHERE session=? AND ended IS NULL", prior.name))
          hub.modules.session.handoff(hub, prior.name, { retry: Boolean(s.shift) });
      } else if (!openShift.pid) {
        const side = openShift.session + "/" + openShift.n;
        if (!hub.store.value("SELECT 1 FROM job WHERE kind='session.launch' AND side=? AND state IN ('open','begun')", side)) {
          const row = shifts.get(openShift);
          if (row && row.state === "opening") {
            shifts.order("launch", row);
            shifts.save(row);
          }
        }
      }
    } else if (!openShift || !openShift.pid) {
      if (openShift) await shifts.close(openShift, "handover cancelled");
      hub.modules.session.close(hub, s.name, "handover cancelled");
    }
  }
  for (const s of hub.tables.session.all("WHERE state='waiting' AND why='allowance' AND ended IS NULL AND after IS NULL AND machine=?", localMachine(hub))) {
    if (s.noted?.until != null) armAllowanceRetry(hub, s.name, s.noted.until);
  }
  if (!hub.store.readOnly && !hub.live.copied && hub.store.file && hub.store.file !== ":memory:") {
    const stateDir = stateDirOf(hub), root = path.dirname(stateDir);
    const baseOpts = { root, stateDir, db: hub.store, shouldStop: () => hub.closing };
    try {
      await sweepShiftFolders({
        ...baseOpts, sharedDirs: [], includeUnspawned: true,
        activeFolders: hub.modules.env?.active?.(hub), maxRemove: 100, budgetMs: 200
      });
    } catch (error) { hub.fault("session.restore.shifts", error); }
    const runArchiveSweep = async () => {
      if (hub.closing) return;
      try { await sweepArchives(hub); } catch (error) { hub.fault("session.archives", error); }
      if (!hub.closing) hub.later("session.archives", 86_400_000, runArchiveSweep);
    };
    await runArchiveSweep();
    if (process.platform === "darwin" && !hub.closing) {
      hub.after(async () => {
        try {
          while (!hub.closing) {
            const next = await sweepShiftFolders({
              ...baseOpts, activeFolders: hub.modules.env?.active?.(hub), maxRemove: 200
            });
            if (!next.more || !next.removed.length) break;
          }
        } catch {}
      });
    }
  }
}

export function deliver(hub, s, text, { ids = [], fullIds = ids, retry = false } = {}) {
  const current = hub.tables.session.get(s.name);
  if (!current || current.origin !== "hub" ||
      !(["working", "idle"].includes(current.state) || retry && current.state === "waiting")) return false;
  const shifts = runtime(hub), row = shifts.get(ref(current));
  const active = row && row.ended == null ? row : null;
  if (!allowed(hub, current, active)) {
    if (active?.request?.kitApprovals && !hub.modules.context.approved(hub, current.person, active.request.kitApprovals)) {
      active.why = "kit changed";
      active.state = "closing";
      shifts.order("close", active);
      shifts.save(active);
    }
    return false;
  }
  if (!active) {
    return hub.tx(() => {
      const latest = hub.tables.session.get(s.name);
      if (!latest || latest.origin !== "hub" ||
          !(["working", "idle"].includes(latest.state) || retry && latest.state === "waiting")) return false;
      const prior = shifts.get(ref(latest));
      if (prior && prior.ended == null) return false;
      const cont = hub.modules.session.continuation?.(hub, latest, prior);
      const priorLease = prior?.lease && hub.tables.lease.get(prior.lease);
      if (priorLease?.request.remote && !cont?.lease) return false;
      if (prior?.request?.kitApprovals && !hub.modules.context.approved(hub, latest.person, prior.request.kitApprovals)) return false;
      if (cont?.lease && !wake(hub, latest.name, cont.lease)) return false;
      if (latest.noted?.pendingWake) {
        const { pendingWake: _pw, ...noted } = latest.noted;
        hub.tables.session.set(latest.name, { noted });
      }
      shifts.open(latest, { ...cont, key: randomUUID(), text, ids: fullIds });
      return true;
    });
  }
  if (current.state === "idle" && current.noted?.reconfigure) {
    hub.tables.session.set(s.name, { noted: { ...current.noted, reconfigure: false, pendingGo: { text } } });
    row.why = "kit changed";
    row.state = "closing";
    shifts.order("close", row);
    shifts.save(row);
    return true;
  }
  return shifts.say(s.name, text, fullIds);
}

export const jobs = {
  "session.launch": { most: 4, died: "look", limit: "90s", tries: [],
    async run(hub, { data }, signal) {
      try { return await runtime(hub).launch(data, signal); }
      catch (error) {
        const trial = hub.live.trials?.get(data?.session);
        if (trial && error.code === "LEASE_UNAVAILABLE") {
          trial({ kind: "fault", class: "capacity" });
          return false;
        }
        if (trial) trial({ kind: "fault", class: "program", text: error.message });
        const shifts = runtime(hub), row = shifts.get(data);
        const dead = !row?.pid || (() => { try { return !alive(row); } catch { return false; } })();
        if (row && row.ended == null && dead && hub.closing) {
          await releasePlace(hub, hub.tables.session.get(row.session), row).catch(() => {});
        }
        const currentSession = row && hub.tables.session.get(row.session);
        const alreadyStopped = !currentSession || currentSession.ended != null || currentSession.state === "closed"
          || currentSession.held || !row || row.ended != null || row.state === "closing" || row.state === "closed"
          || !shifts.live(row);
        if (!trial && !hub.closing && alreadyStopped) {
          if (row && row.ended == null && dead) {
            await shifts.close(data, row.why || (currentSession?.held ? "held" : "closed")).catch(() => {});
          }
          return false;
        }
        if (!trial && !hub.closing && row && dead && row.ended == null) {
          if (error.code === "WAKE_UNAVAILABLE") {
            const current = hub.tables.session.get(row.session);
            if (current && !current.ended && !current.held && current.shift === row.n) {
              const pendingWake = { text: row.request?.text, ...(row.request?.ids?.length && { ids: row.request.ids }) };
              hub.modules.session.change(hub, row.session, {
                state: "waiting", why: error.message,
                noted: { ...current.noted, pendingWake }
              });
            }
            await shifts.close(data, "the account has no room to resume");
            return false;
          }
          const why = error.code === "LEASE_UNAVAILABLE" ? (error.message || "launch failed") : "launch failed";
          await shifts.close(data, why);
          const current = hub.tables.session.get(row.session);
          hub.count("shift.failed", 1, { zone: current?.zone });
          if (error.code !== "LEASE_UNAVAILABLE") {
            try { scheduled(() => hub.modules.telemetry?.recordError?.(hub, error, { zone: current?.zone })); } catch {}
          }
          if (current && !current.ended && !current.held && current.shift === row.n) {
            hub.modules.session.close(hub, row.session, why, "hub", {
              failure: { cause: error.code ?? error.error ?? error.message ?? "launch failed", why: error.message ?? "launch failed" }
            });
            if (error.code !== "LEASE_UNAVAILABLE") {
              hub.emit("session.failed", {
                ref: "session/" + row.session, zone: current.zone, by: "hub", level: 2,
                class: "crash", code: "start.failed", thing: "session/" + row.session,
                text: mask(error.message || why).slice(0, 300),
                data: { who: row.session, session: row.session, task: current.task, why: error.message ?? why, code: "start.failed", thing: "session/" + row.session, exhausted: true }
              });
            }
          }
          if (error.code === "LEASE_UNAVAILABLE") return false;
          error.noEffect = true;
        }
        throw error;
      }
    },
    look: (hub, { data }) => {
      const shifts = runtime(hub), row = shifts.get(data);
      if (row && row.ended == null && row.pid && shifts.watchers.has(row.session + "/" + row.n)) return true;
      return shifts.resume(data);
    } },
  "session.flush": { died: "look", limit: "15s", tries: [],
    run: (hub, { data }) => runtime(hub).flush(data),
    look: (hub, { data }) => runtime(hub).resume(data) },
  "session.close": { died: "repeat", limit: "20s", tries: [1, 10],
    run: (hub, { data }) => runtime(hub).close(data) },
  "session.rescue": { died: "repeat", limit: "60s", tries: [2, 10], most: 2,
    run: (hub, { data }) => recoverFailed(hub, data) }
};
