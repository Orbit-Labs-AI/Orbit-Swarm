import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "../core/release.mjs";
import { problemOf } from "../core/answer.mjs";
import { STATE } from "../core/paths.mjs";

const SERVICE = "orbit-swarm";
const NAME_RE = /^[a-zA-Z0-9._:-]{1,64}$/;
const DAY_MS = 24 * 3600_000;
const HOUR_MS = 3600_000;

export const PROVIDERS = Object.freeze({
  anthropic: {
    url: "https://api.anthropic.com",
    modelsPath: "/v1/models",
    env: "ANTHROPIC_API_KEY",
    headers: key => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
    modelProvider: true
  },
  openai: {
    url: "https://api.openai.com",
    modelsPath: "/v1/models",
    env: "OPENAI_API_KEY",
    headers: key => ({ authorization: "Bearer " + key }),
    modelProvider: true
  },
  google: {
    url: "https://generativelanguage.googleapis.com",
    modelsPath: "/v1beta/models",
    env: "GEMINI_API_KEY",
    headers: key => ({ "x-goog-api-key": key }),
    modelProvider: true
  },
  gemini: {
    url: "https://generativelanguage.googleapis.com",
    modelsPath: "/v1beta/models",
    env: "GEMINI_API_KEY",
    headers: key => ({ "x-goog-api-key": key }),
    modelProvider: true
  },
  deepseek: {
    url: "https://api.deepseek.com",
    modelsPath: "/v1/models",
    env: "DEEPSEEK_API_KEY",
    headers: key => ({ authorization: "Bearer " + key }),
    modelProvider: true
  },
  openrouter: {
    url: "https://openrouter.ai/api",
    modelsPath: "/v1/models",
    env: "OPENROUTER_API_KEY",
    headers: key => ({ authorization: "Bearer " + key }),
    modelProvider: true
  },
  xai: {
    url: "https://api.x.ai",
    modelsPath: "/v1/models",
    env: "XAI_API_KEY",
    headers: key => ({ authorization: "Bearer " + key }),
    modelProvider: true
  },
  moonshot: {
    url: "https://api.moonshot.ai",
    modelsPath: "/v1/models",
    env: "MOONSHOT_API_KEY",
    headers: key => ({ authorization: "Bearer " + key }),
    modelProvider: true
  },
  kimi: {
    url: "https://api.moonshot.ai",
    modelsPath: "/v1/models",
    env: "MOONSHOT_API_KEY",
    headers: key => ({ authorization: "Bearer " + key }),
    modelProvider: true
  },
  minimax: {
    url: "https://api.minimaxi.chat",
    modelsPath: "/v1/models",
    env: "MINIMAX_API_KEY",
    headers: key => ({ authorization: "Bearer " + key }),
    modelProvider: true
  }
});

const resolveStateDir = ({ stateDir, root } = {}) => stateDir ?? (root ? path.join(root, "state") : STATE);

export function providerInfo(provider) {
  const id = String(provider ?? "").trim().toLowerCase();
  if (!id || !NAME_RE.test(id)) throw problemOf("usage", "invalid provider name");
  const known = Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : null;
  if (known) return { id, ...known };
  return {
    id,
    url: null,
    modelsPath: "/v1/models",
    env: id.toUpperCase().replace(/[^A-Z0-9]+/g, "_") + "_API_KEY",
    headers: key => ({ authorization: "Bearer " + key }),
    modelProvider: false
  };
}

export function validateName(name) {
  if (typeof name !== "string" || !NAME_RE.test(name)) {
    throw problemOf("usage", "{why}", { why: "invalid key name; use letters, digits, '.', '_', ':' or '-'" });
  }
  return name;
}

export function validateValue(value) {
  if (typeof value !== "string") throw problemOf("usage", "{why}", { why: "key value must be a string" });
  const clean = value.replace(/[\r\n]+$/, "");
  if (!clean.trim() || /[\x00-\x1f\x7f]/.test(clean)) throw problemOf("usage", "{why}", { why: "The key value is empty or contains control characters. Use one line. For Git signing, select a key in the SSH agent." });
  return clean;
}

function scrub(text, secret) {
  if (!secret || !text) return String(text ?? "");
  return String(text).replaceAll(secret, "[REDACTED]");
}

