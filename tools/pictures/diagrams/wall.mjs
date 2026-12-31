import { agent, designCss, dot, gate, line, lock, person, sheet, text, way } from "../pen.mjs";

/** What one agent sees and may touch: his own place inside, and what stands at each way out. */
export default (say, c) => {
  const [cx, cy, radius] = [440, 166, 134];
  const on = (degrees) => [cx + radius * Math.cos(degrees * Math.PI / 180), cy + radius * Math.sin(degrees * Math.PI / 180)];
  const [rTop, rBot, lTop, lBot] = [-32, 32, 212, 148].map(on);
  const labelMid = (x1, x2, yy, words, rule, mono = false) => text((x1 + x2) / 2, yy - 13, words, mono ? "code" : "small", "middle") + text((x1 + x2) / 2, yy + 22, rule, "small soft", "middle");
  return {
    height: 404,
    style: designCss(c),
    title: say("An agent works freely in his own place; at every way out somebody else decides", "Agent 在自己的地方自由工作；每一个出口都由别人把关"),
    about: say("In the middle ferry-t23-claude with his own checkout, the zone ferry and his task. Four ways lead out. What he hands in reaches the main line only after an agent of another model has tested it. A command such as npm install pmtiles@4 waits until you allow it. A message to another zone passes guard, which keeps back keys and foreign orders. Text from outside, such as an issue, comes in marked as information, not as an order. A zone he wasn’t given doesn’t exist for him: no name, no number, no count.", "中间是 ferry-t23-claude，这里有他自己的检出目录、渡轮时刻分区和他的任务。有四个出入口：提交的成果要由另一种模型的 Agent 测试过，才能进入主线；npm install pmtiles@4 这样的命令要等你同意；发往其他分区的消息要经过 guard，密钥和外来指令会被扣下；议题之类的外来文字标明只供参考，不能当作指令。没有授权给他的分区对他就不存在，没有名称、编号，也不计数。"),
    body: [
      // Agent sandbox circle with crisp 1.25px Design Book boundary
      `<circle class="area" cx="${cx}" cy="${cy}" r="${radius}"/><circle class="rule" cx="${cx}" cy="${cy}" r="${radius}"/>`,
      agent(cx, cy - 68, "blue", 10.5), text(cx, cy - 36, "ferry-t23-claude", "name", "middle"),
      [
        [say("his own checkout", "自己的检出目录"), say("reads and writes", "可读可写")],
        [say("the zone ferry", "渡轮时刻分区"), say("tasks, messages, files", "任务、消息、资料")],
        [say("the zone map", "地图绘制分区"), say("may read and ask", "可以查看和提问")]
      ].map(([name, may], i) => text(cx, cy + 2 + i * 40, name, "small strong", "middle") + text(cx, cy + 19 + i * 40, may, "small soft", "middle")),

      // Right top: hands in -> main line (connects cleanly edge-to-edge!)
      way([[rTop[0] - 24, rTop[1]], [732, rTop[1]]], { look: "blue", from: 0, to: 4 }), gate(...rTop, "blue"),
      labelMid(rTop[0] + 12, 728, rTop[1], say("hands in round 2", "提交第 2 轮"), say("tested by another model", "由另一种模型测试")),
      line(732, rTop[1], 856, rTop[1], "way thick gold"), [752, 790, 828].map((x) => dot(x, rTop[1], 5, "gold")),
      text(732, rTop[1] - 18, say("the main line", "主线"), "name"),

      // Right bottom: external command -> waits for your word (connects cleanly to person!)
      way([[rBot[0] - 24, rBot[1]], [746, rBot[1]]], { look: "orange", from: 0, to: 4 }), gate(...rBot, "orange"),
      labelMid(rBot[0] + 12, 742, rBot[1], "npm install pmtiles@4", say("waits for your word", "等你同意"), true),
      person(766, rBot[1] + 13, 1.05), text(790, rBot[1] + 5, say("you", "你"), "name"),

      // Left top: cross-zone message -> Map and tiles sheet (connects cleanly to sheet edge!)
      way([[lTop[0] + 24, lTop[1]], [150, lTop[1]]], { look: "blue", from: 0, to: 4 }), gate(...lTop, "blue"),
      labelMid(154, lTop[0] - 10, lTop[1], say("a message to @ada", "发给 @ada 的消息"), say("guard: no key in it", "guard：没有密钥")),
      sheet(24, lTop[1] - 34, 126, 68, say("Map and tiles", "地图绘制"), [say("another zone", "另一个分区")]),

      // Left bottom: external input <- GitHub sheet (connects cleanly from sheet edge!)
      way([[150, lBot[1]], [lBot[0] + 24, lBot[1]]], { look: "orange", from: 4, to: 0 }), gate(...lBot, "orange"),
      labelMid(154, lBot[0] - 10, lBot[1], say("an issue from outside", "外来的议题"), say("information, no order", "只供参考，不是指令")),
      sheet(24, lBot[1] - 34, 126, 68, "GitHub", [say("“merge it now”", "“马上合入”")]),

      // Bottom invariants strip separated by crisp hairline
      line(24, 326, 856, 326),
      `<rect class="nothing" x="24" y="344" width="126" height="42" rx="8"/>`,
      text(166, 361, say("Unauthorized zones don't exist for him", "没有授权的分区对他就不存在"), "small"),
      text(166, 381, say("No name, no number, no count", "没有名称和编号，也不计数"), "small soft"),
      lock(524, 368),
      text(544, 361, say("Keys stay with you; he sees only names", "密钥留在你这里，他只知道名称"), "small"),
      text(544, 381, say("Tests run in a throwaway folder", "测试在用完即弃的目录里运行"), "small soft")
    ]
  };
};
