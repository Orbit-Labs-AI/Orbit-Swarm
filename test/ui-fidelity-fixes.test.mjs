import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { speak, wordsIn } from "./browser.mjs";

const { state } = await import("../web/store.js");
const { members } = await import("../web/members.js");
const { correctionFacts } = await import("../web/answer.js");

test("S6-11 members show shared rights and never call hidden devices no device", () => {
  state.zones = new Map([["docs", { id: "docs", title: "Docs" }]]);
  state.who = { person: "user" };
  speak("en");
  const row = { id: "ana", title: "Ana", grants: [{ zone: "docs", right: "admin", until: null }], deviceCount: null, isMe: false };
  const hidden = { id: "bo", title: "Bo", grants: null, deviceCount: null, isMe: false };
  const text = wordsIn(members([row, hidden]));
  assert.match(text, /manages\s+Docs/);
  assert.match(text, /Not shown/);
  assert.doesNotMatch(text, /sees nothing|no device/);
  speak("zh");
  const zh = wordsIn(members([row, hidden]));
  assert.match(zh, /管理\s+Docs/);
  assert.match(zh, /未显示/);
  assert.doesNotMatch(zh, /看不到|没有设备/);
});

test("H2 correction facts name the votes needed and what turning the answer round touches", () => {
  speak("en");
  const facts = correctionFacts({ voices: 2, type: "permission", data: {}, did: { ready: [] } });
  assert.match(facts[0], /2 people must agree/);
  assert.match(facts[1], /permission kept from this decision ends/);
  assert.match(correctionFacts({ type: "held", data: {}, did: { ready: [] } }).join(" "), /withdrawn/);
  assert.match(correctionFacts({ type: "finished", data: { request: "core-1" }, did: { ready: [] } }).join(" "), /opens again/);
  speak("zh");
  const zh = correctionFacts({ voices: 2, type: "permission", data: {}, did: { ready: [] } });
  assert.match(zh[0], /需要 2 个人同意/);
  assert.match(zh[1], /长期许可会立即失效/);
  assert.match(correctionFacts({ type: "held", data: {}, did: { ready: [] } }).join(" "), /撤回/);
});
