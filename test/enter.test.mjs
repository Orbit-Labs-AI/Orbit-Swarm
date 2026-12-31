import "./home.mjs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { ground } from "./browser.mjs";

/* The door as each visitor meets it: a tab of a browser whose tabs share one storage. */
const kept = new Map(), root = document.documentElement, heard = {};
let opened = 0, answer, asked, went, door;
globalThis.localStorage = new Proxy({ getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => { kept.set(key, String(value)); }, removeItem: (key) => { kept.delete(key); } }, { ownKeys: () => [...kept.keys()], getOwnPropertyDescriptor: (_, key) => (kept.has(key) ? { value: kept.get(key), enumerable: true, configurable: true } : undefined) });
const tab = new Map();
globalThis.sessionStorage = { setItem: (key, value) => { tab.set(key, value); } };
globalThis.addEventListener = (kind, hear) => { heard[kind] = hear; };
globalThis.fetch = async (address, { body }) => { asked.push([address, JSON.parse(body).code]); return answer(); };
const says = (status, body) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
async function visit(address, { name = "login", command = "swarm open", lang = "en" } = {}) {
  const { pathname, search, hash } = new URL(address, "http://board");
  went = undefined; door = ground();
  Object.assign(root, { lang }); root.dataset = { case: name, command };
  Object.assign(globalThis, { location: { host: "board", pathname, search, hash, assign: (to) => { went = to; }, replace: (to) => { went = to; }, reload: () => { went = "again"; } }, history: { replaceState: (_, __, to) => { location.cleaned = to; } } });
  document.getElementById = () => door;
  await import("../web/enter.js?visit=" + ++opened);
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
  return door.words.replace(/\s+/g, " ").trim();
}
beforeEach(() => { kept.clear(); tab.clear(); asked = []; answer = () => says(200, { ok: true }); });

