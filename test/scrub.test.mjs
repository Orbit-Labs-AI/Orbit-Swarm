import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CODE } from "../core/paths.mjs";
import {
  mask, boundEvidence, parseFrame, sanitizeStack, extractSite,
  reportSignature, twoSigDigits, floorPow2, buildReport, validateReport, REPORT_REGISTRY
} from "../core/scrub.mjs";

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test("F3 mask replaces known secrets via mask.also longest-first and cleans up", t => {
  t.after(() => mask.clear());
  const dropShort = mask.also("SHORT", "secret-val");
  const dropLong = mask.also("LONG", "secret-val-extended-99");
  const out = mask("a=secret-val-extended-99 b=secret-val c=" + encodeURIComponent("secret-val-extended-99"));
  assert.equal(out, "a=<secret LONG> b=<secret SHORT> c=<secret LONG>");
  dropLong();
  assert.equal(mask("secret-val-extended-99"), "<secret SHORT>-extended-99");
  dropShort();
  assert.equal(mask("secret-val"), "secret-val");
});

test("F3 (#36940 L1) mask.also redacts base64, base64url, and hex forms and releases them cleanly", t => {
  t.after(() => mask.clear());
  const customKey = "M4K3Y_9f8e7d6c5b4a3210ZzYyXx";
  const raw = Buffer.from(customKey);
  const b64 = raw.toString("base64");
  const b64url = raw.toString("base64url");
  const hex = raw.toString("hex");
  const un = mask.also("CUSTOM", customKey);
  assert.equal(mask(`raw=${customKey} b64=${b64} url=${b64url} hex=${hex} HEX=${hex.toUpperCase()}`),
    "raw=<secret CUSTOM> b64=<secret CUSTOM> url=<secret CUSTOM> hex=<secret CUSTOM> HEX=<secret CUSTOM>");
  un();
  assert.equal(mask(b64), b64);
  assert.equal(mask(hex), hex);
});

test("F3 releasing one registration does not unmask a value still held by another", t => {
  t.after(() => mask.clear());
  const value = "private shared sample";
  const first = mask.also("first", value), second = mask.also("second", value);
  second();
  assert.equal(mask(value), "<secret first>");
  assert.equal(mask(encodeURIComponent(value)), "<secret first>");
  first();
  assert.equal(mask(value), value);
});

test("F3 streams never emit an unmarked suffix of a long credential or private-key block", () => {
  const text = "sk-ant-" + "q".repeat(1000) + " ok\n-----BEGIN PRIVATE KEY-----\n" +
    "w".repeat(256) + "\n-----END PRIVATE KEY-----\nlast";
  const stream = mask.stream({ holdback: 32, pemMax: 80 });
  let result = "";
  for (let i = 0; i < text.length; i += 27) result += stream.push(text.slice(i, i + 27));
  assert.equal(result + stream.flush(), mask(text));
});

test("F3 mask scrubs provider tokens, keys, JWTs, PEM blocks, URLs and key-value secrets", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV";
  const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA12345\n-----END RSA PRIVATE KEY-----";
  const input = [
    "ant=sk-ant-api03-abcdef1234567890",
    "gh=ghp_1234567890abcdef1234",
    "pat=github_pat_11AAAAAA_BBBBBBBBBBBB",
    "aws=AKIAIOSFODNN7EXAMPLE",
    "gcp=AIzaSyA1234567890abcdefghijk",
    "jwt=" + jwt,
    "url=https://admin:s3cr3tP4ss@db.example.com/app?api_key=myKeyValue12345",
    "Authorization: Bearer tok_9876543210abcdef",
    '{"password": "my-password-99", "ok": "hello world"}',
    pem
  ].join("\n");
  const out = mask(input);
  for (const leaked of [
    "abcdef1234567890", "1234567890abcdef", "11AAAAAA", "AKIAIOSFODNN7EXAMPLE",
    "AIzaSyA1234567890", "SflKxwRJSMeKKF2", "s3cr3tP4ss", "myKeyValue12345",
    "tok_9876543210abcdef", "my-password-99", "MIIEpAIBAAKCAQEA12345"
  ]) {
    assert.ok(!out.includes(leaked), "leaked: " + leaked);
  }
  assert.ok(out.includes('"ok": "hello world"'));
  assert.ok(out.includes("https://admin:<secret password>@db.example.com/app"));
  assert.equal(mask(out), out, "mask must be idempotent");
  assert.equal(mask(undefined), undefined);
  assert.equal(mask(null), null);
});

