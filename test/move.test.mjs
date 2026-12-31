import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { root, kernel } from "./kernel.mjs";
import { DB } from "../core/paths.mjs";
import { local } from "../core/rights.mjs";
import {
  acknowledgeKeyPin,
  assertNotFenced,
  getKeyRotationState,
  getMoveState,
  moveServer,
  rotateServerKey
} from "../core/move.mjs";
import { openZone } from "../modules/zone.mjs";

const dbName = path.basename(DB);

function makeHub(t, tag) {
  const dir = fs.mkdtempSync(path.join(root, tag + "-"));
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(stateDir, { recursive: true });
  const dbFile = path.join(stateDir, dbName);
  const hub = kernel(t, dbFile);
  return { dir, stateDir, dbFile, hub };
}

describe("K6 S47 fenced live server move and S148 confirmed dual-pin key rotation", () => {
  test("S47 M7.4 live server move survives interruption at EVERY step, applies each zone once, and fences old writer", async t => {
    const { dir, stateDir, hub } = makeHub(t, "s47-move");
    await hub.start();

    openZone(hub, "alpha", {}, "user");
    openZone(hub, "beta", {}, "user");
    hub.tx(() => {
      hub.store.run("INSERT INTO neighbor (id, host, pin) VALUES ('peer-b', 'wss://peer-b.example.test/line', 'pin-peer-b')");
      hub.store.run("INSERT INTO neighbor_witness (id) VALUES ('witness-1')");
    });

    // Rejects unpaired host, witness-only host, and non-admin callers.
    await assert.rejects(moveServer(hub, "unknown-host", { name: "user", role: "user" }), e => e.code === "clash");
    await assert.rejects(moveServer(hub, "witness-1", { name: "user", role: "user" }), e => e.code === "clash");
    await assert.rejects(moveServer(hub, "peer-b", { name: "ada", role: "build", agent: true }), e => e.code === "right");

    // Track exact step invocations to prove ZERO duplicate transfers across crashes & resumes!
    const transferred = [];
    let leadCalls = 0;
    let switchCalls = 0;
    const hooks = {
      moveId: "move-s47-1",
      checkTarget: async () => ({ ok: true, freeBytes: 100 * 1024 ** 3 }),
      advertise: async () => ({ offlineDevices: ["laptop-offline"] }),
      transferZone: async ({ zone, target, epoch }) => {
        transferred.push(`${zone}->${target}@${epoch}`);
        return { ok: true };
      },
      transferLead: async () => { leadCalls++; return { ok: true }; },
      switchIngress: async () => { switchCalls++; }
    };

    // Crash after EACH step: check -> advertise -> after zone alpha -> transfer_zones -> transfer_lead -> switch_ingress!
    for (const fault of [
      { failAtStep: "check" },
      { failAtStep: "advertise" },
      { failAfterZone: "alpha" },
      { failAtStep: "transfer_zones" },
      { failAtStep: "transfer_lead" },
      { failAtStep: "switch_ingress" }
    ]) {
      await assert.rejects(
        moveServer(hub, "peer-b", { name: "user", role: "user" }, { ...hooks, ...fault }),
        e => e.code === "away"
      );
      // After zone alpha was transferred and fenced, old writer CANNOT resume writing to alpha!
      if (fault.failAfterZone === "alpha") {
        assert.throws(() => assertNotFenced(hub, "alpha"), e => e.code === "clash");
        await assert.rejects(
          hub.do("task.add", { words: ["Blocked"], options: { zone: "alpha" } }),
          { status: 409, code: "clash" }
        );
      }
    }

    // Final resume finishes cleanly with ZERO duplicate zone/lead/ingress operations!
    const done = await moveServer(hub, "peer-b", { name: "user", role: "user" }, hooks);
    assert.equal(done.ok, true);
    assert.equal(done.step, "done");
    assert.equal(done.demoted, true);
    assert.deepEqual(done.transferredZones, ["alpha", "beta"]);
    assert.deepEqual(done.offlineDevices, ["laptop-offline"]);
    assert.equal(transferred.length, 2, "each zone transferred exactly once despite 6 interruptions");
    assert.equal(leadCalls, 1, "lead transferred once");
    assert.equal(switchCalls, 1, "ingress switched once");

    // Forwarding guidance persisted at old address; old writer stays permanently fenced.
    const fwd = JSON.parse(fs.readFileSync(path.join(stateDir, "forward.json"), "utf8"));
    assert.equal(fwd.to, "peer-b");
    assert.equal(fwd.pin, "pin-peer-b");
    assert.deepEqual(fwd.offlineDevices, ["laptop-offline"]);
    assert.throws(() => assertNotFenced(hub, "beta"), e => e.code === "clash");
    assert.throws(() => assertNotFenced(hub), e => e.code === "clash");

    // Replaying with the same moveId returns idempotent completed receipt without re-running anything.
    const replay = await moveServer(hub, "peer-b", { name: "user", role: "user" }, hooks);
    assert.equal(replay.reused, true);
    assert.equal(transferred.length, 2);
    assert.equal(getMoveState(hub, "peer-b").step, "done");
  });

  test("S47 failed zone transfer restores zone fence and a subsequent move without moveId runs fresh", async t => {
    const { hub } = makeHub(t, "s47-fence-fresh");
    await hub.start();
    openZone(hub, "z1", {}, "user");
    hub.store.run("INSERT INTO neighbor (id, host, pin) VALUES ('peer-b', '127.0.0.1:9', ?)", "a".repeat(64));
    await assert.rejects(moveServer(hub, "peer-b", local, {
      checkTarget: async () => ({ ok: true, freeBytes: 1e9 }),
      advertise: async () => ({ offlineDevices: [] }),
      transferZone: async () => ({ ok: false, error: "peer unreachable" })
    }), { code: "clash" });
    assert.doesNotThrow(() => assertNotFenced(hub, "z1"));
    const opts = {
      checkTarget: async () => ({ ok: true, freeBytes: 1e9 }),
      advertise: async () => ({ offlineDevices: [] }),
      transferZone: async () => ({ ok: true }),
      transferLead: async () => ({ ok: true })
    };
    const first = await moveServer(hub, "peer-b", local, opts);
    assert.equal(first.reused, false);
    let checkedSecond = false;
    const second = await moveServer(hub, "peer-b", local, {
      ...opts,
      checkTarget: async () => { checkedSecond = true; return { ok: true, freeBytes: 1e9 }; }
    });
    assert.equal(checkedSecond, true);
    assert.equal(second.reused, false);
  });

  test("S148 key commands commit through the registered async operation, never in a synchronous transaction", async t => {
    const { hub } = makeHub(t, "key-verb");
    const call = option => hub.do("server.key", { options: { [option]: true } }, local);
    const next = await call("next");
    assert.equal(next.action, "next");
    assert.deepEqual(getKeyRotationState(hub).pins, next.pins);
    assert.equal((await call("now")).reinviteRequired, true);
  });

  test("S148 dual-pin key rotation requires durable ack from existing and reconnecting devices; time never authorizes cutover; agents/remote refused", async t => {
    const { hub } = makeHub(t, "s148-key");
    await hub.start();

    const owner = { name: "user", role: "user" };
    for (const id of ["dev-online", "dev-reconnecting", "dev-lost"]) {
      hub.tables.device.add({ id, at: hub.now(), kind: "node", person: "user", state: "open", pin: id });
    }

    // Refuses agents, remote callers, and non-owner admins (v1 never promotes member to owner).
    await assert.rejects(rotateServerKey(hub, { next: true }, { name: "ada", role: "build", agent: true }), e => e.code === "right");
    await assert.rejects(rotateServerKey(hub, { next: true }, { name: "user", role: "user", remote: true }), e => e.code === "right");
    await assert.rejects(rotateServerKey(hub, { next: true }, { name: "ops", role: "admin" }), e => e.code === "right");

    // Stage --next: advertises dual pin [current, next].
    let advertised = null;
    const staged = await rotateServerKey(hub, { next: true }, owner, {
      distribute: async payload => { advertised = payload; }
    });
    assert.equal(staged.ok, true);
    assert.equal(staged.pins.length, 2);
    assert.equal(hub.tables.front.get(1).own.pin, staged.pins[0]);
    assert.doesNotMatch(JSON.stringify(getKeyRotationState(hub)), /PRIVATE KEY/);
    assert.deepEqual(getKeyRotationState(hub).approvedDevices, ["dev-lost", "dev-online", "dev-reconnecting"]);
    assert.deepEqual(advertised.pins, staged.pins);

    // Existing online device acknowledges next pin.
    acknowledgeKeyPin(hub, { device: "dev-online", keyId: staged.nextKeyId });

    // Even after 30 days elapsed time, cutover MUST BLOCK while dev-reconnecting & dev-lost are unacknowledged!
    await assert.rejects(
      rotateServerKey(hub, { cutover: true }, owner, { now: hub.now() + 30 * 86_400_000 }),
      e => e.code === "state" && e.unacknowledged.includes("dev-reconnecting") && e.unacknowledged.includes("dev-lost")
    );

    // Reconnecting device connects later and durably acknowledges next pin; lost device is explicitly revoked.
    acknowledgeKeyPin(hub, { device: "dev-reconnecting", fingerprint: staged.pins[1] });
    hub.tables.device.set("dev-lost", { state: "cut", cut: hub.now() });
    assert.throws(() => acknowledgeKeyPin(hub, { device: "dev-lost", keyId: staged.nextKeyId }), { code: "right", status: 403 });
    await assert.rejects(rotateServerKey(hub, { cutover: true }, owner), /30 days/);

    // Now cutover succeeds atomically and shrinks pins to [nextPin]!
    const cut = await rotateServerKey(hub, { cutover: true }, owner, { now: hub.now() + 30 * 86_400_000 });
    assert.equal(hub.tables.front.get(1).own.pin, staged.pins[1]);
    assert.equal(cut.ok, true);
    assert.equal(cut.action, "cutover");
    assert.equal(cut.currentKeyId, staged.nextKeyId);
    assert.deepEqual(cut.pins, [staged.pins[1]]);
    assert.equal(getKeyRotationState(hub).next, null);

    // Emergency --now immediately rotates key, invalidates old sessions, and requires re-invite.
    for (const kind of ["program", "page"]) {
      hub.tables.device.add({ id: kind, kind, person: "user", pin: kind, at: 1, state: "open" });
    }
    hub.tables.local_page.add({ id: "old", person: "user", pin: "local", issuer: local, until: hub.now() + 10000 });
    const emerg = await rotateServerKey(hub, { now: true }, owner);
    for (const kind of ["program", "page"]) {
      assert.equal(hub.tables.device.get(kind).state, "cut");
      assert.equal(hub.tables.device.get(kind).pin, null);
    }
    assert.equal(hub.tables.local_page.count(), 0);
    assert.equal(emerg.ok, true);
    assert.equal(emerg.action, "now");
    assert.notEqual(emerg.currentKeyId, cut.currentKeyId);
    assert.equal(emerg.reinviteRequired, true);
    assert.equal(hub.tables.device.get("dev-online").state, "cut");
    assert.ok(hub.store.value("SELECT value FROM setting WHERE name = 'auth.invalidBefore'"));
  });

  test("S148 live paired hub key --next preserves connected laptop, pushes pin ack, and --cutover reconnects without re-invite", { timeout: 18000 }, async t => {
    const { pair } = await import("./pair.mjs");
    const cluster = await pair(0, { demo: true });
    t.after(() => cluster.close());
    const { a, laptop } = cluster;

    const before = await laptop.client.read("state");
    assert.ok(before.zones.some(z => z.id === "core"));

    const staged = await a.client.do("server.key", { next: true });
    assert.equal(staged.ok, true);
    assert.equal(staged.pins.length, 2);

    // Live laptop stays online immediately after --next and can read and write.
    const afterNext = await laptop.client.read("state");
    assert.ok(afterNext.zones.some(z => z.id === "core"));
    const wrote = await laptop.client.do("task.add", { title: "During dual-pin overlap", zone: "core", done: ["ok"] });
    assert.ok(wrote.id);

    // Connected laptop durably acknowledged the next pin, so --cutover is blocked ONLY by the 30-day overlap.
    await assert.rejects(a.client.do("server.key", { cutover: true }), /30 days/);

    // Advance demo clock 31 days and cut over: TLS cert rotates on the same port and laptop reconnects automatically.
    await a.client.do("demo.clock", { by: "+31d" });
    const cut = await a.client.do("server.key", { cutover: true });
    assert.equal(cut.ok, true);
    assert.equal(cut.action, "cutover");
    assert.deepEqual(cut.pins, [staged.pins[1]]);

    let reconnected = false;
    for (let i = 0; i < 40; i++) {
      try {
        const s = await laptop.client.read("state");
        if (s.zones.some(z => z.id === "core")) { reconnected = true; break; }
      } catch {}
      await new Promise(r => setTimeout(r, 150));
    }
    assert.equal(reconnected, true, "laptop failed to reconnect automatically after server key --cutover");
    const wroteAfter = await laptop.client.do("task.add", { title: "After key cutover", zone: "core", done: ["ok"] });
    assert.ok(wroteAfter.id);
  });
});
