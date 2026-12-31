import fs from "node:fs";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createZstdCompress } from "node:zlib";
import { AGENTS, STATE } from "../../core/paths.mjs";
import { check as guardCheck } from "../../core/guard.mjs";
import { mask } from "../../core/scrub.mjs";
import { alive } from "../../host/identity.mjs";
import { forbidden, hasSecret, maxBlob } from "../repo/gate.mjs";

const execFileAsync = promisify(execFile);

function regular(root, file) {
  if (!file || typeof file !== "string" || path.isAbsolute(file) || file.includes("\0")) return false;
  let cursor = root;
  for (const part of file.split("/")) {
    if (!part || [".", "..", ".git"].includes(part)) return false;
    cursor = path.join(cursor, part);
    const stat = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink()) return false;
  }
  return fs.statSync(cursor).isFile();
}

export async function rescue(hub, shift, { paths, screen }) {
  if (shift.state !== "closed" || shift.ended == null || shift.pid && alive(shift))
    throw Error("the workspace is not quiescent");
  const { session: name, n, cwd } = shift;
  const eligible = [], unsaved = [];
  for (const file of new Set(paths)) {
    if (regular(cwd, file) && await screen(file)) eligible.push(file);
    else unsaved.push(file);
  }
  if (!eligible.length) return { unsaved };
  const saved = await hub.modules.repo.save(hub, { name, n, cwd, paths: eligible });
  hub.emit("session.rescued", { ref: "session/" + name, by: "hub",
    data: { who: name, commit: saved.commit, files: eligible.length } });
  return { ...saved, unsaved };
}

async function runGit(cwd, args) {
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
      encoding: "utf8", maxBuffer: 4 << 20, timeout: 10_000,
      env: { PATH: process.env.PATH, GIT_TERMINAL_PROMPT: "0" }
    });
    return { ok: true, out: stdout };
  } catch (error) {
    return { ok: false, out: String(error.stdout ?? ""), err: String(error.stderr ?? error.message) };
  }
}

function listWorkspaceFiles(root, limit = 64) {
  const out = [];
  const walk = (dir, prefix) => {
    if (out.length >= limit) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= limit) break;
      if (entry.name === ".git") continue;
      const rel = prefix ? prefix + "/" + entry.name : entry.name;
      if (entry.isSymbolicLink() || entry.isFile()) out.push(rel);
      else if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
    }
  };
  walk(root, "");
  return out;
}

export async function inspectWorkspace(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return { git: false, paths: [], unsaved: [], reason: "no workspace" };
  const inside = await runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.out.trim() !== "true") {
    return { git: false, paths: [], unsaved: listWorkspaceFiles(cwd), reason: "not a git repository" };
  }
  const status = await runGit(cwd, ["status", "--porcelain=v1", "-z", "-uall"]);
  if (!status.ok) return { git: false, paths: [], unsaved: listWorkspaceFiles(cwd), reason: "git status failed" };
  const entries = [];
  const tokens = status.out.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const rec = tokens[i];
    if (!rec || rec.length < 4) continue;
    const xy = rec.slice(0, 2), file = rec.slice(3);
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") i++;
    entries.push({ xy, file });
  }
  const dirtyPaths = [...new Set(entries.map(e => e.file).filter(Boolean))];
  const headCheck = await runGit(cwd, ["rev-parse", "--verify", "HEAD"]);
  if (!headCheck.ok) {
    return { git: true, paths: [], unsaved: dirtyPaths, reason: "no initial commit" };
  }
  const gitDirRes = await runGit(cwd, ["rev-parse", "--git-dir"]);
  const gitDir = gitDirRes.ok ? path.resolve(cwd, gitDirRes.out.trim()) : path.join(cwd, ".git");
  const conflicted = ["MERGE_HEAD", "REBASE_HEAD", "CHERRY_PICK_HEAD"].some(f => fs.existsSync(path.join(gitDir, f)))
    || entries.some(({ xy }) => xy.includes("U") || xy === "AA" || xy === "DD");
  if (conflicted) {
    return { git: true, paths: [], unsaved: dirtyPaths, reason: "unresolved conflict" };
  }
  const paths = [], unsaved = [];
  for (const file of dirtyPaths) {
    if (regular(cwd, file)) paths.push(file);
    else unsaved.push(file);
  }
  return { git: true, paths, unsaved, reason: null };
}

export function screenRescueFile(hub, s, cwd) {
  return async file => {
    if (forbidden.test(file) || hasSecret(file)) return false;
    const full = path.join(cwd, file);
    const stat = fs.lstatSync(full, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size > maxBlob) return false;
    let bytes;
    try {
      const fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try { bytes = fs.readFileSync(fd); } finally { fs.closeSync(fd); }
    } catch { return false; }
    if (bytes.length > maxBlob) return false;
    const text = bytes.toString("utf8");
    if (hasSecret(text)) return false;
    if (/^(?:<{7}|>{7})(?:[ \t]|\r?$)/m.test(text)) return false;
    try {
      const verdict = guardCheck(hub, {
        text, where: "rescue", place: file,
        from: { name: s.name, person: s.person ?? "user", trust: "swarm" },
        zone: s.zone ?? null
      });
      if (verdict.action === "refuse" || verdict.action === "hold" || verdict.forced) return false;
    } catch { return false; }
    return true;
  };
}

