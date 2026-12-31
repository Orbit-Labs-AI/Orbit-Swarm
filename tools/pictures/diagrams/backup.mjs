import { box, line, text } from "../pen.mjs";

/** One night's backup on a scale of seconds. */
export default (say) => {
  const x = (second) => 110 + second * 106, y = (i) => 96 + i * 44;
  const steps = [[say("Clear what has expired", "清理过期的内容"), say("in small parts", "分批让路"), 0, 2.1, "blue"], [say("Drop files nobody needs", "回收没人用的文件"), "", 2.15, 2.35, "blue"], [say("Copy", "复制"), "0.8 s", 2.35, 3.15, "blue"], [say("Restore the copy on trial", "在副本上试恢复"), say("every file, then one task is read", "清点全部文件，再读出一个任务"), 3.15, 5.2, "gold"], [say("Keep it, the oldest goes", "收下，换掉最旧的一份"), say("7 days, 4 Sundays", "保留 7 天和 4 个周日"), 5.2, 5.26, "gold"], [say("Send it on, encrypted", "加密送到第二处"), say("read back there", "在那里再读一遍"), 5.26, 6.85, "gold"]];
  return {
    height: 400,
    title: say("A backup counts only after it has been restored once, and the board goes on meanwhile", "一份备份要试着恢复过才算数，其间看板照常读写"),
    about: say("The steps of a backup from four in the morning, drawn on a scale of seven seconds. The board is read and written all the time. Expired rows are cleared in small parts, unused files dropped, the database copied in 0.8 seconds. The copy is restored in a separate folder, all files are counted and one task is read. Only then the copy is kept and the oldest goes, and it is sent encrypted to a second place, where it is read back. If a step fails, the new copy goes and the old ones stay.", "凌晨四点的一次备份，按七秒的刻度画出。看板一直可以读写。先分批清理过期的内容，回收没人用的文件，用 0.8 秒复制数据库。副本在单独的文件夹里恢复，清点全部文件并读出一个任务。通过之后才收下它，换掉最旧的一份，再加密送到第二处并在那里读一遍。哪一步不成，就丢掉新的、保留旧的。"),
    body: [
      line(x(0), 40, x(7), 40), [0, 1, 2, 3, 4, 5, 6, 7].map((second) => line(x(second), 36, x(second), 44) + text(x(second), 26, second ? second + " s" : "04:00", "small soft", "middle")),
      text(20, 71, say("The board", "看板"), "name"), box(x(0), 54, x(7) - x(0), 24, "track", 6), text((x(0) + x(7)) / 2, 70.500, say("is read and written as always", "照常读写"), "small", "middle"),
      steps.map(([name, remark, from, to, look], i) => box(x(from), y(i), Math.max(5, x(to) - x(from)), 26, "fill " + look, i === 4 ? 2 : 6) + text(i < 3 ? x(to) + 12 : x(from) - 12, y(i) + 18, remark ? [[name, "name"], [remark, "small soft"]] : [[name, "name"]], "", i < 3 ? "" : "end")),
      line(20, 368 - 6, 860, 362), text(20, 386, say("If a step fails, the new copy goes and the old ones stay. It tries again after 1 h and after 3 h, then it tells you.", "哪一步不成，就丢掉新的、保留旧的。1 小时后和 3 小时后再试，还不成就告诉你。"), "small"), text(860, 386, say("Times are an example", "时间为示例"), "small soft", "end")
    ]
  };
};
