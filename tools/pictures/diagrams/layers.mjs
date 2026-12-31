import { dot, label, path, stop, text, thread } from "../pen.mjs";

/** The four layers as the shells of a planet, with the way of a request and of a vote through them. */
export default (say) => {
  const middle = 440, center = 1332, height = 520, edges = [1328, 1228, 1070, 966], y = (radius, x) => center - Math.sqrt(radius ** 2 - (x - middle) ** 2);
  const shell = (radius, next, look) => path(`M0 ${y(radius, 0).toFixed(1)}A${radius} ${radius} 0 0 1 880 ${y(radius, 880).toFixed(1)}` + (next ? `V${y(next, 880).toFixed(1)}A${next} ${next} 0 0 0 0 ${y(next, 0).toFixed(1)}Z` : `V${height - 14}Q880 ${height} 866 ${height}H14Q0 ${height} 0 ${height - 14}Z`), look);
  const [outside, work, low, shared] = [1276, 1166, 1100, 1022], on = (radius, x, ...way) => [x, y(radius, x), ...way];
  const vote = [on(outside, 214, 90, 84), on(shared, 200, 45, 34), on(shared, 292, -45, 32), on(work, 372, 0, 30), on(shared, 436, 0, 30), on(outside, 480, -90, 96)];
  const request = [on(outside, 508, 60, 46), on(work, 602, 68, 46), on(1040, 652, 0, 28), on(outside, 712, 0, 26), on(work, 757, 88, 26), on(low, 760, 90, 16)];
  const names = (stations, look, words) => stations.map(([x, y], i) => stop(x, y, i + 1, look) + words[i].map((one) => text(...one)).join(""));
  const place = ([x, y], side, name, remark, code) => side === "left" ? [[x - 19, y + 1, name, "name", "end"], [x - 19, y + 20, remark, "small soft", "end"]] : side === "right" ? [[x + 19, y + 1, name, "name"], [x + 19, y + 20, remark, code ? "code soft" : "small soft"]] : side === "above" ? [[x, y - 38, name, "name", "middle"], [x, y - 19, remark, "small soft", "middle"]] : [[x, y + 30, name, "name", "middle"], [x, y + 49, remark, "small soft", "middle"]];
  const part = (x, y, name) => dot(x, y - 20, 3.4, "soft") + text(x, y, name, "soft", "middle"), layer = (y, name, remark) => label(18, y, name, remark);
  return {
    height,
    title: say("Four layers, each resting on the one below: blue is the way of a vote, gold the way of a request to landed code", "四层，每一层只依靠下面的层：蓝线是一次投票，金线是一份需求变成代码"),
    about: say("The layers lie like the shells of a planet: entrances, work, shared ground, record. Blue: the command swarm send vote arrives, rights allow it to go to the app zone, guard finds no secret in it, messages keep it as number 13, delivery writes seven receipts, the page shows four votes for one file. Gold: three points are pasted into the page, tasks and plan make 34 tasks of them, dispatch chooses model, account and machine, the harness adapter starts Claude Code, checks test each condition, the repository joins the result to the main line.", "四层像行星的圈层，从外到里是入口、业务、公共机制和记录。蓝线：命令 swarm send vote 到达，权限确认可以发给手机应用分区，guard 没有发现密钥，消息记为 13 号，投递写下七张回执，网页显示四票选一个文件。金线：在网页粘贴三条需求，任务与规划拆成 34 个任务，调度选定模型、账户和机器，Harness 适配启动 Claude Code，检查逐条测试，代码库把成果合入主线。"),
    body: [
      shell(edges[0], edges[1] - 0.5, "area"), shell(edges[1], edges[2] - 0.5, "deep"), shell(edges[2], edges[3] - 0.5, "deeper"), shell(edges[3], 0, "deepest"),
      layer(142, say("Entrances", "入口"), say("how one comes in", "怎么接进来")), layer(262, say("Work", "业务"), say("eight parts", "八块内容")), layer(398, say("Shared ground", "公共机制"), say("used by all parts", "各部分共用")), layer(486, say("Record", "记录"), say("one process writes", "只由一个进程写")),
      thread(vote, "blue"), thread(request, "gold"),
      names(vote, "blue", [place(vote[0], "right", say("Command", "命令"), "swarm send vote", true), place(vote[1], "left", say("Rights", "权限"), say("may write to app", "可以发给手机应用")), [[311, y(shared, 292) + 1, "guard", "name"], [311, y(shared, 292) + 20, say("no secret in it", "没有密钥"), "small soft"]], place(vote[3], "above", say("Messages", "消息"), say("kept as #13", "记为 #13")), place(vote[4], "below", say("Delivery", "投递"), say("seven receipts", "七张回执")), [[494, 34, say("The page", "网页"), "name", "middle"], [460, y(outside, 480) + 5, say("4 of 5 for one file", "五票里四票选一个文件"), "small soft", "end"]]]),
      names(request, "gold", [[[528, y(outside, 508) + 5, say("three points pasted", "粘贴三条需求"), "small soft"]], place(request[1], "left", say("Tasks and plan", "任务与规划"), say("34 tasks", "34 个任务")), place(request[2], "below", say("Dispatch", "调度"), say("model, account, machine", "模型、账户、机器")), place(request[3], "above", say("Harness adapter", "Harness 适配"), say("starts Claude Code", "启动 Claude Code")), place(request[4], "right", say("Checks", "检查"), say("36 passed", "通过 36 项")), place(request[5], "right", say("Repository", "代码库"), say("main line", "合入主线"))]),
      part(822, 176, say("Members", "成员接入")), part(126, 262, say("Statistics", "统计")), part(250, 262, say("Troubles", "故障")), part(506, 262, say("Team", "团队")), part(700, 298, say("Library", "资料库")), part(556, 398, say("Rules", "规则")), part(806, 398, say("Types", "类型")),
      part(210, 486, say("Events and tables", "事件与数据表")), part(384, 486, say("Files by content", "文件内容")), part(556, 486, say("Other machines", "其他机器")), part(730, 486, say("Watch and backup", "守护与备份"))
    ]
  };
};
