import { definition } from "../check/registry.mjs";
import { digest as checkDigest } from "../check/sheet.mjs";

const reserved = /^(?:DYLD_|LD_|BASH_ENV$|ENV$|SHELLOPTS$|IFS$|PATH$|HOME$|TMPDIR$|NODE_OPTIONS$|SWARM_|DOCKER_|CONTAINER_|XDG_|DBUS_)/;
export function variable(name) {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name) || reserved.test(name)) throw Error("invalid secret or environment variable");
}

export async function secretsFor(hub, spec, env) {
  const { person, zone, check, digest, commit, origin } = spec;
  if (!env.secrets?.length) return {};
  const member = hub.modules.member;
  const enrolled = hub.live?.node;
  const owner = enrolled ? hub.tables.node_line.get(1)?.person : hub.person ?? "user";
  if (!check || !digest || !zone || !commit || origin !== null || spec.shared || !owner || person !== owner
    || env.net === "all" || !member?.getSecret) throw Error("secret use requires an approved check on its owner's machine");
  const input = { person, zone, check, digest, commit, origin, proof: spec.proof, version: spec.version,
    repo: spec.repo, command: spec.command, env: env.id, shared: !!spec.shared };
  if (enrolled) {
    const target = await member.checkUse(hub, input);
    if (target.for !== "check/C" + check || target.zone !== zone || target.digest !== digest)
      throw Error("secret use does not match the current check");
  } else {
    const repo = hub.tables.repo?.get(spec.repo);
    const row = hub.tables.checks?.get(check);
    const proof = spec.proof != null ? hub.tables.proof?.get(spec.proof) : null;
    const activeTrial = proof?.kind === "trial" && proof.zone === zone && proof.ended == null && proof.about === "check/" + check;
    const pending = activeTrial && row && !["off", "ahead"].includes(row.state) && row.pending && !row.pending.waiting &&
      spec.version != null && spec.version !== row.version && row.pending.definition?.version === spec.version &&
      row.pending.base === checkDigest(definition(row)) ? row.pending : null;
    const target = pending ? pending.definition : row;
    const grant = pending ? pending.allowed : row?.allowed;
    const candidate = { check: row?.id ?? check, version: spec.version ?? target?.version, digest, command: spec.command };
    const trial = activeTrial && (pending || row?.state === "new") &&
      hub.modules.check?.approved?.(hub, proof, candidate);
    const verifiedOn = row?.state === "on" && !pending &&
      (!hub.modules.check?.approved || typeof grant !== "object" || hub.modules.check.approved(hub, { zone, kind: "real" }, candidate));
    if (repo?.zone !== zone || repo.trunk_state !== "green" || repo.trunk_tip !== commit ||
      row?.zone !== zone || (!verifiedOn && !trial) || (pending && !trial) || !grant || target?.digest !== digest ||
      target?.command !== spec.command || target?.env !== env.id) throw Error("secret requires the approved command and exact trusted commit");
  }
  const values = {};
  for (const secretName of env.secrets) {
    variable(secretName);
    const value = await member.getSecret(hub, { ...input, secretName });
    if (typeof value !== "string" || !value || value.includes("\0") || Buffer.byteLength(value) > 8192) throw Error("secret unavailable");
    values[secretName] = value;
  }
  return values;
}


