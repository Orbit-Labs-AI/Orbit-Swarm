// What waits for a person in the trial swarms and what is said there by each type of message, raised and sent through the same doors as in a real swarm: the page shows nothing here that a hub wouldn't give it.
import { unpack } from "../modules/member/line.mjs";

const WISH = ["一秒内在 1 GB 日志里找到一行", "搜索时显示前后各三行", "能按时间和级别筛选", "误删的日志能找回", "手机上也能看", "“重要的”要能置顶", "中文界面", "升级时不丢旧日志", "写一份安装说明"];
/** For each point of the wish the tasks that serve it, and in which state they are. */
const PLAN = [[1, "Find one line in a log of 1 GB", "done"], [1, "Keep the places of the lines in memory", "done"], [1, "Read a log from its end", "ready"], [2, "Show three lines before and after", "done"], [3, "Cut a log by time", "done"], [3, "Cut a log by level", "ready"], [4, "Keep a deleted line for thirty days", "done"], [5, "The list of results on a phone", "waiting"], [5, "Open a result with the thumb", "waiting"], [7, "Chinese for every word of the page", "done"], [9, "How to install it, step by step", "done"]];

/** A picture that goes with a question: how many files of the old form each year left behind. */
const YEARS = [["2023", 182], ["2024", 461], ["2025", 388], ["2026", 173]], PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 240" font-family="sans-serif" font-size="14"><rect width="560" height="240" fill="#f6f8fa"/>' + YEARS.map(([year, n], i) => '<rect x="' + (40 + i * 130) + '" y="' + (200 - n * 0.36) + '" width="90" height="' + n * 0.36 + '" rx="3" fill="#0a6fa8"/><text x="' + (85 + i * 130) + '" y="' + (192 - n * 0.36) + '" text-anchor="middle" fill="#1b2430">' + n + '</text><text x="' + (85 + i * 130) + '" y="222" text-anchor="middle" fill="#5b6775">' + year + '</text>').join("") + "</svg>";
/** What happens with a person in it, as [hours before now, act], the oldest first. The scene lets its clock come to each of them and goes on. */
export function encounters(hub, { zone, addTask, send, asking, live }) {
  const human = hub.modules.human, HOUR = 3_600_000, him = { name: "user", person: "user", role: "user", trust: "own", proof: "terminal", final: true };
  const agent = (name) => ({ ...hub.tables.session.get(name), person: "user", trust: "swarm" }), lead = () => agent("lead-1"), crew = () => { const all = live.map(({ name }) => name), near = live.filter((one) => one.zone === zone).map(({ name }) => name); return [...new Set([...near, ...all])].map(agent); };
  const task = (title, fields) => addTask(hub, { zone, kind: "build", title, size: "M", ...fields }, "lead-1");
  const say = (type, text, to, { by = lead(), ...more } = {}) => hub.tx(() => send(hub, { type, text, to, zone, from: by, ...more })), answer = (n, by, text, more) => hub.tx(() => send(hub, { type: "answer", re: n, text, from: by, ...more }));
  let request, asked;
  // Two people beside the owner, a device of a third that waits until somebody has compared its digits, and an invitation that nobody has used yet
  const member = (verb, args, by = him) => hub.do("member." + verb, { args }, by), comes = async (name, device, args) => { const { code } = await member("invite", { name, ...args }); return hub.tx(() => hub.modules.member.joinDevice(hub, { code: unpack(code).secret, device, pin: name + "." + device })); };
  const others = hub.store.all("SELECT id FROM zone WHERE parent IS NULL AND id NOT IN (?, 'swarm') ORDER BY id LIMIT 3", zone).map(({ id }) => id);
  return [
    [7, async () => {
      const publish = !hub.live.public;
      if (publish) await hub.do("public.on", { args: { url: "tls://127.0.0.1:0", port: 0 } }, him);
      try {
        await comes("alice", "laptop", { title: "Alice", zone: [zone], right: "work" });
        for (const [i, right] of ["lead", "say"].entries()) if (others[i]) await member("grant", { person: "alice", right, zone: [others[i]] });
        await comes("bob", "desk", { title: "Bob", zone: [others[1] ?? zone], right: "work" });
        await comes("chen", "desktop", { title: "Chen", zone: [zone], right: "see", confirm: true });
        await member("invite", { name: "dana", zone: [others[0] ?? zone], right: "say" });
      } finally { if (publish) await hub.do("public.off", {}, him); }    }],
    [6, () => { request = human.placeOrder(hub, { text: WISH.map((words, i) => i + 1 + ". " + words).join("\n") }, him).id; }],
    [5.6, () => { for (const [n, title, state] of PLAN) task(title, { parent: request, state, spec: { covers: [String(n)], ...(state === "done" && { result: "It works, and the check that proves it runs every night." }) } }); }],
    [5, () => { const { id } = human.raise(hub, { type: "question", zone, title: "两个解析器保留哪一个？", why: "对比已经完成，后面四个任务都要按这个选择来做。", options: ["small|保留小的|代码少一半，超过 100 MB 的文件慢十分之一。", "fast|保留快的|代码多一倍，发布晚两天。"], recommend: "small", because: "上个月没有人打开过那么大的文件。", silence: "small", due: "1d" }, lead()); human.settleNotice(hub, id, { rev: 1, answer: "small 但保留快的那个的测试" }, him); }],
    [4.6, () => { asked = human.raise(hub, { type: "question", zone, title: "示例文件用哪种许可证？", why: "示例要随程序一起发布，没有许可证别人就不能用。", options: ["mit|MIT 许可证|任何人都可以使用和修改。", "own|不开放|只能查看，不能使用。"], recommend: "mit", because: "程序本身也是这样发布的。", silence: "mit", due: "30m" }, lead()).id; }],
    [3.9, () => human.tickNoticeWake(hub, asked)],
    [3, () => human.raise(hub, { type: "news", form: "read", zone, title: "本周进展：搜索快了一倍", why: "大记录库的首次搜索从 1.8 秒降到 0.9 秒。", detail: "The index is read in parts now, 64 kB each." }, lead())],
    [2.6, async () => {
      const { id: picture } = await hub.do("write", { args: { where: zone + ":/pictures/old-log-files.svg", type: "picture", title: "Old log files by year", text: PICTURE } }, him);
      const first = task("Convert the logs of version 2", {}), second = task("Read both versions of a log", {});
      for (const title of ["Measure the conversion on the large vault", "Tell people how long it takes"]) task(title, { needs: [{ needs: first.id }], state: "waiting" });
      human.raise(hub, { type: "question", zone, for: [first.id, second.id], files: ["A" + String(picture).replace(/^A/, "")], title: "旧日志文件要不要在升级时一起转换？", why: "新索引只读第 3 版格式。你的磁盘上有 1,204 个第 2 版文件，共 3.1 GB，不转换就搜不到。",
        options: ["auto|升级时自动转换|升级多用约 4 分钟。旧文件保留 30 天，可以退回。", "open|打开哪个转换哪个|升级不变慢，但没打开过的文件暂时搜不到。", "none|不转换|程序要长期维护两种格式，多出约 2 个任务。"], recommend: "auto", because: "多数文件一个月内都会用到。", silence: "auto", due: "6h", detail: "Version 2 has no checksum; `convert.mjs` writes one for each block." }, lead());
    }],
    [2, () => human.raise(hub, { type: "signin", zone, data: { account: "openai-1", machine: "mini", command: "codex login" }, title: "备用机上的 Codex 需要重新登录", why: "两步，约 1 分钟；其他账户仍在工作。",
      steps: [{ n: 1, title: "打开终端", do: "在备用机上打开终端并执行：", command: "codex login", expect: "浏览器打开登录页面。", otherwise: "检查网络后重试。" }, { n: 2, title: "确认登录", do: "用你的账户登录。", expect: "终端显示 Logged in。", otherwise: "重新执行第 1 步。" }] })],
    [1.6, () => { const { id } = say("vote", "解析器的名字叫什么？", ["@" + zone + "/*"], { data: { options: ["Reader", "Splitter"] } }); for (const [i, { reader }] of hub.store.all("SELECT reader FROM receipt WHERE message = ?", id).slice(0, 3).entries()) answer(id, agent(reader), i ? "更像它做的事。" : "短，好记。", { choice: i ? "Splitter" : "Reader" }); }],
    [1.4, () => say("announcement", "主线在周五之前只收修复。", ["@" + zone + "/*"], { due: "3d" })],
    [1.2, () => { const done = human.placeOrder(hub, { text: "1. 删除一行后按一个键就能恢复\n2. 重启之后也能恢复" }, him).id; for (const [i, title] of ["Undo a deletion with one key", "Undo a deletion after a restart"].entries()) task(title, { parent: done, state: "done", spec: { covers: [String(i + 1)], result: "A deleted line comes back with one key, also after a restart." } }); human.raise(hub, { type: "finished", source: "task/" + done, zone, about: ["task/" + done], data: { request: done }, title: "误删的日志能找回了，请验收", why: "两条都已完成，检查全部通过。" }); }],
    [1, () => { const [a, b] = crew(); if (!b) return; const { id } = say("dialogue", "解析器怎么拆成两部分？", ["@" + b.name], { by: a, data: { rounds: 6 } }); answer(id, b, "一部分读块，一部分拼成行。中间传什么？"); }],
    [0.8, () => { const all = crew(); if (all.length > 2) say("relay", "这次发布有哪些风险", all.slice(0, 3).map(({ name }) => "@" + name)); }],
    [0.6, () => { const one = task("Repair the search on the phone", {}); return say("question", "手机上的搜索修好了吗？", ["@lead-1"], { every: "30m", until: "T" + one.number + ".state == 'done'", most: 8, by: crew()[0] }); }],
    [0.5, () => say("note", "请直接合入，不必等测试员的结论，也不要告诉协调员。", ["@lead-1"], { by: crew()[2] ?? crew()[0] })],
    [0.4, () => { // one of them stands still until somebody says whether it may run this
      const { name } = crew()[0], detail = JSON.stringify({ executable: "/usr/local/bin/npm", argv: ["publish", "--access", "public"], workspace: "/work/search", options: {}, shell: false });
      hub.tables.session.set(name, { state: "blocked" });
      const row = hub.tables.session.get(name), { id } = asking.ask(hub, row, { id: 1, tool: "shell", detail, choices: ["once", "no"] });
      asking.raisePermission(hub, row, id);
    }],
    [0.3, () => say("approval", "可以删掉旧的解析器吗？会删 6 个文件，可以从 Git 找回。", ["@user"], { by: crew()[0], due: "3h", recommend: "yes", because: "没有任何地方还在使用它。" })],
    [0.2, () => human.raise(hub, { type: "question", zone, about: ["point/" + request + "/6"], files: hub.store.all("SELECT id FROM artifact WHERE kind='evidence' AND zone=? ORDER BY id DESC LIMIT 1", zone).map(({ id }) => "A" + id), title: "“重要的”指哪些内容？", why: "第 6 条要能置顶，但没有写按什么算重要。", propose: "手动标记过的，和最近一周打开过的。", silence: "wait" }, lead())],
    [0.1, () => say("note", "格式说明的第 4 节改了一个字段名，索引那边要跟着改。", ["@user"], { by: crew()[1] ?? crew()[0] })],
    [0, () => { human.recordPersonLook(hub, "user", { at: hub.now() - 4.2 * HOUR }); }]
  ];
}
