import { agent, designCss, hand, label, line, sign, text, way } from "../pen.mjs";

/** The way of one task, with every sign that a state has and every kind of line. */
export default (say, c) => {
  const y = 98;
  const stages = [
    [68, "waiting", say("Waiting", "等待前置"), say("for another task", "前面还有任务")],
    [216, "ready", say("Ready", "可开始"), say("for a free agent", "等空闲的 Agent")],
    [364, "doing", say("In progress", "进行中"), "ferry-t23"],
    [514, "verify", say("In test", "测试中"), say("by somebody else", "由别人测试")],
    [662, "landing", say("Landing", "合入中"), say("joins the main line", "并入主线")],
    [810, "done", say("Done", "已完成"), say("round 2", "第 2 轮")]
  ];
  return {
    height: 252,
    style: designCss(c),
    title: say("Lines, signs and colors: blue is at work, gold is done, orange waits, red went wrong", "线条、标识和颜色：蓝色在进行，金色已完成，橙色在等待，红色出了错"),
    about: say("A task goes from left to right through six signs: waiting, ready, in progress, in test, landing, done. A test that fails leads back, a message is handed over, a dotted line is time without work.", "一个任务从左到右经过六个标识：等待前置、可开始、进行中、测试中、合入中、已完成。测试没通过就退回；消息由一方交给另一方；虚线表示没有人在做的时间。"),
    body: [
      // Directional forward transitions matching task.mjs & Design Book task-states.svg
      stages.slice(1).map(([x], i) => way([[stages[i][0] + 12, y], [x - 12, y]], { look: i < 2 ? "soft" : i < 4 ? "blue" : "gold", dashed: i < 2, off: 2 })),
      way([[514, y - 13], [514, 44], [364, 44], [364, y - 13]], { look: "orange", bend: 16 }),
      text(439, 34, say("Sent back", "退回"), "strong orange", "middle"),
      stages.map(([x, state, name, remark]) => sign(x, y, state, 22) + label(x, y + 38, name, remark, "middle")),
      // Full-width aligned separator + evenly spaced legend strictly inside [32, 848]
      line(32, 180, 848, 180),
      agent(48, 214, "blue"), text(68, 219, say("an agent", "一个 Agent"), "small soft"),
      hand(164, 434, 214, "#33", say("How do we split it?", "怎么分工？")),
      agent(456, 214),
      [["held", say("on hold", "已暂停"), 516], ["blocked", say("needs a person", "需人工处理"), 616], ["lost", say("interrupted", "异常中断"), 756]].map(([state, name, x]) =>
        sign(x, 214, state, 16) + text(x + 15, 219, name, "small soft")
      )
    ]
  };
};
