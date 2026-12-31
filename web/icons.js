import { h } from "./dom.js";
import { learn, t } from "./say.js";

/** A sign is a small box with a line of its own, so it stands on the middle of its words like a letter, however its row is aligned (type.css). */
const stamp = (cls, viewBox, paths, props) => h("i", { class: cls, "aria-hidden": "true", ...props }, h("svg", { viewBox }, paths));

/** Drawn for this page on 20 px: lines of 1.5 with round ends, corners of 2, some 14 px from edge to edge. Each has one meaning, and none is ever scaled. */
const ICONS = {
  overview: ["M15.250 6.350A6.750 6.750 0 1 1 11.500 3.420", "M10 8.250a1.750 1.750 0 1 0 0 3.500 1.750 1.750 0 0 0 0-3.500Z", "M13.900 3.100a1.350 1.350 0 1 0 0 2.700 1.350 1.350 0 0 0 0-2.700Z"],
  tasks: ["M5.500 3.250h9a2.250 2.250 0 0 1 2.250 2.250v9a2.250 2.250 0 0 1-2.250 2.250h-9a2.250 2.250 0 0 1-2.250-2.250v-9A2.250 2.250 0 0 1 5.500 3.250Z", "m6.750 10.250 2.250 2.250 4.250-4.750"],
  messages: ["M5 4h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9.500L6.250 16.750V14H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z", "M6.750 7.750h6.500M6.750 10.500h4"],
  library: ["M10 6v10.500M10 6C8.500 4.700 6 4.250 3 4.250v10.500c3 0 5.500.450 7 1.750 1.500-1.300 4-1.750 7-1.750V4.250c-3 0-5.500.450-7 1.750Z"],
  operations: ["M2.750 10.500h3l2-6 4 11.500 2-5.500h3.500"],
  stats: ["M3.250 16.500h13.500", "M6 13.500v-3M10 13.500v-9M14 13.500v-6"],
  notices: ["M4.750 13.250h10.500l-1.500-2V8.250a3.750 3.750 0 0 0-7.500 0v3z", "M8.500 16h3M10 4.500V3.250"],
  scope: ["m10 3.250 6.750 3.500L10 10.250 3.250 6.750z", "m3.250 10 6.750 3.500L16.750 10M3.250 13.250 10 16.750l6.750-3.500"],
  search: ["M9 3.250a5.750 5.750 0 1 0 0 11.500 5.750 5.750 0 0 0 0-11.500Z", "m13.250 13.250 3.500 3.500"],
  close: ["m5.500 5.500 9 9M14.500 5.500l-9 9"],
  up: ["m5.750 12.100 4.250-4.250 4.250 4.250"],
  back: ["m12.100 5.750-4.250 4.250 4.250 4.250"],
  play: ["M7 4.750v10.500l8.500-5.250z"],
  pause: ["M7.250 5v10M12.750 5v10"],
  tick: ["m4.500 10.500 3.500 3.500 7.500-8.250"],
  plus: ["M10 4.250v11.500M4.250 10h11.500"],
  sun: ["M10 6.750a3.250 3.250 0 1 0 0 6.500 3.250 3.250 0 0 0 0-6.500Z", "M10 2.750V4M10 16v1.250M2.750 10H4M16 10h1.250M4.900 4.900l.850.850M14.250 14.250l.850.850M15.100 4.900l-.850.850M5.750 14.250l-.850.850"],
  moon: ["M16.500 11.750A7 7 0 1 1 8.250 3.500a5.900 5.900 0 0 0 8.250 8.250Z"],
  colors: ["M10 3.250a6.750 6.750 0 1 0 0 13.500c1.150 0 1.750-.700 1.750-1.500 0-.900-.800-1.250-.800-2.100 0-.800.650-1.400 1.500-1.400h1.550a2.750 2.750 0 0 0 2.750-2.750c0-3.250-3-5.750-6.750-5.750Z", "M6.400 10.250v.01M8.100 6.850v.01M12 6.850v.01"],
  moves: ["M2.750 7.500c1.200-2 2.400-2 3.625 0s2.425 2 3.625 0 2.425-2 3.625 0 2.425 2 3.625 0M2.750 12.500c1.200-2 2.400-2 3.625 0s2.425 2 3.625 0 2.425-2 3.625 0 2.425 2 3.625 0"],
  still: ["M2.750 7.500c1.200-2 2.400-2 3.625 0s2.425 2 3.625 0 2.425-2 3.625 0 2.425 2 3.625 0M2.750 12.500c1.200-2 2.400-2 3.625 0s2.425 2 3.625 0 2.425-2 3.625 0 2.425 2 3.625 0", "M4.500 16.500l11-13"],
  cut: ["M5.250 3.250V5a1.750 1.750 0 0 0 1.750 1.750h6A1.750 1.750 0 0 0 14.750 5V3.250M5.250 16.750V15A1.750 1.750 0 0 1 7 13.250h6A1.750 1.750 0 0 1 14.750 15v1.750", "M3 10h2.250M8.850 10h2.300M14.750 10H17"],
  join: ["M5.250 3.250V5a1.750 1.750 0 0 0 1.750 1.750h6A1.750 1.750 0 0 0 14.750 5V3.250M5.250 16.750V15A1.750 1.750 0 0 1 7 13.250h6A1.750 1.750 0 0 1 14.750 15v1.750", "M10 6.750v6.500"],
  graph: ["M3.750 7.750h3a1 1 0 0 1 1 1v2.500a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-2.500a1 1 0 0 1 1-1Z", "M13.250 3.250h3a1 1 0 0 1 1 1v2.500a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-2.500a1 1 0 0 1 1-1ZM13.250 12.250h3a1 1 0 0 1 1 1v2.500a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-2.500a1 1 0 0 1 1-1Z", "M7.750 10H10M12.250 5.500H11a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h1.250"],
  list: ["M7.500 5.250h9.250M7.500 10h9.250M7.500 14.750h9.250", "M3.500 5.250h.350M3.500 10h.350M3.500 14.750h.350"],
  help: ["M10 2.750a7.250 7.250 0 1 0 0 14.500 7.250 7.250 0 0 0 0-14.500Z", "M7.900 7.950a2.150 2.150 0 1 1 3.150 1.900c-.700.400-1.050.850-1.050 1.600M10 13.900v.01"],
  source: ["m6.500 6.500L3 10l3.500 3.500M13.500 6.500 17 10l-3.500 3.500M11.250 4.750l-2.500 10.500"],
  widen: ["M12 3.500h4.500V8M16.500 3.500l-5 5M8 16.500H3.500V12M3.500 16.500l5-5"],
  decide: ["M10 17v-5.250L5 6.750M10 11.750l5-5", "M4.750 10.250v-3.500h3.500M15.250 10.250v-3.500h-3.500"],
  compare: ["M4.750 4h2.500a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-2.500a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z", "M12.750 4h2.500a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-2.500a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z"],
  picture: ["M4.750 4.500h10.500a1.500 1.500 0 0 1 1.500 1.500v8a1.500 1.500 0 0 1-1.500 1.500H4.750a1.500 1.500 0 0 1-1.500-1.500V6a1.500 1.500 0 0 1 1.500-1.500z", "m3.750 13.500 3.250-3.250 2.750 2.750 2.250-2.250 4.250 3.750", "M12.750 7.500h.01"],
  review: ["M2.500 10S5.250 4.750 10 4.750 17.500 10 17.500 10 14.750 15.250 10 15.250 2.500 10 2.500 10Z", "M10 7.750a2.250 2.250 0 1 0 0 4.500 2.250 2.250 0 0 0 0-4.500Z"],
  act: ["M4.250 4.250 15.750 8.500l-5 2.250-2.250 5z", "m12 12 4 4"],
  read: ["M6.500 3.250h4.750L15.250 7.250v7.500a2 2 0 0 1-2 2h-6.500a2 2 0 0 1-2-2V5a1.750 1.750 0 0 1 1.750-1.750Z", "M11.250 3.250v4h4M7.500 10.500h5M7.500 13.250h3.250"],
  context: ["M5.250 3.750v11a1.500 1.500 0 0 0 1.500 1.500h6.500a1.500 1.500 0 0 0 1.500-1.500v-11", "M5.250 9.750h9.500M8 13h4"],
  clock: ["M10 3.250a6.750 6.750 0 1 0 0 13.500 6.750 6.750 0 0 0 0-13.500Z", "M10 6.250V10l2.750 1.750"],
  tokens: ["M3.750 5.500h12.500M3.750 10h12.500M3.750 14.500h7.250"],
  value: ["M10 3.250a6.750 6.750 0 1 0 0 13.500 6.750 6.750 0 0 0 0-13.500Z", "M12.250 8c-.300-.850-1.100-1.350-2.250-1.350-1.250 0-2.150.600-2.150 1.600 0 2.350 4.450 1.150 4.450 3.550 0 1.050-.950 1.700-2.300 1.700-1.250 0-2.150-.550-2.400-1.500M10 5.500v9"],
  rounds: ["M16 8.250A6.250 6.250 0 0 0 4.650 7M4 11.750A6.250 6.250 0 0 0 15.350 13", "M4.250 3.750V7h3.250M15.750 16.250V13H12.500"],
  tests: ["M7.750 3.500h4.500M8.750 3.500v4.250l-4 6.750a1.350 1.350 0 0 0 1.200 2h8.100a1.350 1.350 0 0 0 1.200-2l-4-6.750V3.500", "M6.600 12h6.800"],
  needs: ["M3.250 10h9M9 6.750 12.250 10 9 13.250M16.500 4.500v11"],
  after: ["M3.500 4.500v11M7 10h9.500M13.250 6.750 16.500 10l-3.250 3.250"],
  checks: ["m3.250 5.750 1.250 1.250 2.250-2.500M3.250 13l1.250 1.250 2.250-2.500M10 6h6.750M10 13.250h6.750"],
  people: ["M7.750 9.500a2.750 2.750 0 1 0 0-5.500 2.750 2.750 0 0 0 0 5.500ZM2.750 16c.200-2.650 2.200-4 5-4s4.800 1.350 5 4", "M12.750 4.300a2.500 2.500 0 0 1 0 4.900M14.500 12.200c1.700.500 2.650 1.750 2.750 3.800"],
  goal: ["M5 17V3.750M5 4.250h9.750l-2.250 3.250 2.250 3.250H5"],
  steps: ["M5.500 4a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3ZM5.500 13a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3ZM5.500 7v6M10 5.500h6.500M10 14.500h6.500"],
  team: ["M7.750 9.500a2.750 2.750 0 1 0 0-5.500 2.750 2.750 0 0 0 0 5.500ZM2.750 16c.200-2.650 2.200-4 5-4s4.800 1.350 5 4", "M12.750 4.300a2.500 2.500 0 0 1 0 4.900M14.500 12.200c1.700.500 2.650 1.750 2.750 3.800"],
  more: ["M5 10v.010M10 10v.010M15 10v.010"],
  lock: ["M6 9h8a1.500 1.500 0 0 1 1.500 1.500v4.500a1.500 1.500 0 0 1-1.500 1.500H6A1.500 1.500 0 0 1 4.500 15v-4.500A1.500 1.500 0 0 1 6 9Z", "M7 9V6.500a3 3 0 0 1 6 0V9"],
  print: ["M6 7.750v-4.500h8v4.500M6 14.250H4.750A1.750 1.750 0 0 1 3 12.500v-3a1.750 1.750 0 0 1 1.750-1.750h10.500A1.750 1.750 0 0 1 17 9.500v3a1.750 1.750 0 0 1-1.750 1.750H14", "M6 11.500h8v5.250H6z"],
  forward: ["M3.500 15c.500-4.250 3-6.250 7-6.250h5.750", "M12.750 5.250 16.250 8.750l-3.500 3.500"],
  bin: ["M3.750 5.750h12.500M7.750 5.750V4.500a1 1 0 0 1 1-1h2.500a1 1 0 0 1 1 1v1.250", "m5.250 5.750.650 9.350a1.500 1.500 0 0 0 1.500 1.400h5.200a1.500 1.500 0 0 0 1.500-1.400l.650-9.350"],
  withdraw: ["M16.500 15c-.500-4.250-3-6.250-7-6.250H3.750", "M7.250 5.250 3.750 8.750l3.500 3.500"],
  terminal: ["M4.750 4h10.500A1.750 1.750 0 0 1 17 5.750v8.500A1.750 1.750 0 0 1 15.250 16H4.750A1.750 1.750 0 0 1 3 14.250v-8.500A1.750 1.750 0 0 1 4.750 4Z", "m6 8 2.250 2L6 12M10 12.250h3.750"],
  tune: ["M3.250 6.500h5.250M12.500 6.500h4.250M3.250 13.500h2.250M9.500 13.500h7.250", "M10.500 4.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z", "M7.500 11.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z"],
  end: ["M10 3.500v6", "M6.250 5.750a5.750 5.750 0 1 0 7.500 0"],
  copy: ["M9 7.250h6A1.750 1.750 0 0 1 16.750 9v6A1.750 1.750 0 0 1 15 16.750H9A1.750 1.750 0 0 1 7.250 15V9A1.750 1.750 0 0 1 9 7.250Z", "M12.750 7.250V5A1.750 1.750 0 0 0 11 3.250H5A1.750 1.750 0 0 0 3.250 5v6A1.750 1.750 0 0 0 5 12.750h2.250"],
};
const ANGLES = new Set(["up", "back"]);
export const icon = (name) => stamp(ANGLES.has(name) ? "icon angle" : "icon", "0 0 20 20", ICONS[name].map((d) => h("path", { d })));

