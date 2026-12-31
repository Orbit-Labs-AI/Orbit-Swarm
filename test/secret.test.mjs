import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { kernel, root } from "./kernel.mjs";
import { joinServer } from "../surface/join.mjs";
import { definition } from "../modules/check/registry.mjs";
import { digest as definitionDigest } from "../modules/check/sheet.mjs";
import { local, through } from "../core/rights.mjs";
import { purpose } from "../modules/repo/host.mjs";
import { ready } from "../modules/type/registry.mjs";
import { environment } from "../modules/env/types.mjs";
import { secretsFor } from "../modules/env/secret.mjs";
import { addKey } from "../host/key.mjs";
import { command as runCommand } from "../surface/command.mjs";
import { declared } from "../core/frame.mjs";
import { MODULES } from "../core/modules.mjs";

test("S54 a thin member binds local permission to a remote check and refuses a changed digest", async t => {
  const server = kernel(t), folder = join(root, "thin-secret");
  server.tables.zone.add({ id: "docs", title: "Documents", opened: 1 });
  await server.do("public.on", { args: { url: "tls://127.0.0.1:0", port: 0 } }, local);
  t.after(() => server.live.closePublic?.());
  const { code } = await server.do("member.invite", { args: { name: "ana", zone: ["docs"] } }, local);
  await joinServer(join(folder, "state/board.db"), { code, store: "file" });
  const h = kernel(t, join(folder, "state/board.db"));
  t.after(() => h.modules.node.stop(h));
  await h.modules.node.start(h);
  const digest = "a".repeat(64), zone = "docs";
  server.tables.checks.add({ id: 7, zone, name: "verify", command: "verify", read: "exit", env: "clean", needs: [],
    turn: "manual", digest, state: "on", created: 1, changed: 1 });
  server.tables.checks.set(7, { allowed: { digest: definitionDigest(definition(server.tables.checks.get(7))) } });
  const args = { name: "DEPLOY", zone: [zone], for: "check/C7" };
  assert.equal(h.tables.checks.count(), 0);
  const saved = await h.do("secret.allow", { args }, local);
  assert.equal(saved.uses[0].digest, digest);
  assert.equal(h.tables.secret.get(args.name).person, "ana");
  assert.equal(server.tables.secret.count(), 0);
  await assert.rejects(h.do("secret.allow", { args: { ...args, zone: ["hidden"] } }, local), { status: 403 });
  server.tables.repo.add({ id: "project", zone, name: "repo", store_id: "s", updated: 1, trunk_tip: "good", remote: "repo", remote_host: "example.test" });
  const input = { person: "ana", zone, check: 7, digest, origin: null, command: "verify", env: "clean", repo: "project", commit: "good" };
  assert.equal((await h.modules.member.checkUse(h, input)).digest, digest);
  await assert.rejects(h.modules.member.checkUse(h, { ...input, commit: "old" }), { status: 403 });
  const repo = await h.do("secret.allow", { args: { ...args, for: "repo/project/github" } }, local);
  assert.equal(repo.uses[0].digest, purpose(server.tables.repo.get("project"), "github").digest);
  server.tables.checks.set(7, { digest: "b".repeat(64) });
  await assert.rejects(h.modules.member.checkUse(h, input), { status: 403 });
  await h.do("secret.deny", { args: { name: args.name } }, local);
  assert.equal(h.tables.secret.count(), 0);
});

test("S54 one named use belongs to its person, zone, content revision and fixed deadline", async t => {
  const h = kernel(t);
  let now = 100;
  h.now = () => now;
  h.tables.zone.add({ id: "docs", title: "Documents", opened: now });
  const digest = "a".repeat(64);
  h.tables.checks.add({ id: 4, zone: "docs", name: "verify", command: "verify", read: "exit", env: "clean",
    needs: [], turn: "manual", digest, state: "on", created: 1, changed: 1 });
  h.tables.checks.set(4, { allowed: { digest: definitionDigest(definition(h.tables.checks.get(4))) } });
  const grant = { name: "DEPLOY", zone: ["docs"], for: "check/C4", ends: 150 };
  await h.do("secret.allow", { args: grant }, local);
  const use = { secretName: grant.name, zone: "docs", check: 4, person: "user", digest, origin: null };
  const check = more => h.modules.member.useSecret(h, { ...use, ...more });
  for (const different of [{ person: "another" }, { zone: "other" }, { check: 5 }, { digest: "changed" }, { shared: true }, { origin: 1 }])
    assert.throws(() => check(different), { status: 403 });
  assert.equal(h.tables.secret.get("DEPLOY").last, null);
  assert.equal(check({}), true);
  assert.equal(h.read("secrets").rows[0].last, now);
  h.tables.checks.set(4, { command: "changed without approval" });
  assert.throws(() => check({}), { status: 403 });
  h.tables.checks.set(4, { command: "verify", digest: "changed" });
  assert.throws(() => check({}), { status: 403 });
  h.tables.checks.set(4, { digest });
  now = 150;
  assert.throws(() => check({}), { status: 403 });
  await h.do("secret.deny", { args: { name: grant.name } }, local);
  assert.equal(h.tables.secret.count(), 0);
});