test("A7 whoever has no login is told how to get one, and the new link leads to the page he had wanted, in whichever tab it opens", async () => {
  assert.match(await visit("/?period=archive#/task/T12"), /isn't signed in yet.*swarm open Copy/);
  await visit("/enter#one-time-code");
  assert.deepEqual([asked, location.cleaned, went], [[["/enter", "one-time-code"]], "/enter", "/?period=archive#/task/T12"]);
  assert.equal(tab.size, 0);
  await visit("/enter#another");
  assert.equal(went, "/", "it is remembered for one visit");
  assert.deepEqual([...tab.keys()], ["swarm entered"], "who named no place gets the first one from the board");
  await visit("/#/task/T12");
  await visit("/enter?next=https://elsewhere.invalid#third#/task/T7");
  assert.equal(went, "/?next=https://elsewhere.invalid#/task/T7", "what the link itself names comes first, and nothing leads away from here");
  kept.set("swarm return", Date.now() - 3_600_000 + " #/task/T12");
  await visit("/enter#fourth");
  assert.equal(went, "/", "after an hour nobody waits for it any more");
});
test("A7 from outside a pasted link opens, one of another board says whose it is, and other words lead nowhere", async () => {
  const outside = { command: "swarm open --phone" }, code = "abcdefghijklmnopqrstuv", find = (node, tag) => (node.localName === tag ? node : (node.childNodes ?? []).map((one) => find(one, tag)).find(Boolean));
  const paste = (value) => { went = undefined; find(door, "form").onsubmit({ preventDefault() {}, currentTarget: { elements: { link: { value } } } }); return [went, door.words.replace(/\s+/g, " ")]; };
  assert.match(await visit("/", outside), /Orbit Swarm Coding agents and people.*private.*Sign in.*swarm open --phone Copy What is Orbit Swarm/);
  for (const [given, to] of [["https://board/enter#" + code + "#/task/T7", code + "#/task/T7"], [" " + code + "\n", code]]) assert.equal(paste(given)[0], "/enter#" + to);
  for (const [given, said] of [["https://elsewhere.invalid/enter#" + code, /belongs to another board, elsewhere\.invalid/], ["swarm open --phone", /no sign-in link/], ["javascript:alert(1)//" + code, /no sign-in link/]]) {
    const [to, words] = paste(given);
    assert.equal(to, undefined);
    assert.match(words, said);
  }
  assert.equal(find((await visit("/"), door), "form"), undefined, "at home the command opens the board by itself");
});
test("A7 a link that no longer works says why, in the language of the reader", async () => {
  for (const [name, english, chinese] of [["used", /has been used already/, /已经用过/], ["expired", /has run out/, /已经过期/], ["revoked", /is signed out/, /已退出登录/]]) for (const [lang, words] of [["en", english], ["zh", chinese]]) {
    answer = () => says(403, { error: "auth", case: name });
    assert.match(await visit("/enter#old", { lang }), words);
    assert.equal(went, undefined);
  }
  answer = () => says(403, "nothing here");
  assert.match(await visit("/enter#old"), /has run out/);
  kept.set("swarm language", "zh");
  assert.match(await visit("/", { name: "revoked" }), /这个浏览器已退出登录/, "the language that he has chosen on this device");
});
test("S64 a phone that was cut off keeps nothing, not even where its owner had been; only the server can say so, never an address", async () => {
  const words = () => { kept.set("swarm draft b1|alice|page new", '{"text":"a wish"}'); };
  words();
  const cut = await visit("/?zone=core#/tasks?find=secret", { name: "revoked", command: "swarm open --phone" });
  assert.match(cut, /is signed out.*swarm open --phone Copy/);
  assert.doesNotMatch(cut, /the page you wanted/, "which it no longer knows");
  assert.deepEqual([[...kept.keys()], location.cleaned], [[], "/"]);
  words();
  assert.match(await visit("/enter#revoked", { command: "swarm open --phone" }), /is signed out/);
  assert.equal(kept.size, 1);
  await visit("/#/tasks", { name: "revoked" });
  assert.equal(kept.size, 2, "at home a login that has run out keeps the words, and where he wanted to go");
});
test("A7 a new link opens in the tab that shows the old one", async () => {
  answer = () => says(403, { error: "auth", case: "used" });
  await visit("/enter#old");
  answer = () => says(200, { ok: true });
  location.hash = "#new";
  heard.hashchange();
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
  assert.deepEqual([asked.at(-1), went], [["/enter", "new"], "/"]);
});
test("A7 an invitation comes with its command and isn't used up here; a guest may go in; a demo begins anew", async () => {
  assert.match(await visit("/enter#swarm1-abc_def"), /You are invited.*swarm join swarm1-abc_def Copy/);
  assert.deepEqual([asked, location.cleaned], [[], "/enter"]);
  assert.match(await visit("/enter#/tasks", { name: "guest", command: "swarm open --phone" }), /as a guest.*Look around/);
});
test("A7 a demo that runs names its own link, which lasts as long; it has ended only when nobody answers", async () => {
  const demo = (address, more) => visit(address, { command: "swarm demo", ...more });
  for (const name of ["login", "revoked"]) {
    const said = await demo("/", { name });
    assert.match(said, /The link stands in the terminal where the demo runs/);
    assert.doesNotMatch(said, /ended|swarm open|Copy/);
  }
  answer = () => says(403, { error: "auth", case: "expired" });
  assert.match(await demo("/enter#of-another"), /belongs to another demo.*stands in the terminal/);
  answer = () => says(503, "busy");
  assert.doesNotMatch(await demo("/enter#code"), /ended/);
  answer = () => { throw new TypeError("no line"); };
  assert.match(await demo("/enter#code"), /This demo has ended.*swarm demo Copy/);
});
test("A7 a server that doesn't answer keeps the link for another try", async () => {
  answer = () => { throw new TypeError("no line"); };
  assert.match(await visit("/enter#code"), /does not answer.*Try again/);
  assert.equal(went, undefined);
});
