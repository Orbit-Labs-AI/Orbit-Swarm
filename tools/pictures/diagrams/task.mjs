import { designCss, path, sign, text, way } from "../pen.mjs";

/** The states of a task on one level line, with every way back above or below it. */
export default (say, c) => {
  const y = 178, x = [64, 198, 336, 480, 668, 816];
  const states = [
    ["waiting", say("Waiting", "等待前置"), say("T22 isn't done", "还差 T22")],
    ["ready", say("Ready", "可开始"), say("for a free agent", "等空闲的 Agent")],
    ["doing", say("In progress", "进行中"), "ferry-t23"],
    ["verify", say("In test", "测试中"), say("another model", "由别人测试")],
    ["landing", say("Landing", "合入中"), say("tested again", "合并后再测")],
    ["done", say("Done", "已完成"), say("round 2", "第 2 轮")]
  ];
  return {
    height: 416,
    style: designCss(c),
    title: say("A task moves along one line; three things send it back", "任务沿一条线前进，三种情况会使它退回"),
    about: say("Six states from left to right: waiting, ready, in progress, in test, landing, done. A condition that fails sends it from the test back to its author for the next round. If it no longer fits the main line, it goes back from landing. If somebody adds a condition later, a finished task is tested again. Any state that isn't over can turn into on hold or dropped: on hold after three rounds or when its budget is used up, and it goes on from the same place when the reason is gone.", "六个状态从左到右：等待前置、可开始、进行中、测试中、合入中、已完成。有一条条件不成立，就从测试退回作者，进入下一轮；和主线对不上，从合入退回；事后补充条件，已完成的任务会重新测试。没有结束的任务都可以转为已暂停或已取消：三轮不成或预算用完时暂停，原因消除后从原处继续。"),
    body: [
      x.slice(1).map((to, i) => way([[x[i] + 13, y], [to - 13, y]], { look: i < 2 ? "soft" : i < 4 ? "blue" : "gold", dashed: i < 2, off: 2 })),
      way([[x[5], y - 14], [x[5], 54], [x[3], 54], [x[3], y - 14]], { look: "blue", from: 0, bend: 18 }),
      text((x[3] + x[5]) / 2, 43, say("a condition is added later", "事后补充了条件"), "small blue", "middle"),
      states.map(([state, name, remark], i) => {
        const at = i === 3 ? x[i] + 14 : i === 5 ? x[i] - 14 : x[i];
        const anchor = i === 3 ? "" : i === 5 ? "end" : "middle";
        return sign(x[i], y, state, 24) + text(at, y - 46, name, "name", anchor) + text(at, y - 26, remark, "small soft", anchor);
      }),
      way([[x[3], y + 14], [x[3], y + 60], [x[2] + 8, y + 60], [x[2] + 8, y + 14]], { look: "orange", from: 0, bend: 18 }),
      text((x[2] + x[3]) / 2 + 4, y + 50, say("a test fails: round 2", "没通过：第 2 轮"), "small orange", "middle"),
      way([[x[4], y + 14], [x[4], y + 104], [x[2] - 8, y + 104], [x[2] - 8, y + 14]], { look: "orange", from: 0, bend: 18 }),
      text((x[3] + x[4]) / 2, y + 94, say("no longer fits main line", "和主线对不上"), "small orange", "middle"),
      path(`M${x[0]} 302V314H${x[4]}V302`, "rule"),
      text(x[0] + 14, 304, say("from any unfinished state", "没有结束的任何一步"), "small soft"),
      way([[146, 314], [146, 352]], { look: "orange", both: true, from: 2, to: 2 }),
      sign(146, 366, "held", 22),
      text(170, 364, say("On hold", "已暂停"), "name"),
      text(170, 385, say("after three rounds, or budget spent", "三轮不成，或预算用完"), "small"),
      text(170, 404, say("Resumes from the same state once cleared", "原因消除后从原处继续"), "small soft"),
      way([[576, 314], [576, 352]], { look: "soft", from: 2, to: 2 }),
      sign(576, 366, "dropped", 22),
      text(600, 364, say("Dropped", "已取消"), "name"),
      text(600, 385, say("no longer needed, reason recorded", "不再需要，写明原因"), "small")
    ]
  };
};
