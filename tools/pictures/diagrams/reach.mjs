import { agent, box, desktop, label, laptop, line, phone, text, way } from "../pen.mjs";

/** The same program in three sizes: whoever holds the whole record is drawn with its ruled book. */
export default (say) => {
  const book = (x, y) => [0, 1, 2, 3, 4].map((i) => line(x, y + i * 10, x + 62, y + i * 10, i % 4 ? "hair" : "way soft")).join("") + line(x + 15, y, x + 15, y + 40) , zones = (x, y, names) => text(x, y, names, "small", "middle");
  const heading = (x, name, first, second) => text(x, 34, name, "large") + text(x, 60, first) + text(x, 82, second, "small soft"), bottom = 372;
  const guest = (x, name) => laptop(x - 27, 306, 54, 42) + agent(x, 327, "blue", 6) + text(x, bottom + 8, name, "small", "middle");
  return {
    height: 404,
    title: say("One program in three sizes: what differs is which machine keeps the whole record", "同一个程序，三种规模：区别只在完整的记录放在哪台机器上"),
    about: say("Left: one laptop with the record and its agents. Middle: a Mac mini and a laptop, each with the whole record; the mini looks after the zones ferry and map, the laptop after app, and they fill each other in through their logs. Right: a team server keeps the only record; the laptops of Mara and Theo hold only their own agents, and a phone is for looking and answering.", "左：一台笔记本，记录和 Agent 都在里面。中：一台 Mac mini 和一台笔记本各有一份完整的记录，mini 负责渡轮时刻和地图，笔记本负责手机应用，双方按日志互相补齐。右：团队服务器保存唯一一份记录，林曼和西奥的笔记本上只有自己的 Agent，手机用来查看和答复。"),
    body: [
      heading(20, say("One laptop", "一台笔记本"), say("Works without a network.", "断网时照常工作"), say("Closed, it rests; opened, it goes on.", "合上就暂停，打开后接着做")),
      laptop(38, 206, 212, 142), book(62, 236), agent(170, 252, "blue"), agent(214, 252, "blue"), text(93, 304, say("the record", "完整的记录"), "small", "middle"), text(192, 304, say("agents", "Agent"), "small", "middle"),
      heading(306, say("Several of your own", "自己的几台机器"), say("Apart, each works on alone.", "断开时各写各的分区"), say("Then their logs fill each other in.", "恢复后按日志互相补齐")),
      desktop(322, 108, 214, 98), book(346, 124), agent(456, 134, "blue"), agent(500, 134, "blue"), zones(478, 166, say("ferry, map", "渡轮、地图")),
      way([[429, 212], [429, 254]], { look: "blue" }), way([[429, 254], [429, 212]], { look: "blue" }), text(444, 238, say("log", "日志"), "small soft"),
      laptop(336, 258, 186, 90), book(360, 280), agent(468, 294, "blue"), zones(468, 326, say("app", "手机应用")),
      heading(604, say("A team server", "团队服务器"), say("Members bring their own accounts.", "成员用自己的账户"), say("Each sees only the zones he was given.", "各自只看得到授权的分区")),
      desktop(620, 108, 240, 98), book(644, 124), text(782, 150, say("the only one", "只有这一份"), "small", "middle"),
      [660, 752, 834].map((x) => way([[x, x === 834 ? 284 : 302], [x, 212]], { look: "blue" })), guest(660, say("Mara", "林曼")), guest(752, say("Theo", "西奥")), phone(817, 288), text(834, bottom + 8, say("phone", "手机"), "small", "middle")
    ]
  };
};
