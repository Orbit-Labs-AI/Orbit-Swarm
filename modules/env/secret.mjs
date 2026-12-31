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
  const rfc3986 = url.replace(/[!'()*]/g, ch => "%" + ch.charCodeAt(0).toString(16).toUpperCase());
  return new Set([value, bytes.toString("base64"), bytes.toString("base64url"), url, url.replaceAll("%20", "+"),
    url.replace(/%[A-F0-9]{2}/g, part => part.toLowerCase()), rfc3986, rfc3986.replace(/%[A-F0-9]{2}/g, part => part.toLowerCase()),
    hex, hex.toUpperCase()]);
}

export function redact(values) {
  const patterns = Object.entries(values).flatMap(([name, value]) => [...forms(value)].map(form => ({
    text: Buffer.from(form), mask: Buffer.from("«" + name + "»")
  }))).sort((a, b) => b.text.length - a.text.length);
  const keep = (patterns[0]?.text.length ?? 1) - 1;
  let tail = Buffer.alloc(0);
  // Keep every possible incomplete match on this node, including across pipe reads.
  function replace(data, end) {
    const parts = [];
    let at = 0;
    while (at < end) {
      let next = end, hit;
      for (const pattern of patterns) {
        const index = data.indexOf(pattern.text, at);
        if (index >= at && index < next) { next = index; hit = pattern; }
      }
      parts.push(data.subarray(at, next));
      if (!hit) { at = end; break; }
      parts.push(hit.mask);
      at = next + hit.text.length;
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
