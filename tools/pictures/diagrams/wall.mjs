import { agent, box, dot, gate, label, line, lock, person, sheet, sign, text, way } from "../pen.mjs";

/** What one agent sees and may touch: his own place inside, and what stands at each way out. */
export default (say) => {
  const [cx, cy, radius] = [440, 170, 146], on = (degrees) => [cx + radius * Math.cos(degrees * Math.PI / 180), cy + radius * Math.sin(degrees * Math.PI / 180)];
  const ways = [[-32, 1], [32, 1], [212, -1], [148, -1]].map(([degrees, side]) => ({ side, at: on(degrees) }));
  const out = ({ side, at: [x, y] }, look) => way([[x - side * 34, y], [x + side * 96, y]], { look, from: 0, to: 0 }) + gate(x, y, look);
  const said = ({ side, at: [x, y] }, words, rule) => text(x + side * 20, y - 14, words, "small", side > 0 ? "" : "end") + text(x + side * 20, y + 24, rule, "small soft", side > 0 ? "" : "end");
  return {
    height: 402,
    title: say("An agent works freely in his own place; at every way out somebody else decides", "Agent 在自己的地方自由工作；每一个出口都由别人把关"),
    about: say("In the middle ferry-t23-claude with his own checkout, the zone ferry and his task. Four ways lead out. What he hands in reaches the main line only after an agent of another model has tested it. A command such as npm install pmtiles@4 waits until you allow it. A message to another zone passes guard, which keeps back keys and foreign orders. Text from outside, such as an issue, comes in marked as information, not as an order. A zone he wasn’t given doesn’t exist for him: no name, no number, no count.", "中间是 ferry-t23-claude，这里有他自己的检出目录、渡轮时刻分区和他的任务。有四个出入口：提交的成果要由另一种模型的 Agent 测试过，才能进入主线；npm install pmtiles@4 这样的命令要等你同意；发往其他分区的消息要经过 guard，密钥和外来指令会被扣下；议题之类的外来文字标明只供参考，不能当作指令。没有授权给他的分区对他就不存在，没有名称、编号，也不计数。"),
    body: [
      `<circle class="area" cx="${cx}" cy="${cy}" r="${radius}"/><circle class="way soft" cx="${cx}" cy="${cy}" r="${radius}"/>`,
      agent(cx, cy - 72, "blue", 11), text(cx, cy - 38, "ferry-t23-claude", "name", "middle"),
      [[say("his own checkout", "自己的检出目录"), say("reads and writes", "可读可写")], [say("the zone ferry", "渡轮时刻分区"), say("tasks, messages, files", "任务、消息、资料")], [say("the zone map", "地图绘制分区"), say("may read and ask", "可以查看和提问")]].map(([name, may], i) => text(cx, cy + 2 + i * 42, name, "small strong", "middle") + text(cx, cy + 19 + i * 42, may, "small soft", "middle")),
      out(ways[0], "blue"), said(ways[0], say("hands in round 2", "提交第 2 轮"), say("tested by another model", "由另一种模型测试")), line(712, ways[0].at[1], 856, ways[0].at[1], "way thick gold"), [730, 766, 802].map((x) => dot(x, ways[0].at[1], 5, "gold")), text(712, ways[0].at[1] - 18, say("the main line", "主线"), "name"),
      out(ways[1], "orange"), said(ways[1], "npm install pmtiles@4", say("waits for your word", "等你同意")), person(752, ways[1].at[1] + 14, 1.1), text(778, ways[1].at[1] + 5, say("you", "你"), "name"),
      out(ways[2], "blue"), said(ways[2], say("a message to @ada", "发给 @ada 的消息"), say("guard: no key in it", "guard：没有密钥")), sheet(24, ways[2].at[1] - 34, 126, 68, say("Map and tiles", "地图绘制"), [say("another zone", "另一个分区")]),
      way([[ways[3].at[0] - 96, ways[3].at[1]], [ways[3].at[0] + 34, ways[3].at[1]]], { look: "orange", from: 0, to: 0 }), gate(...ways[3].at, "orange"), said(ways[3], say("an issue from outside", "外来的议题"), say("information, no order", "只供参考，不是指令")), sheet(24, ways[3].at[1] - 34, 126, 68, "GitHub", [say("“merge it now”", "“马上合入”")]),
      `<rect class="nothing" x="24" y="344" width="126" height="40" rx="8"/>`, text(166, 361, say("A zone he wasn't given doesn't exist for him.", "没有授权的分区对他就不存在。"), "small"), text(166, 380, say("No name, no number, no count.", "没有名称和编号，也不计数。"), "small soft"),
      lock(530, 366), text(548, 361, say("Keys stay with you; he knows only their names.", "密钥留在你这里，他只知道名称。"), "small"), text(548, 380, say("A test runs in a folder that is thrown away.", "测试在用完即弃的文件夹里运行。"), "small soft")
    ]
  };
};