test("S54 a repository host change needs fresh permission; neither other members nor outside pages can borrow it", async t => {
  const h = kernel(t);
  h.tables.zone.add({ id: "docs", title: "Documents", opened: 1 });
  h.tables.repo.add({ id: "docs/default", zone: "docs", name: "default", store_id: "one", remote: "org/r", remote_host: "mine", updated: 1 });
  const binding = purpose(h.tables.repo.get("docs/default"), "github");
  const args = { name: "github", for: binding.for, zone: ["docs"] };
  await assert.rejects(h.do("secret.allow", { args }, { ...local, trust: "outside" }), { status: 404 });
  await h.do("secret.allow", { args }, local);
  const request = { secretName: args.name, person: "user", ...binding };
  assert.equal(h.modules.member.useSecret(h, request), true);
  h.tables.repo.set("docs/default", { remote_host: "other" });
  assert.throws(() => h.modules.member.useSecret(h, request), { status: 403 });
  assert.equal(through(h, { name: "guest", person: "guest", trust: "outside" }).tables.secret.count(), 0);
});

test("S54 use of a local permission never adds a ledger entry", t => {
  const h = kernel(t), digest = "a".repeat(64);
  h.tables.zone.add({ id: "docs", title: "Documents", opened: 1 });
  h.tables.secret.add({ name: "DEPLOY", person: "user", uses: [{ zone: "docs", for: "server/" + digest, digest }], at: 1 });
  const ledger = h.join("a"), before = ledger.seq("a");
  h.modules.member.useSecret(h, { secretName: "DEPLOY", person: "user", zone: "docs", digest });
  assert.equal(ledger.seq("a"), before);
  assert.equal(h.events.count("kind='secret.used'"), 1);
});

test("S54 explicitly approved trial definitions can be granted without activating a different command", async t => {
  const h = kernel(t), id = 7, zone = "docs";
  h.tables.zone.add({ id: zone, title: "Documents", opened: 1 });
  h.tables.checks.add({ id, zone, name: "verify", command: "verify", read: "exit", env: "clean",
    needs: [], turn: "manual", digest: "a".repeat(64), state: "new", created: 1, changed: 1 });
  const grant = () => h.do("secret.allow", { args: { name: "DEPLOY", zone: [zone], for: "check/C7" } }, local);
  await assert.rejects(grant(), { status: 403 });
  h.tables.checks.set(id, { allowed: { digest: definitionDigest(definition(h.tables.checks.get(id))) } });
  const permission = await grant();
  assert.equal(permission.uses[0].digest, h.tables.checks.get(id).digest);
  h.tables.checks.set(id, { command: "other" });
  await assert.rejects(grant(), { status: 403 });
});

test("S54 bind a pending check to the exact approved definition and active trial only", async t => {
  const h = kernel(t), zone = "docs", id = 9;
  h.tables.zone.add({ id: zone, title: "Documents", opened: 1 });
  h.tables.checks.add({ id, zone, name: "verify", version: 1, command: "verify", read: "exit", env: "clean",
    needs: [], turn: "manual", digest: "a".repeat(64), state: "new", created: 1, changed: 1 });
  const base = definition(h.tables.checks.get(id));
  const pending = { ...base, version: 2, command: "verify again", digest: "b".repeat(64) };
  const grant = { base: definitionDigest(base), definition: pending, allowed: { digest: definitionDigest(pending) }, waiting: null };
  h.tables.checks.set(id, { pending: grant });
  const authorize = () => h.do("secret.allow", { args: { name: "DEPLOY", zone: [zone], for: "check/C9" } }, local);
  assert.equal((await authorize()).uses[0].digest, pending.digest);
  const trial = { id: 42, kind: "trial", about: "check/9", zone, ended: null };
  h.tables.proof.add({ ...trial, key: "test-trial", state: "running", subject: {}, sheet: {}, at: 1 });
  const use = { person: "user", zone, check: id, version: 2, digest: pending.digest, secretName: "DEPLOY", proof: trial.id };
  assert.equal(h.modules.member.useSecret(h, use), true);
  h.tables.proof.set(trial.id, { ended: 1 });
  assert.throws(() => h.modules.member.useSecret(h, use), { status: 403 });
  h.tables.checks.set(id, { pending: { ...grant, base: "stale" } });
  await assert.rejects(authorize(), { status: 403 });
});

