import "./home.mjs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { nodes, wordsIn } from "./browser.mjs";

Object.assign(globalThis, { sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
const offers = [{ model: "large", name: "Large", levels: ["low", "high"] }, { model: "small", name: "Small", levels: ["low"] }];
globalThis.fetch = async (address) => Response.json(address.startsWith("/api/offers") ? offers : []);
const { verbs } = await import("../web/act.js"), { sureWindow } = await import("../web/deeds.js"), { sessionDeeds } = await import("../web/session-acts.js"), { state } = await import("../web/store.js");
for (const [name, right] of [["send", "say"], ["agent.hold", "lead"], ["agent.go", "lead"], ["agent.set", "lead"], ["agent.close", "lead"]]) verbs.set(name, { name, right, args: [] });

const one = { name: "ben", origin: "hub", state: "working", zone: "core", harness: "play", model: "large", machine: "here", tasks: [], helpers: [], runs: [] };
const deeds = (s) => nodes(sessionDeeds({ ...one, ...s })).filter((node) => node.tag === "button"), names = (s) => deeds(s).map((node) => wordsIn(node));
beforeEach(async () => { Object.assign(state, { ready: true, owner: true, who: { person: "user", rights: { "*": 5 } } }); location.hostname = "localhost"; sessionDeeds(one); await new Promise((next) => setTimeout(next, 5)); });

test("W12 what stands beside a session follows from who opened it, how it stands and what the reader may do", () => {
  assert.deepEqual(names(), ["Write to it", "Pause", "Adjust", "Open its terminal", "End"]);
  assert.deepEqual(names({ state: "held" }), ["Write to it", "Go on", "Adjust", "Open its terminal", "End"]);
  assert.deepEqual(names({ origin: null }), ["Write to it"], "whoever opened a conversation himself ends it himself");
  assert.deepEqual(names({ state: "visited" }), ["Write to it"], "while somebody works in its terminal the page leaves it alone");
  assert.deepEqual(names({ machine: "studio" }), ["Write to it", "Pause", "Adjust", "End"], "a terminal opens only on its own machine");
  location.hostname = "board.test";
  assert.deepEqual(names(), ["Write to it", "Pause", "Adjust", "End"], "and never through a line from outside");
  Object.assign(state, { owner: undefined, who: { person: "ana", rights: { core: 2 } } });
  assert.deepEqual(names(), ["Write to it"]);
  state.who.rights.core = 1;
  assert.deepEqual(names(), []);
  assert.equal(sessionDeeds({ ...one, ended: 9 }), null);
});

test("W12 before a session ends its page says what stops with it and offers to pause it", () => {
  const busy = { tasks: [{ id: "a", title: "Find one line", state: "doing", part: "build" }, { id: "b", title: "Done long ago", state: "done", part: "build" }], helpers: [{ name: "h1" }, { name: "h2", ended: 5 }], runs: [{ id: 1, state: "running" }, { id: 2, state: "passed" }] };
  deeds(busy).at(-1).props.onclick();
  const said = wordsIn(sureWindow());
  assert.match(said, /End “ben”.*for good.*It is working on “Find one line” 1 helper works for it 1 test runs.*End it Pause instead Cancel/);
  assert.doesNotMatch(said, /Done long ago/);
});

test("W12 a model offers only the effort that it knows", () => {
  deeds().find((node) => wordsIn(node) === "Adjust").props.onclick();
  const levels = () => nodes(sureWindow()).filter((node) => node.props?.role === "radiogroup").map((node) => nodes(node.children).filter((child) => child.props?.role === "radio").map((child) => wordsIn(child)));
  assert.deepEqual(levels().slice(0, 2), [["Large", "Small"], ["low", "high"]]);
  nodes(sureWindow()).find((node) => node.props?.role === "radio" && wordsIn(node) === "Small").props.onclick();
  assert.deepEqual(levels()[1], ["low"]);
});
