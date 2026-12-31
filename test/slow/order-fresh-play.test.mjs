// End-to-end S1-05 (#36551): fresh board with zero zones -> unzoned order -> play planner opens zone -> build -> verify -> acceptance.
import "../home.mjs";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { playground, page } from "../../surface/harbour.mjs";
import { trackBoard } from "../cleanup.mjs";

test("S1-05 fresh board without any zone runs unzoned order through play to acceptance", { timeout: 35000 }, async t => {
  const world = await playground();
  trackBoard(world, t);
  const { swarm, client, agents } = world;
  await swarm("set", "startGap", "0");
  await swarm("set", "undoFor", "0");
  await swarm("set", "userLanguage", "en");
  await swarm("harness", "try", "play", "--model", "play", "--spend");
  await writeFile(join(agents, "atlas.json"), JSON.stringify({ pace: 0, language: "en" }));
  const board = await page(swarm);

  const listZones = async () => {
    const raw = JSON.parse(await swarm("zone", "list", "--json"));
    return Array.isArray(raw) ? raw : raw.rows ?? [];
  };
  assert.equal((await listZones()).length, 0, "fresh board starts with zero zones");

  const ordered = await board.call("/do/order", {
    key: "fresh-order",
    args: { text: "1. Check ferry timetable\n2. Add audio guide notes" }
  });
  assert.ok(ordered.id, "order created");

  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(15000)]);
  const seen = [];
  let planned = false, reviewNotice = null;
  try {
    for await (const e of client.follow({ since: 0 }, { signal })) {
      seen.push(e.kind + ":" + (e.ref ?? "") + (e.text ? "(" + e.text.slice(0, 60) + ")" : ""));
      if (e.kind === "plan.loaded" && e.ref === "task/" + ordered.id) planned = true;
      if (e.kind === "notice.raised") {
        const notices = await board.call("/api/notices?mine=true");
        reviewNotice = notices.rows.find(n => n.type === "finished" && n.source === "task/" + ordered.id);
        if (reviewNotice) break;
      }
      if (["session.failed", "session.waiting", "task.held", "hub.fault"].includes(e.kind)) {
        assert.fail(e.kind + " " + e.ref + ": " + e.text);
      }
    }
  } catch (err) {
    t.diagnostic("EVENTS: " + seen.slice(-20).join(" | "));
    const log = await readFile(join(agents, "swarm-t1-play", "play.jsonl"), "utf8").catch(() => "");
    t.diagnostic("PLAY_LOG: " + log.slice(-1500));
    throw err;
  }

  assert.equal(planned, true, "planner loaded book from zero-zone board");
  assert.ok(reviewNotice, "finished review notice raised");
  const zonesAfter = await listZones();
  assert.ok(zonesAfter.some(z => z.id === "core"), "book opened core zone");
  assert.equal(zonesAfter.some(z => z.id === "swarm"), false, "no rogue swarm zone");

  await swarm("notice", "seen", "N" + reviewNotice.id);
  await board.call("/do/settle", { key: "accept-1", args: { id: "N" + reviewNotice.id, answer: "accept", rev: reviewNotice.rev } });
  const points = JSON.parse(await swarm("point", "list", ordered.id, "--json"));
  assert.equal(points.length, 2);
  assert.ok(points.every(p => p.state === "accepted"), "all points accepted");
});
