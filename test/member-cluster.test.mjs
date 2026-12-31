import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { kernel } from "./kernel.mjs";
import { entrance } from "../core/entrance.mjs";
import { identity, Link, secure } from "../core/link.mjs";
import { acceptMember, unpack } from "../modules/member/line.mjs";
import { local } from "../core/rights.mjs";

function cluster(t) {
  const ids = ["a", "b", "c"], key = { kid: "shared", key: randomBytes(32) };
  const lines = {}, time = { now: 100_000 }, cut = new Set();
  const hubs = ids.map(id => {
    const hub = kernel(t), handlers = {};
    hub.now = hub.clock.steady = () => time.now;
    hub.later = () => {};
    hub.peer = {
      id, seed: "a", stop() {}, own: { generation: { life: 1, incarnation: "grid", board: "grid" }, witness: false },
      sealingKey: () => key, witnesses: () => [], voters: () => ids.slice(), copies: () => ids.slice(),
      ids: () => ids.filter(other => other !== id && !cut.has(other)),
      handle: (kind, fn) => { handlers[kind] = fn; },
      async request(to, kind, args) {
        if (cut.has(id) || cut.has(to)) throw Error("cut");
        return lines[to][kind](structuredClone(args), id);
      }
    };
    lines[id] = handlers;
    hub.join(id);
    return hub;
  });
  for (const follower of hubs.slice(1)) follower.ledger.apply(hubs[0].ledger.snapshot());
  return { a: hubs[0], b: hubs[1], c: hubs[2], hubs, cut };
}

async function withDocs({ a, hubs }) {
  await a.do("zone.open", { words: ["docs"], options: { home: "a" } }, local);
  for (const h of hubs.slice(1)) for (const line of a.ledger.follow("a", h.ledger.seq("a"))) h.ledger.apply(line);
}

async function followerEntrance(t, hub) {
  const own = identity();
  const details = { pin: own.pin, board: "grid", incarnation: "grid", life: 1, server: hub.peer.id };
  const server = entrance(own, acceptMember(hub, details));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const url = "tls://127.0.0.1:" + server.address().port;
  details.at = [{ url, pin: own.pin }];
  hub.live.public = { open: true, at: details.at };
  return { own, url };
}

async function openDoor(t, door, device = identity()) {
  const socket = await secure(device, door.url, door.own.pin);
  const line = new Link(socket, { dial: true, hello: "node" });
  t.after(() => line.close());
  await line.ready;
  return line;
}

async function joinThrough(t, door, code) {
  const line = await openDoor(t, door);
  return line.request("join", { protocol: [1, 1], version: "1.0", name: "desk", secret: unpack(code).secret, system: "synthetic" });
}

test("#36966 join through a follower public entrance confirms with the elected leader across all three voters", { timeout: 10000 }, async t => {
  const group = cluster(t), { a, b, c } = group;
  await a.live.helm.tick();
  await withDocs(group);
  assert.equal(a.live.helm.lead(), "a");
  const door = await followerEntrance(t, b);
  const { code } = await a.do("member.invite", { args: { name: "ana", zone: ["docs"], right: "work" } }, local);
  const line = await openDoor(t, door);
  const joined = await line.request("join", { protocol: [1, 1], version: "1.0", name: "desk", secret: unpack(code).secret, system: "synthetic" });
  assert.equal(joined.you, "ana.desk");
  assert.equal(joined.person, "ana");
  assert.equal(joined.state, "open");
  for (const h of [a, b, c]) {
    assert.equal(h.tables.device.get("ana.desk")?.state, "open");
    assert.equal(h.tables.person.get("ana")?.state, "open");
  }
  assert.notEqual(a.tables.invite.first().used, null);
  const people = await line.request("read", { read: "people" });
  assert.ok(people.rows.some(row => row.id === "ana"));
});

test("#36966 a follower public entrance still joins with one of three voters offline", { timeout: 10000 }, async t => {
  const group = cluster(t), { a, b, cut } = group;
  await a.live.helm.tick();
  await withDocs(group);
  cut.add("c");
  const door = await followerEntrance(t, b);
  const { code } = await a.do("member.invite", { args: { name: "bea", zone: ["docs"], right: "work" } }, local);
  const joined = await joinThrough(t, door, code);
  assert.equal(joined.you, "bea.desk");
  assert.equal(joined.state, "open");
  assert.equal(a.tables.device.get("bea.desk")?.state, "open");
  assert.equal(b.tables.device.get("bea.desk")?.state, "open");
});

test("#36966 a follower public entrance fails closed when the leader loses its majority", { timeout: 10000 }, async t => {
  const group = cluster(t), { a, b } = group;
  await a.live.helm.tick();
  await withDocs(group);
  const door = await followerEntrance(t, b);
  const { code } = await a.do("member.invite", { args: { name: "cleo", zone: ["docs"], right: "work" } }, local);
  const request = a.peer.request;
  a.peer.request = async () => { throw Error("no route to voters"); };
  try {
    await assert.rejects(joinThrough(t, door, code), error => error.status === 503 && /leader cannot confirm/.test(error.message));
  } finally { a.peer.request = request; }
  assert.equal(a.tables.device.get("cleo.desk"), undefined);
  assert.equal(b.tables.device.get("cleo.desk"), undefined);
  assert.equal(a.tables.invite.first().used, null);
});