test("F3 mask.find reports locations without exposing secret values", t => {
  t.after(() => mask.clear());
  mask.also("STRIPE", "rk_custom_secret_xyz123");
  const text = "ok line\nconfig: ghp_abcdef1234567890\nval=rk_custom_secret_xyz123";
  const hits = mask.find(text);
  assert.equal(hits.length, 2);
  assert.deepEqual(hits.map(h => [h.kind, h.line]), [["token", 2], ["known", 3]]);
  assert.equal(hits[1].name, "STRIPE");
  assert.ok(!JSON.stringify(hits).includes("abcdef1234567890"));
  assert.ok(!JSON.stringify(hits).includes("rk_custom_secret_xyz123"));
});

test("F3 mask.deep masks nested objects, arrays, Errors and handles cycles without mutation", t => {
  t.after(() => mask.clear());
  mask.also("API", "top-secret-token-77");
  const original = { a: "seen top-secret-token-77", password: "plain-value", nested: [{ note: "ghp_1234567890abcdef" }] };
  original.self = original;
  const scrubbed = mask.deep(original);
  assert.equal(original.password, "plain-value");
  assert.equal(scrubbed.a, "seen <secret API>");
  assert.equal(scrubbed.password, "<secret>");
  assert.equal(scrubbed.nested[0].note, "<secret token>");
  assert.equal(scrubbed.self, "<circular>");
});

test("F3 mask.stream catches known secrets, patterns and PEM blocks split across chunks", t => {
  t.after(() => mask.clear());
  mask.also("DB_TOKEN", "very-secret-split-token-42");
  const text = "hello very-secret-split-token-42 and Authorization: Bearer tok_abcdef1234567890 and ghp_998877665544332211 " + "padding ".repeat(12) + "\n-----BEGIN PRIVATE KEY-----\nABCDEF123456\n-----END PRIVATE KEY-----\ndone";
  for (const step of [1, 3, 7, 19, 64]) {
    const s = mask.stream({ holdback: 40 });
    let out = "";
    for (let i = 0; i < text.length; i += step) out += s.push(text.slice(i, i + step));
    out += s.flush();
    assert.ok(!out.includes("very-secret-split-token-42"), "known leaked at chunk " + step);
    assert.ok(!out.includes("998877665544332211"), "token leaked at chunk " + step);
    assert.ok(!out.includes("tok_abcdef1234567890"), "bearer leaked at chunk " + step);
    assert.ok(!out.includes("ABCDEF123456"), "pem leaked at chunk " + step);
    assert.ok(out.includes("<secret DB_TOKEN>"));
    assert.ok(out.includes("<secret token>"));
    assert.ok(out.includes("<secret private-key>"));
  }
});

test("F3 boundEvidence masks before truncating and preserves UTF-8 boundaries within 64 KiB", () => {
  const unit = "中文🚀"; // 10 UTF-8 bytes per unit
  const headPart = "secret=sk-ant-1234567890abcdef " + unit.repeat(2500);
  const middle = "X".repeat(30000);
  const tailPart = unit.repeat(5500) + " tail-token=ghp_abcdef1234567890";
  const res = boundEvidence(headPart + middle + tailPart);
  assert.equal(res.truncated, true);
  assert.ok(res.bytes <= 64 * 1024, "bytes must be <= 64 KiB, got " + res.bytes);
  assert.ok(!res.text.includes("\uFFFD"), "must never split UTF-8 codepoints");
  assert.ok(!res.text.includes("1234567890abcdef"));
  assert.ok(!res.text.includes("abcdef1234567890"));
  assert.ok(res.text.includes("<secret token>"));
  assert.ok(res.text.includes("… (truncated) …"));
  assert.ok(res.masked.includes("<secret token>") && !res.masked.includes("1234567890abcdef"));
});