function runTool(cmd, args, { input, timeout = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const error = new Error(stderr?.trim() || err.message);
        error.code = err.code;
        error.status = err.code;
        return reject(error);
      }
      resolve({ out: stdout, err: stderr });
    });
    if (input != null) {
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    }
  });
}

function keychainUnavailable(message = "the system's keychain is locked or missing; add --store file to keep the key in a file only you can read", next) {
  const err = problemOf("state", "{why}", { why: message }, next ? { next } : {});
  Object.defineProperty(err, "code", { value: "KEYCHAIN_UNAVAILABLE", configurable: true, enumerable: true });
  return err;
}

function isKeychainFailure(error) {
  const msg = String(error?.message ?? "") + " " + String(error?.code ?? "");
  return /ENOENT|locked|interaction is not allowed|could not be found|no default keychain|cannot autolaunch|cannot spawn a message bus|object does not exist at path|no such interface|org[./]freedesktop[./]secrets|org\.freedesktop\.dbus\.error/i.test(msg);
}

/** macOS security -i accepts commands on stdin so secrets never appear in process argv. */
export function macosKeychain(run = runTool, service = SERVICE) {
  return {
    kind: "keychain",
    async set(name, value) {
      validateName(name);
      const hex = Buffer.from(value, "utf8").toString("hex");
      const line = `add-generic-password -U -s "${service}" -a "${name}" -X ${hex}\n`;
      try {
        await run("security", ["-i"], { input: line });
      } catch (err) {
        if (isKeychainFailure(err)) throw keychainUnavailable();
        throw new Error(scrub(err.message, value));
      }
    },
    async get(name) {
      validateName(name);
      try {
        const { out } = await run("security", ["find-generic-password", "-s", service, "-a", name, "-w"]);
        const trimmed = out.replace(/[\r\n]+$/, "");
        return trimmed || undefined;
      } catch (err) {
        if (/could not be found|SecKeychainSearchCopyNext|44\b/i.test(err.message)) return undefined;
        if (isKeychainFailure(err)) throw keychainUnavailable();
        throw err;
      }
    },
    async drop(name) {
      validateName(name);
      try {
        await run("security", ["delete-generic-password", "-s", service, "-a", name]);
        return true;
      } catch (err) {
        if (/could not be found|44\b/i.test(err.message)) return false;
        if (isKeychainFailure(err)) throw keychainUnavailable();
        throw err;
      }
    }
  };
}

/** Linux secret-tool reads the secret value from stdin, keeping argv clean. */
export function linuxSecretService(run = runTool, service = SERVICE) {
  return {
    kind: "keychain",
    async set(name, value) {
      validateName(name);
      try {
        await run("secret-tool", ["store", "--label=Orbit Swarm key: " + name, "service", service, "account", name], { input: value });
      } catch (err) {
        if (isKeychainFailure(err)) throw keychainUnavailable();
        throw new Error(scrub(err.message, value));
      }
    },
    async get(name) {
      validateName(name);
      try {
        const { out } = await run("secret-tool", ["lookup", "service", service, "account", name]);
        const trimmed = out.replace(/[\r\n]+$/, "");
        return trimmed || undefined;
      } catch (err) {
        if (err.code === 1 && !isKeychainFailure(err)) return undefined;
        if (isKeychainFailure(err)) throw keychainUnavailable();
        throw err;
      }
    },
    async drop(name) {
      validateName(name);
      try {
        await run("secret-tool", ["clear", "service", service, "account", name]);
        return true;
      } catch (err) {
        if (isKeychainFailure(err)) throw keychainUnavailable();
        return false;
      }
    }
  };
}

