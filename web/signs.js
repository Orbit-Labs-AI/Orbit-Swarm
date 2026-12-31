import { h } from "./dom.js";
import { MODELS, SIGNS } from "./icons.js";
import { explain } from "./legend.js";
import { titled } from "./parts.js";
import { learn, t } from "./say.js";
import { typesOf } from "./types.js";

learn({
  "A star is a task; the larger it is, the more work is in it": "一颗恒星是一个任务，越大表示工作量越大",
  "A planet with a bright trail; its color is that of its model": "带有明亮尾迹的行星，颜色代表模型",
  "Has done its work": "已完成工作", "It stays with the star that it worked on": "留在它完成的任务旁",
  "Waits for an answer": "等待回答", "Has asked and heard nothing yet; point at it to see whom": "已提问，还没有收到回答；指向它可以看到问的是谁", "Needs help": "需要帮助", "The session is stuck or was lost": "会话卡住或已丢失",
  Lead: "主管", "Takes in what you want; everything begins and ends here": "接收需求，统筹任务起止", "Light of a zone": "分区的星光", "Blue in the arms, brighter where sessions are at work; warm where the oldest tasks lie": "旋臂呈蓝色，有会话工作时更亮；最早的任务所在处呈暖色",
  Spiral: "旋涡星系", "An arm for each line of work that goes on side by side, a module or a chain of tasks: the first task at the core, the last outside": "每条并行的工作线（模块或任务链）各成一条旋臂，最早的任务在核心，最新的在外侧",
  Bar: "棒旋星系", "Two lines of work set out from both ends of a bar, on which the first tasks lie": "两条工作线从棒的两端伸出，最早的任务在棒上",
  Ring: "环状星系", "A module that goes in rounds, or in which much goes on side by side, runs around everything else": "一个循环模块，或同时推进许多任务的模块，环绕其余任务",
  "Broken arms": "絮状旋涡", "Many short chains, each a small piece of an arm": "许多短任务链，各成一小段旋臂", "Round cluster": "球状星团", "Many tasks, hardly any of which waits for another": "任务众多，彼此几乎没有依赖", Handful: "疏散星团", "Only a few tasks yet": "任务还不多",
  Threads: "宇宙纤维", "Join zones that have to do with each other and glow while messages run along them": "连接有往来的分区，消息经过时会发亮", "Far stars": "远处的星", "The gold ones are tasks finished in earlier chapters": "金色的是此前各章节完成的任务",
  "Depends on": "依赖关系", "Light runs from what comes first to what comes after; shown for the star that one points at": "光从前置任务流向后续任务，指向某颗恒星时显示",
  "Two talked": "刚刚交流过", "Connects the sender and the recipient, and fades within two minutes": "连接发送者和接收者，两分钟内淡去",
  "Somebody told the session to stop; it goes on when it is let": "有人让会话暂停，放行后继续", "Another post": "另一个岗位", "The same session holds a further post in this zone; both light up together": "同一会话在该分区兼任另一岗位，指向时两处同时点亮", "Came back": "被退回过", "Each ring in a star is one time that it came back from the test": "恒星上的每一圈环纹表示一次测试退回",
  "A talk in turns": "对话", "Both arcs stay as long as the two talk": "对话结束前，两条弧线一直保留", "Kept back": "被拦下", "It stands halfway until somebody lets it go or drops it": "停在途中，等待放行或驳回", "A relay": "接力", "The light grows with every station": "每经过一站，光变得更粗",
  "Said no": "否决", "A vote or an approval ends with a ring around whoever asked, gold for yes and red for no": "投票或审批结束时，发起者周围亮起一圈光，通过为金色，未通过为红色",
  "A message": "消息", "Runs along the arc to whom it is for": "沿弧线移向接收者", "A question": "提问", "An answer": "回答", "To everybody": "发给所有人", "One light travels to each recipient": "每位接收者都会收到一个光点", "Message received": "收到消息", "One thin ring runs out": "一圈细环向外散开",
});
const picture = (...parts) => () => h("svg", { viewBox: "0 0 24 14", width: 24, height: 14, fill: "none", "stroke-width": 1.4, "stroke-linecap": "round" }, parts.map(([tag, props]) => h(tag, props)));
const disc = (cx, cy, r, color, more) => ["circle", { cx, cy, r, fill: color, ...more }], ring = (r, color, more) => ["circle", { cx: 12, cy: 7, r, stroke: color, ...more }];
/** The arms of a galaxy around its core, each a line. */
const arms = (...lines) => picture(...lines.map((d) => ["path", { d, stroke: "var(--ai)", "stroke-width": 1.6 }]), disc(12, 7, 1.9, "var(--good-area)"));
const runs = (color) => picture(["path", { d: "M3 11Q10 2 19 6", stroke: color }], disc(19.5, 6.2, 2.2, color));