test("F3 reportSignature ignores line numbers and outside frames and uses up to three shipped frames", () => {
  const stackA = [
    "    at apply (file:///srv/app/core/ledger.mjs:212:7)",
    "    at externalLib (/tmp/custom/plugin.mjs:44:2)",
    "    at receive (file:///Users/alice/app/core/ledger.mjs:88:3)",
    "    at run (file:///Users/alice/app/core/hub.mjs:12:1)",
    "    at extra (file:///Users/alice/app/core/main.mjs:99:1)"
  ];
  const stackB = [
    "    at apply (file:///opt/swarm/core/ledger.mjs:999:1)",
    "    at receive (file:///opt/swarm/core/ledger.mjs:101:9)",
    "    at run (file:///opt/swarm/core/hub.mjs:500:5)",
    "    at other (file:///opt/swarm/modules/trouble.mjs:10:1)"
  ];
  assert.equal(reportSignature("TypeError", null, stackA), reportSignature("TypeError", null, stackB));
  assert.notEqual(reportSignature("TypeError", null, stackA), reportSignature("RangeError", null, stackA));
  assert.equal(extractSite(stackA).site, "core/ledger.mjs#apply");
  assert.deepEqual(sanitizeStack(stackA), [
    "core/ledger.mjs:212 apply",
    "<outside>",
    "core/ledger.mjs:88 receive",
    "core/hub.mjs:12 run",
    "core/main.mjs:99 extra"
  ]);
});

test("G3 buildReport constructs from typed fields only and leaks zero planted public-word private prose", () => {
  const secretSentence = "The board met in secret to plan the merger with Project Falcon";
  const crash = {
    version: "0.1.0",
    system: "darwin-arm64",
    node: "v26.15.1",
    end: "error",
    day: "2026-12-31",
    error: {
      name: "TypeError",
      code: null,
      message: "Cannot read properties of undefined (reading 'zone') — " + secretSentence + " sk-ant-secret999999",
      stack: [
        "TypeError: " + secretSentence,
        "    at apply (file:///srv/private-person/secret-repo/core/ledger.mjs:212:7)",
        "    at receive (file:///srv/private-person/secret-repo/core/ledger.mjs:88:3)",
        "    at userCode (file:///srv/private-person/Project-Falcon/index.mjs:12:4)"
      ].join("\n")
    },
    step: "job repo.land",
    steps: ["task on task.done", "due message.close", "custom arbitrary user text " + secretSentence, "job repo.land"],
    times: 3,
    hours: 24,
    up: 24,
    memory: { rss: 412, heap: 184 },
    handles: { file: 212, socket: 38, secretHandle: 99 },
    database: { megabytes: 643, check: "ok", lost: false },
    size: { agents: 20, tasks: 5000, hubs: 3, members: 0 },
    after: ["update 0.0.9", "setting repairShare", "setting secretKey=abc", secretSentence],
    how: "repair",
    remedy: secretSentence,
    attachment: "raw bytes",
    log: [secretSentence]
  };
  const report = buildReport(crash);
  const serialized = JSON.stringify(report);
  for (const word of ["merger", "Falcon", "private-person", "secret-repo", "sk-ant", "remedy", "attachment"]) {
    assert.ok(!serialized.includes(word), "report leaked: " + word);
  }
  assert.equal(report.error.template, "property.unavailable");
  assert.deepEqual(report.stack, ["core/ledger.mjs:212 apply", "core/ledger.mjs:88 receive", "<outside>"]);
  assert.deepEqual(report.steps, ["task on task.done", "due message.close", "job repo.land"]);
  assert.deepEqual(report.memory, { rss: 410, heap: 180 });
  assert.deepEqual(report.handles, { file: 210, socket: 38 });
  assert.deepEqual(report.size, { agents: 16, tasks: 4096, hubs: 2, members: 0 });
  assert.deepEqual(report.after, ["update 0.0.9", "setting repairShare"]);
  assert.deepEqual(validateReport(report), { ok: true, report });

  assert.throws(() => buildReport({ ...crash, scope: "private" }), /private or isolated/);
  assert.throws(() => buildReport({ ...crash, isolated: true }), /private or isolated/);
  assert.throws(() => buildReport({ ...crash, scope: "private:T7" }), /private or isolated/);
});