export function fileKeyStore(file = path.join(STATE, "keys.json")) {
  function readAll() {
    if (!fs.existsSync(file)) return {};
    const stat = fs.statSync(file);
    if ((stat.mode & 0o077) !== 0) {
      throw problemOf("state", "key file permissions are too open; expected mode 0600", { next: "swarm doctor --install --fix" });
    }
    return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  const writeAll = map => writeJsonAtomic(file, map);

  return {
    kind: "file",
    file,
    async set(name, value) {
      validateName(name);
      const map = readAll();
      map[name] = value;
      writeAll(map);
    },
    async get(name) {
      validateName(name);
      const map = readAll();
      return Object.hasOwn(map, name) ? map[name] : undefined;
    },
    async drop(name) {
      validateName(name);
      const map = readAll();
      if (!Object.hasOwn(map, name)) return false;
      delete map[name];
      writeAll(map);
      return true;
    }
  };
}

export function defaultBackend(store = "keychain", options = {}) {
  const dir = resolveStateDir(options);
  if (store === "file") return fileKeyStore(options.keysFile ?? path.join(dir, "keys.json"));
  if (store !== "keychain") throw problemOf("usage", "unknown key store: {store} (expected keychain or file)", { store });
  const platform = options.platform ?? process.platform;
  if (platform === "darwin") return macosKeychain(options.run);
  if (platform === "linux") return linuxSecretService(options.run);
  throw keychainUnavailable();
}

export function jsonMetaStore(file = path.join(STATE, "keys-meta.json")) {
  const read = () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const write = data => writeJsonAtomic(file, data);
  return {
    put(row) {
      const data = read();
      data[row.name] = row;
      write(data);
    },
    get(name) {
      const data = read();
      return Object.hasOwn(data, name) ? data[name] : null;
    },
    all() {
      return Object.values(read()).sort((a, b) => a.name.localeCompare(b.name));
    },
    drop(name) {
      const data = read();
      const had = Object.hasOwn(data, name);
      if (had) { delete data[name]; write(data); }
      return had;
    }
  };
}

export function normalizeBaseUrl(rawUrl) {
  let parsed;
  try { parsed = new URL(rawUrl); } catch { throw problemOf("usage", "provider URL must use http or https"); }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw problemOf("usage", "provider URL must use http or https");
  }
  return parsed.toString().replace(/\/+$/, "");
}

function parseModelsBody(body) {
  const items = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  return items.map(m => m?.id ?? m?.name).filter(Boolean);
}

export async function validateKey({
  provider,
  value,
  key: keyValue,
  url = null,
  unchecked = false,
  fetchImpl,
  fetchFn,
  signal
}) {
  const info = providerInfo(provider);
  const secret = validateValue(value ?? keyValue);
  const customService = !info.modelProvider || Boolean(url && normalizeBaseUrl(url) !== info.url);
  if (unchecked) {
    if (!customService) {
      return {
        ok: false,
        verified: false,
        status: null,
        error: `--unchecked is only for custom services without a list endpoint; ${info.id} must validate before storage`
      };
    }
    return { ok: true, verified: false, models: [], status: null, until: null };
  }
  const base = url ? normalizeBaseUrl(url) : info.url;
  if (!base) {
    return {
      ok: false,
      verified: false,
      noEndpoint: true,
      status: null,
      error: "custom service has no model list endpoint; pass --unchecked to store without validation",
      why: "custom service has no model list endpoint; pass --unchecked to store without validation"
    };
  }
  const doFetch = fetchImpl ?? fetchFn ?? globalThis.fetch;
  const target = base.endsWith(info.modelsPath) ? base : base + info.modelsPath;
  let response;
  try {
    response = await doFetch(target, { method: "GET", headers: info.headers(secret), signal });
  } catch (err) {
    const msg = "could not reach provider to validate key: " + scrub(err.message, secret);
    return { ok: false, verified: false, status: null, error: msg, why: msg };
  }
  if (response.status === 401 || response.status === 403) {
    const msg = `the provider refused this key (${response.status}); nothing was stored`;
    return { ok: false, verified: false, refused: true, status: response.status, error: msg, why: msg };
  }
  if (response.status === 404 || response.status === 405) {
    const msg = `endpoint returned ${response.status}; if this custom service has no model list, add --unchecked`;
    return { ok: false, verified: false, noEndpoint: true, status: response.status, error: msg, why: msg };
  }
  if (!response.ok) {
    const msg = `provider validation failed (${response.status}); nothing was stored`;
    return { ok: false, verified: false, status: response.status, error: msg, why: msg };
  }
  let models = [];
  if (typeof response.json === "function") {
    try { models = parseModelsBody(await response.json()); } catch {}
  }
  const untilHeader = response.headers?.get?.("x-api-key-expires-at") ?? response.headers?.get?.("x-key-expires-at");
  const parsedUntil = untilHeader ? Date.parse(untilHeader) : NaN;
  return {
    ok: true,
    verified: true,
    models,
    status: response.status,
    until: Number.isFinite(parsedUntil) ? parsedUntil : null
  };
}

