import { agent, book, designCss, desktop, laptop, phone, text, way } from "../pen.mjs";

/** The same program in three sizes: whoever holds the whole record is drawn with its ruled book. */
export default (say, c) => {
  const heading = (x, name, first, second) => text(x, 30, name, "name") + text(x, 53, first, "small") + text(x, 73, second, "small soft");
  const bottom = 368;
  const guest = (x, name) => laptop(x - 27, 294, 54, 42) + agent(x, 315, "blue", 6) + text(x, bottom, name, "small", "middle");
  return {
    height: 386,
    style: designCss(c),
    title: say("One program in three sizes: what differs is which machine keeps the whole record", "同一个程序，三种规模：区别只在完整的记录放在哪台机器上"),
    about: say("Left: one laptop with the record and its agents. Middle: a Mac mini and a laptop, each with the whole record; the mini looks after the zones ferry and map, the laptop after app, and they fill each other in through their logs. Right: a team server keeps the only record; the laptops of Mara and Theo hold only their own agents, and a phone is for looking and answering.", "左：一台笔记本，记录和 Agent 都在里面。中：一台 Mac mini 和一台笔记本各有一份完整的记录，mini 负责渡轮时刻和地图，笔记本负责手机应用，双方按日志互相补齐。右：团队服务器保存唯一一份记录，林曼和西奥的笔记本上只有自己的 Agent，手机用来查看和答复。"),
    body: [
      // Left: one laptop (horizon aligned at y=336+11=347 with middle & right devices)
      heading(24, say("One laptop", "一台笔记本"), say("Works without a network", "断网时照常工作"), say("Closed, it rests; opened, it goes on", "合上就暂停，打开后接着做")),
      laptop(40, 200, 210, 136), book(64, 224, 64, 4), text(96, 292, say("the record", "完整的记录"), "small", "middle"),
      agent(174, 242, "blue"), agent(216, 242, "blue"), text(195, 292, say("agents", "Agent"), "small", "middle"),

      // Middle: two machines of your own
      heading(310, say("Several of your own", "自己的几台机器"), say("Apart, each works on alone", "断开时各写各的分区"), say("Logs fill each other in later", "恢复后按日志互相补齐")),
      desktop(324, 102, 212, 96), book(348, 120, 64, 4),
      agent(456, 130, "blue"), agent(498, 130, "blue"), text(477, 160, say("ferry, map", "渡轮、地图"), "small", "middle"),
      way([[430, 200], [430, 246]], { look: "blue", both: true, off: 2 }), text(444, 228, say("log", "日志"), "small soft"),
      laptop(338, 248, 184, 88), book(362, 268, 64, 4),
      agent(470, 282, "blue"), text(470, 314, say("app", "手机应用"), "small", "middle"),

      // Right: a team server
      heading(606, say("A team server", "团队服务器"), say("Members bring their own accounts", "成员用自己的账户"), say("Each sees only granted zones", "各自只看得到授权的分区")),
      desktop(620, 102, 236, 96), book(644, 120, 64, 4), text(780, 146, say("the only one", "只有这一份"), "small", "middle"),
      [660, 748, 828].map((x) => way([[x, x === 828 ? 286 : 292], [x, 200]], { look: "blue", off: 2 })),
      guest(660, say("Mara", "林曼")), guest(748, say("Theo", "西奥")),
      phone(811, 289, 34, 58), text(828, bottom, say("phone", "手机"), "small", "middle")
    ]
  };
};
