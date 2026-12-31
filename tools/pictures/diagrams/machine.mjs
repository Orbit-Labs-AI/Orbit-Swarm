import { agent, bow, box, designCss, dot, line, path, text, way } from "../pen.mjs";

/** One machine with its processes in the seconds in which the hub ends and comes back. */
export default (say, c) => {
  const x = (i) => 152 + i * 59, count = 12, width = 54, gone = x(3) - 2, back = x(7) - 2, end = x(count) - 5;
  const [keeper, hub, file, crew] = [42, 128, 228, 326];
  const lane = (yy, name, remark) => text(24, yy + 1, name, "name") + text(24, yy + 20, remark, "small soft");
  return {
    height: 386,
    style: designCss(c),
    title: say("The hub was away for 0.6 seconds: the agent worked on, and the hub read on from the line it had missed", "调度服务中断了 0.6 秒：Agent 照常工作，它回来后从漏读的那一行接着读"),
    about: say("Four processes and files on one machine, from left to right over about two seconds. The keeper runs all the time, sees that the hub has ended and starts it again 0.6 seconds later. The agent ferry-t23-claude is a process of its own and writes every step into its file, lines 8409 to 8420, without a pause. The hub hadn't read lines 8412 to 8415; it goes on from 8412.", "同一台机器上的四条线，从左到右约两秒。守护进程一直在，发现调度服务结束，0.6 秒后重新启动它。Agent ferry-t23-claude 是独立的进程，每一步都写进自己的文件，从第 8409 行到第 8420 行没有停顿。第 8412 到 8415 行还没有读，调度服务回来后从 8412 行接着读。"),
    body: [
      lane(keeper, say("Keeper", "守护进程"), say("checks every 10 s", "每 10 秒查看")),
      line(x(0), keeper, end, keeper, "way gold"),
      way([[gone + 6, hub - 11], [gone + 6, keeper + 2]], { look: "red", from: 2, to: 1 }),
      text(gone + 18, 78, say("ended", "停住了"), "small red"),
      way([[back, keeper + 2], [back, hub - 12]], { look: "gold", from: 0, to: 2 }),
      text(back + 14, 76, say("restarted after 0.6 s", "0.6 秒后重新启动"), "small"),
      text(back + 14, 96, say("checks ferry-t23 is alive", "先核对 ferry-t23 还活着"), "small soft"),

      lane(hub, say("Hub", "调度服务"), say("reads and routes", "读取并分派")),
      box(x(0), hub - 11, gone - x(0), 22, "fill blue", 5),
      `<rect class="gap" x="${gone + 4}" y="${hub - 10.5}" width="${back - gone - 8}" height="21" rx="5"/>`,
      box(back, hub - 11, end - back, 22, "fill blue", 5),

      lane(file, say("Its file", "它的文件"), say("only grows", "只会变长")),
      Array.from({ length: count }, (_, i) => {
        const late = i > 2 && i < 7, mid = x(i) + width / 2;
        return [
          box(x(i), file - 15, width, 30, late ? "slip gold" : "sheet", 4),
          text(mid, file + 4.8, String(8409 + i), late ? "code strong gold" : "code", "middle"),
          late ? "" : way([[mid, file - 15], [mid, hub + 11]], { look: "blue", from: 2, to: 2 }),
          way([[mid, crew], [mid, file + 15]], { look: "soft", from: 0, to: 2 })
        ];
      }),
      // Design Book restart.svg gold bracket spanning all 4 buffered lines 8412–8415 + smooth recovery bow
      path(`M${x(3) + 4} ${file - 20}V${file - 31}H${x(7) - 7}V${file - 20}`, "way gold"),
      bow([x(5) + 46, file - 32], [x(5) + 48, 174], [back + 10, 180], [back + 10, hub + 11], { look: "gold", off: 1 }),
      text(x(3) + 4, 178, say("reads on from 8412", "回来后从 8412 接着读"), "small strong gold"),

      agent(34, crew - 3, "blue"), text(56, crew + 1, "ferry-t23", "name"), text(56, crew + 20, "Claude Code", "small soft"),
      line(x(0), crew, end, crew, "way thick blue"),
      Array.from({ length: count }, (_, i) => dot(x(i) + width / 2, crew, 4.5, "blue")),
      text(x(0), crew + 34, say("A process of its own: writes one line per step, whether read or not", "独立的进程：每做一步写一行，有没有人读都一样"), "small soft")
    ]
  };
};
