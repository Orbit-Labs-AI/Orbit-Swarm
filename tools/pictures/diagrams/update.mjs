import { area, line, sign, text, way } from "../pen.mjs";

/** From one version to the next, and the two ways back. */
export default (say) => {
  const y = 142, x = [54, 182, 304, 430, 566, 704, 830], steps = [["ready", say("At rest", "空闲"), "0.1.0"], ["doing", say("Signatures", "核对签名"), say("two public keys", "两把公钥")], ["doing", say("Unpacked", "解包"), say("file by file", "逐个文件核对")], ["verify", say("Tried out", "试运行"), say("on a copy", "在副本上")], ["landing", say("Switched", "切换"), say("one link", "只改一个链接")], ["verify", say("Watched", "观察"), say("ten minutes", "十分钟")], ["done", say("In use", "生效"), "0.1.2"]];
  return {
    height: 416,
    title: say("Nothing is touched before the new version has run on a copy; if it falters within ten minutes, the old one comes back by itself", "新版本先在副本上跑通才切换；十分钟内出问题，自动换回旧版本"),
    about: say("Seven steps: at rest with version 0.1.0, signatures checked, files unpacked and compared, tried out on a copy of the board, switched by changing one link, watched for ten minutes, in use as 0.1.2. If one of the first steps fails, the new files go and nothing has changed. If the new version isn't ready within twenty seconds or breaks down three times, the old one comes back by itself. Later, swarm update --back returns to the old program and keeps everything written since.", "七步：空闲，版本 0.1.0；核对签名；解包并逐个文件核对；在看板的副本上试运行；改一个链接完成切换；观察十分钟；0.1.2 生效。前几步有一步不过，就清掉新文件，什么都没有变。二十秒内没有就绪，或出错退出三次，自动换回旧版本。之后才发现问题，用 swarm update --back 回到旧程序，其间写入的内容都保留。"),
    body: [
      area(112, 38, 388, 170), text(306, 64, say("0.1.0 works on as always", "0.1.0 照常运行"), "small soft", "middle"),
      x.slice(1).map((to, i) => way([[x[i] + 12, y], [to - 12, y]], { look: i > 3 ? "gold" : i ? "blue" : "soft", ends: false })),
      steps.map(([state, name, remark], i) => sign(x[i], y, state, 24) + text(x[i], y - 28, name, "name", "middle") + text(x[i], y + 36, remark, "small soft", "middle")),
      way([[306, 208], [306, 240], [x[0] + 9, 240], [x[0] + 9, y + 46]], { look: "soft", from: 0 }), text(180, 231, say("a step fails: the new files go", "有一步不过：清掉新文件"), "small", "middle"),
      way([[x[5], y + 46], [x[5], 290], [x[0] - 9, 290], [x[0] - 9, y + 46]], { look: "red", from: 0 }), text(430, 281, say("not ready within 20 s, or three breakdowns: back to 0.1.0 by itself", "20 秒没有就绪，或出错退出三次：自动换回 0.1.0"), "small red", "middle"),
      way([[x[6], y + 46], [x[6], 352], [678, 352]], { look: "soft", from: 0, to: 0 }), text(x[6] - 14, 326, say("a week later you find a fault", "一周后才发现问题"), "small", "end"),
      text(666, 356, "swarm update --back", "code strong", "end"), text(666, 380, say("goes back to the old program and keeps all that was written since", "回到旧程序，其间写入的内容都保留"), "small", "end"), text(666, 400, say("A version that has been withdrawn doesn't start.", "已撤回的版本不会启动"), "small soft", "end")
    ]
  };
};
