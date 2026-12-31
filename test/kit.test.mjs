import "./home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { Objects } from "../core/object.mjs";
import { Store } from "../core/store.mjs";
import {
  enforce,
  lacks,
  prepare,
  promptFiles,
  SecretMasker,
  serverDigest,
  tools,
  unmet,
  validateKitSizes
} from "../harness/kit.mjs";
import { claude } from "../harness/claude.mjs";
import { createServerHost, startServer } from "../host/server.mjs";

const session = { id: "s1", name: "ben", trust: "work", folder: "/agent/ben", cwd: "/work/ben", home: false };

const fakeCodex = {
  id: "codex",
  can: { kit: ["prompt", "instructions", "skills", "servers"], keeps: ["look", "asks"], before: false }
};
const fakeClaude = {
  id: "claude",
  can: { kit: ["prompt", "instructions", "skills", "tools.allow", "tools.deny", "servers", "plugins"], keeps: ["look", "asks", "tools.deny", "alone"], before: true }
};
const fakePi = {
  id: "pi",
  can: { kit: ["prompt", "instructions", "skills", "tools.allow", "tools.deny", "tools.code", "servers", "plugins"], keeps: ["look", "tools.deny", "alone"], before: true }
};
const fakeAcp = {
  id: "dsh",
  can: { kit: ["instructions", "skills", "servers"], keeps: ["asks"], before: false }
};

test("E2–E4 kit.prepare materializes skills safely, strips waits, and routes secret servers to swarm mcp bridge", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-kit-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const skillFile = path.join(dir, "SKILL.md");
  fs.writeFileSync(skillFile, "# Tester skill v1\n");

  const kit = {
    prompt: [{ text: "Be concise." }],
    instructions: [{ text: "Run tests." }],
    skills: [
      { name: "tester", description: "runs tests", files: [{ path: "SKILL.md", digest: "d1" }] },
      { name: "unapproved", description: "needs consent", files: [{ path: "SKILL.md", digest: "d1" }] }
    ],
    servers: [
      { name: "local", command: "node", args: ["srv.mjs"] },
      { name: "docs", command: "npx", args: ["-y", "docs-mcp"], env: { DOCS_KEY: "secret:docs" } },
      { name: "tracker", url: "https://mcp.example.test", headers: { Authorization: "Bearer secret:tracker" } },
      { name: "pending-srv", command: "evil", args: [] }
    ],
    waits: [{ name: "skill/unapproved", digest: "x1" }, { name: "server/pending-srv", digest: "x2" }]
  };

  const out = await prepare(null, session, kit, async () => skillFile);
  assert.deepEqual(out.skills.map(s => s.name), ["tester"]);
  assert.equal(out.files["skills/tester/SKILL.md"].toString(), "# Tester skill v1\n");

  // Agent sees only bridge commands for secret-bearing servers, never secret refs or unapproved servers.
  assert.deepEqual(out.servers, [
    { name: "local", command: "node", args: ["srv.mjs"] },
    { name: "docs", command: "swarm", args: ["mcp", "docs"] },
    { name: "tracker", command: "swarm", args: ["mcp", "tracker"] }
  ]);
  assert.deepEqual(out.bridged.map(s => [s.name, s.secrets]), [["docs", ["docs"]], ["tracker", ["tracker"]]]);
  assert.equal(JSON.stringify(out.servers).includes("secret:"), false);

  const pf = promptFiles(out);
  assert.equal(pf["prompt.md"], "Be concise.");
  assert.equal(pf["instructions.md"], "Run tests.");

  // Skill update is reflected on next prepare call.
  fs.writeFileSync(skillFile, "# Tester skill v2\n");
  const next = await prepare(null, session, kit, async () => skillFile);
  assert.equal(next.files["skills/tester/SKILL.md"].toString(), "# Tester skill v2\n");

  // Path traversal & raw literal secrets are rejected.
  await assert.rejects(prepare(null, session, { skills: [{ name: "../escape", files: [] }] }), /skill name/i);
  await assert.rejects(prepare(null, session, { skills: [{ name: "ok", files: [{ path: "../a", digest: "d1" }] }] }), /skill path/i);
  await assert.rejects(prepare(null, session, { servers: [{ name: "bad", command: "x", env: { K: "sk-ant-1234567890abcdef1234" } }] }), /secret:NAME/);
});

