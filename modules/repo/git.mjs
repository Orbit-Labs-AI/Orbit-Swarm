import { execFile } from "node:child_process";

const identity = { NAME: "Swarm", EMAIL: "swarm@localhost" };
const env = {
  PATH: process.env.PATH, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1",
  GIT_NO_REPLACE_OBJECTS: "1", GIT_OPTIONAL_LOCKS: "0", GIT_LITERAL_PATHSPECS: "1",
  GIT_AUTHOR_NAME: identity.NAME, GIT_AUTHOR_EMAIL: identity.EMAIL,
  GIT_COMMITTER_NAME: "Orbit Swarm", GIT_COMMITTER_EMAIL: "swarm@local",
};
const flags = ["core.hooksPath=/dev/null", "core.fsmonitor=false", "core.untrackedCache=false",
  "gc.auto=0", "maintenance.auto=false", "submodule.recurse=false", "fetch.recurseSubmodules=false",
  "fetch.fsckObjects=true", "transfer.fsckObjects=true", "protocol.allow=never", "core.attributesFile=/dev/null",
  "core.protectHFS=true", "core.protectNTFS=true"].flatMap(setting => ["-c", setting]);

// Only the worker inside its wall may pass an already issued work directory here.
export function raw(cwd, args, { stdin, ok = [0], index, author, checkDate, ssh, file = false, http, signal, max = 64 << 20 } = {}) {
  const runEnv = { ...env };
  const signing = [];
  if (ssh) {
    if (args[0] !== "commit-tree" || !/^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d+) [A-Za-z0-9+/=]+$/.test(ssh.publicKey) ||
      !ssh.socket?.startsWith("/")) throw new Error("A signing agent and its public key are required");
    runEnv.SSH_AUTH_SOCK = ssh.socket;
    signing.push("-c", "gpg.format=ssh", "-c", "user.signingKey=key::" + ssh.publicKey);
  }
  if (http) {
    if (args[0] !== "fetch" || !args.includes(http.url) || !/^(?:https:\/\/github\.com|http:\/\/127\.0\.0\.1:\d+)\/[\w-]+\/[\w.-]+\.git$/.test(http.url)) {
      throw new Error("Unexpected authenticated Git destination");
    }
    runEnv.GIT_ALLOW_PROTOCOL = new URL(http.url).protocol.slice(0, -1);
    runEnv.GIT_CONFIG_COUNT = "1";
    runEnv.GIT_CONFIG_KEY_0 = "http.extraHeader";
    runEnv.GIT_CONFIG_VALUE_0 = "Authorization: " + http.authorization;
    signing.push("-c", "http.followRedirects=false", "-c", "credential.helper=", "-c", "http.cookieFile=");
  }
  if (file) runEnv.GIT_ALLOW_PROTOCOL = "file";
  if (index) runEnv.GIT_INDEX_FILE = index;
  if (checkDate) runEnv.GIT_AUTHOR_DATE = runEnv.GIT_COMMITTER_DATE = checkDate;
  if (author) Object.assign(runEnv, { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email,
    ...(author.date && { GIT_AUTHOR_DATE: author.date }) });
  return new Promise((resolve, reject) => {
    const p = execFile("git", [...flags, ...signing, ...args], { cwd, env: runEnv, encoding: "buffer",
      signal, timeout: 120_000, maxBuffer: max }, (err, out, stderr) => {
      const code = err?.code ?? (err ? "interrupted" : 0);
      if (!ok.includes(code)) {
        const error = new Error("git " + args[0] + " failed (" + code + ")");
        error.code = /No space left on device/.test(stderr) ? "ENOSPC"
          : /index\.lock.*File exists|Another git process seems to be running/i.test(stderr) ? "ELOCKED" : code;
        reject(error);
      } else resolve({ code, out });
    });
    p.stdin.on("error", err => { if (err.code !== "EPIPE") reject(err); });
    p.stdin.end(stdin);
  });
}

