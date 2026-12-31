import { h } from "./dom.js";
import { explain } from "./legend.js";
import { wideOf } from "./pen.js";
import { learn, t } from "./say.js";

learn({
  "Its way, step by step": "经过的步骤", "Main line": "主线", "Somebody works on it": "有人处理", "It left the main line when somebody began; the longer the step took, the longer the line": "有人开工时离开主线；步骤越久，线越长",
  "In test": "测试中", "Sent back": "退回", "Joined": "合入", "Nobody at work": "无人处理", "It waited for a free session, for a tester or for a decision": "等待空闲会话、测试或决定", "Still to come": "尚未发生", "What follows as soon as this step is done": "这一步完成后接着要做的事",
});
const line = (kind, tone, d = "M1 8H27") => () => h("svg", { class: "track sample", viewBox: "0 0 28 16", width: 28, height: 16 }, h("path", { class: kind + " " + tone, d }));
explain({
  "line/work": { draw: line("work", "ai", "M1 3C9 3 7 12 15 12H27"), name: "Somebody works on it", says: "It left the main line when somebody began; the longer the step took, the longer the line" },
  "line/test": { draw: line("work", "test"), name: "In test" }, "line/back": { draw: line("work", "warn", "M1 12C9 12 7 3 15 3H27"), name: "Sent back" }, "line/join": { draw: line("work", "good", "M1 12C9 12 7 3 15 3H27"), name: "Joined" },
  "line/wait": { draw: line("wait", "soft"), name: "Nobody at work", says: "It waited for a free session, for a tester or for a decision" }, "line/ahead": { draw: line("ahead", "soft"), name: "Still to come", says: "What follows as soon as this step is done" }
});

const PITCH = 42, TOP = 30, BEND = 26, END = 22, MINUTE = 60_000;
/** How much room a step gets: what took longer is longer, and its words always fit. How long each took in truth say its words, and the shares of the whole stand below. */
const ROOM = { wait: [76, 8, 120], work: [98, 13, 190], test: [84, 11, 140], join: [70, 5, 96] }, CLOSE = { wait: [54, 4, 68], work: [64, 7, 96], test: [58, 5, 80], join: [50, 3, 64] }, MANY = 9;
/** The words of a step with what stands around them (detail.css); of many steps only how long they took is said. */
const wordy = ({ name = "", says = "", isAhead }, isClose) => name || says ? Math.ceil((isClose && !isAhead ? 0 : wideOf(name, isAhead ? "regular" : "medium")) + wideOf(says) + 32) : 0;
export const roomFor = (kind, ms = 0, rooms = ROOM) => { const [least, more, most] = rooms[kind] ?? rooms.work; return Math.round(Math.min(most, least + more * Math.log2(1 + ms / (5 * MINUTE)))); };

/** Where every step lies: {x, wide, from, lane}, and how wide all of them are. */
export function laid(pieces, ahead = []) {
  const isClose = pieces.length > MANY, rooms = isClose ? CLOSE : ROOM;
  let x = END, from = 0;
  const steps = [...pieces.map((one, i) => ({ key: "step " + i, ...one })), ...ahead.map((one, i) => ({ ...one, key: "to come " + i, isAhead: true }))].map(one => { // none of the two takes the place of the other in the picture
    const wide = Math.max(one.isAhead ? rooms.join[0] : roomFor(one.kind, one.ms, rooms), wordy(one, isClose)) + (one.lane === from ? 0 : BEND), step = { ...one, x, wide, from };
    x += wide; from = one.lane;
    return step;
  });
  return { steps, wide: x + END };
}
const at = lane => TOP + PITCH * lane;

/**
 * The way of a thing as Git draws one: the first of LANES is the main line, the others are what happens beside it. PIECES are {key, kind, lane, tone, name, says, told, knot,
 * ms}: each begins where the one before ended, and where it lies on another lane the line bends over to it. AHEAD are the steps that are still to come, {lane, name}.
 * END is the sign at which the way ends when it is over: on the main line when it was joined, otherwise where it stood. A lane on which nothing lies is left out.
 */
