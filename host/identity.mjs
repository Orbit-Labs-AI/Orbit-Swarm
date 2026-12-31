import fs from "node:fs";

import { execFileSync } from "node:child_process";

let bsd, sys, boot;
export function bootID() {
  return boot ??= (process.platform === "linux" ? fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8")
    : execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], { timeout: 1500, encoding: "utf8" })).trim();
}
function darwin(pid, parent) {
  // Darwin's PROC_PIDTBSDINFO has a 136-byte proc_bsdinfo, ending in two uint64 time fields.
  bsd ??= process.getBuiltinModule("node:ffi").dlopen("/usr/lib/libproc.dylib", {
    proc_listpids: { arguments: ["uint32", "uint32", "pointer", "int32"], return: "int32" },
    proc_listchildpids: { arguments: ["int32", "pointer", "int32"], return: "int32" },
    proc_pidinfo: { arguments: ["int32", "int32", "uint64", "buffer", "int32"], return: "int32" }
  });
  const info = Buffer.alloc(136);
  if (bsd.functions.proc_pidinfo(pid, 3, 0n, info, info.length) !== info.length || info.readUInt32LE(12) !== pid) return null;
  if (parent != null && info.readUInt32LE(16) !== parent) return null;
  return { pid, group: info.readUInt32LE(100), born: Number(info.readBigUInt64LE(120) * 1_000_000n + info.readBigUInt64LE(128)) };
}

