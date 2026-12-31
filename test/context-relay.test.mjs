import test from "node:test";
import assert from "node:assert/strict";
import { kernel, person } from "./kernel.mjs";
import { openZone } from "../modules/zone.mjs";
import { send } from "../modules/message.mjs";
import { through, local } from "../core/rights.mjs";
import { read, file } from "../modules/context.mjs";

test("B7 the station can read only its pinned global relay return, not a whole entry or digest", { timeout: 4000 }, async t => {
  const h = kernel(t);
  openZone(h, "core", {});
  openZone(h, "docs", {});
  const agents = ["author", "reviewer", "last", "outsider"].map((name, i) => {
    const agent = person(h, name, { state: "blocked", zone: i ? "docs" : "core" });
    h.tables.post.add({ session: agent.name, zone: agent.zone, role: "build", state: "held", since: h.now() });
    return { ...agent, person: "user", trust: "swarm" };
  });
  const stations = agents.slice(0, 3);
  const relay = h.tx(() => send(h, { type: "relay", from: local, to: stations.map(s => "@" + s.name), text: "Release notes" }));
  const current = () => h.tables.message.get(relay.id);
  for (const s of stations) {
    const part = s.name + ": " + "Verified the release notes against the last version. ".repeat(65).trim();
    await h.do("answer", { words: [String(relay.id), part] }, s);
    if (current().plan.binding) await h.work.wait(current().plan.binding);
  }
  const { ref, entry, version } = current().plan.book, station = stations[2];
  const result = read(h, ref, station);
  assert.match(result.text, /Verified the release/);
  assert.equal(result.digest, undefined);
  assert.equal(file(h, station, ref), undefined);
  const win = through(h, station);
  assert.equal(win.tables.artifact.get(entry), undefined);
  assert.equal((await h.do("read", { args: { what: [ref] } }, station)).text, result.text);
  assert.throws(() => read(h, "A" + entry, station), /no file/);
  assert.throws(() => read(h, "A" + entry + "@" + (version + 1), station), /no file/);
  assert.throws(() => read(h, ref, agents[3]), /no file/);
  h.store.run("UPDATE post SET state='ended',ended=? WHERE session=?", h.now(), station.name);
  assert.throws(() => read(h, ref, station), /no file/);
});
