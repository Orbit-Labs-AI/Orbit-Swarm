import assert from "node:assert/strict";
import { test } from "node:test";
import { kernel } from "./kernel.mjs";
import {
  stepOfMs, valueOfStep, percentBin, encodeBins, decodeBins,
  binsFromMs, binsFromFill, mergeBins, quantileOfBins, summarizeFillBins
} from "../modules/stats/bins.mjs";
import {
  I64_MAX, addNano, dollarsToNano, parsePricePerMillion,
  formatNano, divideNano, priceTurn
} from "../modules/stats/money.mjs";
import {
  wilson, rng, bootstrapInterval, standardizedRate,
  compareAtCommonMix, forgottenCounts, chooseOver, binomialTail, isOddFault
} from "../modules/stats/quality.mjs";
import {
  HOUR, DAY, buildSlots, localDateStartUtc, localDayBounds,
  monthBoundsUtc, partitionSlot, parseUtcDay, formatUtcDay
} from "../modules/stats/time.mjs";
import {
  PART_KEYS, initialLifeState, partOf, cut, cutComposite
} from "../modules/stats/life.mjs";
import { writeTaskCourses } from "../modules/stats/course.mjs";

test("bins: LEB128 exact wire bytes, order independence, and 4.33% relative error bound", () => {
  // Book 19 §6.1: 900, 1000, 4200 ms -> steps 80, 81, 98 -> 50 01 01 01 11 01
  assert.deepEqual([stepOfMs(900), stepOfMs(1000), stepOfMs(4200)], [80, 81, 98]);
  assert.deepEqual([...binsFromMs([900, 1000, 4200])], [0x50, 0x01, 0x01, 0x01, 0x11, 0x01]);
  assert.equal(stepOfMs(0), 0);
  assert.equal(stepOfMs(1), 1);
  assert.equal(valueOfStep(0), 0);
  assert.equal(valueOfStep(1), 1);

  const bound = (Math.pow(2, 1 / 8) - 1) / (Math.pow(2, 1 / 8) + 1) + 1e-12;
  const next = rng(0x19a01);
  const obs = [];
  for (let i = 0; i < 10_000; i++) {
    const v = i < 200 ? i : Math.floor(Math.pow(10, next() * 7));
    obs.push(v);
    const rep = valueOfStep(stepOfMs(v));
    if (v <= 1) assert.equal(rep, v);
    else assert.ok(Math.abs(rep - v) / v <= bound, `v=${v} rep=${rep}`);
  }

  // Random permutations and chunkings produce byte-for-byte identical bins.
  const whole = binsFromMs(obs);
  const shuffled = [...obs];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const chunks = [];
  for (let i = 0; i < shuffled.length; i += 333) chunks.push(binsFromMs(shuffled.slice(i, i + 333)));
  const mergedForward = mergeBins(chunks);
  const mergedBackward = mergeBins([...chunks].reverse());
  assert.deepEqual(mergedForward, whole);
  assert.deepEqual(mergedBackward, whole);

  // Quantiles track sorted observations within the step relative error bound.
  const sorted = [...obs].sort((a, b) => a - b);
  for (const p of [0.5, 0.95]) {
    const exact = sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
    const approx = quantileOfBins(whole, p);
    assert.ok(Math.abs(approx - exact) / Math.max(1, exact) <= bound);
  }

  // Reject malformed bins (duplicate step or zero count).
  assert.throws(() => decodeBins(Buffer.from([0x05, 0x01, 0x00, 0x01])), /duplicate/);
  assert.throws(() => decodeBins(Buffer.from([0x05, 0x00])), /zero/);
});

