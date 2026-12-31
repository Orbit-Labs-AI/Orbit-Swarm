import test from "node:test";
import assert from "node:assert/strict";
import { kernel } from "./kernel.mjs";
import { sql } from "../modules/context/schema.mjs";
import { preview, consent, allowed, manifest } from "../modules/context/consent.mjs";

test("S22 changing a skill script, its path, a secret name or its local owner requires consent again", t => {
  const h = kernel(t), human = { name: "a", person: "a", proof: "terminal", trust: "own" };
  h.store.declare(sql);
  const skill = { path: "SKILL.md", digest: "1".repeat(64) }, code = { path: "scripts/test", digest: "2".repeat(64) };
  const digest = manifest([skill, code]), part = { name: "skill/check", digest, secrets: ["docs"] };
  assert.equal(manifest([code, skill]), digest);
  for (const changed of [{ ...code, digest: "3".repeat(64) }, { ...code, path: "other" }])
    assert.notEqual(manifest([skill, changed]), digest);
  assert.throws(() => preview(h, { ...human, name: "a/b" }, part), /person/);
  assert.throws(() => preview(h, { ...human, trust: "member" }, part), /person/);
  const member = { ...human, trust: "member", end: "a.laptop", proof: "device" };
  for (const extra of [{ name: "a/b" }, { viaHub: "server" }, { remote: true }])
    assert.throws(() => preview(h, { ...member, ...extra }, part), /person/);
  const token = preview(h, human, part);
  assert.throws(() => consent(h, human, { ...part, ...token, digest: manifest([skill]) }), /changed/);
  const approved = { ...part, ...preview(h, human, part) };
  consent(h, human, approved);
  assert.ok(allowed(h, "a", digest, ["docs"]));
  assert.ok(!allowed(h, "b", digest, ["docs"]));
  assert.ok(!allowed(h, "a", digest, ["docs", "new"]));
  const stale = preview(h, human, part);
  const remove = { ...part, no: true };
  consent(h, human, { ...remove, ...preview(h, human, remove) });
  assert.ok(!allowed(h, "a", digest));
  for (const args of [approved, { ...part, ...stale }]) assert.throws(() => consent(h, human, args), /changed/);
});
