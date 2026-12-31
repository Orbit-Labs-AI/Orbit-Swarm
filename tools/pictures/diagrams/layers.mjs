import { designCss, dot, label, path, stop, text, thread } from "../pen.mjs";

/** The four layers as the shells of a planet, with the way of a vote and of a request through them. */
export default (say, c) => {
  const middle = 440, center = 1236, height = 524, edges = [1232, 1126, 972, 868], y = (radius, x) => center - Math.sqrt(radius ** 2 - (x - middle) ** 2);
  // 3 px breathing gap between shells, matching the Design Book architecture diagram
  const shell = (radius, next, look) => path(`M0 ${y(radius, 0).toFixed(1)}A${radius} ${radius} 0 0 1 880 ${y(radius, 880).toFixed(1)}` + (next ? `V${y(next, 880).toFixed(1)}A${next} ${next} 0 0 0 0 ${y(next, 0).toFixed(1)}Z` : `V${height - 14}Q880 ${height} 866 ${height}H14Q0 ${height} 0 ${height - 14}Z`), look);
  const [outside, work, low, shared] = [1175, 1064, 998, 922], on = (radius, x, ...rest) => [x, y(radius, x), ...rest];
  const vote = [on(outside, 212, 90, 82), on(shared, 194, 45, 32), on(shared, 286, -45, 34), on(work, 366, 0, 30), on(shared, 444, 0, 30), on(outside, 474, -90, 92)];
  const request = [on(outside, 506, 60, 46), on(work, 598, 68, 46), on(936, 646, 0, 28), on(outside, 706, 0, 26), on(work, 750, 88, 26), on(low, 754, 90, 16)];
  const names = (stations, look, words) => stations.map(([x, yy], i) => stop(x, yy, i + 1, look) + words[i].map((one) => text(...one)).join(""));
  const place = ([x, yy], side, name, remark, code) => side === "left"
    ? [[x - 18, yy + 1, name, "name", "end"], [x - 18, yy + 20, remark, "small soft", "end"]]
    : side === "right"
      ? [[x + 18, yy + 1, name, "name"], [x + 18, yy + 20, remark, code ? "code soft" : "small soft"]]
      : side === "above"
        ? [[x, yy - 37, name, "name", "middle"], [x, yy - 18, remark, "small soft", "middle"]]
        : [[x, yy + 30, name, "name", "middle"], [x, yy + 49, remark, "small soft", "middle"]];
  const part = (x, yy, name) => dot(x, yy - 21, 3.6, "soft") + text(x, yy, name, "soft", "middle"), layer = (yy, name, remark) => label(20, yy, name, remark);
  const pageMid = (vote[5][0] + request[0][0]) / 2;
  return {
    height,
    style: designCss(c),
    title: say("Four layers, each resting on the one below: blue is the way of a vote, gold the way of a request to landed code", "四层，每一层只依靠下面的层：蓝线是一次投票，金线是一份需求变成代码"),
    about: say("The layers lie like the shells of a planet: entrances, work, shared ground, record. Blue: the command swarm send vote arrives, rights allow it to go to the app zone, guard finds no secret in it, messages keep it as number 13, delivery writes seven receipts, the page shows four votes for one file. Gold: three points are pasted into the page, tasks and plan make 34 tasks of them, dispatch chooses model, account and machine, the harness adapter starts Claude Code, checks test each condition, the repository joins the result to the main line.", "四层像行星的圈层，从外到里是入口、业务、公共机制和记录。蓝线：命令 swarm send vote 到达，权限确认可以发给手机应用分区，guard 没有发现密钥，消息记为 13 号，投递写下七张回执，网页显示四票选一个文件。金线：在网页粘贴三条需求，任务与规划拆成 34 个任务，调度选定模型、账户和机器，Harness 适配启动 Claude Code，检查逐条测试，代码库把成果合入主线。"),
    body: [
      shell(edges[0], edges[1] + 3, "area"), shell(edges[1], edges[2] + 3, "deep"), shell(edges[2], edges[3] + 3, "deeper"), shell(edges[3], 0, "deepest"),
      layer(144, say("Entrances", "入口"), say("how one comes in", "怎么接进来")),
      layer(260, say("Work", "业务"), say("eight parts", "八块内容")),
      layer(400, say("Shared ground", "公共机制"), say("used by all parts", "各部分共用")),
      layer(488, say("Record", "记录"), say("one process writes", "只由一个进程写")),
      thread(vote, "blue"), thread(request, "gold"),
      names(vote, "blue", [
        place(vote[0], "right", say("Command", "命令"), "swarm send vote", true),
        place(vote[1], "left", say("Rights", "权限"), say("may write to app", "可以发给手机应用")),
        [[vote[2][0] + 18, vote[2][1] + 1, "guard", "name"], [vote[2][0] + 18, vote[2][1] + 20, say("no secrets", "没有密钥"), "small soft"]],
        place(vote[3], "above", say("Messages", "消息"), say("kept as #13", "记为 #13")),
        place(vote[4], "below", say("Delivery", "投递"), say("seven receipts", "七张回执")),
        [[pageMid, 33, say("The page", "网页"), "name", "middle"], [vote[5][0] - 20, vote[5][1] + 5, say("4 votes: one file", "四票选一个文件"), "small soft", "end"]]
      ]),
      names(request, "gold", [
        [[request[0][0] + 20, request[0][1] + 5, say("three points pasted", "贴上三条需求"), "small soft"]],
        place(request[1], "left", say("Tasks and plan", "任务与规划"), say("34 tasks", "34 个任务")),
        place(request[2], "below", say("Dispatch", "调度"), say("model, account, machine", "模型、账户、机器")),
        place(request[3], "left", say("Harness adapter", "Harness 适配"), say("starts Claude Code", "启动 Claude Code")),
        place(request[4], "right", say("Checks", "检查"), say("36 passed", "通过 36 项")),
        place(request[5], "right", say("Repository", "代码库"), say("main line", "合入主线"))
      ]),
      // Aligned baselines per layer, matching Design Book architecture.svg
      part(826, 144, say("Members", "成员接入")),
      part(132, 260, say("Statistics", "统计")), part(264, 260, say("Troubles", "故障")), part(518, 260, say("Team", "团队")), part(704, 260, say("Library", "资料库")),
      part(748, 400, say("Rules", "规则")), part(822, 400, say("Types", "类型")),
      part(214, 488, say("Events and tables", "事件与数据表")), part(388, 488, say("Files by content", "文件内容")), part(562, 488, say("Other machines", "其他机器")), part(736, 488, say("Watch and backup", "守护与备份"))
    ]
  };
};