/** How a star looks by the state of its task, small enough to stand in a line of words: its glow, its body, and what lies in it. */
const LOOK = {
  waiting: [["glow", 5, .3], ["dust", 2.4, .75]], ready: [["ring", 3.7, 1]], doing: [["glow", 7.5, .26], ["glow", 5.6, .3], ["body", 3.8, 1]], verify: [["glow", 7.2, .26], ["body", 4, 1], ["heart", 2.2, 1]], landing: [["glow", 7.2, .26], ["body", 4, 1], ["heart", 3, 1]],
  held: [["glow", 7.5, .28], ["body", 4.8, 1]], done: [["glow", 6, .2], ["body", 3.9, 1]],
};
export function starSign(state) {
  const look = LOOK[state], { name, says } = SIGNS[state] ?? {};
  return h("span", { class: "sign star-sign " + state, "data-sign": look ? "star/" + state : null, tip: name ? t("{name}: {what}", { name: t(name), what: t(says) }) : null },
    h("svg", { viewBox: "0 0 16 16", "aria-hidden": "true" }, (look ?? []).map(([part, r, opacity]) => h("circle", { class: part, cx: 8, cy: 8, r, opacity }))));
}
explain(Object.fromEntries(Object.keys(LOOK).map((state) => ["star/" + state, { draw: () => starSign(state), name: SIGNS[state].name, says: SIGNS[state].says }])));

