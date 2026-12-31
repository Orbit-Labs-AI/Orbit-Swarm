import { agent, area, box, designCss, gate, path, sheet, slip, text, way, wide } from "../pen.mjs";

/** Three files that somebody writes himself: where each of them runs, what comes of it, and how it is taken back. */
export default (say, c) => {
  const lanes = [104, 240, 376], left = 24, edge = 342, room = 216, mid = edge + room / 2, right = 596, cardW = 260;
  const green = say("The nightly build is green", "昨夜的构建全部通过");
  const back = (yy, command) => text(right, yy + 52, [[say("undo:", "收回："), "small soft"], [command, "code", 6]]);
  const field = (yy, name, value, look = "") => text(right + 14, yy, name, "small soft") + text(right + 72, yy, value, "small " + look);
  return {
    height: 452,
    style: designCss(c),
    title: say("A type goes into the board, a script stays outside and knocks, a module becomes a part of the server", "类型放进看板，脚本留在外面、从门口进来，模块成为服务器的一部分"),
    about: say("Three lanes from left to right through the server. First walk.json, a type: it is checked, lies beside the kinds that are there, below Relay from which it comes, and gives a form with a field From; swarm type drop takes it back. Second nightly.mjs, a script: it runs outside, comes in through the gate as bot with the right to write in one zone, and sends message 41; swarm program drop ends it. Third finished.mjs, a module: after a restart it lies in the server with a command of its own, swarm finished core; swarm extension off lets it rest.",
      "三条从左到右穿过服务器的路。第一条是类型 walk.json：先经过检查，放在已有的种类旁边，位于它所依据的“接力”下面，网页上多出一张带“起点”的表单，用 swarm type drop 收回。第二条是脚本 nightly.mjs：它在外面运行，以 bot 的身份、带着在一个分区里写消息的权限从门口进来，发出第 41 号消息，用 swarm program drop 收回。第三条是模块 finished.mjs：重启以后留在服务器里，有了自己的命令 swarm finished core，用 swarm extension off 收回。"),
    body: [
      area(edge, 22, room, 408), text(mid, 46, say("the server", "服务器"), "small strong soft", "middle"),

      // Lane 1: a type
      sheet(left, lanes[0] - 40, 176, 80, "walk.json", [say("a relay that also asks", "一种接力，另外要问"), say("where the walk begins", "从哪里出发")], { mono: true }),
      way([[left + 176, lanes[0]], [edge + 56, lanes[0]]], { look: "blue" }), gate(edge, lanes[0], "blue"),
      text(edge - 14, lanes[0] - 14, say("checked first", "先经过检查"), "small", "end"),
      text(edge - 14, lanes[0] + 24, say("counts at once", "马上生效"), "small soft", "end"),
      text(mid - 36, lanes[0] - 14, say("Relay", "接力"), "soft"),
      path(`M${mid - 30} ${lanes[0] - 6}V${lanes[0] + 8}Q${mid - 30} ${lanes[0] + 14} ${mid - 24} ${lanes[0] + 14}H${mid - 14}`, "way soft"),
      text(mid - 8, lanes[0] + 19, say("Walk", "走一遍"), "name blue"),
      way([[edge + 158, lanes[0]], [right - 4, lanes[0]]], { look: "blue" }),
      box(right, lanes[0] - 46, cardW, 82),
      field(lanes[0] - 24, say("To", "收件人"), "@ben, @cora"),
      field(lanes[0] - 2, say("Text", "内容"), say("From Bay to the market", "从湾口走到集市")),
      box(right + 8, lanes[0] + 7, cardW - 16, 22, "slip blue", 6),
      field(lanes[0] + 22, say("From", "起点"), say("Bay", "湾口"), "strong"),
      back(lanes[0], "swarm type drop message/walk"),

      // Lane 2: a script
      sheet(left, lanes[1] - 40, 176, 80, "nightly.mjs", [say("runs where you like:", "在哪里运行都行："), say("CI, cron, a notebook", "CI、cron、笔记本")], { mono: true }),
      way([[left + 176, lanes[1]], [mid - 36, lanes[1]]], { look: "blue" }), gate(edge, lanes[1], "blue"),
      text(edge - 14, lanes[1] - 14, say("as bot", "身份是 bot"), "small", "end"),
      text(edge - 14, lanes[1] + 24, say("writes in harbour", "可在 harbour 写消息"), "small soft", "end"),
      agent(mid - 18, lanes[1], "blue", 7), text(mid + 4, lanes[1] + 5, "bot", "name"),
      way([[edge + 158, lanes[1]], [right - 4, lanes[1]]], { look: "blue" }),
      slip(right + (wide("#41", "code") + wide(green, "small") + 38) / 2, lanes[1], "#41", green),
      back(lanes[1], "swarm program drop bot"),

      // Lane 3: a module
      sheet(left, lanes[2] - 40, 176, 80, "finished.mjs", [say("a table, a command,", "一张表、一条命令、"), say("a reaction", "一种反应")], { mono: true }),
      way([[left + 176, lanes[2]], [mid - 56, lanes[2]]], { look: "blue" }),
      text(edge - 14, lanes[2] - 14, say("after a restart", "重启以后"), "small", "end"),
      text(edge - 14, lanes[2] + 24, say("runs inside", "在里面运行"), "small soft", "end"),
      box(mid - 54, lanes[2] - 25, 108, 50, "slip blue", 8), text(mid, lanes[2] + 5, "finished", "code strong blue", "middle"),
      way([[mid + 54, lanes[2]], [right - 4, lanes[2]]], { look: "blue" }),
      box(right, lanes[2] - 32, cardW, 58, "area", 8),
      text(right + 14, lanes[2] - 8, "$ swarm finished core", "code strong"),
      text(right + 14, lanes[2] + 14, say("T23 is done, T31 is done", "T23 已完成，T31 已完成"), "small"),
      back(lanes[2], "swarm extension off finished")
    ]
  };
};
