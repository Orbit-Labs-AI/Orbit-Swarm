import { duplexPair } from "node:stream";
import { kernel } from "./kernel.mjs";
import { local } from "../core/rights.mjs";
import { Peers } from "../modules/peer.mjs";

export async function paired(t) {
  const a = kernel(t), b = kernel(t), [x, y] = duplexPair();
  const time = { a: 100000, b: 100000 };
  for (const [id, h] of [["a", a], ["b", b]]) {
    h.now = () => time[id];
    h.clock.steady = () => time[id];
    h.later = () => {};
    new Peers(h, { id, seed: "a" });
  }
  await Promise.all([a.peer.attach(x, { dial: true }), b.peer.attach(y)]);
  await b.ledger.wait("a", 1);
  await a.live.helm.tick();
  await Promise.all([a.ledger.numbers.refill(), b.ledger.numbers.refill()]);
  const sync = (one, two) => two.ledger.wait(one.ledger.id, one.ledger.seq(one.ledger.id));
  await a.do("zone.open", { words: ["core"], options: { home: "a" } }, local);
  await a.do("zone.open", { words: ["pzone"], options: { home: "b" } }, local);
  await sync(a, b);
  await sync(b, a);
  return { a, b, sync, time };
}