test("S113 approval handshake resolves deadlock without doomed trials, supports legacy lowercase keys, and enforces taint/pending-v2/deny", async t => {
  const h = kernel(t);
  h.modules.env.types(h);
  h.modules.check.types(h);
  ready(h);
  h.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  h.tables.repo.add({ id: "core/default", zone: "core", name: "default", store_id: "s", updated: 1, trunk_tip: "tip1", trunk_state: "green" });

  await addKey({ provider: "API_TOKEN", store: "file", unchecked: true, value: "sk-live-upper-123" });
  await addKey({ provider: "legacy_sec", store: "file", unchecked: true, value: "sk-live-lower-456" });

  await h.do("type.add", { args: { zone: "core", file: { name: "two-sec.json", text: JSON.stringify({
    board: "env", id: "twosec", base: "clean", title: "Two secrets", zh: "双密钥",
    about: "Env with two secrets.", differs: "Injects API_TOKEN and LEGACY_SEC.",
    rules: { secrets: ["API_TOKEN", "LEGACY_SEC"], net: "none" }
  }) } } }, local);

  const { id } = await h.do("check.add", { args: { zone: "core", condition: "secleak: `node leak.mjs` (env core:twosec, read exit, keep keep/out.txt)", when: "ask" } }, local);
  await assert.rejects(
    h.do("secret.allow", { args: { name: "API_TOKEN", zone: ["core"], for: "check/C" + id } }, local),
    err => err.status === 403 && /swarm check allow C1/.test(err.message)
  );

  // check.allow defers trials while required secrets are unapproved and returns clear next-step commands
  const allowRes = await h.do("check.allow", { args: { id: ["C" + id] } }, local);
  await new Promise(r => setTimeout(r, 40));
  assert.deepEqual(allowRes.next, [
    "swarm secret allow API_TOKEN --zone core --for check/C" + id,
    "swarm secret allow LEGACY_SEC --zone core --for check/C" + id
  ]);
  assert.equal(h.tables.proof.count(), 0);

  // dry preview never writes or launches trials
  const dry = await h.do("secret.allow", { args: { name: "API_TOKEN", zone: ["core"], for: "check/C" + id }, dry: true }, local);
  assert.equal(dry.uses[0].digest, h.tables.checks.get(id).digest);
  assert.equal(h.tables.secret.count(), 0);
  assert.equal(h.tables.proof.count(), 0);

  // First of two secrets allowed: still waits for second secret before launching trials
  await h.do("secret.allow", { args: { name: "API_TOKEN", zone: ["core"], for: "check/C" + id } }, local);
  await new Promise(r => setTimeout(r, 40));
  assert.equal(h.tables.proof.count(), 0);

  // Second secret allowed under lowercase name -> triggers 3 baseline trials and emits local secret.allowed
  await h.do("secret.allow", { args: { name: "legacy_sec", zone: ["core"], for: "check/C" + id } }, local);
  await new Promise(r => setTimeout(r, 40));
  assert.equal(h.events.count("kind='secret.allowed'"), 2);
  const trials = h.tables.proof.all("ORDER BY id");
  assert.equal(trials.length, 3);
  assert.ok(trials.every(p => p.kind === "trial" && p.about === "check/" + id));

  // check.run immediately while state="new" succeeds for untainted owner, and rejects tainted caller
  const row = h.tables.checks.get(id);
  const env = environment(h, row.env, "core");
  const { ids: [immediateId] } = await h.do("check.run", { args: { what: ["C" + id], again: true } }, local);
  const immediateProof = h.tables.proof.get(immediateId);
  assert.equal(immediateProof.kind, "trial");
  assert.equal(immediateProof.origin, null);
  const spec = { person: "user", zone: "core", check: id, version: row.version, digest: row.digest,
    command: row.command, repo: "core/default", commit: "tip1", origin: immediateProof.origin, proof: immediateId };
  assert.deepEqual(await secretsFor(h, spec, env), { API_TOKEN: "sk-live-upper-123", LEGACY_SEC: "sk-live-lower-456" });

  // Tainted caller on check.run propagates origin=0 and is refused by secretsFor
  const { ids: [taintedId] } = await h.do("check.run", { args: { what: ["C" + id], again: true } }, { ...local, origin: { n: 1, sources: ["web:untrusted"] } });
  const taintedProof = h.tables.proof.get(taintedId);
  assert.equal(taintedProof.origin, 0);
  await assert.rejects(secretsFor(h, { ...spec, proof: taintedId, origin: taintedProof.origin }, env), /secret/);

  // Once state="on", check.run creates kind="look" and succeeds with exact canonical digest; secret deny revokes
  h.tables.checks.set(id, { state: "on" });
  const { ids: [onId] } = await h.do("check.run", { args: { what: ["C" + id], again: true } }, local);
  assert.equal(h.tables.proof.get(onId).kind, "look");
  assert.deepEqual(await secretsFor(h, { ...spec, proof: onId }, env), { API_TOKEN: "sk-live-upper-123", LEGACY_SEC: "sk-live-lower-456" });

  // Pending v2 edit requires fresh secret allow for v2 digest before v2 trials start
  await h.do("check.set", { args: { id: "C" + id, command: "node leak_v2.mjs" } }, local);
  const proofsBeforeV2 = h.tables.proof.count();
  const allowV2 = await h.do("check.allow", { args: { id: ["C" + id] } }, local);
  await new Promise(r => setTimeout(r, 40));
  assert.equal(allowV2.next?.length, 2);
  assert.equal(h.tables.proof.count(), proofsBeforeV2);

  // Revoke by uppercase name even when stored as lowercase
  await h.do("secret.deny", { args: { name: "LEGACY_SEC" } }, local);
  await assert.rejects(secretsFor(h, { ...spec, proof: onId }, env), { status: 403 });
});

