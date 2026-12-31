import { agent, dot, line, sign, slip, text, way, wide } from "../pen.mjs";

/** One vote and its readers on a common line of time: each gets it when it suits his work. */
export default (say) => {
  const x = (minutes) => 250 + minutes * 92, hall = 214, y = (i) => 172 + i * 48, later = 826, one = say("one file", "一个文件"), folder = say("a folder", "一个文件夹");
  /** Name, what he does, when it reaches him, when he answers and what. */
  const readers = [["ben", say("at work", "工作中"), 0.3, 1.1, one, say("with his next step", "随下一步送到")], ["ada", say("resting", "空闲"), 0.1, 1.9, one, say("wakes at once", "马上叫醒")], ["app-t63", say("in a long test", "测试还没跑完"), 2.5, 3.3, folder, say("when the test is over", "测试结束时送到")], ["speed-t75", say("at work", "工作中"), 0.6, 2.7, one, ""], ["ferry-t23", say("at work", "工作中"), 0.4, 4.2, one, ""]];
  const decided = 4.2, turn = x(decided) + 92, bottom = y(5);
  return {
    height: 446,
    title: say("One question, seven readers: each gets it at the moment that suits his work, and the asker gets one answer", "一次提问，七个收件人：各自在合适的时候收到，提问的人只收到一个结果"),
    about: say("Cora asks seven readers how the map shall lie on the phone, as vote 13 at 10:48. The hub writes a receipt for each of them in one step. Ben has it with his next step, ada is woken at once, app-t63 gets it when its test is over. Each answers in his own time. When four of seven have chosen one file, the vote is decided, and Cora gets one message with the result. Mara’s laptop is closed; it gets the question and the result together when it opens at 14:20.", "cora 在 10:48 发起第 13 号投票，问七个收件人地图在手机上怎么存放。调度服务一次写下七张回执。ben 随下一步收到，ada 马上被叫醒，app-t63 等测试结束才收到，各自在自己的时间回答。七人中有四人选了一个文件，投票就有了结果，cora 收到一条消息。林曼的笔记本合着，14:20 打开时，问题和结果一起送到。"),
    body: [
      agent(38, 45, "blue"), text(62, 50, "cora", "name"), way([[104, 45], [226, 45]], { look: "blue", ends: false }), slip(226 + (wide("#13", "code") + wide(say("How does the map lie on the phone?", "地图在手机上怎么存放？"), "small") + 38) / 2, 45, "#13", say("How does the map lie on the phone?", "地图在手机上怎么存放？")),
      way([[hall, 60], [hall, bottom]], { look: "blue", ends: false, from: 0, to: 0 }), way([[226, 45], [hall, 45], [hall, 66]], { look: "blue", ends: false, from: 0, to: 0 }),
      text(hall - 14, 98, say("one step,", "一次写下"), "small soft", "end"), text(hall - 14, 116, say("seven receipts", "七张回执"), "small soft", "end"),
      line(x(0), 124, x(4) + 20, 124), [0, 1, 2, 3, 4].map((i) => line(x(i), 120, x(i), 128) + text(x(i), 110, "10:" + (48 + i), "small soft", "middle")), text(later, 110, "14:20", "small soft", "middle"), line(later - 22, 124, later + 22, 124), line(later, 120, later, 128),
      readers.map(([name, doing, handed, answered, choice, remark], i) => [text(30, y(i) + 1, name, "name"), text(30, y(i) + 19, doing, "small soft"),
        way([[hall, y(i)], [x(handed), y(i)]], { look: "blue", dashed: true, ends: false, to: 9 }), way([[x(handed), y(i)], [x(answered), y(i)]], { look: "blue", ends: false }), dot(x(handed), y(i), 5, "blue"), sign(x(answered), y(i), "done", 18),
        remark && text(x(handed) + 2, y(i) + 22, remark, "small soft"), text(x(answered) + 16, y(i) + 5, choice, "small strong")]),
      text(30, bottom + 1, say("Mara’s laptop", "林曼的笔记本"), "name"), text(30, bottom + 19, say("closed", "合着"), "small soft"), way([[hall, bottom], [later, bottom]], { look: "blue", dashed: true, ends: false, to: 9 }), dot(later, bottom, 5, "blue"), text(later + 10, bottom + 24, say("question and result together", "问题和结果一起送到"), "small soft", "end"),
      way([[x(decided) + 24 + wide(one, "small strong"), y(4)], [turn, y(4)], [turn, 45], [226 + wide("#13", "code") + wide(say("How does the map lie on the phone?", "地图在手机上怎么存放？"), "small") + 50, 45]], { look: "gold", from: 0 }), text(turn + 12, 40, say("4 of 7 for one file", "七票中四票"), "small strong gold"), text(turn + 12, 58, say("decided at 10:52", "10:52 有了结果"), "small soft")
    ]
  };
};
