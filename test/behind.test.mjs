import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  validateStands, findBehind, collectLateSymptoms, planManualJoin,
  planRelease, detectSuspectedCause, dependencyChain, LATE_ROOT_WINDOW_MS, REASSESS_DELAY_MS
} from "../modules/trouble/behind.mjs";

const stands = thing => {
  if (thing.startsWith("session/")) return ["account/claude", "provider/anthropic@studio", "harness/claude@studio", "machine/studio"];
  if (thing === "account/claude") return ["provider/anthropic@studio"];
  if (thing === "provider/anthropic@studio") return ["net/studio"];
  if (thing === "provider/openai@studio") return ["net/studio"];
  if (thing === "net/studio") return ["machine/studio"];
  return [];
};

test("F5 validateStands rejects upward or equal-layer dependencies at startup", () => {
  validateStands("session", ["account", "provider", "machine"]);
  validateStands("license", ["service", "net", "machine"]); // unknown kind acts at repo rank
  assert.throws(() => validateStands("provider", ["session"]), /cannot stand on/);
  assert.throws(() => validateStands("provider", ["service"]), /cannot stand on/);
  assert.throws(() => validateStands("machine", ["net"]), /cannot stand on/);
  assert.deepEqual(dependencyChain("session/ben", stands), [
    "account/claude", "provider/anthropic@studio", "harness/claude@studio", "machine/studio", "net/studio"
  ]);
});

test("F5 forty agents behind one provider correlate to one root within the same visibility boundary only", () => {
  const providerTrouble = { id: 7, thing: "provider/anthropic@studio", hub: "studio", zone: "core", person: "user", scope: "zone", state: "retrying", solved: null, first: 1000 };
  const otherZoneProvider = { id: 8, thing: "provider/anthropic@studio", hub: "studio", zone: "secret", person: "user", scope: "zone", state: "retrying", solved: null, first: 1000 };
  const open = [providerTrouble, otherZoneProvider];
  for (let i = 1; i <= 40; i++) {
    const agent = { id: 100 + i, thing: "session/a" + i, hub: "studio", zone: "core", person: "user", scope: "zone", state: "open", solved: null, first: 2000 };
    assert.equal(findBehind(agent, open, stands), 7);
  }
  // Session in another boundary does NOT attach to zone core's trouble 7
  const cross = { id: 200, thing: "session/other", hub: "studio", zone: "other", person: "user", scope: "zone", state: "open", solved: null, first: 2000 };
  assert.equal(findBehind(cross, open, stands), null);
  assert.equal(findBehind({ ...cross, zone: "core", hub: "other" }, open, stands), null);
  // Session with apart=true is never automatically rejoined
  const parted = { id: 201, thing: "session/solo", hub: "studio", zone: "core", person: "user", scope: "zone", state: "open", solved: null, apart: true, first: 2000 };
  assert.equal(findBehind(parted, open, stands), null);
});

test("F5 upstream root opening up to two minutes later collects symptoms and their descendants", () => {
  const s1 = { id: 10, thing: "session/ben", hub: "studio", zone: "core", person: "user", scope: "zone", state: "retrying", solved: null, first: 100_000, behind: null };
  const p1 = { id: 11, thing: "provider/anthropic@studio", hub: "studio", zone: "core", person: "user", scope: "zone", state: "retrying", solved: null, first: 120_000, behind: null };
  const old = { id: 12, thing: "session/old", hub: "studio", zone: "core", person: "user", scope: "zone", state: "retrying", solved: null, first: 100_000 - LATE_ROOT_WINDOW_MS - 1, behind: null };
  const net = { id: 13, thing: "net/studio", hub: "studio", zone: "core", person: "user", scope: "zone", state: "retrying", solved: null, first: 100_000 + 90_000, behind: null };
  const collected = collectLateSymptoms(net, [s1, p1, old, net], stands);
  assert.deepEqual(collected.sort((a, b) => a - b), [10, 11]);
});

test("F5 manual join rejects self-links, cycles and cross-boundary joins, and repoints descendants", () => {
  const a = { id: 7, hub: "studio", zone: "core", person: "user", scope: "zone", state: "retrying", solved: null, behind: null };
  const b = { id: 9, hub: "studio", zone: "core", person: "user", scope: "zone", state: "behind", solved: null, behind: 7 };
  const c = { id: 11, hub: "studio", zone: "core", person: "user", scope: "zone", state: "behind", solved: null, behind: 9 };
  const d = { id: 12, hub: "studio", zone: "other", person: "user", scope: "zone", state: "open", solved: null, behind: null };

  // Cycle: 7 cannot stand behind 9 because 9 stands behind 7
  const cyc = planManualJoin(7, 9, [a, b, c]);
  assert.equal(cyc.ok, false);
  assert.equal(cyc.code, "clash");
  assert.match(cyc.error, /7 can't stand behind 9: 9 stands behind 7/);

  // Self-link rejected
  assert.equal(planManualJoin(7, 7, [a]).ok, false);
  // Cross-boundary rejected
  assert.equal(planManualJoin(7, 12, [a, d]).code, "right");

  // Valid join repoints descendants to ultimate root
  const e = { id: 15, hub: "studio", zone: "core", person: "user", scope: "zone", state: "open", solved: null, behind: null };
  const ok = planManualJoin(9, 15, [{ ...a, behind: null }, { ...b, behind: null }, c, e]);
  assert.deepEqual(ok, { ok: true, rootId: 15, repointIds: [11] });

  // Release schedules two-minute reassessment
  const released = planRelease(7, [a, b, c], 500_000);
  assert.deepEqual(released, [{ id: 9, reassessAt: 500_000 + REASSESS_DELAY_MS }]);
});

test("F5 suspected cause flags two unreachable providers or three dependents, never auth/billing", () => {
  const now = 100_000;
  // Auth/billing are not network symptoms
  const authOnly = [
    { at: now - 5000, class: "provider", code: "signed.out", thing: "provider/anthropic@studio", machine: "studio" },
    { at: now - 4000, class: "allowance", code: "credit.empty", thing: "provider/openai@studio", machine: "studio" }
  ];
  assert.deepEqual(detectSuspectedCause(authOnly, stands, now), []);

  // Two unreachable providers in 30 s suggest net/studio
  const twoDown = [
    { at: now - 5000, class: "network", code: "line.broken", thing: "provider/anthropic@studio", machine: "studio" },
    { at: now - 2000, class: "network", code: "line.broken", thing: "provider/openai@studio", machine: "studio" }
  ];
  const s = detectSuspectedCause(twoDown, stands, now);
  assert.ok(s.some(x => x.kind === "net.away" && x.thing === "net/studio"));

  // Three distinct sessions failing within 60 s suggest their shared provider
  const threeSessions = [1, 2, 3].map(i => ({
    at: now - i * 1000, class: "provider", code: "overloaded", thing: "session/s" + i, machine: "studio"
  }));
  const s2 = detectSuspectedCause(threeSessions, stands, now);
  assert.ok(s2.some(x => x.kind === "common.dependency" && x.thing === "provider/anthropic@studio"));
});
