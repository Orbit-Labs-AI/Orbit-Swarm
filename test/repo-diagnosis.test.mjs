import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { diagnose, policy, repeats } from "../modules/repo/diagnosis.mjs";

function fixture() {
  const check = { id: 2, state: "on", digest: "fingerprint", turn: "behind", needs: { dollars: 0, minutes: 1 }, allowed: { digest: "yes" } };
  const history = Array.from({ length: 8 }, (_, i) => ({ base: i, commit: i + 1, id: i + 1, verified: true }));
  const good = { commit: 0, result: "pass", envd: "same", digest: check.digest, run: 90 };
  const bad = { ...good, commit: 8, result: "fail", run: 91 };
  const config = policy(check, { detection: 1, probes: 10, "auto-revert": true });
  const calls = [], moves = [];
  const io = {
    async run(commit) {
      calls.push(commit);
      return { ...good, commit, result: commit >= 5 ? "fail" : "pass", run: calls.length };
    },
    async inverse(row) { return { commit: -row.commit }; },
    async queue(row) { moves.push(row.id); return "T12"; },
  };
  return { input: { check, history, good, bad, config }, calls, moves, io };
}

test("S115 opt-in bisect isolates landing five in three midpoint probes and independently checks its undo", async () => {
  const { input, io, calls, moves } = fixture();
  const result = await diagnose(input, io);
  assert.equal(result.action, "queued");
  assert.equal(result.task, "T12");
  assert.deepEqual(calls, [4,6,5,4,5,-5]);
  assert.deepEqual(moves, [5]);
  assert.equal(repeats(0.1), 29);
  assert.equal(repeats(1), 1);
});

test("S115 no automatic attribution without a cheap current check, verified history, matching evidence and enough budget", async () => {
  for (const fault of ["off", "external", "expensive", "changed", "budget", "mixed", "cached", "conflict", "still-red"]) {
    const { input, io, calls, moves } = fixture();
    if (fault === "off") input.config = null;
    if (fault === "external") input.history[2].verified = false;
    if (fault === "expensive") input.check.needs.dollars = 0.001;
    if (fault === "changed") input.bad.envd = "different";
    if (fault === "budget") input.config.probes = 2;
    if (fault === "mixed") {
      input.config.detection = 0.8;
      input.config.probes = 30;
      const run = io.run;
      io.run = async commit => ({ ...await run(commit), result: calls.length % 2 ? "pass" : "fail" });
    }
    if (fault === "cached") io.run = async commit => ({ ...input.good, commit, took: 15 });
    if (fault === "conflict") io.inverse = async () => ({ conflict: ["file"] });
    if (fault === "still-red") io.inverse = async () => ({ commit: 9 });
    const result = await diagnose(input, io);
    assert.notEqual(result.action, "queued", fault);
    assert.deepEqual(moves, [], fault);
    if (["off", "external", "expensive", "changed", "budget"].includes(fault)) assert.equal(calls.length, 0, fault);
  }
});
