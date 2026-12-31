import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { redact, secretsFor } from "../modules/env/secret.mjs";
import { approved, definition } from "../modules/check/registry.mjs";
import { digest as hashOf } from "../modules/check/sheet.mjs";

test("S113 mask direct, base64, URL, hex and chunk boundaries before any evidence leaves the node", () => {
  const value = "sample +✓/text";
  const raw = Buffer.from(value);
  const mixed = Buffer.from([value, raw.toString("base64"), encodeURIComponent(value), raw.toString("hex"), raw.toString("hex").toUpperCase()].join(" "));
  for (let index = 0; index <= mixed.length; index++) {
    const mask = redact({ TEST: value });
    const out = Buffer.concat([mask.push(mixed.subarray(0, index)), mask.push(mixed.subarray(index)), mask.end()]);
    assert.equal(out.toString(), Array(5).fill("«TEST»").join(" "));
  }
  const mask = redact({ TEST: value });
  assert.deepEqual(mask.file(Buffer.from([0xff, ...raw, 0x00])), Buffer.from([0xff, ...Buffer.from("«TEST»"), 0x00]));
});

test("S113 reject arbitrary commands, unapproved, tainted, shared and unconfined execution before looking up any value", async () => {
  let seen = 0;
  const hub = { person: "local", tables: {
    repo: { get: () => ({ zone: "work", trunk_state: "green", trunk_tip: "commit" }) },
    checks: { get: () => ({ zone: "work", command: "run tests", digest: "check digest", state: "on", env: "env/:check@1", allowed: "lead" }) }
  }, modules: { member: { getSecret: async (hub, request) => {
    seen++;
    assert.equal(request.secretName, "TEST");
    return "example";
  } } } };
  const allowed = { person: "local", zone: "work", check: 4, command: "run tests", digest: "check digest", repo: "project", commit: "commit", origin: null };
  const env = { id: "env/:check@1", secrets: ["TEST"], net: "none" };
  for (const patch of [{ check: null }, { origin: 0 }, { person: "other" }, { digest: "" }, { commit: null }, { commit: "other" }, { command: "arbitrary" }, { digest: "unapproved" }]) {
    await assert.rejects(secretsFor(hub, { ...allowed, ...patch }, env), /secret/);
  }
  await assert.rejects(secretsFor(hub, allowed, { ...env, net: "all" }), /secret/);
  assert.equal(seen, 0);
  assert.deepEqual(await secretsFor(hub, allowed, env), { TEST: "example" });
});

test("S54 the enrolled owner verifies a remote trial on the home before any local lookup", async () => {
  const spec = { person: "alice", zone: "core", check: 4, version: 2, proof: 7, command: "verify",
    repo: "core/library", commit: "good", digest: "approved", origin: null, shared: false };
  const env = { id: "env/:clean@1", net: "none", secrets: ["TEST"] };
  const input = { ...spec, env: env.id };
  let reads = 0, checked = 0;
  const h = { live: { node: { device: "alice.desk" } }, tables: { node_line: { get: () => ({ person: "alice" }) } },
    modules: { member: {
      async checkUse(_, attempt) {
        checked++;
        if (attempt.commit !== spec.commit) throw Error("not the approved commit");
        assert.deepEqual(attempt, input);
        return { zone: spec.zone, for: "check/C4", digest: spec.digest };
      },
      async getSecret(_, request) {
        reads++;
        assert.deepEqual(request, { ...input, secretName: "TEST" });
        return "example";
      }
    } } };
  for (const patch of [{ shared: true }, { person: "user" }, { origin: 1 }])
    await assert.rejects(secretsFor(h, { ...spec, ...patch }, env), /owner/);
  assert.equal(checked, 0);
  await assert.rejects(secretsFor(h, { ...spec, commit: "old" }, env), /approved commit/);
  assert.equal(reads, 0);
  assert.deepEqual(await secretsFor(h, spec, env), { TEST: "example" });
  assert.equal(reads, 1);
});