test("G3 validateReport rejects unknown fields, attachments, unregistered paths/templates and bad rounding", () => {
  const valid = buildReport({
    version: "0.1.0", system: "macos-arm64", node: "26.15.1", day: "2026-12-31",
    end: "error", error: { name: "TypeError", message: "Cannot read properties of undefined (reading 'x')" },
    stack: ["core/ledger.mjs:212 apply"], step: "job repo.land", steps: ["job repo.land"],
    times: 3, hours: 24, up: 24, size: { agents: 16, tasks: 64, hubs: 2, members: 0 }
  });
  assert.equal(validateReport({ ...valid, attachment: "nope" }).ok, false);
  assert.equal(validateReport({ ...valid, error: { ...valid.error, message: "prose" } }).ok, false);
  assert.equal(validateReport({ ...valid, error: { ...valid.error, template: "custom.prose" } }).ok, false);
  assert.equal(validateReport({ ...valid, stack: ["/srv/x/custom.mjs:1 fn"] }).ok, false);
  assert.equal(validateReport({ ...valid, step: "verb task.add --secret foo" }).ok, false);
  assert.equal(validateReport({ ...valid, step: "verb task.secret_client_name" }).ok, false);
  assert.equal(validateReport({ ...valid, step: "task on private_project_x" }).ok, false);
  assert.equal(validateReport({ ...valid, steps: ["job repo.land", "verb task.unregistered_probe"] }).ok, false);
  assert.equal(validateReport({ ...valid, size: { agents: 15, tasks: 64, hubs: 2, members: 0 } }).ok, false);
  assert.equal(validateReport({ ...valid, memory: { rss: 412, heap: 180 } }).ok, false);
  assert.equal(validateReport({ ...valid, after: ["setting unknownCustom"] }).ok, false);
  assert.equal(validateReport({ ...valid, sign: "000000000000" }).ok, false);
});

test("F3 random property tests (fixed seed) for twoSigDigits, floorPow2 and mask idempotency", () => {
  const next = rng(20261231);
  for (let i = 0; i < 200; i++) {
    const n = Math.floor(next() * 1_000_000);
    const sig = twoSigDigits(n);
    assert.equal(twoSigDigits(sig), sig);
    assert.ok(sig >= 0);
    const p2 = floorPow2(n);
    assert.ok(p2 === 0 || (p2 & (p2 - 1)) === 0);
    assert.ok(p2 <= n && (n < 1 || p2 * 2 > n));
  }
  const pieces = [
    "plain text ", "sk-ant-1234567890 ", "ghp_abcdef123456 ", "password=foo ", "token: bar ",
    "https://u:p@h.test/x?sig=abcdef12 ", "中文🚀 ", "Bearer abcdefgh12345 ", "<secret X> "
  ];
  for (let i = 0; i < 100; i++) {
    let s = "";
    for (let j = 0; j < 8; j++) s += pieces[Math.floor(next() * pieces.length)];
    const once = mask(s);
    assert.equal(mask(once), once);
  }
  assert.ok(REPORT_REGISTRY.files.includes("core/scrub.mjs"));
});