/** What the picture of the zones draws besides its stars. */
explain({
  "planet/works": { draw: picture(["path", { d: "M3 9Q9 13 16 8", stroke: "var(--ai)", opacity: 0.5 }], disc(17.5, 6.5, 3, "var(--astra)")), name: "Working", says: "A planet with a bright trail; its color is that of its model" },
  "planet/rests": { draw: picture(disc(12, 7, 2.6, "var(--opus55)", { opacity: 0.6 })), name: "Has done its work", says: "It stays with the star that it worked on" },
  "planet/asks": { draw: picture(disc(12, 7, 6, "var(--warn)", { opacity: 0.3 }), disc(12, 7, 3, "var(--warn)")), name: "Waits for an answer", says: "Has asked and heard nothing yet; point at it to see whom" },
  "planet/help": { draw: picture(disc(12, 7, 6, "var(--bad)", { opacity: 0.3 }), disc(12, 7, 3, "var(--bad)")), name: "Needs help", says: "The session is stuck or was lost" },
  "planet/visit": { draw: picture(disc(12, 7, 2.8, "var(--astra)"), ring(5.8, "var(--good)", { "stroke-width": 1.2 })), name: "Visited in its terminal", says: "Its owner works with it himself; the hub leaves it alone" },
  "planet/held": { draw: picture(disc(12, 7, 6, "var(--warn)", { opacity: 0.3 }), disc(12, 7, 3, "var(--warn)")), name: "On hold", says: "Somebody told the session to stop; it goes on when it is let" },
  "planet/post": { draw: picture(["circle", { cx: 12, cy: 7, r: 3.2, stroke: "var(--opus55)", "stroke-width": 1.6, opacity: 0.8 }]), name: "Another post", says: "The same session holds a further post in this zone; both light up together" },
  "mark/ring": { draw: picture(disc(12, 7, 6, "var(--ai)"), ring(3.6, "var(--raised)", { "stroke-width": 1, opacity: 0.6 })), name: "Came back", says: "Each ring in a star is one time that it came back from the test" },
  "mark/lead": { draw: picture(disc(12, 7, 6.5, "var(--gold)", { opacity: 0.35 }), disc(12, 7, 4, "var(--gold)")), name: "Lead", says: "Takes in what you want; everything begins and ends here" },
  "form/spiral": { draw: arms("M12 7C13 4.5 17 4 19 6.5S19 12 15 12.6", "M12 7C11 9.5 7 10 5 7.5S5 2 9 1.4"), name: "Spiral", says: "An arm for each line of work that goes on side by side, a module or a chain of tasks: the first task at the core, the last outside" },
  "form/barred": { draw: arms("M8 7H16", "M16 7C17.5 9.5 14 12.6 9 12.4", "M8 7C6.5 4.5 10 1.4 15 1.6"), name: "Bar", says: "Two lines of work set out from both ends of a bar, on which the first tasks lie" },
  "form/ring": { draw: picture(["ellipse", { cx: 12, cy: 7, rx: 9, ry: 5, stroke: "var(--ai)", "stroke-width": 1.6 }], disc(12, 7, 2.2, "var(--good-area)")), name: "Ring", says: "A module that goes in rounds, or in which much goes on side by side, runs around everything else" },
  "form/flock": { draw: arms("M12 7C13 5.5 14.5 5 16 5.5", "M12 7C11 8.5 9.5 9 8 8.5", "M17.5 9C16.5 10.8 14.5 11.6 12.6 11.4", "M6.5 5C7.5 3.2 9.5 2.4 11.4 2.6"), name: "Broken arms", says: "Many short chains, each a small piece of an arm" },
  "form/globe": { draw: picture(...[[12, 7, 1.7], [9.6, 5.8, 1.1], [14.4, 8.2, 1.1], [10.6, 9.5, 1], [13.4, 4.4, 1], [7.4, 8.2, 0.8], [16.6, 5.8, 0.8], [12, 11.8, 0.7], [11.6, 2.2, 0.7]].map(([x, y, r]) => disc(x, y, r, "var(--good-area)"))), name: "Round cluster", says: "Many tasks, hardly any of which waits for another" },
  "form/handful": { draw: picture(disc(12, 7, 7, "var(--ai)", { opacity: 0.16 }), ...[[8, 5, 1.4], [13, 4.4, 1.2], [15.4, 8.6, 1.5], [10.4, 9.8, 1.1]].map(([x, y, r]) => disc(x, y, r, "var(--good-area)"))), name: "Handful", says: "Only a few tasks yet" },
  "form/web": { draw: picture(["path", { d: "M1 10Q7 3 12 7T23 4", stroke: "var(--ai)", opacity: 0.8 }], ["path", { d: "M1 10Q8 11 12 7T23 4", stroke: "var(--ai)", opacity: 0.4 }], disc(12, 7, 1.7, "var(--ai)")), name: "Threads", says: "Join zones that have to do with each other and glow while messages run along them" },
  "mark/gas": { draw: picture(disc(8, 7, 7, "var(--ai)", { opacity: 0.2 }), disc(16, 7, 7, "var(--good)", { opacity: 0.24 })), name: "Light of a zone", says: "Blue in the arms, brighter where sessions are at work; warm where the oldest tasks lie" },
  "mark/old": { draw: picture(disc(5, 9, 0.9, "var(--good)"), disc(11, 4, 1.2, "var(--good)"), disc(18, 8, 0.8, "var(--soft)")), name: "Far stars", says: "The gold ones are tasks finished in earlier chapters" },
  "line/chain": { draw: picture(["path", { d: "M2 11Q12 1 22 9", stroke: "var(--good)" }]), name: "Depends on", says: "Light runs from what comes first to what comes after; shown for the star that one points at" },
  "line/talk": { draw: picture(["path", { d: "M2 11Q12 1 22 9", stroke: "var(--ai)", opacity: 0.6 }]), name: "Two talked", says: "Connects the sender and the recipient, and fades within two minutes" },
  "line/turns": { draw: picture(["path", { d: "M3 7Q12 -1 21 7", stroke: "var(--ai)" }], ["path", { d: "M3 7Q12 15 21 7", stroke: "var(--ai)" }]), name: "A talk in turns", says: "Both arcs stay as long as the two talk" },
  "line/halt": { draw: picture(["path", { d: "M2 11Q7 4 12 4", stroke: "var(--bad)" }], ["path", { d: "M12 4Q18 4 22 9", stroke: "var(--soft)", "stroke-dasharray": "2 2.5" }], disc(12, 4, 2.2, "var(--bad)")), name: "Kept back", says: "It stands halfway until somebody lets it go or drops it" },
  "light/message": { draw: runs("var(--ai)"), name: "A message", says: "Runs along the arc to whom it is for" },
  "light/question": { draw: runs("var(--warn)"), name: "A question" },
  "light/answer": { draw: runs("var(--good)"), name: "An answer" },
  "light/relay": { draw: picture(["path", { d: "M2 11Q6 5 11 5", stroke: "var(--ai)", "stroke-width": 1 }], ["path", { d: "M11 5Q16 5 20 9", stroke: "var(--ai)", "stroke-width": 2.6 }], disc(20, 9, 2.4, "var(--ai)")), name: "A relay", says: "The light grows with every station" },
  "light/ended": { draw: picture(disc(12, 7, 2.6, "var(--bad)"), ring(5.8, "var(--bad)", { "stroke-width": 1 })), name: "Said no", says: "A vote or an approval ends with a ring around whoever asked, gold for yes and red for no" },
  "light/all": { draw: picture(disc(12, 7, 2, "var(--ai)"), ring(5.5, "var(--ai)", { "stroke-width": 1 })), name: "To everybody", says: "One light travels to each recipient" },
  "light/ring": { draw: picture(disc(12, 7, 2.6, "var(--good)"), ring(5.8, "var(--good)", { "stroke-width": 1 })), name: "Message received", says: "One thin ring runs out" },
});

