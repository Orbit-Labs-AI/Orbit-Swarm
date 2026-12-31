import { area, designCss, line, sign, text, way } from "../pen.mjs";

/** From one version to the next, and the two ways back. */
export default (say, c) => {
  const y = 142, x = [54, 180, 304, 430, 566, 702, 826];
  const steps = [
    ["ready", say("At rest", "空闲"), "0.1.0"],
    ["doing", say("Signatures", "核对签名"), say("two public keys", "两把公钥")],
    ["doing", say("Unpacked", "解包"), say("file by file", "逐个文件核对")],
    ["verify", say("Backed up, tried", "备份、试跑"), say("on a copy", "在副本上")],
    ["landing", say("Switched", "切换"), say("one symlink", "只改一个链接")],
    ["verify", say("Watched", "观察"), say("ten minutes", "十分钟")],
    ["done", say("In use", "生效"), "0.1.2"]
  ];
  return {
    height: 416,
    style: designCss(c),
    title: say("Nothing is touched before the new version has run on a copy; if it falters within ten minutes, the old one comes back by itself", "新版本先在副本上跑通才切换；十分钟内出问题，自动换回旧版本"),
    about: say("Seven steps: at rest with version 0.1.0, signatures checked, files unpacked and compared, backed up and tried out on a copy of the board, switched by changing one link, watched for ten minutes, in use as 0.1.2. If one of the first steps fails, the new files go and nothing has changed. If the new version isn't ready within twenty seconds or breaks down three times, the old one comes back by itself. Later, swarm update --back returns to the old program and keeps everything written since.", "七步：空闲，版本 0.1.0；核对签名；解包并逐个文件核对；备份并在看板副本上试跑；改一个链接完成切换；观察十分钟；0.1.2 生效。前几步有一步不过，就清掉新文件，什么都没有变。二十秒内没有就绪，或出错退出三次，自动换回旧版本。之后才发现问题，用 swarm update --back 回到旧程序，其间写入的内容都保留。"),
    body: [
      area(114, 38, 384, 168),
      text(306, 64, say("0.1.0 works on as always", "0.1.0 照常运行"), "small soft", "middle"),
      // Atomic link-swap callout above Switched (matching Design Book program-update.svg)
      line(x[4], 42, x[4], y - 48, "way gold"),
      text(x[4], 32, say("atomic link swap", "原子切换链接"), "small strong gold", "middle"),
      // Directional arrows between every stage
      x.slice(1).map((to, i) => way([[x[i] + 13, y], [to - 13, y]], { look: i > 3 ? "gold" : "blue", off: 2 })),
      steps.map(([state, name, remark], i) => sign(x[i], y, state, 24) + text(x[i], y - 28, name, "name", "middle") + text(x[i], y + 36, remark, "small soft", "middle")),
      // Pre-switch abort return
      way([[306, 206], [306, 238], [x[0] + 9, 238], [x[0] + 9, y + 48]], { look: "soft", from: 0, bend: 16 }),
      text(180, 228, say("a step fails: new files removed", "有一步不过：清掉新文件"), "small", "middle"),
      // Watch-window automatic rollback
      way([[x[5], y + 46], [x[5], 288], [x[0] - 9, 288], [x[0] - 9, y + 48]], { look: "red", from: 0, bend: 16 }),
      text(430, 278, say("not ready in 20 s, or 3 crashes: back to 0.1.0 automatically", "20 秒未就绪，或崩溃三次：自动换回 0.1.0"), "small red", "middle"),
      // Post-watch manual rollback
      way([[x[6], y + 48], [x[6], 354], [676, 354]], { look: "soft", from: 0, to: 2, bend: 16 }),
      text(x[6] - 14, 326, say("fault found later", "之后才发现问题"), "small", "end"),
      text(662, 358, "swarm update --back", "code strong", "end"),
      text(662, 380, say("returns to old program and keeps records written since", "回到旧程序，其间写入的内容都保留"), "small", "end"),
      text(662, 400, say("Withdrawn versions never start", "已撤回的版本不会启动"), "small soft", "end")
    ]
  };
};