test("S54 S113 allow secrets on an approved new check only during its active trial proof", async () => {
  let seen = 0;
  const row = { id: 4, zone: "work", name: "deploy", version: 1, command: "run tests", read: "check/:exit@1",
    digest: "check digest", state: "new", env: "env/:check@1", times: 1, needs: {}, turn: "land" };
  row.allowed = { digest: hashOf(definition(row)) };
  const proofs = new Map([
    [10, { id: 10, kind: "trial", zone: "work", about: "check/4", ended: null }],
    [11, { id: 11, kind: "look", zone: "work", about: "check/4", ended: null }],
    [12, { id: 12, kind: "trial", zone: "work", about: "check/4", ended: 123 }],
    [13, { id: 13, kind: "trial", zone: "work", about: "check/5", ended: null }],
    [14, { id: 14, kind: "trial", zone: "other", about: "check/4", ended: null }],
  ]);
  const hub = { person: "local", tables: {
    repo: { get: () => ({ zone: "work", trunk_state: "green", trunk_tip: "commit" }) },
    checks: { get: id => id === 4 ? row : null },
    proof: { get: id => proofs.get(id) }
  }, modules: {
    check: { approved },
    member: { getSecret: async () => { seen++; return "secret-val"; } }
  } };
  const spec = { person: "local", zone: "work", check: 4, version: 1, command: "run tests", digest: "check digest", repo: "project", commit: "commit", origin: null };
  const env = { id: "env/:check@1", secrets: ["TEST"], net: "none" };
  for (const patch of [{ proof: null }, { proof: 11 }, { proof: 12 }, { proof: 13 }, { proof: 14 }, { version: 2 }]) {
    await assert.rejects(secretsFor(hub, { ...spec, ...patch }, env), /secret/);
  }
  assert.equal(seen, 0);
  assert.deepEqual(await secretsFor(hub, { ...spec, proof: 10 }, env), { TEST: "secret-val" });
  assert.equal(seen, 1);
  row.command = "tampered";
  await assert.rejects(secretsFor(hub, { ...spec, proof: 10, command: "tampered" }, env), /secret/);
  assert.equal(seen, 1);
});

test("W1.1 S54 allow secrets for approved pending-edit trials on on/new checks and reject stale or non-trial uses", async () => {
  for (const state of ["on", "new"]) {
    let seen = 0;
    const v1 = { id: 4, zone: "work", name: "deploy", version: 1, command: "run v1", read: "check/:exit@1",
      digest: "digest-v1", state, env: "env/:sec@1", times: 1, needs: {}, turn: "land" };
    const v2 = { ...definition(v1), version: 2, command: "run v2", digest: "digest-v2" };
    const row = { ...v1, allowed: state === "on" ? { digest: hashOf(definition(v1)) } : null,
      pending: { base: hashOf(definition(v1)), definition: v2, proposal: hashOf(v2), allowed: { digest: hashOf(v2), grant: "g-2" }, waiting: null } };
    const proofs = new Map([
      [20, { id: 20, kind: "trial", zone: "work", about: "check/4", ended: null }],
      [21, { id: 21, kind: "look", zone: "work", about: "check/4", ended: null }],
    ]);
    const hub = { person: "local", tables: {
      repo: { get: () => ({ zone: "work", trunk_state: "green", trunk_tip: "commit1" }) },
      checks: { get: id => id === 4 ? row : null },
      proof: { get: id => proofs.get(id) }
    }, modules: {
      check: { approved },
      member: { getSecret: async () => { seen++; return "secret-val"; } }
    } };
    const spec = { person: "local", zone: "work", check: 4, version: 2, proof: 20,
      command: "run v2", digest: "digest-v2", repo: "project", commit: "commit1", origin: null };
    const env = { id: "env/:sec@1", secrets: ["TOKEN"], net: "none" };
    assert.deepEqual(await secretsFor(hub, spec, env), { TOKEN: "secret-val" });
    assert.equal(seen, 1);
    await assert.rejects(secretsFor(hub, { ...spec, proof: 21 }, env), /secret/);
    row.pending.base = "stale-base";
    await assert.rejects(secretsFor(hub, spec, env), /secret/);
    assert.equal(seen, 1);
  }
});

test("S113 secretsFor verifies canonical definition approval on active checks and rejects tampered allowed digest", async () => {
  let seen = 0;
  const row = { id: 4, zone: "work", name: "deploy", version: 1, command: "run tests", read: "check/:exit@1",
    digest: "check-digest", state: "on", env: "env/:check@1", times: 1, needs: {}, turn: "land" };
  row.allowed = { digest: hashOf(definition(row)) };
  const hub = { person: "local", tables: {
    repo: { get: () => ({ zone: "work", trunk_state: "green", trunk_tip: "commit1" }) },
    checks: { get: id => id === 4 ? row : null },
    proof: { get: () => ({ id: 30, kind: "look", zone: "work", about: "check/4", ended: null }) }
  }, modules: {
    check: { approved },
    member: { getSecret: async () => { seen++; return "secret-val"; } }
  } };
  const spec = { person: "local", zone: "work", check: 4, version: 1, proof: 30,
    command: "run tests", digest: "check-digest", repo: "project", commit: "commit1", origin: null };
  const env = { id: "env/:check@1", secrets: ["API_TOKEN"], net: "none" };
  assert.deepEqual(await secretsFor(hub, spec, env), { API_TOKEN: "secret-val" });
  assert.equal(seen, 1);
  row.allowed = { digest: "sha256:tampered" };
  await assert.rejects(secretsFor(hub, spec, env), /secret requires the approved command and exact trusted commit/);
  assert.equal(seen, 1);
  row.allowed = { digest: hashOf(definition(row)) };
  row.covers = ["evil/"];
  await assert.rejects(secretsFor(hub, spec, env), /secret requires the approved command and exact trusted commit/);
  assert.equal(seen, 1);
});