// Capture parentage while the verified run process still owns its children.
export function detachedGroups(parent) {
  const leaders = [], seen = new Set(), stack = [parent];
  while (stack.length) {
    const p = stack.pop();
    if (seen.has(p.pid)) continue;
    seen.add(p.pid);
    if (seen.size > 512) throw Error("run exceeds process limit");
    if (identity(p.pid)?.born !== p.born || p.boot !== bootID()) continue;
    let ids;
    if (process.platform === "darwin") {
      const buffer = Buffer.alloc(513 * 4);
      bsd.functions.proc_listchildpids(p.pid, buffer, buffer.length);
      ids = [];
      for (let i = 0; i < buffer.length; i += 4) {
        const pid = buffer.readInt32LE(i);
        if (!pid) break;
        ids.push(pid);
      }
    } else {
      try {
        ids = fs.readFileSync("/proc/" + p.pid + "/task/" + p.pid + "/children", "utf8").trim().split(/\s+/).map(Number);
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
    }
    const children = ids.filter(id => id > 1).map(pid => childIdentity(pid, p.pid)).filter(Boolean);
    if (identity(p.pid)?.born !== p.born) continue;
    for (const child of children) {
      if (child.pid === child.group) leaders.push(child);
      stack.push(child);
    }
  }
  return leaders;
}

function darwinEnv(pid) {
  sys ??= process.getBuiltinModule("node:ffi").dlopen("/usr/lib/libSystem.B.dylib", {
    sysctl: { arguments: ["pointer", "uint32", "pointer", "pointer", "pointer", "uint64"], return: "int32" }
  });
  const mib = Buffer.alloc(12);
  mib.writeInt32LE(1, 0); mib.writeInt32LE(49, 4); mib.writeInt32LE(pid, 8);
  const size = Buffer.alloc(8);
  let cap = 65536, buf = Buffer.alloc(cap);
  size.writeBigUInt64LE(BigInt(cap), 0);
  if (sys.functions.sysctl(mib, 3, buf, size, null, 0n) !== 0) {
    if (sys.functions.sysctl(mib, 3, null, size, null, 0n) !== 0) return null;
    cap = Number(size.readBigUInt64LE(0));
    if (!cap || cap > 1_048_576) return null;
    buf = Buffer.alloc(cap);
    if (sys.functions.sysctl(mib, 3, buf, size, null, 0n) !== 0) return null;
  }
  const len = Number(size.readBigUInt64LE(0));
  if (len < 4) return null;
  const argc = buf.readInt32LE(0);
  let off = 4;
  while (off < len && buf[off] !== 0) off++;
  while (off < len && buf[off] === 0) off++;
  for (let a = 0; a < argc && off < len; a++) { while (off < len && buf[off] !== 0) off++; off++; }
  const env = [];
  while (off < len) {
    if (buf[off] === 0) { if (env.length) break; off++; continue; }
    let end = off;
    while (end < len && buf[end] !== 0) end++;
    env.push(buf.toString("utf8", off, end));
    off = end + 1;
  }
  return env;
}

function processEnv(pid) {
  if (process.platform === "darwin") return darwinEnv(pid);
  try {
    if (fs.statSync("/proc/" + pid).uid !== process.getuid()) return null;
    return fs.readFileSync("/proc/" + pid + "/environ", "utf8").split("\0").filter(Boolean);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ESRCH" || e.code === "EACCES") return null;
    throw e;
  }
}

export function leaseGroups({ lease, since, token, shift }) {
  if (!lease) return [];
  let ids;
  if (process.platform === "darwin") {
    darwin(process.pid);
    const bytes = bsd.functions.proc_listpids(4, process.getuid(), null, 0);
    if (bytes <= 0) return [];
    const buf = Buffer.alloc(bytes + 1024);
    const got = bsd.functions.proc_listpids(4, process.getuid(), buf, buf.length);
    ids = [];
    for (let i = 0; i + 4 <= got; i += 4) ids.push(buf.readInt32LE(i));
  } else {
    ids = fs.readdirSync("/proc").filter(name => /^\d+$/.test(name)).map(Number);
  }
  const wantLease = "SWARM_LEASE=" + lease;
  const wantToken = token && "SWARM_ATTEMPT=" + token;
  const wantShift = shift && "SWARM_SHIFT=" + shift;
  const leaders = [], singles = [], groups = new Set();
  const myUid = process.platform === "linux" ? process.getuid() : null;
  for (const pid of ids) {
    if (pid <= 1 || pid === process.pid) continue;
    if (myUid != null) {
      try { if (fs.statSync("/proc/" + pid).uid !== myUid) continue; }
      catch (e) { if (e.code === "ENOENT" || e.code === "ESRCH" || e.code === "EACCES") continue; throw e; }
    }
    let actual;
    try { actual = childIdentity(pid); }
    catch (e) { if (process.platform === "linux" && e.message === "invalid process birth") continue; throw e; }
    if (!actual || (since != null && actual.born < since)) continue;
    const env = processEnv(pid);
    if (!env?.includes(wantLease) || (wantToken && !env.includes(wantToken)) || (wantShift && !env.includes(wantShift))) continue;
    if (childIdentity(pid)?.born !== actual.born) continue;
    if (actual.pid === actual.group) {
      groups.add(actual.group);
      leaders.push(actual);
    } else {
      singles.push({ ...actual, single: true });
    }
  }
  for (const item of singles) if (!groups.has(item.group)) leaders.push(item);
  return leaders;
}

function linux(pid, parent) {
  let stat;
  try { stat = fs.readFileSync("/proc/" + pid + "/stat", "utf8"); }
  catch (e) { if (e.code === "ENOENT" || e.code === "ESRCH") return null; throw e; }
  // Fields 5 and 22 follow the parenthesised comm, which can itself contain ')'.
  // Keep zombies visible until reaped so kill(-group, 0) cannot falsely trigger UncertainIdentity.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  if (parent != null && Number(fields[1]) !== parent) return null;
  return { pid, group: Number(fields[2]), born: Number(fields[19]) };
}

export const identity = pid => childIdentity(pid);

function childIdentity(pid, parent) {
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error("invalid session process");
  const row = process.platform === "darwin" ? darwin(pid, parent) : linux(pid, parent);
  if (row && (!Number.isSafeInteger(row.born) || row.born <= 0)) throw new Error("invalid process birth");
  return row && { ...row, boot: bootID() };
}

function groupExists(group) {
  try { process.kill(-group, 0); return true; }
  catch (e) { if (e.code === "ESRCH") return false; throw e; }
}

export class UncertainIdentity extends Error {
  constructor() { super("uncertain session process identity"); }
}

export function alive({ pid, born, group, boot, single }) {
  const validGroup = single ? (Number.isSafeInteger(group) && group > 1) : group === pid;
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(boot) || !validGroup ||
      !Number.isSafeInteger(pid) || pid <= 1 || !Number.isSafeInteger(born) || born <= 0) throw new UncertainIdentity();
  if (boot.toLowerCase() !== bootID().toLowerCase()) return false;
  const actual = identity(pid);
  if (actual?.born === born && actual?.group === group) return true;
  if (!actual && (single || !groupExists(group))) return false;
  throw new UncertainIdentity();
}

