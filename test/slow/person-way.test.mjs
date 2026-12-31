// Whole notice paths across issuing, settling and a second request.
import assert from "node:assert/strict";
import test from "node:test";
import { kernel, person } from "../kernel.mjs";
import { human } from "../../modules/human.mjs";
import { openZone } from "../../modules/zone.mjs";
import { createStanding, evaluateStanding, standingUsedCount } from "../../modules/human/standing.mjs";

const user = { name: "user", person: "user", role: "user", proof: "device", final: true };
const lead = { name: "ada", role: "lead", person: "user", zone: "core" };

test("S130 a standing answer applies to the same subject and choice only", t => {
  const hub = kernel(t), h = hub.modules.human;
  openZone(hub, "core", {});
  hub.setTo("userLanguage", "en");
  const ask = (title = "Standard cache choice?", key = "lru", about = "cache") => h.raise(hub, {
    type: "question", title, why: "Pick the policy.", zone: "core", about: [about], again: "Another request.",
    options: [key + "|Default|Use default", "no|None|Skip"], recommend: key, because: "Fast."
  }, lead);
  const first = ask();
  const { standing } = h.settleNotice(hub, first.id, { rev: 1, choice: "lru", keep: "exact", in: "core", most: 2, ends: "30d" }, user);
  assert.equal(ask().how, "standing");
  assert.equal(ask("Erase all data?").state, "open");
  assert.equal(ask(undefined, "lru", "other").state, "open");
  assert.equal(ask(undefined, "fifo").state, "open");
  assert.equal(standingUsedCount(hub, standing), 1);
  const [rule] = h.listStanding(hub, "user");
  assert.match(human.reads.standing.row(rule, "en").join(" "), /question in core .*Standard cache choice.*lru.*exact.*used 1 of 2.*until/);
  assert.match(human.reads.standing.row(rule, "zh").join(" "), /完全相同.*已用 1 \/ 2 次.*截至/);
  const type = h.getNoticeType(hub, "question"), data = { about: null, title: null };
  assert.throws(() => createStanding(hub, { person: "user", type, data, answer: "lru" }, user), /empty|nothing/);
  hub.tables.standing.set(standing, { match: JSON.stringify({ mode: "exact", fields: data }) });
  assert.equal(evaluateStanding(hub, { type, zone: "core", person: "user", data, noticeId: 99 }).matched, false);
});

test("S130 a private harness command can recur by its exact digest, not a different command or agent", t => {
  const hub = kernel(t), h = hub.modules.human;
  openZone(hub, "core", {});
  person(hub, "ada", { role: "build", zone: "core" });
  const digest = h.permissionDigest({ tool: "exec", executable: "node", argv: ["--test"] });
  const ask = (ask, extra) => h.raise(hub, { type: "permission", zone: "core", data: { agent: "ada", ask, digest, exact: true, ...extra } });
  const first = ask("one");
  h.settleNotice(hub, first.id, { rev: 1, choice: "once", keep: "exact" }, user);
  assert.equal(ask("two").how, "standing");
  assert.equal(ask("three", { digest: h.permissionDigest({ tool: "other" }) }).state, "open");
  assert.equal(ask("four", { exact: false }).state, "open");
  assert.equal(ask("five", { agent: "bob" }).state, "open");
});