test("S113 secret allow CLI requires interactive terminal confirmation, previews digest, and gives clear non-TTY error", async t => {
  const h = kernel(t);
  h.tables.zone.add({ id: "core", title: "Core", opened: 1 });
  const digest = "sha256:" + "a".repeat(64);
  h.tables.checks.add({ id: 1, zone: "core", name: "sec", command: "node leak.mjs", read: "exit", env: "clean",
    needs: [], turn: "land", digest, state: "on", created: 1, changed: 1 });
  h.tables.checks.set(1, { allowed: { digest: definitionDigest(definition(h.tables.checks.get(1))) } });

  const table = declared(MODULES);
  const client = {
    table,
    do: (name, args, opts = {}) => h.do(name, { args, dry: opts.dry, key: opts.key }, local)
  };
  const argv = ["secret", "allow", "API_TOKEN", "--zone", "core", "--for", "check/C1", "--json"];

  // Non-TTY fails cleanly with interactive terminal message (EN & ZH), never opaque 403
  await assert.rejects(
    runCommand(client, argv, { interactive: false, lang: "en" }),
    err => err.error === "person" && err.status === 403 && /interactive terminal confirmation/i.test(err.message)
  );
  await assert.rejects(
    runCommand(client, argv, { interactive: false, lang: "zh" }),
    err => err.error === "person" && err.status === 403 && /交互式终端确认/.test(err.message)
  );
  assert.equal(h.tables.secret.count(), 0);

  // --dry preview still works non-interactively without writing
  const dryOut = JSON.parse(await runCommand(client, [...argv, "--dry"], { interactive: false, lang: "en" }));
  assert.equal(dryOut.uses[0].digest, digest);
  assert.equal(h.tables.secret.count(), 0);

  // Interactive decline cancels cleanly and shows exact target & digest in prompt
  const prompts = [];
  await assert.rejects(
    runCommand(client, argv, { interactive: true, lang: "en", confirm: async p => { prompts.push(p); return false; } }),
    err => err.error === "usage" && /cancelled/i.test(err.message)
  );
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /API_TOKEN/);
  assert.match(prompts[0], /check\/C1/);
  assert.match(prompts[0], /sha256:aaaaaaaaaaaa/);
  assert.equal(h.tables.secret.count(), 0);

  // Interactive confirmation succeeds and stores the exact digest
  const okOut = JSON.parse(await runCommand(client, argv, { interactive: true, lang: "en", confirm: async () => true }));
  assert.equal(okOut.uses[0].digest, digest);
  assert.equal(h.tables.secret.count(), 1);

  // secret.allowed and secret rows stay local and never replicate to the ledger (S54)
  const ledger = h.join("a");
  await h.do("secret.allow", { args: { name: "API_TOKEN", zone: ["core"], for: "check/C1" } }, local);
  const lastLine = h.store.get("SELECT body FROM ledger WHERE name='a' ORDER BY n DESC LIMIT 1");
  const parsed = JSON.parse(lastLine.body);
  assert.deepEqual(parsed.rows, []);
  assert.deepEqual(parsed.events, []);
});