/**
 * The looks of a state, on 14 px. Each can be told without its color, and they grow as the work does: a dot that waits, a small ring that is free, a ring half
 * full, a ring with its tick while somebody checks, a full disc that lands, a full one with its tick. "line" is drawn, "body" filled, "cut" left out of the body.
 */
const disc = (r) => `M7 ${7 - r}a${r} ${r} 0 1 0 0 ${2 * r}a${r} ${r} 0 0 0 0-${2 * r}Z`;
export const LOOKS = {
  waits: [["body", disc(2.25)]],
  asks: [["body", "M2.250 5.600a1.400 1.400 0 1 0 0 2.800 1.400 1.400 0 0 0 0-2.800ZM7 5.600a1.400 1.400 0 1 0 0 2.800 1.400 1.400 0 0 0 0-2.800ZM11.750 5.600a1.400 1.400 0 1 0 0 2.800 1.400 1.400 0 0 0 0-2.800Z"]],
  free: [["line", disc(4.25)]],
  works: [["line", disc(5.75)], ["body", "M7 3.250a3.750 3.750 0 0 0 0 7.500z"]],
  checks: [["line", disc(5.75)], ["line", "m4.600 7.250 1.700 1.700 3.100-3.500"]],
  lands: [["body", disc(6.5)], ["cut", "M7 3.900v6M4.500 7.500 7 10l2.500-2.500"]],
  done: [["body", disc(6.5)], ["cut", "m4.150 7.300 2 2 3.700-4.250"]],
  paused: [["body", "M3.250 1.750h1.500a1 1 0 0 1 1 1v8.500a1 1 0 0 1-1 1h-1.500a1 1 0 0 1-1-1v-8.500a1 1 0 0 1 1-1ZM9.250 1.750h1.500a1 1 0 0 1 1 1v8.500a1 1 0 0 1-1 1h-1.500a1 1 0 0 1-1-1v-8.500a1 1 0 0 1 1-1Z"]],
  warns: [["body", "M6.050 1.400a1.100 1.100 0 0 1 1.900 0l5.400 9.650a1.100 1.100 0 0 1-.950 1.650H1.600a1.100 1.100 0 0 1-.950-1.650z"], ["cut", "M7 4.900v3.200M7 10.450v.01"]],
  broken: [["body", disc(6.5)], ["cut", "m4.850 4.850 4.300 4.300M9.150 4.850l-4.300 4.300"]],
  needs: [["body", "M7 .75a2.900 2.900 0 1 0 0 5.800A2.900 2.900 0 0 0 7 .75ZM1.250 13.250a5.750 5.750 0 0 1 11.500 0z"]],
  over: [["line", "M3.500 7h7"]],
};
/**
 * How something stands, as a sign: its look, its name and what it means. A look has one meaning for tasks, sessions, tests and troubles alike, so
 * that nobody learns it twice. Lists, pictures, tooltips and keys (legend.js) all take it from here; what has no entry gets no sign.
 */
