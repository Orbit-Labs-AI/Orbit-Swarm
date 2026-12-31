import { agent, box, designCss, dot, line, path, sign, slip, text, way, wide } from "../pen.mjs";

/** One vote and its readers on a common line of time: each gets it when it suits his work. */
export default (say, c) => {
  const x = (minutes) => 246 + minutes * 90, hall = 206, y = (i) => 164 + i * 48, later = 822;
  const one = say("one file", "一个文件"), folder = say("a folder", "一个文件夹");
  const ask = say("How does the map lie on the phone?", "地图在手机上怎么存放？");
  const askW = wide("#13", "code") + wide(ask, "small") + 38, askStart = 214, askEnd = askStart + askW;
  const settled = say("4 of 7: one file", "七票中四票：一个文件");
  const settledW = wide("#13", "code") + wide(settled, "small") + 38;
  /** Name, what he does, when it reaches him, when he answers and what. */
  const readers = [
    ["ben", say("at work", "工作中"), 0.3, 1.1, one, say("with his next step", "随下一步送到")],
    ["ada", say("resting", "空闲"), 0.1, 1.9, one, say("wakes at once", "马上叫醒")],
    ["app-t63", say("in a long test", "测试还没跑完"), 2.5, 3.3, folder, say("when the test is over", "测试结束时送到")],
    ["speed-t75", say("at work", "工作中"), 0.6, 2.7, one, ""],
    ["ferry-t23", say("at work", "工作中"), 0.4, 4.2, one, ""]
  ];
  const decided = 4.2, turn = 766, bottom = y(5);
  const settledMid = Math.round((askEnd + 36 + turn - 18) / 2);
  // Small laptop glyph for Mara's laptop (matching Design Book silhouettes)
  const miniLap = (cx, cy) => box(cx - 9, cy - 7, 18, 12, "sheet", 2.5) + line(cx - 11.5, cy + 6.5, cx + 11.5, cy + 6.5, "rule");
  return {
    height: 444,
    style: designCss(c),
    title: say("One question, seven readers: each gets it at the moment that suits his work, and the asker gets one answer", "一次提问，七个收件人：各自在合适的时候收到，提问的人只收到一个结果"),
    about: say("Cora asks seven readers how the map shall lie on the phone, as vote 13 at 10:48. The hub writes a receipt for each of them in one step. Ben has it with his next step, ada is woken at once, app-t63 gets it when its test is over. Each answers in his own time. When four of seven have chosen one file, the vote is decided, and Cora gets one message with the result. Mara’s laptop is closed; it gets the question and the result together when it opens at 14:20.", "cora 在 10:48 发起第 13 号投票，问七个收件人地图在手机上怎么存放。调度服务一次写下七张回执。ben 随下一步收到，ada 马上被叫醒，app-t63 等测试结束才收到，各自在自己的时间回答。七人中有四人选了一个文件，投票就有了结果，cora 收到一条消息。林曼的笔记本合着，14:20 打开时，问题和结果一起送到。"),
    body: [
      // Top: question sent by cora + settled gold slip returning once 4 of 7 agree
      agent(32, 44, "blue"), text(54, 49, "cora", "name"),
      way([[94, 44], [askStart, 44]], { look: "blue", ends: false, to: 0 }),
      slip(askStart + askW / 2, 44, "#13", ask, "blue"),
      // Receipt distribution bus
      way([[askStart, 44], [hall, 44], [hall, bottom]], { look: "blue", ends: false, from: 0, to: 0, bend: 12 }),
      text(hall - 14, 92, say("one step,", "一次写下"), "small soft", "end"),
      text(hall - 14, 110, say("seven receipts", "七张回执"), "small soft", "end"),
      // Crisp 1.25px timeline axis with explicit dashed time break to 14:20
      line(x(0), 118, x(4) + 22, 118, "rule"),
      [0, 1, 2, 3, 4].map((i) => line(x(i), 114, x(i), 122, "rule") + text(x(i), 104, "10:" + (48 + i), "small soft", "middle")),
      path(`M${x(4) + 32} 118H${later - 32}`, "way soft dashed"),
      line(later - 22, 118, later + 22, 118, "rule"), line(later, 114, later, 122, "rule"),
      text(later, 104, "14:20", "small soft", "middle"),
      // Five active agents
      readers.map(([name, doing, handed, answered, choice, remark], i) => [
        agent(32, y(i) - 2, "blue", 5.5),
        text(52, y(i) + 1, name, "name"), text(52, y(i) + 19, doing, "small soft"),
        way([[hall, y(i)], [x(handed), y(i)]], { look: "blue", dashed: true, ends: false, from: 0, to: 8 }),
        way([[x(handed), y(i)], [x(answered), y(i)]], { look: "blue", ends: false, from: 4, to: 9 }),
        dot(x(handed), y(i), 4.5, "blue"),
        sign(x(answered), y(i), "done", 18),
        remark && text(x(handed) + 2, y(i) + 21, remark, "small soft"),
        text(x(answered) + 15, y(i) + 4.8, choice, "small strong")
      ]),
      // Closed laptop catching up later
      miniLap(32, bottom),
      text(52, bottom + 1, say("Mara’s laptop", "林曼的笔记本"), "name"),
      text(52, bottom + 19, say("closed", "合着"), "small soft"),
      way([[hall, bottom], [later, bottom]], { look: "blue", dashed: true, ends: false, from: 0, to: 8 }),
      dot(later, bottom, 4.5, "blue"),
      text(later + 8, bottom + 24, say("question and result together", "问题和结果一起送到"), "small soft", "end"),
      // Gold return path with Design Book gold result slip (zero overlap with 14:20)
      way([[x(decided) + 24 + wide(one, "small strong"), y(4)], [turn, y(4)], [turn, 44], [settledMid + settledW / 2, 44]], { look: "gold", ends: false, from: 0, to: 0, bend: 14 }),
      way([[settledMid - settledW / 2, 44], [askEnd + 6, 44]], { look: "gold", from: 0, to: 2 }),
      slip(settledMid, 44, "#13", settled, "gold"),
      text(settledMid, 74, say("decided at 10:52", "10:52 有了结果"), "small soft", "middle")
    ]
  };
};