test("S113 redact masks RFC 3986 URL punctuation and keeps stdout/stderr chunk tails independent", () => {
  const value = "sk-live-S113-Secret!/=";
  const rfc = encodeURIComponent(value).replace(/!/g, "%21");
  const rfcLower = rfc.replace(/%[A-F0-9]{2}/g, p => p.toLowerCase());
  const outMask = redact({ API_TOKEN: value });
  const errMask = redact({ API_TOKEN: value });
  const out1 = outMask.push(Buffer.from("SPLIT=" + value.slice(0, 10)));
  const err1 = errMask.push(Buffer.from("ERR=" + value + " " + rfc + " " + rfcLower));
  const out2 = outMask.push(Buffer.from(value.slice(10) + "\n"));
  const outAll = Buffer.concat([out1, out2, outMask.end()]).toString();
  const errAll = Buffer.concat([err1, errMask.end()]).toString();
  assert.equal(outAll, "SPLIT=«API_TOKEN»\n");
  assert.equal(errAll, "ERR=«API_TOKEN» «API_TOKEN» «API_TOKEN»");
});

test("S113 (#36940 M2) redact masks wrapped base64/base64url (64/76-col, CRLF, indented, trailing-LF), JSON-escaped, and newline/whitespace-split secrets across chunk boundaries", async () => {
  const { execFileSync } = await import("node:child_process");
  const { existsSync } = await import("node:fs");
  const secret = "Kx9" + "aB3$zP".repeat(30) + "EndZ9";
  const b64 = Buffer.from(secret).toString("base64");
  const b64url = Buffer.from(secret).toString("base64url");
  const wrap = (str, width, sep = "\n") => str.match(new RegExp(".{1," + width + "}", "g")).join(sep);

  const maskAll = (values, text, chunkSize = 0) => {
    const r = redact(values);
    const buf = Buffer.from(text);
    if (!chunkSize) return Buffer.concat([r.push(buf), r.end()]).toString();
    const parts = [];
    for (let i = 0; i < buf.length; i += chunkSize) parts.push(r.push(buf.subarray(i, i + chunkSize)));
    parts.push(r.end());
    return Buffer.concat(parts).toString();
  };

  // 64-col (openssl base64) and 76-col (GNU/Python base64) LF/CRLF/indented wrapped base64 & base64url
  const wrap64 = wrap(b64, 64, "\n") + "\n";
  const wrap76 = wrap(b64, 76, "\r\n") + "\r\n";
  const wrapUrlIndented = wrap(b64url, 40, "\n  ");
  for (const [label, sample] of [["64-col", wrap64], ["76-col CRLF", wrap76], ["indented base64url", wrapUrlIndented]]) {
    for (const step of [0, 1, 7, 31, 64]) {
      const out = maskAll({ API_TOKEN: secret }, "PRE:" + sample + ":POST", step);
      assert.equal(out.includes("«API_TOKEN»"), true, label + " step=" + step);
      assert.equal(out.startsWith("PRE:«API_TOKEN»"), true, label + " prefix step=" + step);
      assert.equal(out.endsWith(":POST"), true, label + " suffix step=" + step);
      assert.equal(out.includes(b64.slice(0, 16)), false, label + " leaked start step=" + step);
      assert.equal(out.includes(b64.slice(-16)), false, label + " leaked end step=" + step);
    }
  }

  // Real openssl base64 if present on host
  if (existsSync("/usr/bin/openssl")) {
    const opensslWrapped = execFileSync("/usr/bin/openssl", ["base64"], { input: Buffer.from(secret) }).toString();
    const outOpenssl = maskAll({ API_TOKEN: secret }, opensslWrapped, 19);
    assert.equal(outOpenssl, "«API_TOKEN»\n");
  }

  // printenv-style trailing newline base64 on non-multiple-of-3 secret length
  const oddSecret = "TokOddLength_1234567890!"; // 24? make 25 bytes (25 % 3 === 1)
  const odd25 = oddSecret + "Z";
  const printenvB64 = wrap(Buffer.from(odd25 + "\n").toString("base64"), 16, "\n");
  assert.equal(maskAll({ ODD: odd25 }, printenvB64, 5), "«ODD»");

  // JSON-escaped secrets (quotes, backslashes, newlines, non-ASCII, and Python-style \uXXXX)
  const uni = 'Tok_"quoted"\\back\\nline-✓-998877';
  const jsonLine = JSON.stringify({ token: uni, ok: "keep me" });
  const outJson = maskAll({ API_TOKEN: uni }, jsonLine, 11);
  assert.equal(outJson, '{"token":"«API_TOKEN»","ok":"keep me"}');
  const pyAsciiJson = JSON.stringify(uni).replace("✓", "\\u2713");
  assert.equal(maskAll({ API_TOKEN: uni }, pyAsciiJson), '"«API_TOKEN»"');

  // Newline-split and whitespace-split raw secrets (>= 12 chars), plus streaming chunk boundaries
  const half = Math.floor(secret.length / 2);
  const splitNl = "before " + secret.slice(0, half) + "\n" + secret.slice(half) + " after";
  const splitWs = "before " + secret.slice(0, 10) + "\r\n   " + secret.slice(10, 40) + " " + secret.slice(40) + " after";
  for (const step of [0, 1, 13, 64]) {
    assert.equal(maskAll({ API_TOKEN: secret }, splitNl, step), "before «API_TOKEN» after");
    assert.equal(maskAll({ API_TOKEN: secret }, splitWs, step), "before «API_TOKEN» after");
  }

  // Normal text without the secret remains completely untouched
  const normal = "normal log line 1\n  normal log line 2 with base64 SGVsbG8gV29ybGQh\r\nend";
  assert.equal(maskAll({ API_TOKEN: secret, UNI: uni }, normal, 9), normal);
});

