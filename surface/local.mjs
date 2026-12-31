import fs from "node:fs/promises";
import path from "node:path";
import { constants } from "node:fs";
import { fail } from "../core/answer.mjs";
import { sha256 } from "../core/release.mjs";
import { bindsCheckout, isDestination, partsOf } from "../core/usage.mjs";
import { entry, json } from "../core/value.mjs";

const limit = 1024 * 1024;
const encoded = call => Buffer.byteLength(JSON.stringify(call));
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
const inside = (root, file) => {
  const rel = path.relative(root, file);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
};

async function inspect(root, file, output = false) {
  const names = path.relative(root, file).split(path.sep);
  let at = root, stat;
  for (const name of names) {
    at = path.join(at, name);
    try { stat = await fs.lstat(at); }
    catch (e) {
      if (e.code === "ENOENT" && output && at === file) return;
      if (e.code === "ENOENT") fail("missing", "there is no such local file");
      throw e;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory() && !stat.isFile()) fail("usage", "only regular files and folders can be used here");
  }
  return stat;
}

async function planPath(value, output, { cwd, confined }) {
  if (typeof value !== "string" || !value || value.includes("\0") || value.split(/[\\/]/).includes(".."))
    fail("usage", "give a local path without traversal");
  if (confined && !cwd) fail("right", "there is no workspace for local paths");
  const base = path.resolve(cwd ?? process.cwd()), dest = path.resolve(base, value);
  if (confined && !inside(base, dest)) fail("right", "that path is outside the workspace");
  // macOS maps these top-level system directories to /private. Never resolve a caller-supplied symlink.
  const alias = !confined && process.platform === "darwin" && dest.match(/^\/(?:tmp|var|etc)(?=\/|$)/)?.[0];
  const anchor = inside(base, dest) ? base : alias || path.parse(dest).root;
  const root = await fs.realpath(anchor), file = path.resolve(root, path.relative(anchor, dest));
  const stat = await inspect(root, file, output);
  if (output) {
    if (stat) fail("usage", "the output already exists; choose a new path");
    return { dest };
  }
  const name = path.basename(file).normalize("NFC");
  if (stat.isFile()) return { name, stat, file, root };
  const files = [], names = new Set(), skipped = new Set();
  async function walk(folder) {
    for (const entry of (await fs.readdir(folder)).sort()) {
      if (entry === ".git" || entry === "node_modules") { skipped.add(entry); continue; }
      const child = path.join(folder, entry), rel = path.relative(file, child).normalize("NFC");
      if (entry.includes("\\") || names.has(rel)) fail("usage", "folder paths must have distinct portable names");
      names.add(rel);
      if (names.size > 2000) fail("large", "a folder can have at most 2000 paths");
      const info = await inspect(root, child);
      if (info.isDirectory()) await walk(child);
      else files.push({ path: rel, stat: info, file: child, root });
    }
  }
  await walk(file);
  return { name, files, skipped };
}

async function bytesOf({ file, stat, root }) {
  if (!same(stat, await inspect(root, file))) fail("clash", "the local file changed before it was read");
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || !same(stat, opened) || !inside(root, await fs.realpath(file)) || !same(opened, await inspect(root, file)))
      fail("clash", "the local file changed before it was read");
    const data = await handle.readFile();
    const end = await handle.stat();
    if (data.length !== opened.size || end.mtimeMs !== opened.mtimeMs) fail("clash", "the local file changed while it was read");
    return data;
  } finally { await handle.close(); }
}

const dash = p => p.kinds.some(k => ["text", "json", "local"].includes(k));


const EVERY_CALLER = new Set(["harness.list", "env.try", "run", "run.list", "run.show", "run.stop", "server.show"]);
const noBoardRights = table => !table?.functions?.length || table.functions.every(f => f.offline || f.right === "own" || EVERY_CALLER.has(f.name));

export function deniedCommandMessage(fn) {
  const label = fn.name.replace(".", " ");
  if (fn.right === "own") return `${label} is only available to the board owner; ask the board owner`;
  if (fn.name === "set") return `${label} requires admin permission; ask a board administrator (to cap your own daily spend, use swarm member budget)`;
  if (fn.right === "admin") return `${label} requires admin permission; ask a board administrator`;
  if (fn.right === "lead") return `${label} requires lead permission; ask a zone lead or administrator`;
  if (fn.name === "enter" || fn.name === "agent.visit") return `${label} is only available on the local board; on a joined board, use swarm agent start`;
  return `${label} requires ${fn.right ?? "higher"} permission; ask an administrator`;
}