export function track({ id, lanes: named, pieces: drawn, ahead: next = [], end, isMain = true, open }) {
  const used = [...new Set([...(isMain ? [0] : []), ...[...drawn, ...next].map(one => one.lane)])].sort((a, b) => a - b), lanes = used.map(i => named[i]), [pieces, ahead] = [drawn, next].map(list => list.map(one => ({ ...one, lane: used.indexOf(one.lane) })));
  const { steps, wide } = laid(pieces, ahead), high = at(lanes.length - 1) + 14, left = x => +(100 * x / wide).toFixed(3) + "%", first = steps.find(one => one.lane > 0)?.x ?? wide, joined = steps.findLast(one => one.kind === "join" && one.tone === "good" && !one.isAhead), now = !end && pieces.at(-1) && steps[pieces.length - 1];
  const bend = ({ x, from, lane }) => from === lane ? `M${x} ${at(lane)}` : `M${x} ${at(from)}C${x + BEND * .62} ${at(from)} ${x + BEND * .38} ${at(lane)} ${x + BEND} ${at(lane)}`;
  const walk = event => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key], all = [...event.currentTarget.querySelectorAll("button")], here = all.indexOf(document.activeElement);
    if (!step || here < 0) return;
    event.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, here + step))]?.focus();
  };
  return h("figure", { class: pieces.length > MANY ? "track close" : "track", key: "way " + id, "aria-label": t("Its way, step by step") },
    h("div", { class: "way-names", style: `height: ${high}px` }, lanes.map((name, i) => h("span", { key: name, style: `top: ${at(i)}px` }, t(name)))),
    h("div", { class: "way-room", tabindex: -1, drawn: node => { if (node.long !== wide) { node.long = wide; node.scrollLeft = node.scrollWidth; } } },
      h("div", { class: "way-steps", role: "group", style: `min-width: ${wide}px; height: ${high}px`, onkeydown: walk },
        h("svg", { viewBox: `0 0 ${wide} ${high}`, preserveAspectRatio: "none", "aria-hidden": "true" },
          isMain && [h("path", { key: "main", class: "main", d: `M0 ${TOP}H${wide}` }), h("path", { key: "before", class: "main soft", d: `M${END / 2} ${TOP}H${first}` })],
          steps.map(one => (one.lane || one.from || one.kind !== "wait") && h("path", { key: one.key, class: (one.isAhead ? "ahead" : one.kind === "wait" ? "wait" : "work") + " " + (one.isAhead ? "soft" : one.tone), "data-sign": "line/" + (one.isAhead ? "ahead" : one.kind !== "wait" && ["warn", "bad"].includes(one.tone) ? "back" : one.kind), d: bend(one) + `H${one.x + one.wide}` })),
          joined && isMain && h("path", { key: "after", class: "main good", d: `M${joined.x + BEND} ${TOP}H${wide}` })),
        isMain && h("i", { key: "begin", class: "way-knot begin", style: `left: ${left(END / 2)}; top: ${TOP}px` }),
        steps.map((one, i) => {
          const x = one.x + (one.from === one.lane ? 0 : BEND), words = [h("b", { class: one.tone }, one.name), one.says && h("small", null, one.says)], place = `left: ${left(x)}; width: ${left(one.x + one.wide - x)}; top: ${at(one.lane) - 26}px`;
          return one.isAhead ? h("span", { key: "words " + one.key, class: "way-step ahead", style: place }, one.name)
            : h("button", { key: "words " + one.key, type: "button", class: "way-step " + one.kind, style: place, tabindex: i ? -1 : 0, tip: one.told, "aria-label": one.told, onclick: () => open?.(one) }, words);
        }),
        steps.map(one => (one.knot || one.isAhead) && h("i", { key: "knot " + one.key, class: "way-knot " + (one.isAhead ? "ahead" : one.tone ?? ""), style: `left: ${left(one.x + (one.from === one.lane ? 0 : BEND))}; top: ${at(one.lane)}px` }, one.knot)),
        now && h("i", { key: "now", class: "way-knot now " + (now.tone ?? ""), style: `left: ${left(now.x + now.wide)}; top: ${at(now.lane)}px` }),
        end && h("i", { key: "end", class: "way-knot end", style: `left: ${left(wide - END)}; top: ${at(joined || isMain && steps.at(-1)?.lane === 0 ? 0 : steps.at(-1)?.lane ?? 0)}px` }, end))));
}