export async function git(dir, args, options) {
  return (await raw(dir, args, options)).out.toString().trimEnd();
}

export function oid(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{40}$/.test(value)) throw new Error("Expected a full Git object ID");
  return value;
}

export function taskRef(task) {
  if (typeof task !== "string" || !/^[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*$/u.test(task)) throw new Error("Invalid hand-in identity");
  const component = task.replaceAll("/", "%2F");
  if (Buffer.byteLength(component) > 250) throw new Error("Task identity too long for a Git ref");
  return component;
}

export function branch(value) {
  if (typeof value !== "string" || !/^[\p{L}\p{N}_][\p{L}\p{N}._/-]*$/u.test(value) ||
    value.includes("..") || value.split("/").some(p => !p || p.startsWith(".") || p.endsWith(".lock") || p.endsWith("."))) {
    throw new Error("Invalid branch name");
  }
  return value;
}

export function filePath(value) {
  if (typeof value !== "string" || !value || /[\0\\:]/.test(value) ||
    value.split("/").some(p => !p || p === "." || p === ".." || /^\.git[ .]*$/i.test(p))) throw new Error("Invalid repository path");
  return value;
}

export async function readRef(dir, name) {
  const sym = await raw(dir, ["symbolic-ref", "-q", name], { ok: [0, 1] });
  if (!sym.code) throw new Error("Refusing a symbolic destination");
  const { code, out } = await raw(dir, ["show-ref", "--verify", "--hash", name], { ok: [0, 128] });
  return code ? null : oid(out.toString().trimEnd());
}

export const zero = "0".repeat(40);

export function update(store, ref, next, old = zero) {
  return git(store.dir, ["update-ref", "--no-deref", ref, oid(next), oid(old)]);
}

export async function ancestor(dir, base, commit) {
  return !(await raw(dir, ["merge-base", "--is-ancestor", oid(base), oid(commit)], { ok: [0, 1] })).code;
}

export function commitTree(dir, tree, parents, message, options) {
  return git(dir, ["commit-tree", oid(tree), ...(options?.ssh ? ["-S"] : []), ...parents.flatMap(parent => ["-p", oid(parent)])], { stdin: message, ...options });
}

export async function listTree(dir, commit, paths) {
  if (paths && !paths.length) return [];
  const args = ["ls-tree", "--full-tree", "-rz", oid(commit), "--", ...(paths ?? []).map(p => filePath(p.replace(/\/$/, "")))];
  const { out } = await raw(dir, args);
  const strings = new TextDecoder("utf-8", { fatal: true }).decode(out).split("\0");
  return strings.slice(0, -1).map(line => {
    const tab = line.indexOf("\t"), [mode, type, id] = line.slice(0, tab).split(" ");
    return { mode, type, id, path: filePath(line.slice(tab + 1)) };
  });
}

export async function blobs(dir, objects, max) {
  if (!objects.length) return [];
  const { out } = await raw(dir, ["cat-file", "--batch"], { stdin: objects.map(id => oid(id) + "\n").join(""), max });
  let pos = 0;
  return objects.map(id => {
    const end = out.indexOf(10, pos);
    const [name, type, size] = out.toString("ascii", pos, end).split(" ");
    pos = end + 1;
    if (name !== id || type !== "blob" || !/^\d+$/.test(size) || out[pos + Number(size)] !== 10) throw new Error("Missing Git blob");
    const blob = out.subarray(pos, pos + Number(size));
    pos += blob.length + 1;
    return blob;
  });
}

const lanes = new Map();
export async function exclusive(key, work) {
  const before = lanes.get(key);
  let release;
  const done = new Promise(resolve => { release = resolve; });
  lanes.set(key, done);
  try {
    await before;
    return await work();
  } finally {
    release();
    if (lanes.get(key) === done) lanes.delete(key);
  }
}