test("bins: context fill percentage rounding and ten-band distribution", () => {
  assert.equal(percentBin(0, 1000), 0);
  assert.equal(percentBin(70, 100), 70);
  assert.equal(percentBin(701, 1000), 71);
  assert.equal(percentBin(1500, 1000), 100);
  assert.equal(percentBin(null, 1000), null);
  assert.equal(percentBin(100, 0), null);

  const fill = binsFromFill([
    [0, 1000], [100, 1000], [700, 1000], [701, 1000], [950, 1000], [null, 1000], [500, null]
  ]);
  const summary = summarizeFillBins(fill, 70);
  assert.equal(summary.n, 5);
  assert.equal(summary.over, 2); // 71% and 95%; exactly 70% is not strictly above 70%
  assert.deepEqual(summary.edges, [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  assert.deepEqual(summary.counts, [2, 0, 0, 0, 0, 0, 1, 1, 0, 1]);
});

test("money: exact nanodollar ties-to-even rounding, 64-bit bounds, and long-context tiers", () => {
  assert.equal(dollarsToNano("0.0000000005"), 0n); // tie to even (0)
  assert.equal(dollarsToNano("0.0000000015"), 2n); // tie to even (2)
  assert.equal(dollarsToNano("0.0000000025"), 2n); // tie to even (2)
  assert.equal(dollarsToNano("0.000000002500001"), 3n);
  assert.equal(dollarsToNano("1.23e-7"), 123n);
  assert.equal(formatNano(dollarsToNano("38.12")), "38.120000000");

  // Forward and backward addition of large >2^53 nanodollars is bit-exact.
  const a = 9_007_199_254_740_993n, b = 123_456_789n;
  assert.equal(addNano(a, b), addNano(b, a));
  assert.equal(formatNano(addNano(a, b)), "9007199.378197782");
  assert.throws(() => addNano(I64_MAX, 1n), /64-bit/);

  // Rate per million tokens (up to 3 decimals) parsed without float.
  assert.equal(parsePricePerMillion("0.2"), 200n);
  assert.equal(parsePricePerMillion("0.02"), 20n);
  assert.equal(parsePricePerMillion("0.25"), 250n);
  assert.equal(parsePricePerMillion("1.2"), 1200n);
  assert.equal(parsePricePerMillion("0.001"), 1n);
  assert.throws(() => parsePricePerMillion("0.0005"), /3 decimals/);
  assert.throws(() => parsePricePerMillion("-1"), /negative/);

  // Long-context tier pricing.
  const schedule = {
    input: 200n, read: 20n, write: 250n, output: 1200n,
    above: [{ context: 272_000, input: 400n, read: 40n, write: 500n, output: 1800n }]
  };
  assert.equal(priceTurn({ input: 1000, read: 500, write: 100, output: 200, context: 272_000 }, schedule), 475_000n);
  assert.equal(priceTurn({ input: 1000, read: 500, write: 100, output: 200, context: 272_001 }, schedule), 830_000n);
  assert.equal(priceTurn({ input: null, read: 500, write: 100, output: 200, context: 10_000 }, schedule), null);
  assert.equal(divideNano(10n, 4), 2n); // 2.5 ties to even -> 2
  assert.equal(divideNano(14n, 4), 4n); // 3.5 ties to even -> 4
});

test("K3 quality: Wilson intervals, small-sample suppression, common-mix standardization, forgetting, binomial tail", () => {
  // 0 of 60 gives upper end ~6%
  const zero60 = wilson(0, 60);
  assert.equal(zero60.value, 0);
  assert.ok(zero60.high > 0.059 && zero60.high < 0.062, `high=${zero60.high}`);

  // Under 5 cases: no share and no interval
  const small = wilson(2, 3);
  assert.deepEqual(small, { value: null, low: null, high: null, n: 3 });

  // Bootstrap deterministic from 8 cases on
  assert.deepEqual(bootstrapInterval([1, 2, 3, 4, 5, 6, 7], a => a[0]), { low: null, high: null });
  const vals = [10, 12, 14, 15, 16, 18, 20, 22, 24, 30];
  const unpaired = bootstrapInterval(Array(8).fill(1), (a, b) => b.reduce((sum, v) => sum + v, 0) - a.length,
    { other: [...Array(8).fill(1), ...Array(16).fill(5)] });
  assert.ok(unpaired.low > 16 && unpaired.high > unpaired.low);
  const b1 = bootstrapInterval(vals, a => a.reduce((x, y) => x + y, 0) / a.length);
  const b2 = bootstrapInterval(vals, a => a.reduce((x, y) => x + y, 0) / a.length);
  assert.deepEqual(b1, b2);
  assert.ok(b1.low < 18.1 && b1.high > 18.1);

  // Standardized model comparison: coverage < 0.5 -> null
  const mix = { build: 90, docs: 10 };
  const rareModel = standardizedRate({ docs: { good: 10, n: 10 } }, mix);
  assert.equal(rareModel.value, null);
  assert.ok(Math.abs(rareModel.coverage - 0.1) < 1e-9);
  const fullModel = standardizedRate({ build: { good: 60, n: 80 }, docs: { good: 9, n: 10 } }, mix);
  assert.ok(Math.abs(fullModel.value - (0.9 * 0.75 + 0.1 * 0.9)) < 1e-9);

  // S59: 6 cases on each side with modest difference -> sure is false; clear shift -> sure is true
  const noisy = compareAtCommonMix({ build: { good: 3, n: 6 } }, { build: { good: 5, n: 6 } }, { build: 12 });
  assert.equal(noisy.sure, false);
  const clear = compareAtCommonMix({ build: { good: 20, n: 50 } }, { build: { good: 42, n: 50 } }, { build: 100 });
  assert.equal(clear.sure, true);
  assert.ok(clear.low > 0);

  // Forgetting half-life of 30 results
  const outcomes = [true, ...Array(30).fill(false)];
  const fg = forgottenCounts(outcomes, 30);
  assert.ok(Math.abs(fg.good - 0.5) < 1e-9);
  assert.equal(fg.last.length, 8);

  // chooseOver selects smallest window where >= half of slots have >= 10 events
  const t0 = 1_700_000_000_000;
  const slots = [t0, t0 + HOUR, t0 + 2 * HOUR, t0 + 3 * HOUR, t0 + 4 * HOUR];
  const dense = Array.from({ length: 40 }, (_, i) => t0 + i * 360_000);
  assert.equal(chooseOver(slots, dense), HOUR);

  // Exact binomial upper tail (§4.13 check: steady fleet b=4n, a=0 -> ~6.6e-6 at k=5, ~2.16e-3 at k=3)
  const n = 10_000, b = 4 * n, p0 = 1 / (b + 2);
  const p5 = binomialTail(n, p0, 5);
  const p3 = binomialTail(n, p0, 3);
  assert.ok(Math.abs(p5 - 6.6e-6) < 3e-7, `p5=${p5}`);
  assert.ok(Math.abs(p3 - 2.16e-3) < 5e-5, `p3=${p3}`);
  assert.equal(isOddFault(5, n, 0, b).odd, true);
  assert.equal(isOddFault(3, n, 0, b).odd, false);
});

test("Time zones: half-hour, quarter-hour, DST transitions, non-hour DST, and slot partitioning", () => {
  // Half-hour (+05:30) and quarter-hour (+05:45) offsets
  const kolkata = localDayBounds(Date.UTC(2026, 5, 15, 12, 0), "Asia/Kolkata");
  assert.equal(kolkata.until - kolkata.since, 24 * HOUR);
  assert.equal(kolkata.since, Date.UTC(2026, 5, 14, 18, 30));

  const kathmandu = localDayBounds(Date.UTC(2026, 5, 15, 12, 0), "Asia/Kathmandu");
  assert.equal(kathmandu.until - kathmandu.since, 24 * HOUR);
  assert.equal(kathmandu.since, Date.UTC(2026, 5, 14, 18, 15));

  // Spring-forward (23h day) and fall-back (25h day, repeated hour preserved) in America/New_York (2026)
  const springDay = localDayBounds(Date.UTC(2026, 2, 8, 15, 0), "America/New_York");
  assert.equal(springDay.until - springDay.since, 23 * HOUR);

  const fallDay = localDayBounds(Date.UTC(2026, 10, 1, 15, 0), "America/New_York");
  assert.equal(fallDay.until - fallDay.since, 25 * HOUR);

  // Non-hour DST change: Australia/Lord_Howe (+10:30 <-> +11:00, 30-min jump)
  const lhFall = localDayBounds(Date.UTC(2026, 3, 5, 5, 0), "Australia/Lord_Howe");
  assert.equal(lhFall.until - lhFall.since, 24.5 * HOUR);
  const lhSpring = localDayBounds(Date.UTC(2026, 9, 4, 5, 0), "Australia/Lord_Howe");
  assert.equal(lhSpring.until - lhSpring.since, 23.5 * HOUR);

  // Daily slots across DST cover every ms once with no gap or overlap
  const dstSpan = buildSlots(Date.UTC(2026, 10, 1, 0, 0), Date.UTC(2026, 10, 3, 0, 0), "day", "America/New_York");
  assert.equal(dstSpan.slots[0], Date.UTC(2026, 10, 1, 0, 0));
  assert.equal(dstSpan.slots.at(-1), Date.UTC(2026, 10, 3, 0, 0));
  for (let i = 0; i < dstSpan.slots.length - 1; i++) assert.ok(dstSpan.slots[i] < dstSpan.slots[i + 1]);

  // Quarter-hour step > 2 days fails with code 'much' and exact sentence
  assert.throws(
    () => buildSlots(0, 3 * DAY, "quarter", "UTC"),
    err => err.code === "much" && /quarter hours go up to 2 days; use --step hour/.test(err.message)
  );

  // Four 15-minute slots never consume a full UTC hour aggregate
  const q = buildSlots(0, HOUR, "quarter", "UTC");
  assert.equal(q.slots.length, 5);
  for (let i = 0; i < 4; i++) {
    const part = partitionSlot(q.slots[i], q.slots[i + 1]);
    assert.deepEqual(part.hours, []);
    assert.deepEqual(part.raw, [[q.slots[i], q.slots[i + 1]]]);
  }

  // Kolkata day splits both boundary hours into raw edges and middle 23 full UTC hours
  const kp = partitionSlot(kolkata.since, kolkata.until);
  assert.equal(kp.hours.length, 23);
  assert.equal(kp.raw.length, 2);
  assert.equal(kp.raw[0][1] - kp.raw[0][0], 30 * 60_000);
  assert.equal(kp.raw[1][1] - kp.raw[1][0], 30 * 60_000);

  // Month bounds and UTC day roundtrip
  const dec = monthBoundsUtc("2026-12", "Asia/Shanghai");
  assert.equal(dec.since, Date.UTC(2026, 10, 30, 16, 0));
  assert.equal(dec.until, Date.UTC(2026, 11, 31, 16, 0));
  assert.equal(formatUtcDay(parseUtcDay("2026-12-30")), "2026-12-30");
  assert.equal(parseUtcDay("2026-02-30"), null);
});

test("K4 course: 10,000 random lives add up to ended - begun to the ms, verified against tick oracle", () => {
  const next = rng(0x4444_0001);
  const lacksChoices = [null, "place", "model", "person", "time", "budget"];

  for (let trial = 0; trial < 10_000; trial++) {
    const from = Math.floor(next() * 1000);
    const span = trial < 100 ? 1 + Math.floor(next() * 50) : 1 + Math.floor(next() * 10_000);
    const to = from + span;
    const count = Math.floor(next() * 12);
    const changes = [];
    for (let i = 0; i < count; i++) {
      const at = from - 10 + Math.floor(next() * (span + 20));
      const kind = Math.floor(next() * 10);
      const val = lacksChoices[Math.floor(next() * lacksChoices.length)];
      changes.push({
        at,
        order: i,
        set(s) {
          if (kind === 0) s.held = !s.held;
          else if (kind === 1) { s.lacks = val; s.waitsKnown = val != null; }
          else if (kind === 2) s.personOpen = !s.personOpen;
          else if (kind === 3) { s.begun = true; s.authorActive = true; s.testerActive = false; s.landingActive = false; }
          else if (kind === 4) { s.authorActive = false; s.testerActive = true; s.landingActive = false; }
          else if (kind === 5) { s.authorActive = false; s.testerActive = false; s.landingActive = true; }
          else if (kind === 6) { s.authorActive = false; s.testerActive = false; s.landingActive = false; }
          else if (kind === 7) s.runActive = !s.runActive;
          else if (kind === 8) s.inRepair = !s.inRepair;
          else s.agentWaitingProvider = !s.agentWaitingProvider;
        }
      });
    }
    const seed = initialLifeState({ unmetNeeds: Math.floor(next() * 3), isComposite: next() < 0.1 });
    const res = cut(from, to, changes, seed);
    const sum = PART_KEYS.reduce((a, k) => a + res.parts[k], 0);
    assert.equal(sum, to - from, `trial ${trial}: sum=${sum} != ${to - from}`);
    assert.ok(res.unknown <= res.parts.place);

    // Cross-check the first 100 short random lives against a plain tick-by-tick oracle.
    if (trial < 100) {
      const oracle = Object.fromEntries(PART_KEYS.map(k => [k, 0]));
      const ordered = [...changes].sort((a, b) => (a.at - b.at) || (a.order - b.order));
      const s = { ...seed };
      let ci = 0;
      for (let t = from; t < to; t++) {
        while (ci < ordered.length && ordered[ci].at <= t) ordered[ci++].set(s);
        oracle[partOf(s).part]++;
      }
      assert.deepEqual(res.parts, oracle, `oracle mismatch at trial ${trial}`);
    }
  }
});

test("K4 course: composite critical path, unattended landing, unknown waits, late events, reopens, and self-checks", t => {
  // Unattended landing goes to 'land', never 'place'; wait without task.waits goes to 'place' and 'unknown'.
  const res = cut(0, 1000, [
    { at: 200, set: s => { s.begun = true; s.authorActive = true; } },
    { at: 500, set: s => { s.authorActive = false; s.landingActive = true; } },
    { at: 800, set: s => { s.landingActive = false; s.lacks = "place"; s.waitsKnown = true; } }
  ], initialLifeState());
  assert.deepEqual([res.parts.place, res.parts.work, res.parts.land, res.unknown], [400, 300, 300, 200]);

  // Composite module: task B waits on internal dependency A (which is working) -> attributes B's need to A's work!
  // Also verifies cycle guard and exact total.
  const childA = { id: "A", begun: 100, ended: 500, segments: [{ from: 100, to: 500, part: "work", unknown: false }] };
  const childB = { id: "B", begun: 100, ended: 900, segments: [
    { from: 100, to: 500, part: "need", unknown: false },
    { from: 500, to: 900, part: "test", unknown: false }
  ] };
  const comp = cutComposite(0, 1000, [childA, childB], [{ task: "B", needs: "A" }, { task: "A", needs: "B" }]);
  assert.equal(PART_KEYS.reduce((a, k) => a + comp.parts[k], 0), 1000);
  // [0,100) no child -> plan; [100,500) B ends last but needs A -> A's work; [500,900) B test; [900,1000) no child -> plan
  assert.deepEqual([comp.parts.plan, comp.parts.work, comp.parts.test], [200, 400, 400]);

  // DB projection: reopen creates life 1 and life 2; late event rebuilds accurately; self-check not judged.
  const { store } = kernel(t);
  store.run("INSERT INTO task(id,zone,kind,state,parent,owner,verifier,model,tries,created,started,finished,number,changed) VALUES ('t1','core','build','done',NULL,'alice',NULL,'opus',0,0,100,1000,1,1000)");
  // Life 1: 0..400 (author self-check only -> judged=0); reopen at 500; Life 2: 500..1000 (verified by bob -> judged=1)
  const evs = [
    [1, 100, "task.doing", "task/t1", "alice", null],
    [2, 300, "task.verify", "task/t1", "alice", null],
    [3, 400, "task.done", "task/t1", "alice", null],
    [4, 500, "task.reopen", "task/t1", "lead", null],
    [5, 600, "task.doing", "task/t1", "alice", null],
    [6, 800, "task.verify", "task/t1", "bob", null],
    [7, 900, "task.landing", "task/t1", "hub", null],
    [8, 1000, "task.done", "task/t1", "bob", null]
  ];
  for (const e of evs) store.run("INSERT INTO event(seq,at,kind,ref,[by],data) VALUES (?,?,?,?,?,?)", ...e);
  store.run("INSERT INTO usage(account,hour,session,model,task,input,read,write,output,cost,turns,samples,unpriced,nano,harness) VALUES ('example',0,'s1','opus','t1',100,0,0,50,0.01,2,?,0,10000000,'claude')",
    JSON.stringify([[150, 40, 0, 0, 20, 500, 4000000, 1, 1000, 100000], [650, 60, 0, 0, 30, 500, 6000000, 1, 1000, 100000]]));

  const lives = writeTaskCourses(store, "t1");
  assert.equal(lives.length, 2);
  assert.equal(lives[0].life, 1);
  assert.equal(lives[0].judged, 0); // author self-check does not count
  assert.equal(lives[0].nano, 4_000_000n);
  assert.equal(lives[1].life, 2);
  assert.equal(lives[1].judged, 1);
  assert.equal(lives[1].parts.land, 100);
  assert.equal(lives[1].nano, 6_000_000n);

  // Late task.waits arrives before life 2's doing -> rebuilding updates unknown cleanly and still adds up.
  store.run("INSERT INTO event(seq,at,kind,ref,[by],data) VALUES (9, 500, 'task.waits', 'task/t1', 'hub', ?)", JSON.stringify({ for: "model" }));
  const rebuilt = writeTaskCourses(store, "t1");
  assert.equal(rebuilt[1].parts.model, 100);
  assert.equal(rebuilt[1].unknown, 0);
  assert.equal(PART_KEYS.reduce((a, k) => a + rebuilt[1].parts[k], 0), 500);
  assert.deepEqual(store.all("SELECT life, nano FROM course WHERE task='t1' ORDER BY life").map(r => [r.life,r.nano]), [[1,4000000],[2,6000000]]);
});