export async function addKey({
  root,
  provider,
  name,
  value,
  key: keyValue,
  url = null,
  store = "keychain",
  unchecked = false,
  env = null,
  until = null,
  now = Date.now(),
  metadataStore,
  backend,
  fetchImpl,
  fetchFn,
  stateDir,
  signal
}) {
  const rawProvider = String(provider ?? "").trim();
  const info = providerInfo(rawProvider);
  const keyName = validateName(name ?? (info.modelProvider ? info.id : rawProvider));
  const secret = validateValue(value ?? keyValue);
  const normalizedUrl = url ? normalizeBaseUrl(url) : info.url;
  const dir = resolveStateDir({ stateDir, root });

  const validation = await validateKey({
    provider: info.id,
    value: secret,
    url: normalizedUrl,
    unchecked,
    fetchImpl: fetchImpl ?? fetchFn,
    signal
  });
  if (!validation.ok) {
    const code = validation.refused ? "auth" : unchecked || validation.noEndpoint ? "usage" : "away";
    throw problemOf(code, "{why}", { why: validation.error });
  }

  const secretBackend = backend ?? defaultBackend(store, { stateDir: dir });
  const meta = metadataStore ?? jsonMetaStore(path.join(dir, "keys-meta.json"));
  try {
    await secretBackend.set(keyName, secret);
  } catch (err) {
    if (err?.code === "KEYCHAIN_UNAVAILABLE") throw keychainUnavailable(err.message, `swarm key add ${keyName} --store file`);
    throw err;
  }

  const row = {
    name: keyName,
    provider: info.id,
    url: normalizedUrl,
    store: secretBackend.kind ?? store,
    env: env ?? info.env,
    added: now,
    checked: validation.verified ? now : null,
    until: until ?? validation.until ?? null,
    why: validation.verified ? null : "stored unchecked"
  };
  meta.put(row);
  return { ...row, ok: true, verified: validation.verified, models: validation.models ?? [], service: !info.modelProvider };
}

export function listKeys({ root, metadataStore, stateDir, now = Date.now() } = {}) {
  const dir = resolveStateDir({ stateDir, root });
  const meta = metadataStore ?? jsonMetaStore(path.join(dir, "keys-meta.json"));
  return meta.all().map(row => {
    const info = providerInfo(row.provider);
    return {
      name: row.name,
      provider: row.provider,
      url: row.url ?? null,
      store: row.store,
      env: row.env ?? info.env,
      added: row.added,
      ageMs: Math.max(0, now - row.added),
      checked: row.checked ?? null,
      verified: row.checked != null,
      until: row.until ?? null,
      why: row.why ?? null,
      service: !info.modelProvider
    };
  });
}

function findMetaRow(meta, name) {
  const exact = meta.get(name);
  if (exact) return { row: exact, ambiguous: false };
  const lower = name.toLowerCase();
  const matches = meta.all().filter(row => row.name.toLowerCase() === lower);
  if (matches.length > 1) return { row: null, ambiguous: true };
  return { row: matches[0] ?? null, ambiguous: false };
}

export async function getKey(nameOrOpts, maybeOpts = {}) {
  const isObj = nameOrOpts && typeof nameOrOpts === "object";
  const name = isObj ? nameOrOpts.name : nameOrOpts;
  const opts = isObj ? nameOrOpts : maybeOpts;
  validateName(name);
  const dir = resolveStateDir(opts);
  const meta = opts.metadataStore ?? jsonMetaStore(path.join(dir, "keys-meta.json"));
  const { row, ambiguous } = findMetaRow(meta, name);
  if (ambiguous) return undefined;
  const lookupName = row?.name ?? name;
  const store = row?.store ?? opts.store ?? "keychain";
  const secretBackend = opts.backend ?? defaultBackend(store, { stateDir: dir });
  const found = await secretBackend.get(lookupName);
  if (found !== undefined || lookupName !== name) return found;
  const lower = name.toLowerCase();
  return lower !== name ? secretBackend.get(lower) : undefined;
}

