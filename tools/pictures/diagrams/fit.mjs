import { agent, area, box, gate, line, sheet, slip, text, way, wide } from "../pen.mjs";

/** Three files that somebody writes himself: where each of them runs, what comes of it, and how it is taken back. */
export default (say) => {
  const lanes = [100, 238, 376], left = 24, edge = 352, room = 200, right = 596;
  const green = say("The nightly build is green.", "昨夜的构建全部通过。");
  const back = (y, command) => text(right, y + 52, [[say("undo:", "收回："), "small soft"], [command, "code", 6]]);
  const field = (y, name, value, look = "") => text(right + 16, y, name, "small soft") + text(right + 72, y, value, "small " + look);
  return {
    height: 448,
    title: say("A type goes into the board, a script stays outside and knocks, a module becomes a part of the server", "类型放进看板，脚本留在外面、从门口进来，模块成为服务器的一部分"),
    about: say("Three lanes from left to right through the server. First walk.json, a type: it is checked, lies beside the kinds that are there, below Relay from which it comes, and gives a form with a field From; swarm type drop takes it back. Second nightly.mjs, a script: it runs outside, comes in through the gate as bot with the right to write in one zone, and sends message 41; swarm program drop ends it. Third finished.mjs, a module: after a restart it lies in the server with a command of its own, swarm finished core; swarm extension off lets it rest.",
      "三条从左到右穿过服务器的路。第一条是类型 walk.json：先经过检查，放在已有的种类旁边，位于它所依据的“接力”下面，网页上多出一张带“起点”的表单，用 swarm type drop 收回。第二条是脚本 nightly.mjs：它在外面运行，以 bot 的身份、带着在一个分区里写消息的权限从门口进来，发出第 41 号消息，用 swarm program drop 收回。第三条是模块 finished.mjs：重启以后留在服务器里，有了自己的命令 swarm finished core，用 swarm extension off 收回。"),
    body: [
      area(edge, 24, room, 400), text(edge + room / 2, 50, say("the server", "服务器"), "small soft", "middle"),
      // a type
      sheet(left, lanes[0] - 40, 172, 80, "walk.json", [say("a relay that also asks", "一种接力，另外要问"), say("where the walk begins", "从哪里出发")]),
      way([[left + 172, lanes[0]], [edge + 44, lanes[0]]], { look: "blue" }), gate(edge, lanes[0], "blue"), text(edge - 14, lanes[0] - 14, say("checked first", "先经过检查"), "small", "end"), text(edge - 14, lanes[0] + 24, say("counts at once", "马上生效"), "small soft", "end"),
      text(edge + 56, lanes[0] - 12, say("Relay", "接力"), "soft"), line(edge + 62, lanes[0] - 4, edge + 62, lanes[0] + 14, "way soft"), line(edge + 62, lanes[0] + 14, edge + 74, lanes[0] + 14, "way soft"), text(edge + 80, lanes[0] + 19, say("Walk", "走一遍"), "name blue"),
      way([[edge + 134, lanes[0]], [right - 8, lanes[0]]], { look: "blue" }),
      box(right, lanes[0] - 48, 244, 80), field(lanes[0] - 25, say("To", "收件人"), "@ben, @cora"), field(lanes[0] - 3, say("Text", "内容"), say("From Bay to the market", "从湾口走到集市")), box(right + 8, lanes[0] + 5, 228, 22, "slip blue", 6), field(lanes[0] + 20, say("From", "起点"), say("Bay", "湾口"), "strong"),
      back(lanes[0], "swarm type drop message/walk"),
      // a script
      sheet(left, lanes[1] - 40, 172, 80, "nightly.mjs", [say("runs where you like:", "在哪里运行都行："), say("CI, cron, a notebook", "CI、cron、笔记本")]),
      way([[left + 172, lanes[1]], [edge + 44, lanes[1]]], { look: "blue" }), gate(edge, lanes[1], "blue"), text(edge - 14, lanes[1] - 14, say("as bot", "身份是 bot"), "small", "end"), text(edge - 14, lanes[1] + 24, say("may write in harbour", "可在 harbour 写消息"), "small soft", "end"),
      agent(edge + 66, lanes[1], "blue"), text(edge + 90, lanes[1] + 5, "bot", "name"),
      way([[edge + 134, lanes[1]], [right - 8, lanes[1]]], { look: "blue" }),
      slip(right + (wide("#41", "code") + wide(green, "small") + 38) / 2, lanes[1], "#41", green),
      back(lanes[1], "swarm program drop bot"),
      // a module
      sheet(left, lanes[2] - 40, 172, 80, "finished.mjs", [say("a table, a command,", "一张表、一条命令、"), say("a reaction", "一种反应")]),
      way([[left + 172, lanes[2]], [edge + 26, lanes[2]]], { look: "blue" }), text(edge - 14, lanes[2] - 14, say("after a restart", "重启以后"), "small", "end"), text(edge - 14, lanes[2] + 24, say("runs inside", "在里面运行"), "small soft", "end"),
      box(edge + 30, lanes[2] - 26, 104, 52, "slip blue"), text(edge + 82, lanes[2] + 5, "finished", "name", "middle"),
      way([[edge + 134, lanes[2]], [right - 8, lanes[2]]], { look: "blue" }),
      text(right, lanes[2] - 10, "$ swarm finished core", "code strong"), text(right, lanes[2] + 12, say("T23 is done, T31 is done", "T23 已完成，T31 已完成"), "small"),
      back(lanes[2], "swarm extension off finished")
    ]
  };
};
