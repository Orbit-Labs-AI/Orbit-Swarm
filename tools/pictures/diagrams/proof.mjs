import { agent, area, box, designCss, fan, ledger, line, person, sheet, sign, text, way } from "../pen.mjs";

/** First a check shows that it is worth something, then it may judge. */
export default (say, c) => {
  const [first, second] = [94, 286];
  return {
    height: 416,
    style: designCss(c),
    title: say("A check has to prove itself before it may prove anything else", "一项检查先要证明自己可靠，才能用来证明别的"),
    about: say("Above: the check node --test ferry is new. Somebody allows it to run, and it has to pass three times in a row on the same state; only then it counts and guards the folder ferry. Small faults planted in the code show how much it notices: it finds 9 of 10. Below: the work of ferry-t23-claude is joined with today’s main line in an empty folder, the check runs there with 36 tests, and an agent of another model judges what no command can. Together they are the proof: which state, which check, which run, whose word. If one file changes, it is void. A test that fails sends the work back with its reason.", "上面：检查 node --test ferry 是新登记的。先要有人允许它运行，再在同一状态下连续三次通过，这才算数，开始守护 ferry 文件夹。往代码里植入小缺陷，可以看出它有多灵敏：10 处找出 9 处。下面：ferry-t23-claude 的成果在空文件夹里与当天的主线合并，检查在那里运行 36 项测试，命令判断不了的由另一种模型的 Agent 判断。两者合起来就是证明：哪个状态、哪项检查、哪次运行、谁的结论。有一个文件改动，证明就作废。没有通过就带着原因退回。"),
    body: [
      // Top: check promotion + fault-detection sensitivity
      text(24, 34, say("Is the check any good?", "这项检查可靠吗？"), "large"),
      sheet(24, first - 32, 174, 64, "node --test ferry", [say("new, doesn't count yet", "新登记，还不算数")], { mono: true }),
      way([[198, first], [244, first]], { look: "blue" }),
      person(264, first + 12), text(264, first + 35, say("you allow it", "你允许运行"), "small soft", "middle"),
      way([[282, first], [336, first]], { look: "blue" }),
      [0, 1, 2].map((i) => sign(354 + i * 32, first, "passed", 22)),
      [0, 1].map((i) => line(366 + i * 32, first, 374 + i * 32, first, "way gold")),
      text(386, first + 35, say("three times in a row", "连续三次通过"), "small soft", "middle"),
      way([[430, first], [496, first]], { look: "gold" }),
      sign(518, first, "passed", 28),
      text(542, first - 3, say("It counts", "可以算数"), "name"),
      text(542, first + 17, say("guards ferry/", "守护 ferry/"), "small soft"),
      line(676, first - 30, 676, first + 32),
      Array.from({ length: 10 }, (_, i) => box(696 + i * 16, first - 6, 12, 12, i < 9 ? "fill gold" : "slip red", 3)),
      text(774, first - 18, say("planted faults", "植入的缺陷"), "small", "middle"),
      text(774, first + 28, say("finds 9 of 10", "10 处找出 9 处"), "small soft", "middle"),

      line(24, 166, 856, 166),

      // Bottom: isolated verification + converged Proof artifact
      text(24, 208, say("Is the work done?", "工作完成了吗？"), "large"),
      agent(36, second - 6, "blue"), text(58, second - 1, "ferry-t23", "name"), text(58, second + 18, say("hands in round 2", "提交第 2 轮"), "small soft"),
      way([[168, second], [218, second]], { look: "blue" }),
      area(222, second - 46, 178, 92),
      text(238, second - 19, say("Clean folder", "空文件夹"), "name"),
      text(238, second + 4, say("branch + today's main", "成果与当天主线合并"), "small"),
      text(238, second + 24, say("isolated, no network", "独立环境，断网运行"), "small soft"),
      // Design Book rounded fan branching out and converging into Proof
      fan([400, second], 432, 466, [second - 30, second + 30], { look: "blue" }),
      sign(482, second - 30, "passed", 22),
      text(502, second - 32, say("the check", "检查"), "name"),
      text(502, second - 13, say("36 passed, 41 s", "通过 36 项，41 秒"), "small soft"),
      sign(482, second + 30, "passed", 22),
      text(502, second + 28, say("another model", "另一种模型"), "name"),
      text(502, second + 47, say("“First line shows both.”", "“两个码头都在第一行。”"), "small soft"),
      fan([698, second], 676, 654, [second - 30, second + 30], { look: "gold", into: true }),
      way([[698, second], [718, second]], { look: "gold", from: 0, to: 2 }),
      sheet(720, second - 64, 138, 128, say("Proof", "证明"), [], { look: "slip gold" }),
      ledger(732, second - 30, 114, [
        [[say("state", "状态"), "small soft"], ["41be09c", "code"]],
        [[say("check", "检查"), "small soft"], ["C1", "code"]],
        [[say("run", "运行"), "small soft"], ["R31", "code"]],
        [[say("judge", "判断"), "small soft"], ["codex", "code"]]
      ], [0, 0], { step: 22, ends: [1] }),
      // Failure return path with generous clearance below text
      way([[482, second + 66], [482, second + 98], [94, second + 98], [94, second + 34]], { look: "orange", from: 0, bend: 16 }),
      text(288, second + 88, say("one fails: back with the reason", "有一项没通过：带着原因退回"), "small orange", "middle"),
      text(858, second + 98, say("Any file change voids the proof", "任一文件改动，证明即作废"), "small soft", "end")
    ]
  };
};