test("S113 (#36988) redact catches JSON-escaped, deeply indented and URL-encoded wrapped secrets", () => {
  const maskAll = (values, text, step = 0) => {
    const r = redact(values), buf = Buffer.from(text);
    if (!step) return Buffer.concat([r.push(buf), r.end()]).toString();
    const parts = [];
    for (let i = 0; i < buf.length; i += step) parts.push(r.push(buf.subarray(i, i + step)));
    parts.push(r.end());
    return Buffer.concat(parts).toString();
  };
  const secret = "Kx9" + "aB3$zP".repeat(8) + "EndZ9";
  const b64 = Buffer.from(secret).toString("base64");
  const wrap = (str, width, sep, indent = "") => str.match(new RegExp(".{1," + width + "}", "g")).map((line, i) => (i ? indent : "") + line).join(sep);
  const runs = [
    ["76-col CRLF", wrap(b64, 76, "\r\n")],
    ["20-space indent", wrap(b64, 40, "\n", " ".repeat(20))],
    ["32-space indent", wrap(b64, 40, "\n", " ".repeat(32))],
    ["36-space indent", wrap(b64, 40, "\n", " ".repeat(36))],
    ["JSON-escaped wrap", JSON.stringify({ log: wrap(b64, 64, "\n") })],
    ["double JSON-escaped wrap", JSON.stringify({ a: { b: { c: { d: JSON.stringify({ log: wrap(b64, 64, "\n") }) } } } })],
    ["irregular whitespace", b64.slice(0, 30) + "\n\t   " + b64.slice(30, 70) + " \r\n" + b64.slice(70)],
    ["URL-encoded wrap", encodeURIComponent(wrap(b64, 64, "\n"))],
    ["wrapped hex", wrap(Buffer.from(secret).toString("hex"), 24, "\n", " ".repeat(32))]
  ];
  for (const [label, sample] of runs) {
    for (const step of [0, 17]) {
      const out = maskAll({ API_TOKEN: secret }, "PRE:" + sample + ":POST", step);
      assert.ok(out.includes("«API_TOKEN»"), label + " step=" + step);
      assert.ok(!out.includes(b64.slice(0, 12)) && !out.includes(b64.slice(-12)), label + " leaked base64 step=" + step);
      assert.ok(!out.includes(Buffer.from(secret).toString("hex").slice(0, 16)), label + " leaked hex step=" + step);
    }
  }
});

