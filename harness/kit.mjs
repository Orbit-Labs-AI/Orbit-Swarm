import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { parts } from "./wire.mjs";

export const KIT_PROMPT_MAX = 24_000;
export const KIT_SKILL_DESC_MAX = 200;
export const KIT_SKILL_INDEX_MAX = 8_000;

const SECRET_TOKEN_RE = /\bsecret:([a-zA-Z0-9._:-]{1,64})\b/g;
const RAW_SECRET_RE = /\b(?:sk-(?:ant-|proj-)?[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})\b/;

async function defaultObject(hub, digest) {
  if (hub?.objects && typeof hub.objects.get === "function") return hub.objects.get(digest);
  throw new Error("object store (hub.objects) is required to materialize skill files");
}

const safeSegment = name =>
  typeof name === "string" && name.length > 0 && name !== "." && name !== ".." && !/[\\/\0]/.test(name);

export function extractSecretRefs(value, out = new Set()) {
  if (typeof value === "string") {
    for (const match of value.matchAll(SECRET_TOKEN_RE)) out.add(match[1]);
  } else if (Array.isArray(value)) {
    for (const item of value) extractSecretRefs(item, out);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) extractSecretRefs(item, out);
  }
  return [...out];
}

export function serverSecrets(server) {
  const refs = new Set(server?.secrets ?? []);
  extractSecretRefs(server?.env, refs);
  extractSecretRefs(server?.headers, refs);
  return [...refs];
}