export function signal(claim, how) {
  if (!alive(claim)) return false;
  try { process.kill(claim.single ? claim.pid : -claim.group, how); return true; }
  catch (e) { if (e.code === "ESRCH") return false; throw e; }
}

const SHIFT_DIR_MATCH = /swarm-shift-[a-f0-9]{32}/g;

function collectShiftMatches(text, out) {
  if (!text || !text.includes("swarm-shift-")) return;
  for (const m of text.matchAll(SHIFT_DIR_MATCH)) out.add(m[0]);
}

function darwinArgsRaw(pid, scratch) {
  sys ??= process.getBuiltinModule("node:ffi").dlopen("/usr/lib/libSystem.B.dylib", {
    sysctl: { arguments: ["pointer", "uint32", "pointer", "pointer", "pointer", "uint64"], return: "int32" }
  });
  const mib = scratch.mib, size = scratch.size;
  mib.writeInt32LE(pid, 8);
  let buf = scratch.buf;
  size.writeBigUInt64LE(BigInt(buf.length), 0);
  if (sys.functions.sysctl(mib, 3, buf, size, null, 0n) !== 0) {
    if (sys.functions.sysctl(mib, 3, null, size, null, 0n) !== 0) return null;
    const cap = Number(size.readBigUInt64LE(0));
    if (!cap || cap > 1_048_576) return null;
    buf = Buffer.alloc(cap);
    if (sys.functions.sysctl(mib, 3, buf, size, null, 0n) !== 0) return null;
  }
  const len = Number(size.readBigUInt64LE(0));
  return len > 4 ? buf.toString("utf8", 4, len) : null;
}

/** Scans live processes owned by the current user and returns basenames of occupied swarm-shift-<hex> folders. */
export function occupiedShiftFolders() {
  const found = new Set();
  if (process.platform === "darwin") {
    darwin(process.pid);
    const bytes = bsd.functions.proc_listpids(4, process.getuid(), null, 0);
    if (bytes <= 0) return found;
    const buf = Buffer.alloc(bytes + 1024);
    const got = bsd.functions.proc_listpids(4, process.getuid(), buf, buf.length);
    const vpi = Buffer.alloc(2352);
    const mib = Buffer.alloc(12);
    mib.writeInt32LE(1, 0); mib.writeInt32LE(49, 4);
    const scratch = { mib, size: Buffer.alloc(8), buf: Buffer.alloc(65536) };
    for (let i = 0; i + 4 <= got; i += 4) {
      const pid = buf.readInt32LE(i);
      if (pid <= 1 || pid === process.pid) continue;
      if (bsd.functions.proc_pidinfo(pid, 9, 0n, vpi, vpi.length) === 2352) {
        const z = vpi.indexOf(0, 152);
        if (z > 152) collectShiftMatches(vpi.toString("utf8", 152, z), found);
      }
      collectShiftMatches(darwinArgsRaw(pid, scratch), found);
    }
    return found;
  }
  if (process.platform !== "linux") return found;
  const myUid = process.getuid();
  let entries;
  try { entries = fs.readdirSync("/proc"); } catch { return found; }
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (pid <= 1 || pid === process.pid) continue;
    try {
      if (fs.statSync("/proc/" + pid).uid !== myUid) continue;
      try { collectShiftMatches(fs.readlinkSync("/proc/" + pid + "/cwd"), found); } catch {}
      try { collectShiftMatches(fs.readFileSync("/proc/" + pid + "/cmdline", "utf8"), found); } catch {}
      try { collectShiftMatches(fs.readFileSync("/proc/" + pid + "/environ", "utf8"), found); } catch {}
    } catch {}
  }
  return found;
}