export function buildHandover(hub, s, rescued = {}) {
  const spokenRows = hub.store.all(
    "SELECT at, kind, text FROM spoken WHERE session=? ORDER BY id DESC LIMIT 20",
    s.name
  ).reverse();
  const recentMessages = hub.store.all(
    `SELECT id, at, kind, sender, text, state FROM message
     WHERE sender=? OR id IN (SELECT message FROM receipt WHERE reader=?)
     ORDER BY id DESC LIMIT 20`,
    s.name, s.name
  ).reverse();
  const timeline = [
    ...spokenRows.map(r => ({ at: r.at ?? 0, line: `[${r.kind}] ${mask(String(r.text ?? "").replace(/\s+/g, " ").trim()).slice(0, 240)}` })),
    ...recentMessages.map(m => ({ at: m.at ?? 0, line: `[#${m.id} ${m.kind} from ${m.sender}] ${mask(String(m.text ?? "").replace(/\s+/g, " ").trim()).slice(0, 240)}` }))
  ].sort((a, b) => a.at - b.at).slice(-20);
  const openQuestions = hub.store.all(
    `SELECT id, sender, text FROM message
     WHERE state='open' AND kind='question' AND (sender=? OR id IN (SELECT message FROM receipt WHERE reader=?))
     ORDER BY id DESC LIMIT 10`,
    s.name, s.name
  ).reverse();
  const unreadMail = hub.store.all(
    `SELECT m.id, m.sender, m.kind, m.text FROM unread u JOIN message m ON m.id=u.message
     WHERE u.reader=? ORDER BY m.id ASC LIMIT 20`,
    s.name
  );
  const lines = [
    `# Crash handover from ${s.name}`,
    "",
    `Predecessor ${s.name} failed after 4 restart attempts${s.why ? `: ${mask(String(s.why))}` : ""}. Permissions (permit rules) were not transferred.`
  ];
  if (rescued?.ref) {
    lines.push("", `## Rescued workspace`, `- Ref: ${rescued.ref} (${rescued.commit})`);
  }
  if (rescued?.unsaved?.length || rescued?.reason) {
    if (!rescued?.ref) lines.push("", "## Workspace state");
    if (rescued.reason) lines.push(`- Left workspace intact: ${mask(rescued.reason)}`);
    if (rescued.unsaved?.length) lines.push(`- Unsaved files (${rescued.unsaved.length}): ${rescued.unsaved.slice(0, 30).map(f => mask(f)).join(", ")}`);
  }
  if (timeline.length) {
    lines.push("", "## Last steps and messages", ...timeline.map(item => "- " + item.line));
  }
  if (openQuestions.length) {
    lines.push("", "## Unresolved questions", ...openQuestions.map(q =>
      `- #${q.id} (${q.sender}): ${mask(String(q.text ?? "").replace(/\s+/g, " ").trim()).slice(0, 240)}`
    ));
  }
  if (unreadMail.length) {
    lines.push("", "## Unread mail", ...unreadMail.map(m =>
      `- #${m.id} [${m.kind}] from ${m.sender}: ${mask(String(m.text ?? "").replace(/\s+/g, " ").trim()).slice(0, 240)}`
    ));
  }
  const body = lines.join("\n") + "\n";
  const folder = path.join(AGENTS, s.name);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const target = path.join(folder, "handover.md"), tmp = target + "." + randomUUID();
  try {
    fs.writeFileSync(tmp, body, { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return body;
}

export async function recoverFailed(hub, { session: name, n, tries = 4, why } = {}) {
  const s = hub.tables.session.get(name);
  if (!s || s.ended || s.after) return { skipped: true };
  const shifts = hub.modules.session.runtime?.(hub) ?? hub.live.shifts;
  let shift = shifts?.get({ session: name, n: n ?? s.shift }) ?? null;
  if (shift && (shift.state !== "closed" || shift.ended == null)) {
    await shifts.close(shift, why || "failed after 4 retries");
    shift = shifts.get({ session: name, n: shift.n });
  }
  if (shift?.pid && alive(shift)) throw Error("the workspace is not quiescent");
  const cwd = shift?.cwd ?? s.cwd ?? null;
  let rescued = { unsaved: [] };
  const info = await inspectWorkspace(cwd);
  const leftCount = (info.paths?.length ?? 0) + (info.unsaved?.length ?? 0);
  if (leftCount > 0) {
    hub.emit("repo.left", {
      ref: "session/" + s.name, zone: s.zone, by: "hub", level: 2,
      class: "repository", code: "tree.left", thing: "session/" + s.name,
      text: `Departed agent ${s.name} left ${leftCount} uncommitted file(s) in its workspace.`,
      data: { who: s.name, files: leftCount, code: "tree.left" }
    });
  }
  if (info.git && info.paths.length && shift) {
    try {
      const saved = await rescue(hub, shift, { paths: info.paths, screen: screenRescueFile(hub, s, cwd) });
      rescued = { ...saved, unsaved: [...(saved.unsaved ?? []), ...info.unsaved] };
    } catch (error) {
      rescued = { unsaved: [...info.paths, ...info.unsaved], reason: error.message };
    }
  } else {
    rescued = { unsaved: info.unsaved, ...(info.reason && { reason: info.reason }) };
  }
  const handover = buildHandover(hub, s, rescued);
  let successor = null;
  try {
    successor = hub.modules.session.succeed(hub, s.name, { text: handover, by: "hub" });
  } catch {}
  hub.modules.session.close(hub, s.name, why || "failed after 4 retries", "hub");
  hub.emit("session.failed", {
    ref: "session/" + s.name, zone: s.zone, by: "hub", level: 2,
    class: "crash", code: "ended", thing: "session/" + s.name,
    text: `${s.name} failed after ${tries} restart attempts.`,
    data: {
      who: s.name, session: s.name, task: s.task, tries, why: why ?? s.why,
      code: "ended", thing: "session/" + s.name, exhausted: true,
      ...(successor && { successor: successor.name }),
      ...(rescued.ref && { rescued: rescued.ref }),
      ...(rescued.unsaved?.length && { unsaved: rescued.unsaved.length })
    }
  });
  return { session: s.name, rescued, successor: successor?.name ?? null };
}

export async function pack(folder, row) {
  if (row.state !== "closed" || !row.report?.final || row.told !== row.report.n || row.report.flight || row.report.pending)
    return false;
  const source = path.join(folder, "out"), archive = source + ".zst";
  const original = await fs.promises.lstat(source, { throwIfNoEntry: false });
  if (!original?.isFile() || original.size !== row.read) return false;
  const tmp = archive + "." + randomUUID();
  try {
    await pipeline(fs.createReadStream(source, { flags: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW }),
      createZstdCompress(), fs.createWriteStream(tmp, { flags: "wx", mode: 0o600, flush: true }));
    const current = await fs.promises.lstat(source);
    if (current.ino !== original.ino || current.size !== row.read || current.mtimeMs !== original.mtimeMs) return false;
    await fs.promises.rename(tmp, archive);
    await fs.promises.unlink(source);
    return true;
  } finally { await fs.promises.rm(tmp, { force: true }); }
}

const DAY_MS = 86_400_000;

export async function sweepArchives(hub, { liveDir = path.join(STATE, "live"), days } = {}) {
  const keepDays = days ?? (hub.settings?.has?.("streamsFor") ? hub.setting("streamsFor") : 30);
  const cutoff = hub.now() - keepDays * DAY_MS;
  const removed = [];
  if (!liveDir || !fs.existsSync(liveDir)) return { removed };
  const tryRemoveEmpty = async dir => {
    try {
      const entries = await fs.promises.readdir(dir);
      if (!entries.length) await fs.promises.rmdir(dir);
    } catch {}
  };
  const expired = hub.store?.all?.(
    "SELECT session, n FROM shift WHERE ended IS NOT NULL AND released IS NOT NULL AND ended < ?",
    cutoff
  ) ?? [];
  const handled = new Set();
  for (const { session, n } of expired) {
    const dir = path.join(liveDir, session, String(n));
    const archive = path.join(dir, "out.zst");
    handled.add(archive);
    const st = await fs.promises.lstat(archive).catch(() => null);
    if (st?.isFile()) {
      await fs.promises.unlink(archive).catch(() => {});
      removed.push(archive);
      await tryRemoveEmpty(dir);
      await tryRemoveEmpty(path.join(liveDir, session));
    }
  }
  const sessions = await fs.promises.readdir(liveDir, { withFileTypes: true }).catch(() => []);
  for (const sessEntry of sessions) {
    if (!sessEntry.isDirectory()) continue;
    const sessDir = path.join(liveDir, sessEntry.name);
    const shifts = await fs.promises.readdir(sessDir, { withFileTypes: true }).catch(() => []);
    for (const shiftEntry of shifts) {
      if (!shiftEntry.isDirectory() || !/^\d+$/.test(shiftEntry.name)) continue;
      const dir = path.join(sessDir, shiftEntry.name);
      const archive = path.join(dir, "out.zst");
      if (handled.has(archive)) continue;
      const st = await fs.promises.lstat(archive).catch(() => null);
      if (!st?.isFile() || st.mtimeMs >= cutoff) continue;
      const row = hub.store?.get?.("SELECT ended, released FROM shift WHERE session=? AND n=?", sessEntry.name, Number(shiftEntry.name));
      if (row && (row.ended == null || row.released == null)) continue;
      await fs.promises.unlink(archive).catch(() => {});
      removed.push(archive);
      await tryRemoveEmpty(dir);
    }
    await tryRemoveEmpty(sessDir);
  }
  return { removed };
}