export function serverDigest(server) {
  const canonical = {
    name: server?.name ?? "",
    command: server?.command ?? null,
    secrets: serverSecrets(server).sort(),
    args: server?.args ?? [],
    env: server?.env ? Object.fromEntries(Object.entries(server.env).sort()) : null,
    url: server?.url ?? null,
    headers: server?.headers ? Object.fromEntries(Object.entries(server.headers).sort()) : null
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function assertNoRawSecrets(kit = {}) {
  for (const section of ["prompt", "instructions"]) {
    for (const item of kit[section] ?? []) {
      if (typeof item?.text === "string" && RAW_SECRET_RE.test(item.text)) {
        throw new Error(`kit ${section} contains a literal secret; store it with swarm key add and reference secret:NAME`);
      }
    }
  }
  for (const server of kit.servers ?? []) {
    for (const field of ["env", "headers"]) {
      for (const [k, v] of Object.entries(server?.[field] ?? {})) {
        if (typeof v === "string" && RAW_SECRET_RE.test(v)) {
          throw new Error(`${server.name} holds a key in ${k}: write secret:NAME instead`);
        }
      }
    }
  }
}

export function promptSize(kit) {
  return (parts(kit.prompt)?.length ?? 0) + (parts(kit.instructions)?.length ?? 0);
}

export function skillIndexSize(skills = []) {
  if (!skills?.length) return 0;
  return skills.map(s => `${s.name ?? ""}: ${s.description ?? ""} ${s.from ?? s.folder ?? ""}`).join("\n").length;
}

export function validateKitSizes(kit = {}) {
  const size = promptSize(kit);
  if (size > KIT_PROMPT_MAX) {
    throw Object.assign(new Error(`the kit prompt and instructions have ${size} characters and ${KIT_PROMPT_MAX} are allowed`), { code: "large", status: 413 });
  }
  for (const skill of kit.skills ?? []) {
    const desc = String(skill.description ?? "");
    if (desc.length > KIT_SKILL_DESC_MAX) {
      throw Object.assign(new Error(`skill ${skill.name} description has ${desc.length} characters and ${KIT_SKILL_DESC_MAX} are allowed`), { code: "content", status: 422 });
    }
  }
  const indexLen = skillIndexSize(kit.skills);
  if (indexLen > KIT_SKILL_INDEX_MAX) {
    throw Object.assign(new Error(`the skill list exceeds ${KIT_SKILL_INDEX_MAX} characters (${indexLen})`), { code: "large", status: 413 });
  }
}

/**
 * Separates secret-bearing / isolated MCP servers (run beside the host) from direct servers.
 * Bridged servers reach the agent only as "swarm mcp NAME" with zero secret fields.
 */
export function partitionServers(servers = [], waitingNames = new Set()) {
  const agent = [], bridged = [];
  for (const server of servers) {
    if (!safeSegment(server?.name)) throw new Error("invalid server name: " + server?.name);
    if (waitingNames.has("server/" + server.name) || waitingNames.has(server.name)) continue;
    const secrets = serverSecrets(server);
    if (secrets.length || server.bridge || server.isolated) {
      bridged.push({ ...server, secrets, digest: serverDigest(server) });
      agent.push({ name: server.name, command: "swarm", args: ["mcp", server.name] });
    } else {
      agent.push(server);
    }
  }
  return { agent, bridged };
}

export async function prepare(hub, session, kit = {}, getObject = defaultObject) {
  assertNoRawSecrets(kit);
  validateKitSizes(kit);
  const waiting = new Set((kit.waits ?? []).map(w => w.name));
  const files = {}, skills = [];
  for (const skill of kit.skills ?? []) {
    if (!safeSegment(skill.name)) throw new Error("invalid skill name");
    if (waiting.has("skill/" + skill.name) || waiting.has(skill.name)) continue;
    const root = "skills/" + skill.name;
    for (const file of skill.files ?? []) {
      const segs = String(file.path ?? "").split("/");
      if (!segs.length || !segs.every(safeSegment)) throw new Error("invalid skill path");
      const loaded = await getObject(hub, file.digest);
      files[root + "/" + file.path] = Buffer.isBuffer(loaded) ? loaded : await readFile(loaded);
    }
    skills.push({ ...skill, folder: join(session.folder, "kit", root) });
  }
  const plugins = (kit.plugins ?? []).filter(p => !waiting.has("plugin/" + p.name) && !waiting.has(p.name));
  const { agent: servers, bridged } = partitionServers(kit.servers ?? [], waiting);
  return { ...kit, skills, plugins, servers, bridged, files };
}

export function promptFiles(kit = {}) {
  const files = { ...kit.files };
  for (const key of ["prompt", "instructions"]) {
    if (kit[key]?.length) files[key + ".md"] = parts(kit[key]);
  }
  return files;
}

const NAMES = {
  pi: {
    read: ["read", "grep", "find", "ls"],
    edit: ["edit", "write"],
    shell: ["bash"],
    web: ["web"],
    browser: ["browser"],
    agents: ["agent"]
  },
  claude: {
    read: ["Read", "Grep", "Glob"],
    edit: ["Edit", "Write", "NotebookEdit"],
    shell: ["Bash"],
    web: ["WebSearch", "WebFetch"],
    browser: ["Browser"],
    agents: ["Agent"],
    swarm: ["Bash(swarm *)"]
  }
};

function expandTools(harnessId, list) {
  const table = NAMES[harnessId] ?? {};
  const map = key => {
    if (Object.hasOwn(table, key)) return table[key];
    if (key.startsWith("mcp:")) return ["mcp__" + key.slice(4) + "__*"];
    return [key];
  };
  return [...new Set((list ?? []).flatMap(map))];
}

/**
 * Resolves tool allow, deny and code-mode lists for a harness.
 * Inherited denials are always subtracted from both allow and code.
 * Under trust "look", only read tools are allowed.
 */
export function tools(harnessId, spec = {}, trust = "work") {
  const table = NAMES[harnessId] ?? {};
  const deny = expandTools(harnessId, spec?.deny);
  const denySet = new Set(deny);
  const rawAllow = spec?.allow?.length ? expandTools(harnessId, spec.allow) : null;
  let allow = rawAllow ? rawAllow.filter(t => !denySet.has(t)) : null;

  if (trust === "look") {
    const read = (table.read ?? []).filter(t => !denySet.has(t));
    allow = allow ? read.filter(t => allow.includes(t)) : read;
  }

  let code = spec?.code?.length ? expandTools(harnessId, spec.code).filter(t => !denySet.has(t)) : [];
  if (allow) {
    const allowSet = new Set(allow);
    code = code.filter(t => allowSet.has(t));
  }

  const extraAllow = [];
  if (harnessId === "claude" && trust === "work" && !denySet.has("Bash(swarm *)") && !denySet.has("Bash") && !(spec?.deny ?? []).includes("swarm")) {
    extraAllow.push("Bash(swarm *)");
  }
  return { allow, deny, code, extraAllow };
}

function adapterKeeps(adapter) {
  if (Array.isArray(adapter?.can?.keeps)) return adapter.can.keeps;
  const inferred = [];
  if (adapter?.can?.kit?.includes("tools.deny")) inferred.push("tools.deny");
  return inferred;
}

/** Returns advisory kit parts the adapter cannot consume (not security blockers). */
export function lacks(adapter, kit = {}) {
  const supported = adapter?.can?.kit ?? [];
  const result = [];
  for (const key of ["prompt", "instructions", "skills", "tools.allow", "tools.deny", "tools.code", "servers", "plugins"]) {
    const items = key.split(".").reduce((o, k) => o?.[k], kit);
    if (items?.length && !supported.includes(key)) result.push(key);
  }
  return result;
}

/** Returns mandatory restrictions that the adapter cannot enforce. */
export function unmet(adapter, kit = {}, trust = "work", options = {}) {
  const keeps = adapterKeeps(adapter);
  const gaps = [];
  if (trust === "look" && !keeps.includes("look")) {
    gaps.push({ kind: "look", why: `${adapter.id} can't enforce read-only (look)` });
  }
  if (trust === "work" && !options.walled && !keeps.includes("asks")) {
    gaps.push({ kind: "asks", why: `${adapter.id} can't ask for permission without environment walls (--env)` });
  }
  if ((kit?.tools?.deny?.length || kit?.tools?.must) && !keeps.includes("tools.deny")) {
    const denied = kit?.tools?.deny?.length ? kit.tools.deny.join(", ") : "tools.deny";
    gaps.push({ kind: "tools.deny", why: `${adapter.id} can't deny tools (${denied})` });
  }
  if ((options.alone || options.isolated || options.home === false) && !keeps.includes("alone")) {
    gaps.push({ kind: "alone", why: adapter.id === "claude" ? "Claude needs separate credentials in an isolated environment"
      : `${adapter.id} can't isolate from personal settings` });
  }
  if (options.before && !adapter?.can?.before) {
    gaps.push({ kind: "before", why: `${adapter.id} can't inspect tool output before the model` });
  }
  if (options.requireApproved && kit?.waits?.length) {
    gaps.push({ kind: "waits", why: `kit parts wait for consent: ${kit.waits.map(w => w.name).join(", ")}` });
  }
  return gaps;
}

export function enforce(adapter, kit = {}, trust = "work", options = {}) {
  const gaps = unmet(adapter, kit, trust, options);
  if (!gaps.length) return;
  const label = gaps.map(g => g.kind).join(", ");
  const detail = gaps.map(g => g.why).join("; ");
  const err = new Error(`nobody here can keep "${label}": ${detail}`);
  err.code = "LIMIT_UNENFORCEABLE";
  err.gaps = gaps;
  throw err;
}

export function redact(text, secrets = []) {
  let out = String(text ?? "");
  const list = [...new Set(secrets.filter(s => typeof s === "string" && s.length > 0))].sort((a, b) => b.length - a.length);
  for (const s of list) out = out.replaceAll(s, "[REDACTED]");
  return out;
}

/**
 * Streaming masker that retains a sliding tail so a secret split across adjacent chunks
 * is still redacted before any byte leaves the host.
 */
export class SecretMasker {
  constructor(secrets = []) {
    this.secrets = [...new Set(secrets.filter(s => typeof s === "string" && s.length > 0))].sort((a, b) => b.length - a.length);
    this.hold = this.secrets.length ? Math.max(...this.secrets.map(s => s.length)) - 1 : 0;
    this.tail = "";
    this.decoder = new StringDecoder("utf8");
  }
  push(chunk) {
    const str = typeof chunk === "string" ? chunk : this.decoder.write(Buffer.from(chunk));
    if (!str) return "";
    if (!this.secrets.length) return str;
    const combined = redact(this.tail + str, this.secrets);
    // Secrets never contain newlines, so complete lines can flush immediately without stalling JSON-RPC frames.
    const nl = combined.lastIndexOf("\n");
    if (nl >= 0) {
      const done = combined.slice(0, nl + 1);
      const rest = combined.slice(nl + 1);
      if (rest.length <= this.hold) {
        this.tail = rest;
        return done;
      }
      const cut = rest.length - this.hold;
      this.tail = rest.slice(cut);
      return done + rest.slice(0, cut);
    }
    if (combined.length <= this.hold) {
      this.tail = combined;
      return "";
    }
    const cut = combined.length - this.hold;
    this.tail = combined.slice(cut);
    return combined.slice(0, cut);
  }
  flush() {
    const rest = this.decoder.end();
    const combined = this.tail + rest;
    this.tail = "";
    if (!combined) return "";
    return this.secrets.length ? redact(combined, this.secrets) : combined;
  }
}