function forms(value) {
  const bytes = Buffer.from(value), hex = bytes.toString("hex"), url = encodeURIComponent(value);
  const b64 = bytes.toString("base64"), b64url = bytes.toString("base64url");
  const rfc3986 = url.replace(/[!'()*]/g, ch => "%" + ch.charCodeAt(0).toString(16).toUpperCase());
  const json = JSON.stringify(value).slice(1, -1);
  const jsonAscii = json.replace(/[^\x20-\x7e]/g, ch => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
  const exact = new Set([value, json, jsonAscii, b64, b64url, url, url.replaceAll("%20", "+"),
    url.replace(/%[A-F0-9]{2}/g, part => part.toLowerCase()), rfc3986, rfc3986.replace(/%[A-F0-9]{2}/g, part => part.toLowerCase()),
    hex, hex.toUpperCase()]);
  const wrapped = new Set();
  const encoded = form => [encodeURIComponent(form), encodeURIComponent(form).replace(/%[A-F0-9]{2}/g, part => part.toLowerCase())];
  if (b64.length >= 8) for (const form of [b64, ...encoded(b64)]) wrapped.add(form);
  if (b64url.length >= 8) for (const form of [b64url, ...encoded(b64url)]) wrapped.add(form);
  if (hex.length >= 8) for (const form of [hex, hex.toUpperCase()]) wrapped.add(form);
  const b64Unpadded = b64.replace(/=+$/, "");
  if (b64Unpadded.length >= 8) {
    exact.add(b64Unpadded);
    wrapped.add(b64Unpadded);
    for (const form of encoded(b64Unpadded)) wrapped.add(form);
  }
  if (bytes.length >= 6) {
    const withNl = Buffer.from(value + "\n");
    for (const form of [withNl.toString("base64"), withNl.toString("base64url"), hex, hex.toUpperCase()]) {
      exact.add(form);
      wrapped.add(form);
    }
  }
  if (bytes.length >= 12) {
    wrapped.add(value);
    if (Buffer.byteLength(json) >= 12) wrapped.add(json);
  }
  return { exact, wrapped };
}

const isWrap = b => b === 0x0a || b === 0x0d || b === 0x20 || b === 0x09 || b === 0x0c || b === 0x0b;
const isWrapCode = n => n === 0x20 || n === 0x09 || n === 0x0a || n === 0x0d;
const percentWrap = /^(?:0[9aAdD]|20|0[bBcC])$/;

function skipWrapped(data, i, limit) {
  const start = i;
  while (i < data.length && i - start < limit) {
    const b = data[i];
    if (isWrap(b)) { i++; continue; }
    if (b === 0x5c) {
      let k = i;
      while (k < data.length && data[k] === 0x5c) k++;
      const c = data[k];
      if (c === 0x6e || c === 0x72 || c === 0x74 || c === 0x66 || c === 0x62) { i = k + 1; continue; }
      if (c === 0x75 && k + 4 < data.length) {
        const hex = Buffer.from(data.subarray(k + 1, k + 5)).toString("ascii");
        if (/^[0-9a-fA-F]{4}$/.test(hex) && isWrapCode(parseInt(hex, 16))) { i = k + 5; continue; }
      }
    }
    if (b === 0x25 && i + 2 < data.length) {
      const pair = Buffer.from(data.subarray(i + 1, i + 3)).toString("ascii");
      if (percentWrap.test(pair)) { i += 3; continue; }
    }
    break;
  }
  return i > start ? i : start;
}

function matchWrapped(data, start, needle, maxExtra) {
  if (data[start] !== needle[0]) return -1;
  let i = start + 1, j = 1, extra = 0;
  while (j < needle.length) {
    if (i >= data.length) return -1;
    if (data[i] === needle[j]) { i++; j++; continue; }
    const skipped = skipWrapped(data, i, maxExtra - extra);
    if (skipped === i) return -1;
    extra += skipped - i;
    i = skipped;
    if (i >= data.length || data[i] !== needle[j]) return -1;
    i++;
    j++;
  }
  return i - start;
}

function findWrapped(data, at, end, pattern) {
  const { text: needle, maxExtra } = pattern;
  let pos = at;
  while (pos < end) {
    const idx = data.indexOf(needle[0], pos);
    if (idx < 0 || idx >= end) return null;
    if (data.length - idx < needle.length) return null;
    const len = matchWrapped(data, idx, needle, maxExtra);
    if (len > 0) return { index: idx, length: len };
    pos = idx + 1;
  }
  return null;
}

export function redact(values) {
  const patterns = [];
  for (const [name, value] of Object.entries(values)) {
    const mask = Buffer.from("«" + name + "»");
    const { exact, wrapped } = forms(value);
    for (const form of exact) {
      const text = Buffer.from(form);
      if (!text.length) continue;
      patterns.push({ text, mask, wrapped: false, maxSpan: text.length });
    }
    for (const form of wrapped) {
      const text = Buffer.from(form);
      if (text.length < 2) continue;
      const maxExtra = Math.min(16384, Math.max(512, text.length * 2));
      patterns.push({ text, mask, wrapped: true, maxExtra, maxSpan: text.length + maxExtra });
    }
  }
  patterns.sort((a, b) => b.text.length - a.text.length || Number(a.wrapped) - Number(b.wrapped));
  const keep = patterns.reduce((max, p) => Math.max(max, p.maxSpan), 1) - 1;
  let tail = Buffer.alloc(0);
  // Keep every possible incomplete match on this node, including across pipe reads and wrapped lines.
  function replace(data, end) {
    const parts = [];
    let at = 0;
    while (at < end) {
      let next = end, hit, hitLen = 0;
      for (const pattern of patterns) {
        if (!pattern.wrapped) {
          const index = data.indexOf(pattern.text, at);
          if (index >= at && (index < next || index === next && pattern.text.length > hitLen)) {
            next = index;
            hitLen = pattern.text.length;
            hit = pattern;
          }
        } else {
          const found = findWrapped(data, at, Math.min(end, next + 1), pattern);
          if (found && (found.index < next || found.index === next && found.length > hitLen)) {
            next = found.index;
            hitLen = found.length;
            hit = pattern;
          }
        }
      }
      parts.push(data.subarray(at, next));
      if (!hit) { at = end; break; }
      parts.push(hit.mask);
      at = next + hitLen;
    }
    return { clean: Buffer.concat(parts), rest: data.subarray(at) };
  }
  return {
    push(chunk) {
      if (!patterns.length) return chunk;
      const data = Buffer.concat([tail, chunk]);
      const { clean, rest } = replace(data, data.length - keep);
      tail = rest;
      return clean;
    },
    file(data) { return patterns.length ? replace(data, data.length).clean : data; },
    end() { const rest = tail; tail = Buffer.alloc(0); return this.file(rest); }
  };
}