const stands = (look, name, says) => ({ look, name, says });
export const SIGNS = {
  doing: stands("works", "In progress", "A session is at work on it"),
  working: stands("works", "Working", "Thinks, writes or runs something at this moment"),
  running: stands("works", "Running", "Runs at this moment"),
  starting: stands("works", "Starting", "Opens and reads its brief"),
  verify: stands("checks", "In test", "Its author is done; somebody else tests it"),
  landing: stands("lands", "Landing", "It passed and is being joined to the main line"),
  ready: stands("free", "Ready", "Nothing stands in its way; it waits for a free session"),
  idle: stands("free", "Idle", "Has nothing to do right now"),
  visited: stands("works", "Visited in its terminal", "Its owner works with it himself; the hub leaves it alone"),
  waiting: stands("waits", "Waiting", "Waits for tasks that have to be done before it"),
  model: stands("asks", "Waiting for its model", "Asked its model and has no answer yet"),
  done: stands("done", "Done", "Finished and tested"),
  passed: stands("done", "Passed", "The test found nothing wrong"),
  held: stands("paused", "On hold", "Stopped until somebody decides"),
  warn: stands("warns", "Warning", "Worth a look; the work goes on"),
  blocked: stands("needs", "Needs a person", "Can't go on without a person"),
  lost: stands("broken", "Interrupted", "Broke off in the middle"),
  failed: stands("broken", "Failed", "The test found something wrong"),
  bad: stands("broken", "Error", "Something broke"),
  closed: stands("over", "Closed", "Is over"),
  dropped: stands("over", "Dropped", "No longer wanted"),
};
learn({
  "{name}: {what}": "{name}：{what}", "In progress": "进行中", Working: "工作中", Starting: "启动中", "In test": "测试中", Landing: "合入中", Ready: "可开始", Idle: "空闲", "Waiting for its model": "等待模型响应", Done: "已完成", Warning: "警告", "Needs a person": "需人工处理", Error: "错误", Closed: "已结束",
  "A session is at work on it": "会话正在处理", "Thinks, writes or runs something at this moment": "正在思考、编写或运行", "Runs at this moment": "正在运行", "Opens and reads its brief": "正在阅读任务说明", "Its author is done; somebody else tests it": "开发已提交，由其他会话测试", "It passed and is being joined to the main line": "测试已通过，正在合入主线", "Nothing stands in its way; it waits for a free session": "前置条件已满足，等待空闲会话接手", "Has nothing to do right now": "当前无任务", "Its owner works with it himself; the hub leaves it alone": "由机器主人直接操作，调度服务暂不派发工作",
  "Waits for tasks that have to be done before it": "等待前置任务完成后开始", "Asked its model and has no answer yet": "已向模型发出请求，等待响应", "Finished and tested": "已完成并通过测试", "The test found nothing wrong": "测试没有发现问题", "Stopped until somebody decides": "已暂停，待确认后继续", "Worth a look; the work goes on": "需要留意，工作仍在继续", "Can't go on without a person": "需人工介入后方可继续", "Broke off in the middle": "运行中途中断", "The test found something wrong": "测试发现了问题", "Something broke": "出错", "Is over": "已结束", "No longer wanted": "不再需要",
  "{name}, a model by {maker}": "{name}，{maker}模型",
});
/** The look of a state. It says its name and what it means to whoever rests on it. */
export function sign(state) {
  const one = SIGNS[state];
  if (!one) return stamp("sign", "0 0 14 14", []);
  return stamp("sign sign-" + one.look, "0 0 14 14", LOOKS[one.look].map(([kind, d]) => h("path", { class: kind, d })), { "data-sign": "state/" + state, tip: t("{name}: {what}", { name: t(one.name), what: t(one.says) }) });
}
/** The sign of a session: whoever waits for his model does something else than a task that waits for another one. */
export const signOf = (session) => sign(session.state === "waiting" ? "model" : session.state);