test("F3 mask.stream preserves multi-byte UTF-8 characters split across Buffer chunks and extractSite recognizes shipped core files", () => {
  const words = "任务已完成 — secret sk-ant-abcdef1234567890";
  const b = Buffer.from(words, "utf8");
  const s = mask.stream();
  let out = "";
  for (let i = 0; i < b.length; i += 2) out += s.push(b.subarray(i, i + 2));
  out += s.flush();
  assert.equal(out, "任务已完成 — secret <secret token>");
  assert.equal(extractSite(["core/release.mjs:156 parseSemver"])?.site, "core/release.mjs#parseSemver");
  // Ordinary numeric token counts stay intact; Chinese secret labels and private key assignments are masked cleanly
  const harmless = "本月 Token: 2400。密钥轮换仍待确认。";
  assert.equal(mask(harmless), harmless);
  assert.deepEqual(mask.find(harmless), []);
  assert.equal(mask("private key: example-only"), "private key: <secret>");
  assert.equal(mask("访问令牌：tok_zh_998877。请勿外传"), "访问令牌：<secret>。请勿外传");
  assert.equal(mask("密钥: my-zh-secret，已轮换"), "密钥: <secret>，已轮换");
  assert.equal(mask("密码=hunter99！"), "密码=<secret>！");
  // Swarm vault paths like secret:/decisions/ are addresses, not secrets; real secret fields still mask.
  const viewJson = JSON.stringify({ from: ["core:/decisions/", "secret:/decisions/", "token:/notes/a.md"] });
  assert.equal(mask(viewJson), viewJson);
  assert.deepEqual(mask.find(viewJson), []);
  assert.equal(mask("secret: my-real-secret"), "secret: <secret>");
  assert.equal(mask("secret=my-real-secret"), "secret=<secret>");
  assert.equal(mask('{"secret": "/raw-key"}'), '{"secret": "<secret>"}');
  assert.equal(mask("secret:my-real-secret"), "secret:<secret>");
});

test("F3 core/report-registry.json files covers every shipped JS/MJS product file with no stale entries", () => {
  const registered = new Set(REPORT_REGISTRY.files);
  const roots = ["bin", "core", "harness", "host", "modules", "surface", "web"];
  const missing = [];
  const walk = dir => {
    const full = path.join(CODE, dir);
    if (!fs.existsSync(full)) return;
    for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
      const rel = dir + "/" + entry.name;
      if (entry.isDirectory()) walk(rel);
      else if ((rel === "bin/swarm" || rel.endsWith(".mjs") || rel.endsWith(".js")) && !registered.has(rel)) {
        missing.push(rel);
      }
    }
  };
  for (const dir of roots) walk(dir);
  const stale = REPORT_REGISTRY.files.filter(rel => !fs.existsSync(path.join(CODE, rel)));
  assert.deepEqual(missing.sort(), [], "shipped product files missing from core/report-registry.json");
  assert.deepEqual(stale, [], "stale non-existent files listed in core/report-registry.json");
  assert.equal(extractSite(["surface/command.mjs:42 run"])?.site, "surface/command.mjs#run");
  assert.equal(extractSite(["web/app.js:18 boot"])?.site, "web/app.js#boot");
});

test("F3 (#36988) mask.also masks wrapped base64, hex, JSON-escaped and URL-encoded forms", t => {
  t.after(() => mask.clear());
  const value = "Kx9" + "aB3$zP".repeat(8) + "EndZ9";
  const b64 = Buffer.from(value).toString("base64");
  const hex = Buffer.from(value).toString("hex");
  const wrap = (str, width, sep, indent = "") => str.match(new RegExp(".{1," + width + "}", "g")).map((line, i) => (i ? indent : "") + line).join(sep);
  const un = mask.also("CUSTOM", value);
  const wrapped = wrap(b64, 64, "\n");
  assert.equal(mask("log=" + wrapped + " end"), "log=<secret CUSTOM> end");
  assert.equal(mask("log=" + wrap(b64, 40, "\n", " ".repeat(36)) + " end"), "log=<secret CUSTOM> end");
  assert.equal(mask(JSON.stringify({ log: wrapped })), '{"log":"<secret CUSTOM>"}');
  assert.equal(mask("log=" + wrap(hex, 32, "\n") + " end"), "log=<secret CUSTOM> end");
  assert.equal(mask("log=" + encodeURIComponent(wrapped) + " end"), "log=<secret CUSTOM> end");
  assert.equal(mask.find("pre " + wrapped + " post").map(h => h.kind).join(), "known");
  un();
  assert.equal(mask(wrapped), wrapped);
});