export async function dropKey(nameOrOpts, maybeOpts = {}) {
  const isObj = nameOrOpts && typeof nameOrOpts === "object";
  const name = isObj ? nameOrOpts.name : nameOrOpts;
  const opts = isObj ? nameOrOpts : maybeOpts;
  validateName(name);
  const dir = resolveStateDir(opts);
  const meta = opts.metadataStore ?? jsonMetaStore(path.join(dir, "keys-meta.json"));
  const row = meta.get(name);
  const store = row?.store ?? opts.store ?? "keychain";
  const secretBackend = opts.backend ?? defaultBackend(store, { stateDir: dir });
  const removedSecret = await secretBackend.drop(name);
  const removedMeta = meta.drop(name);
  return { ok: true, name, removed: removedSecret || removedMeta };
}

export async function removeBoardKeys({ root, stateDir, metadataStore, backend } = {}) {
  const dir = resolveStateDir({ stateDir, root });
  const meta = metadataStore ?? jsonMetaStore(path.join(dir, "keys-meta.json"));
  const rows = meta.all();
  const removed = [];
  for (const row of rows) {
    const secretBackend = backend ?? defaultBackend(row.store, { stateDir: dir });
    await secretBackend.drop(row.name);
    meta.drop(row.name);
    removed.push(row.name);
  }
  const keysFile = path.join(dir, "keys.json");
  const metaFile = path.join(dir, "keys-meta.json");
  if (fs.existsSync(keysFile)) fs.rmSync(keysFile, { force: true });
  if (fs.existsSync(metaFile)) fs.rmSync(metaFile, { force: true });
  return { ok: true, removed };
}

export async function keyEnvFor({ root, stateDir, name, provider, metadataStore, backend } = {}) {
  validateName(name);
  const dir = resolveStateDir({ stateDir, root });
  const meta = metadataStore ?? jsonMetaStore(path.join(dir, "keys-meta.json"));
  const row = meta.get(name);
  if (!row) throw new Error(`unknown key: ${name}`);
  if (provider && (row.provider !== provider || !row.checked || !keyExpiryState(row).usable ||
      row.url !== providerInfo(provider).url || row.env !== providerInfo(provider).env))
    throw new Error("no verified key for this provider");
  const secretBackend = backend ?? defaultBackend(row.store, { stateDir: dir });
  const secret = await secretBackend.get(name);
  if (!secret) throw new Error(`key ${name} has no stored secret value`);
  const info = providerInfo(row.provider);
  const envName = row.env ?? info.env;
  return { [envName]: secret };
}

/** S37: notify 3 days before expiry; stop assigning new sessions within 1 hour of expiry. */
export function keyExpiryState(row, now = Date.now()) {
  if (row?.until == null) return { status: "ok", warn: false, usable: true, remainingMs: null };
  const remainingMs = row.until - now;
  if (remainingMs <= 0) return { status: "expired", warn: true, usable: false, remainingMs };
  if (remainingMs <= HOUR_MS) return { status: "ending", warn: true, usable: false, remainingMs };
  if (remainingMs <= 3 * DAY_MS) return { status: "soon", warn: true, usable: true, remainingMs };
  return { status: "ok", warn: false, usable: true, remainingMs };
}

export async function readSecretFromStream(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return validateValue(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Read only Claude Code's own macOS Keychain OAuth access token outside the sandbox so
 * sandboxed macOS agents never receive com.apple.SecurityServer or ~/Library/Keychains access.
 */
export function claudeOAuthEnv(configDir = null, { exec = execFileSync } = {}) {
  if (process.platform !== "darwin") return {};
  const service = configDir
    ? "Claude Code-credentials-" + createHash("sha256").update(configDir).digest("hex").slice(0, 8)
    : "Claude Code-credentials";
  try {
    const raw = exec("/usr/bin/security", ["find-generic-password", "-s", service, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000
    }).trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    const token = parsed?.claudeAiOauth?.accessToken;
    return typeof token === "string" && token.trim() ? { CLAUDE_CODE_OAUTH_TOKEN: token.trim() } : {};
  } catch {
    return {};
  }
}

export const key = getKey;