/** Each model has a shape and a color of its own, the same in lists, charts and the picture of the swarm: solid, around the middle of 10 px, all of one weight. */
export const MODELS = {
  opus: { name: "Opus 5.6", maker: "Anthropic", id: "claude-opus-5-6", shape: "M5 .4a4.600 4.600 0 1 0 0 9.200A4.600 4.600 0 0 0 5 .4Z" },
  astra: { name: "GPT-6.3 Astra", maker: "OpenAI", id: "gpt-6.3-astra", shape: "M.9.9h8.200v8.200H.9z" },
  neon: { name: "Gemini 4 Neon", maker: "Google", id: "gemini-4-neon", shape: "M5-.5l5.500 9.600H-.5z" },
  opus55: { name: "Opus 5.5", maker: "Anthropic", id: "claude-opus-5-5", shape: "M2.450.6h5.100L10.100 5 7.550 9.400h-5.100L-.1 5z" },
  helium: { name: "Gemini Helium", maker: "Google", id: "gemini-helium", shape: "M5-.6 10.600 5 5 10.600-.6 5z" },
  minimax: { name: "MiniMax M4", maker: "MiniMax", id: "MiniMax-M4", shape: "M3.050-.1h3.900v3.150h3.150v3.900H6.950v3.150h-3.900V6.950H-.1v-3.900h3.150z" },
  deepseek: { name: "DeepSeek Flash", maker: "DeepSeek", id: "deepseek-flash", shape: "M5 10.500-.5.9h11z" },
  kimi: { name: "Kimi K3.2", maker: "Moonshot", id: "k3.2-flash", shape: "M6.600.2A5 5 0 1 0 9.800 6.400 4 4 0 0 1 6.600.2Z" },
};
/** A ring for any other model: it has no shape of its own, and its name is the one it was given. */
export const OTHER = "M5 .4a4.6 4.6 0 1 0 0 9.2A4.6 4.6 0 0 0 5 .4Zm0 2.2a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.800Z";
export const family = (key) => { const one = MODELS[key]; return key ? stamp("family " + (one ? key : "other"), "-1 -1 12 12", h("path", { d: one?.shape ?? OTHER }), { "data-sign": "model/" + (one ? key : "other"), tip: one ? t("{name}, a model by {maker}", one) : String(key) }) : null; };
/** The place of a model that is not known, so that the names below each other keep one edge. */
export const nobody = () => stamp("family", "-1 -1 12 12", []);