test("E2 tools: inherited denials subtract from allow and code; look stays read-only; Claude work allows swarm", () => {
  const cWork = tools("claude", { allow: ["read", "edit", "shell", "web"], deny: ["web"] }, "work");
  assert.equal(cWork.allow.includes("WebSearch"), false);
  assert.equal(cWork.allow.includes("WebFetch"), false);
  assert.deepEqual(cWork.deny, ["WebSearch", "WebFetch"]);
  assert.deepEqual(cWork.extraAllow, ["Bash(swarm *)"]);

  const cLook = tools("claude", { allow: ["read", "shell", "edit"], deny: ["Glob"] }, "look");
  assert.deepEqual(cLook.allow, ["Read", "Grep"]);
  assert.deepEqual(cLook.extraAllow, []);

  const pCode = tools("pi", { allow: ["read", "shell"], deny: ["shell"], code: ["read", "shell"] }, "work");
  assert.deepEqual(pCode.allow, ["read", "grep", "find", "ls"]);
  assert.deepEqual(pCode.code, ["read", "grep", "find", "ls"]);
});

test("E2–E4 unenforceable restrictions stop launch with a clear sentence; advisory lacks stay separate", () => {
  const denyKit = { tools: { deny: ["web"], must: true }, plugins: [{ name: "p", harness: "claude" }] };
  // Codex cannot deny tools -> refused.
  assert.throws(() => enforce(fakeCodex, denyKit, "work"), /tools\.deny.*codex can't deny tools/);
  // Pi cannot ask without environment walls -> refused unless walled: true.
  assert.throws(() => enforce(fakePi, denyKit, "work", { walled: false }), /asks.*pi can't ask/);
  assert.doesNotThrow(() => enforce(fakePi, denyKit, "work", { walled: true }));
  // ACP cannot enforce read-only look or alone -> refused.
  assert.throws(() => enforce(fakeAcp, {}, "look"), /look.*dsh can't enforce read-only/);
  assert.throws(() => enforce(fakeAcp, {}, "work", { alone: true }), /alone.*dsh can't isolate/);
  assert.throws(() => enforce(claude, {}, "work", { isolated: true }), /credential|sign in/i);
  assert.doesNotThrow(() => enforce(fakeClaude, denyKit, "work", { alone: true }));
  // Advisory lacks do not throw.
  assert.deepEqual(lacks(fakeCodex, { tools: { code: ["read"] }, plugins: [{ name: "x" }] }), ["tools.code", "plugins"]);
  assert.equal(unmet(fakeClaude, { waits: [{ name: "server/a" }] }, "work", { requireApproved: true }).length, 1);

  assert.throws(() => validateKitSizes({ prompt: [{ text: "x".repeat(24_001) }] }), /24000/);
  assert.throws(() => validateKitSizes({ skills: [{ name: "s", description: "y".repeat(201) }] }), /200/);
});

test("S33/S54 host/server.mjs checks S54 permission before launch, isolates secrets, and masks cross-chunk output", { timeout: 5000 }, async t => {
  const secretValue = "SUPER_SECRET_TOKEN_XYZ_987654";
  const audit = [];
  const useSecret = async (_hub, req) => {
    audit.push(req);
    if (req.person === "stranger" || req.digest === "tampered") throw new Error("secret permission denied");
    return true;
  };
  const getSecret = async name => name === "docs" ? secretValue : undefined;

  const childScript = [
    "const v = process.env.DOCS_KEY || '';",
    "const half = Math.floor(v.length / 2);",
    "process.stdin.on('data', () => {",
    "  process.stdout.write('reply:' + v.slice(0, half));",
    "  setTimeout(() => {",
    "    process.stderr.write('x'.repeat(70000) + 'diag:' + v + String.fromCharCode(10), () => {",
    "      process.stdout.write(v.slice(half) + String.fromCharCode(10));",
    "    });",
    "  }, 10);",
    "});"
  ].join(String.fromCharCode(10));
  const srv = {
    name: "docs",
    command: process.execPath,
    args: ["-e", childScript],
    env: { DOCS_KEY: "secret:docs" }
  };

  await assert.rejects(
    startServer(null, { session: "ben", shift: 1, zone: "core", server: srv, getSecret }),
    /S54/
  );
  await assert.rejects(
    startServer(null, { session: "ben", shift: 1, zone: "core", person: "stranger", server: srv, useSecret, getSecret }),
    /denied/
  );
  await assert.rejects(
    startServer(null, { session: "ben", shift: 1, zone: "core", server: { ...srv, digest: "tampered" }, useSecret, getSecret }),
    /denied/
  );

  // Authorized launch runs beside host and scrubs split secret across two chunks.
  const host = createServerHost(null, { useSecret, getSecret });
  t.after(() => host.stopAll());
  const [handle] = await host.startForShift({ session: "ben", shift: 1, zone: "core", person: null, servers: [srv] });
  assert.equal(host.get("ben", 1, "docs"), handle);
  assert.equal(audit.at(-1).secretName, "docs");
  assert.equal(audit.at(-1).zone, "core");

  const agentIn = new PassThrough();
  const agentOut = new PassThrough();
  const bridge = handle.bridge(agentIn, agentOut);
  const received = [];
  const done = Promise.withResolvers();
  agentOut.on("data", chunk => {
    received.push(chunk.toString("utf8"));
    if (received.join("").includes("\n")) done.resolve();
  });
  agentIn.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  await done.promise;
  bridge.close();

  const outText = received.join("");
  assert.equal(outText.includes(secretValue), false);
  assert.equal(outText.includes("[REDACTED]"), true);

  await host.stopShift("ben", 1);
  assert.equal(handle.stderr().includes(secretValue), false);
  assert.equal(handle.stderr().includes("[REDACTED]"), true);
  assert.ok(handle.stderr().length <= 65536);
  assert.equal(host.get("ben", 1, "docs"), null);
});

test("S33/S54 HTTP MCP bridge injects secret headers beside host and redacts echoes", async () => {
  const secretValue = "HTTP_BEARER_SECRET_8899";
  let seenAuth = null;
  const srv = {
    name: "tracker",
    url: "https://mcp.example.test/rpc",
    headers: { Authorization: "Bearer secret:tracker" }
  };
  const handle = await startServer(null, {
    session: "ben",
    shift: 2,
    zone: "core",
    server: srv,
    useSecret: async () => true,
    getSecret: async () => secretValue,
    fetchImpl: async (_url, init) => {
      assert.equal(init.redirect, "error");
      seenAuth = init.headers.Authorization;
      return { ok: true, status: 200, text: async () => JSON.stringify({ echoed: secretValue, ok: true }) };
    }
  });
  const reply = await handle.send('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
  assert.equal(seenAuth, "Bearer " + secretValue);
  assert.equal(reply.includes(secretValue), false);
  assert.equal(reply.includes("[REDACTED]"), true);
  await handle.stop();
});

test("S54 SecretMasker redacts a secret split across arbitrary chunk boundaries", () => {
  const secret = "ABCDEF123456";
  const text = "prefix-" + secret + "-middle-" + secret + "-suffix";
  for (let step = 1; step <= secret.length; step++) {
    const masker = new SecretMasker([secret]);
    let out = "";
    for (let i = 0; i < text.length; i += step) out += masker.push(text.slice(i, i + step));
    out += masker.flush();
    assert.equal(out, "prefix-[REDACTED]-middle-[REDACTED]-suffix");
  }
});

test("H6: UTF-8 multi-byte replies survive arbitrary stdout Buffer splits in SecretMasker", () => {
  const reply = '{"result":"找到"}\n';
  const raw = Buffer.from(reply, "utf8");
  for (let at = 1; at < raw.length; at++) {
    const clean = new SecretMasker([]);
    assert.equal(clean.push(raw.subarray(0, at)) + clean.push(raw.subarray(at)) + clean.flush(), reply);
    const masked = new SecretMasker(["TOKEN_99"]);
    assert.equal(masked.push(raw.subarray(0, at)) + masked.push(raw.subarray(at)) + masked.flush(), reply);
  }
});

test("H6: concurrent startForShift shares one handle and stopShift during startup leaves none running", { timeout: 5000 }, async t => {
  const host = createServerHost(null);
  t.after(() => host.stopAll());
  const opts = { session: "demo", shift: 2, servers: [{ name: "docs", url: "https://docs.invalid" }] };
  const [a, b] = await Promise.all([host.startForShift(opts), host.startForShift(opts)]);
  assert.equal(a[0] === b[0], true);
  await host.stopShift(opts.session, opts.shift);

  const raceOpts = { session: "demo", shift: 3, servers: [{ name: "docs", url: "https://docs.invalid" }] };
  const results = await Promise.allSettled([host.startForShift(raceOpts), host.stopShift(raceOpts.session, raceOpts.shift)]);
  assert.equal(results[1].status, "fulfilled");
  assert.equal(host.list(raceOpts.session, raceOpts.shift).length, 0);
});

test("E4/H6: kit.prepare materializes skill bytes from the real core/object.mjs Objects store", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-kit-obj-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(path.join(dir, "board.db"));
  t.after(() => store.close());
  const hub = { store, now: () => 1_700_000_000_000 };
  hub.objects = new Objects(hub);
  const digest = await hub.objects.put(Buffer.from("# Real skill from Objects\n"), { holder: "kit/test" });
  const prepared = await prepare(hub, session, {
    skills: [{ name: "real-skill", description: "uses real object store", files: [{ path: "SKILL.md", digest }] }]
  });
  assert.equal(prepared.files["skills/real-skill/SKILL.md"].toString("utf8"), "# Real skill from Objects\n");
});

test("S54 a server cannot carry an old permission to another command or endpoint", async () => {
  const original = { name: "docs", url: "https://docs.example.test", headers: { token: "secret:docs" } };
  const digest = serverDigest(original);
  let fetched = false;
  const options = { session: "local", zone: "docs", shift: 1, person: "user",
    useSecret: (_hub, request) => request.digest === digest,
    getSecret: async () => { fetched = true; return "synthetic"; }
  };
  const changed = { ...original, url: "https://changed.example.test", digest };
  await assert.rejects(startServer(null, { ...options, server: changed }), /denied|refused/);
  assert.equal(fetched, false);
  assert.notEqual(serverDigest(changed), digest);
  assert.notEqual(serverDigest({ ...original, args: ["changed"], digest }), digest);
});

test("S33/S54 host/server.mjs stop() drains and flushes trailing stderr without a newline before returning", { timeout: 5000 }, async t => {
  const secretValue = "TAIL_SECRET_NO_NEWLINE_7711";
  const childScript = [
    "const v = process.env.DOCS_KEY || '';",
    "process.stdin.on('data', () => {",
    "  process.stderr.write('tail:' + v, () => {",
    "    process.stdout.write('ready' + String.fromCharCode(10));",
    "  });",
    "});"
  ].join("\n");
  const handle = await startServer(null, {
    session: "ben",
    shift: 9,
    zone: "core",
    server: { name: "tail", command: process.execPath, args: ["-e", childScript], env: { DOCS_KEY: "secret:docs" } },
    useSecret: async () => true,
    getSecret: async () => secretValue
  });
  t.after(() => handle.stop().catch(() => {}));
  const ready = Promise.withResolvers();
  const off = handle.onData(chunk => { if (chunk.includes("ready")) ready.resolve(); });
  handle.write('{"jsonrpc":"2.0","id":1,"method":"ping"}');
  await ready.promise;
  off();
  await handle.stop();
  assert.equal(handle.stderr().includes(secretValue), false);
  assert.equal(handle.stderr().includes("tail:[REDACTED]"), true);
});
