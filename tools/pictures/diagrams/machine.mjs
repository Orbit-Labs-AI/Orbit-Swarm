import { agent, box, dot, line, text, way } from "../pen.mjs";

/** One machine with its processes in the seconds in which the hub ends and comes back. */
export default (say) => {
  const x = (i) => 150 + i * 60, count = 12, width = 54, gone = x(3) - 3, back = x(7) - 3, end = x(count) - 6, [keeper, hub, file, crew] = [44, 126, 226, 322];
  const lane = (y, name, remark) => text(20, y + 1, name, "name") + text(20, y + 21, remark, "small soft");
  return {
    height: 384,
    title: say("The hub was away for 0.6 seconds: the agent worked on, and the hub read on from the line it had missed", "调度服务中断了 0.6 秒：Agent 照常工作，它回来后从漏读的那一行接着读"),
    about: say("Four processes and files on one machine, from left to right over about two seconds. The keeper runs all the time, sees that the hub has ended and starts it again 0.6 seconds later. The agent ferry-t23-claude is a process of its own and writes every step into its file, lines 8409 to 8420, without a pause. The hub hadn't read lines 8412 to 8415; it goes on from 8412.", "同一台机器上的四条线，从左到右约两秒。守护进程一直在，发现调度服务结束，0.6 秒后重新启动它。Agent ferry-t23-claude 是独立的进程，每一步都写进自己的文件，从第 8409 行到第 8420 行没有停顿。第 8412 到 8415 行还没有读，调度服务回来后从 8412 行接着读。"),
    body: [
      lane(keeper, say("Keeper", "守护进程"), say("looks every 10 s", "每 10 秒查看一次")), line(x(0), keeper, end, keeper, "way thick gold"),
      way([[gone + 8, hub - 12], [gone + 8, keeper]], { look: "red", from: 0 }), text(gone + 22, 84, say("It has ended", "它结束了"), "small red"), way([[back, keeper], [back, hub - 13]], { look: "gold", from: 0, to: 2 }), text(back + 14, 84, say("started again after 0.6 s", "0.6 秒后重新启动"), "small gold"),
      lane(hub, say("Hub", "调度服务"), say("reads and gives out", "读取并分派")), box(x(0), hub - 12, gone - x(0), 24, "fill blue", 6), `<rect class="gap" x="${gone + 5}" y="${hub - 11}" width="${back - gone - 10}" height="22" rx="6"/>`, box(back, hub - 12, end - back, 24, "fill blue", 6),
      lane(file, say("Its file", "它的文件"), say("only grows", "只会变长")),
      Array.from({ length: count }, (_, i) => { const late = i > 2 && i < 7, middle = x(i) + width / 2; return [box(x(i), file - 15, width, 30, late ? "slip gold" : "sheet", 6), text(middle, file + 4.6, String(8409 + i), late ? "code strong gold" : "code", "middle"), late ? "" : way([[middle, file - 15], [middle, hub + 12]], { look: "blue", from: 2, to: 2 }), way([[middle, crew], [middle, file + 15]], { look: "soft", from: 0, to: 2 })]; }),
      way([[x(3) + 6, file - 22], [x(3) + 6, file - 38], [back + 14, file - 38], [back + 14, hub + 12]], { look: "gold", from: 0, to: 2 }), text(x(3) + 20, file - 47, say("reads on from 8412", "从 8412 接着读"), "small gold"),
      agent(33, crew - 5, "blue"), text(56, crew, "ferry-t23", "name"), text(20, crew + 21, "Claude Code", "small soft"), line(x(0), crew, end, crew, "way thick blue"), Array.from({ length: count }, (_, i) => dot(x(i) + width / 2, crew, 4.5, "blue")),
      text(x(0), crew + 34, say("A process of its own: it writes a line for each step, whether somebody reads or not.", "独立的进程：每做一步写一行，有没有人读都一样。"), "small soft")
    ]
  };
};