export function missingCommand(table, message = "unknown command: swarm help", more) {
  if (noBoardRights(table)) fail("right", "You have no right on this board any more. Ask its owner.");
  fail("unknown", message, more);
}

export async function preflight(table, call, options = {}) {
  const fn = table.functions.find(f => f.name === call.name);
  if (!fn) missingCommand(table);
  if (options.confined && (bindsCheckout(fn) || fn.secret || fn.issues || fn.final || fn.name === "batch" || fn.offline && !["help", "guide"].includes(fn.name)))
    fail("right", "this command needs a direct invocation");
  const inputs = [];
  let stdin = false;
  for (const p of partsOf(fn)) {
    const key = p.option ?? p.word;
    if (!dash(p) || !Object.hasOwn(call.args, key)) continue;
    if (bindsCheckout(fn, p)) {
      if (!path.isAbsolute(call.args[key])) fail("usage", "give an absolute local repository path");
      continue;
    }
    const output = isDestination(fn, p);
    for (const [i, value] of [call.args[key]].flat().entries()) {
      const slot = { key, i, kind: p.kinds.includes("local") ? "local" : p.type };
      if (fn.name === "write" && key === "source" && call.args.type === "link" && /^https:\/\//i.test(value)) {
        const url = URL.parse(value);
        if (!url || url.username || url.password) fail("usage", "supply an HTTPS link without credentials");
        inputs.push({ ...slot, name: "link", link: value });
      } else if (value === "-" && !output) {
        if (stdin || options.batch || options.input == null) fail("usage", "supply standard input once for a single dash");
        stdin = true;
        inputs.push({ ...slot, stdin: true, name: "stdin" });
      } else if (p.kinds.includes("local") && !(p.kinds.includes("file") && entry(value))) {
        inputs.push({ ...slot, ...await planPath(value, output, options) });
      }
    }
  }
  return inputs;
}

function decode(data, binary) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    if (binary && text.includes("\0")) return;
    return text.replace(/\r\n?/g, "\n");
  } catch (error) {
    if (error.code !== "ERR_ENCODING_INVALID_ENCODED_DATA") throw error;
    if (!binary) fail("usage", "standard input must be UTF-8");
  }
}

export async function prepare(table, call, options = {}) {
  const slots = await preflight(table, call, options);
  const result = structuredClone(call), uploads = [], outputs = [], inline = [];
  for (const slot of slots) {
    const { key, i, name, file, files, dest, kind } = slot;
    const set = v => { if (Array.isArray(result.args[key])) result.args[key][i] = v; else result.args[key] = v; };
    if (slot.link) { set({ name, text: slot.link }); continue; }
    if (dest) {
      if (!options.onOutput) fail("usage", "a local output handler is needed");
      delete result.args[key];
      outputs.push(slot);
      continue;
    }
    if (files) {
      for (const skip of slot.skipped) options.notice?.("omitted " + skip);
      set({ name, files: files.map(input => {
        const item = { path: input.path, bytes: input.stat.size };
        uploads.push({ input, item });
        return item;
      }) });
      continue;
    }
    let bytes;
    if (slot.stdin) bytes = Buffer.from(typeof options.input === "function" ? await options.input() : options.input);
    else if (file && slot.stat.size <= limit) bytes = await bytesOf(slot);
    const local = !!file || kind === "local", text = bytes && decode(bytes, local);
    if (!local) { set(kind === "json" ? json(text, key) : text); continue; }
    const item = { name, bytes: bytes?.length ?? slot.stat.size };
    const part = { input: slot, bytes, item, set };
    if (text === undefined) { set(item); uploads.push(part); }
    else { set({ name, text }); inline.push(part); }
  }
  for (const part of inline.sort((a, b) => b.item.bytes - a.item.bytes)) {
    if (encoded(result) + uploads.length * 83 <= limit) break;
    part.set(part.item);
    uploads.push(part);
  }
  if (encoded(result) + uploads.length * 83 > limit) fail("large", "the complete call must fit in 1 MiB");
  if (uploads.length && (call.form?.dry || !options.upload)) fail("usage", "this input requires an upload");
  for (const { input, bytes, item } of uploads) {
    const data = bytes ?? await bytesOf(input);
    const digest = "sha256:" + sha256(data), uploaded = await options.upload(data, item.path ?? item.name);
    const receipt = uploaded?.digest ?? uploaded;
    if (receipt !== digest && receipt !== digest.slice(7)) fail("clash", "the uploaded content does not match the local file");
    item.digest = digest;
  }
  for (const { dest, key } of outputs) options.onOutput(dest, key);
  return result;
}
