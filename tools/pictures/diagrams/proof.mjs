import { agent, area, box, line, person, sheet, sign, text, way } from "../pen.mjs";

/** First a check shows that it is worth something, then it may judge. */
export default (say) => {
  const [first, second] = [92, 286];
  return {
    height: 412,
    title: say("A check has to prove itself before it may prove anything else", "一项检查先要证明自己可靠，才能用来证明别的"),
    about: say("Above: the check node --test ferry is new. Somebody allows it to run, and it has to pass three times in a row on the same state; only then it counts and guards the folder ferry. Small faults planted in the code show how much it notices: it finds 9 of 10. Below: the work of ferry-t23-claude is joined with today’s main line in an empty folder, the check runs there with 36 tests, and an agent of another model judges what no command can. Together they are the proof: which state, which check, which run, whose word. If one file changes, it is void. A test that fails sends the work back with its reason.", "上面：检查 node --test ferry 是新登记的。先要有人允许它运行，再在同一状态下连续三次通过，这才算数，开始守护 ferry 文件夹。往代码里植入小缺陷，可以看出它有多灵敏：10 处找出 9 处。下面：ferry-t23-claude 的成果在空文件夹里与当天的主线合并，检查在那里运行 36 项测试，命令判断不了的由另一种模型的 Agent 判断。两者合起来就是证明：哪个状态、哪项检查、哪次运行、谁的结论。有一个文件改动，证明就作废。没有通过就带着原因退回。"),
    body: [
      text(24, 36, say("Is the check any good?", "这项检查可靠吗？"), "large"),
      sheet(24, first - 32, 176, 64, "node --test ferry", [say("new, doesn't count yet", "新登记，还不算数")]),
      way([[200, first], [246, first]], { look: "blue" }), person(266, first + 13), text(266, first + 36, say("you allow it", "你允许运行"), "small soft", "middle"),
      way([[284, first], [350, first]], { look: "blue" }), [0, 1, 2].map((i) => sign(368 + i * 30, first, "passed", 22)), text(398, first + 36, say("three times in a row", "连续三次通过"), "small soft", "middle"),
      way([[442, first], [512, first]], { look: "gold" }), sign(532, first, "passed", 26), text(556, first - 2, say("It counts", "可以算数"), "name"), text(556, first + 18, say("and guards ferry/", "守护 ferry/"), "small soft"),
      Array.from({ length: 10 }, (_, i) => box(699 + i * 16, first - 7, 12, 12, i < 9 ? "fill gold" : "slip red", 3)), text(777, first - 20, say("planted faults", "植入的缺陷"), "small", "middle"), text(777, first + 28, say("it finds 9 of 10", "10 处找出 9 处"), "small soft", "middle"),
      line(24, 168, 856, 168),
      text(24, 212, say("Is the work done?", "工作完成了吗？"), "large"),
      agent(40, second - 8, "blue"), text(64, second - 3, "ferry-t23", "name"), text(24, second + 20, say("hands in round 2", "提交第 2 轮"), "small soft"),
      way([[142, second], [214, second]], { look: "blue" }), area(220, second - 48, 190, 96), text(236, second - 22, say("An empty folder", "空文件夹"), "name"), text(236, second + 2, say("his work, joined with", "他的成果"), "small"), text(236, second + 22, say("today's main line", "与当天的主线合并"), "small"),
      way([[410, second], [452, second], [452, second - 30], [484, second - 30]], { look: "blue" }), way([[410, second], [452, second], [452, second + 30], [484, second + 30]], { look: "blue" }),
      sign(498, second - 30, "passed", 22), text(518, second - 32, say("the check", "检查"), "name"), text(518, second - 13, say("36 passed, 41 s", "通过 36 项，41 秒"), "small soft"), sign(498, second + 30, "passed", 22), text(518, second + 28, say("another model", "另一种模型"), "name"), text(518, second + 47, say("“It stands in the first line.”", "“两个码头都在第一行。”"), "small soft"),
      way([[690, second], [722, second]], { look: "gold", from: 0 }), line(690, second - 34, 690, second + 34, "way gold"),
      sheet(728, second - 62, 132, 124, say("Proof", "证明"), [say("state 41be09c", "状态 41be09c"), say("check C1", "检查 C1"), say("run R31", "运行 R31"), say("judged by codex", "codex 判断")]),
      way([[498, second + 60], [498, second + 92], [60, second + 92], [60, second + 34]], { look: "orange", from: 0 }), text(279, second + 84, say("one fails: back with the reason", "有一项没通过：带着原因退回"), "small orange", "middle"),
      text(860, second + 92, say("If one of these files changes, the proof is void.", "其中一个文件改动，证明就作废。"), "small soft", "end")
    ]
  };
};