/** The kinds of messages whose light the key explains by what they are; the lights of two of them show only where there are such. */
const KINDS = new Set(["note", "result", "decision", "question", "answer", "notice", "announcement", "vote", "approval", "relay", "dialogue"]);
/** A type of one's own has a line in the key too, under the name with which it was registered. */
function ownKinds(kinds) {
  const own = kinds.filter(({ kind }) => !KINDS.has(kind)), types = own.length ? typesOf("message") : [];
  return own.flatMap(({ kind, tone }) => {
    const row = types.find(({ id }) => id === kind);
    if (!row) return [];
    explain({ ["light/" + kind]: { draw: runs(`var(--${tone})`), name: titled(row, kind), says: row.about } });
    return ["light/" + kind];
  });
}

/** The names of all signs that stand in this picture. */
export function signsOf({ film, moment, orbits, traces, asked, talking, halted, place, lit, chain, past, isClose, beads, galaxies, spots }, isAlive) {
  const seen = new Set([...new Set(galaxies.flatMap((galaxy, i) => (spots[i] && galaxy.count && (place === undefined || film.zoneIn(place) === i) ? ["form/" + galaxy.shape.form] : []))), ...(spots.filter((spot) => spot && !spot.isModule).length > 1 ? ["form/web"] : []), "mark/gas"]), here = (one) => place === undefined || one === place;
  film.taskStates.forEach((state, i) => { if (LOOK[state] && moment.zones.some((zone, n) => here(n) && zone.states[i])) seen.add("star/" + state); });
  for (const { state, place: at, session } of orbits.people.values()) if (here(at)) { seen.add("model/" + (session.model in MODELS ? session.model : "other")); seen.add({ blocked: "planet/help", lost: "planet/help", held: "planet/held", visited: "planet/visit", working: "planet/works" }[state] ?? "planet/rests"); }
  if (moment.leads.length) seen.add("mark/lead");
  if (past) seen.add("mark/old");
  if (asked.some((q) => orbits.people.has(q.from) && here(orbits.people.get(q.from).place))) seen.add("planet/asks");
  if (traces.length) seen.add("line/talk");
  if (talking.length) seen.add("line/turns");
  if (halted.length) seen.add("line/halt");
  if (orbits.hasShadows) seen.add("planet/post");
  if (isClose && beads.hasRings) seen.add("mark/ring");
  if (lit && chain.length) seen.add("line/chain");
  if (isAlive) {
    const { kinds } = film;
    for (const kind of ["message", "question", "answer", "all", "ring"]) seen.add("light/" + kind);
    if (kinds.some(({ way }) => way === "station")) seen.add("light/relay");
    if (kinds.some(({ tone, way }) => way === "return" && tone === "warn")) seen.add("light/ended");
    for (const sign of ownKinds(kinds)) seen.add(sign);
  }
  return [...seen].join(" ");
}
