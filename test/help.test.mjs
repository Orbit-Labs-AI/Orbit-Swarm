import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { complete, completion, help, overview } from "../surface/help.mjs";
import { moduleMap, reference } from "../tools/docs.mjs";

function fixture() {
  return { version: "0.2.0", protocol: "1.1", functions: [
    { name: "say", usage: "<text:text...>", args: [{ name: "text", kind: "text" }], say: "Tell someone.", right: "say", kind: "verb", aka: ["tell"], eg: ["swarm say Hi"] },
    { name: "hidden", quiet: true, say: "Not for the terminal.", kind: "read", read: "internal" },
    { name: "task.list", kind: "read", read: "tasks", right: "see", usage: "--state:(ready,doing) --mine?",
      args: [{ name: "state", kind: "(ready,doing)" }, { name: "mine", kind: "flag" }], say: "Tasks in your zone.", eg: ["swarm task list --state ready"] },
    { name: "task.take", kind: "verb", right: "work", usage: "<id:task>", args: [], eg: ["swarm task take T14"], say: "Take a ready task." }
  ], words: { state: "Which stage", mine: "Only yours" }, errors: { usage: { status: 400, exit: 2, say: "Check arguments." } } };
}

test("U7 the installed command and error reference includes offline commands exactly once without HTTP routes", async () => {
  const { MODULES } = await import("../core/modules.mjs");
  const { declared } = await import("../core/frame.mjs");
  const { OFFLINE_COMMANDS } = await import("../surface/program.mjs");
  const table = declared(MODULES), docs = reference(table);
  for (const page of Object.values(docs)) assert.ok(page.includes("installed command table for " + table.version + "."));
  assert.equal(overview(docs["commands.md"]), help(table));
  assert.throws(() => overview("# Incomplete"), /command reference/);
  for (const [name, entry] of Object.entries(OFFLINE_COMMANDS)) {
    assert.deepEqual(table.functions.filter(f => f.name === name).map(f => f.usage), [entry.args]);
    assert.ok(help(table, [name]).includes(entry.say));
    assert.ok(docs["commands.md"].includes(entry.say));
    assert.ok(!docs["http.md"].includes("POST /do/" + name + String.fromCharCode(96)));
  }
  for (const [name, flags] of [["down", ["agents"]], ["server", ["approve", "import", "yes", "erased", "ack-gap"]]]) {
    for (const flag of flags) assert.ok(complete(table, [name, "--" + flag]).includes("--" + flag), name + " --" + flag);
  }
  for (const [name, spec] of Object.entries(table.errors)) {
    assert.ok(spec.say?.length > 10, name);
    assert.ok(docs["errors.md"].includes(spec.say));
  }
  const map = moduleMap(MODULES, { version: table.version });
  assert.ok(map.includes("installed modules for " + table.version + "."));
  assert.doesNotMatch(map, /[ \t]+$/m);
  for (const mod of MODULES) {
    assert.ok(map.includes("## " + String.fromCharCode(96) + mod.name + String.fromCharCode(96)), "missing module " + mod.name);
  }
  assert.match(map, /\*\*Uses of others:\*\* tables: .*\(resource\)/);
  assert.match(map, /## Core tables/);
});

test("J3 a bare command sharing its group name appears once, with its subcommands", () => {
  const table = fixture();
  table.functions.push({ name: "task", kind: "read", read: "overview", say: "Overview" });
  table.functions.push({ ...table.functions[2], kind: "verb", read: undefined });
  assert.equal(reference(table)["commands.md"].split("## " + String.fromCharCode(96) + "task list" + String.fromCharCode(96)).length, 2);
  const index = help(table);
  assert.equal(index.match(/\btask\b/g).length, 1);
  assert.match(index, /task\s+list take/);
});

test("J3 a new command reaches help, completion and the reference from the same projection", () => {
  const table = fixture();
  assert.match(help(table), /task\s+list take/);
  assert.doesNotMatch(help(table), /hidden/);
  assert.match(help(table, ["task"]), /swarm task take/);
  assert.match(help(table, ["task", "list"]), /--state.+Which stage/);
  assert.match(help(table, ["say"]), /swarm say Hi/);
  assert.match(help(table, ["say"]), /--dry/);
  assert.doesNotMatch(help(table, ["say"]), /--as\b/);
  assert.match(help(table, ["task", "list"]), /--as\b/);
  assert.match(help(table, [], { names: true }), /tell.+say/);
  assert.deepEqual(complete(table, ["task", "t"]), ["take"]);
  assert.deepEqual(complete(table, ["task", "list", "--m"]), ["--mine"]);
  assert.deepEqual(complete(table, ["task", "list", "--state", "d"]), ["doing"]);
  assert.deepEqual(complete(table, ["stand"]), []);
  table.functions.push({ name: "standup.add", kind: "verb", right: "say", say: "Report progress.", usage: "<text:text...>", eg: ["swarm standup add done"] });
  assert.deepEqual(complete(table, ["stand"]), ["standup"]);
  assert.match(help(table, ["standup"]), /Report progress/);
  const docs = reference(table);
  assert.match(docs["commands.md"], /swarm standup add done/);
  assert.match(docs["http.md"], /POST \/do\/standup.add/);
  assert.match(docs["http.md"], /GET \/api\/tasks/);
  assert.match(docs["errors.md"], /usage.+400.+2/);
  for (const body of Object.values(docs)) assert.doesNotMatch(body, /[ \t]+$/m);
});

test("J4 completion never runs supplied input or returns shell syntax", () => {
  const table = fixture();
  table.functions.push({ name: "$(id)", kind: "verb" }, { name: "task.\nBAD" });
  assert.deepEqual(complete(table, [""]), ["say", "task"]);
  assert.deepEqual(complete(table, ["task", ""]), ["list", "take"]);
  assert.deepEqual(complete(table, ["task", "list", "--dry"]), []);
  for (const shell of ["bash", "zsh", "fish"]) {
    const code = completion(shell);
    assert.match(code, /swarm --complete/);
    assert.doesNotMatch(code, /eval/);
  }
  assert.throws(() => completion("x; id"), /bash/);
});

test("S2-10 every installed command and flag has a true gloss in EN and ZH with no duplicate guide lines", async () => {
  const [{ MODULES }, { declared }, { words }, { CMD_ZH, ZH_RIGHT, WORDS_ZH }, { nativeHelp }] = await Promise.all([
    import("../core/modules.mjs"),
    import("../core/frame.mjs"),
    import("../core/words.mjs"),
    import("../surface/zh.mjs"),
    import("../surface/attach.mjs")
  ]);
  const table = declared(MODULES);
  const fns = table.functions.filter(f => !f.quiet);
  const cjk = /[\u4e00-\u9fff]/;

  // 1-to-1 dictionary coverage
  for (const key of Object.keys(words)) {
    assert.ok(WORDS_ZH[key] && cjk.test(WORDS_ZH[key]), "missing ZH word: " + key);
  }
  for (const key of Object.keys(WORDS_ZH)) {
    assert.ok(Object.hasOwn(words, key), "stale ZH word: " + key);
  }
  for (const key of Object.keys(CMD_ZH)) {
    assert.ok(fns.some(f => f.name === key), "stale CMD_ZH entry: " + key);
  }

  // Overview in ZH & unknown command error in EN/ZH
  const overviewZh = help(table, [], { lang: "zh" });
  assert.match(overviewZh, /^swarm 命令 \[--json\]/);
  assert.match(overviewZh, /交互进入\s+claude codex pi/);
  assert.match(overviewZh, /查看命令：swarm help 命令名/);
  assert.throws(() => help(table, ["no", "such", "cmd"], { lang: "en" }), err => /No command no such cmd; try swarm help/.test(err.say));
  assert.throws(() => help(table, ["no", "such", "cmd"], { lang: "zh" }), err => /没有命令 no such cmd；请运行 swarm help 查看帮助/.test(err.say));
  assert.match(nativeHelp("codex", "en"), /Start a new managed conversation in codex/);
  assert.match(nativeHelp("codex", "zh"), /在 codex 原生交互界面中启动一个新的受控对话/);

  // Exhaustive walk across all non-quiet commands in both EN and ZH
  for (const fn of fns) {
    assert.ok(CMD_ZH[fn.name]?.say && cjk.test(CMD_ZH[fn.name].say), "missing ZH say: " + fn.name);
    assert.ok(ZH_RIGHT[fn.right] && cjk.test(ZH_RIGHT[fn.right]), "missing ZH right: " + fn.right);
    for (const k of Object.keys(fn.about ?? {})) {
      assert.ok(CMD_ZH[fn.name]?.about?.[k] && cjk.test(CMD_ZH[fn.name].about[k]), `missing ZH about: ${fn.name}.${k}`);
    }
    for (const k of Object.keys(CMD_ZH[fn.name]?.about ?? {})) {
      assert.ok(Object.hasOwn(fn.about ?? {}, k), `stale ZH about: ${fn.name}.${k}`);
    }
    const parts = fn.name.split(".");
    const en = help(table, parts, { lang: "en" });
    const zh = help(table, parts, { lang: "zh" });
    assert.match(en, new RegExp("^Right: " + fn.right + "$", "m"), fn.name);
    assert.match(zh, new RegExp("^权限：" + ZH_RIGHT[fn.right].replace(/[()（）]/g, "\\$&") + "$", "m"), fn.name);
    if (fn.final) {
      assert.match(en, /^Requires personal confirmation\.$/m, fn.name);
      assert.match(zh, /^需要本人确认。$/m, fn.name);
    }
    // Every printed --flag line has a non-empty EN gloss and a CJK ZH gloss
    for (const line of en.split("\n")) {
      if (line.startsWith("  --")) assert.match(line, /^  --[a-z][\w-]*  \S/, `missing EN flag gloss on ${fn.name}: ${line}`);
    }
    for (const line of zh.split("\n")) {
      if (line.startsWith("  --")) {
        assert.match(line, /^  --[a-z][\w-]*  \S/, `missing ZH flag gloss on ${fn.name}: ${line}`);
        assert.match(line.replace(/^  --[a-z][\w-]*  /, ""), cjk, `untranslated ZH flag gloss on ${fn.name}: ${line}`);
      }
    }
    // Zero duplicate swarm guide lines
    if (fn.skill) {
      const marker = "swarm guide " + fn.skill;
      assert.equal(en.split(marker).length - 1, 1, `duplicate guide line in EN for ${fn.name}`);
      assert.equal(zh.split(marker).length - 1, 1, `duplicate guide line in ZH for ${fn.name}`);
    }
  }

  // Targeted regression checks for previously misdescribed flags & help guide
  assert.equal(help(table, ["guide"]).split("swarm guide swarm-start").length - 1, 1);
  assert.match(help(table, ["agent", "allow"]), /--ask\s+Permission request ID/);
  assert.match(help(table, ["agent", "allow"]), /--for\s+How long to allow: once, session, or zone/);
  assert.match(help(table, ["agent", "start"]), /--class\s+Work difficulty class/);
  assert.match(help(table, ["agent", "start"]), /--wait\s+Wait for the agent's first turn/);
  assert.match(help(table, ["bell", "set"]), /--quiet\s+Quiet hours range/);
  assert.match(help(table, ["bell", "set"]), /--words\s+Include message text in push notifications/);
  assert.match(help(table, ["bell", "set"]), /--push\s+Web Push subscription JSON/);
  assert.match(help(table, ["price", "set"]), /--input\s+USD per million input tokens/);
  assert.match(help(table, ["price", "set"]), /--read\s+USD per million cached-read tokens/);
  assert.match(help(table, ["price", "set"]), /--write\s+USD per million cache-write tokens/);
  assert.match(help(table, ["update"]), /--back\s+Roll back to the previously installed version/);
  assert.match(help(table, ["update"]), /--check\s+Check whether an update is available/);
  assert.match(help(table, ["service"]), /--boot\s+Print system boot service commands/);
  assert.match(help(table, ["type", "list"]), /--board\s+Type board to filter/);
  assert.match(help(table, ["order"]), /--look\s+Hold the plan for your approval/);
  assert.match(help(table, ["order"]), /--request\s+Existing request task to add points to/);
  assert.match(help(table, ["halt"]), /--ends\s+When this expires/);
  assert.match(help(table, ["server"]), /\bleave\b/);
  assert.match(help(table, ["server", "leave"]), /Unlink this member device/);
  assert.match(help(table, ["server", "leave"], { lang: "zh" }), /断开连接/);
  assert.match(help(table, ["demo"], { lang: "zh" }), /--keep\s+退出后保留示例临时目录/);
  assert.match(help(table, ["settle"], { lang: "zh" }), /--yours\s+交由 Agent 自行决定/);
  assert.match(help(table, ["bell", "set"], { lang: "zh" }), /--quiet\s+免打扰时段范围/);
});

test("S1-09(1) help and nativeHelp render localized Chinese when lang=zh while preserving English default", async () => {
  const { MODULES } = await import("../core/modules.mjs");
  const { declared } = await import("../core/frame.mjs");
  const { nativeHelp } = await import("../surface/attach.mjs");
  const { zhError } = await import("../surface/zh.mjs");
  const table = declared(MODULES);

  const zhOverview = help(table, [], { lang: "zh" });
  assert.match(zhOverview, /^swarm 命令 [--json]/);
  assert.match(zhOverview, /交互进入.*claude codex pi/);
  assert.match(zhOverview, /查看命令：swarm help 命令名/);

  const zhDemo = help(table, ["demo"], { lang: "zh" });
  assert.match(zhDemo, /无需账户的独立示例看板/);
  assert.match(zhDemo, /权限：本机主人/);
  assert.match(zhDemo, /--open\s+在浏览器中打开示例看板/);
  assert.match(zhDemo, /--check\s+运行脚本化端到端示例自检/);
  assert.match(zhDemo, /--keep\s+退出后保留示例临时目录/);
  assert.match(zhDemo, /指南：swarm guide swarm-start/);

  const enDemo = help(table, ["demo"]);
  assert.match(enDemo, /start an isolated zero-account demo swarm/);
  assert.match(enDemo, /Right: own/);
  assert.match(enDemo, /demo\s+clock/);
  assert.match(help(table, ["demo", "clock"]), /swarm demo clock <by> --jump/);
  assert.match(help(table, ["demo", "clock"]), /SWARM_DEMO=1/);
  assert.match(help(table, ["demo", "clock"], { lang: "zh" }), /演示看板.*SWARM_DEMO=1/);

  assert.throws(() => help(table, ["nonexistent"], { lang: "zh" }), /没有命令 nonexistent/);
  assert.match(nativeHelp("codex", "zh"), /原生交互界面/);
  assert.match(zhError({ pattern: "there is no task {id}", values: { id: "T99" }, say: "there is no task T99" }), /没有任务 T99/);
  assert.equal(zhError({ pattern: "there is no halt #{n}", values: { n: 999999 }, say: "there is no halt #999999" }), "没有编号为 #999999 的暂停。");
  assert.equal(zhError({ say: "there is no task type task/no-such-type-zzz (swarm type list --board task)" }), "没有任务类型 task/no-such-type-zzz（运行 swarm type list --board task 查看）。");
  assert.equal(zhError({ say: "there is no notice type notice/bogus-type-xyz (swarm type list --board notice)" }), "没有通知类型 notice/bogus-type-xyz（运行 swarm type list --board notice 查看）。");
  assert.match(zhError({ say: "unknown command: swarm help" }), /未知命令/);
  assert.match(zhError({ say: "The hub was stopped. Start it with swarm up." }), /调度服务已停止/);
  assert.equal(zhError({ say: "<id> is missing" }), "缺少必需参数：<id>。");
  assert.equal(zhError({ say: "there is no such local file" }), "没有这个本地文件。");
  assert.equal(zhError({ say: "a vote needs options: --set options=…" }), "投票缺少必填字段 options：请加 --set options=…。");
  assert.equal(zhError({ say: "there is no zone nosuchzone; choose core" }), "没有分区 nosuchzone；可选分区：core。");

  const enPriceSet = help(table, ["price", "set"]);
  assert.match(enPriceSet, /--read\s+USD per million cached-read tokens/);
  assert.doesNotMatch(enPriceSet, /The read policy to apply/);
  const zhPriceSet = help(table, ["price", "set"], { lang: "zh" });
  assert.match(zhPriceSet, /--read\s+每百万缓存读取 Token 的美元单价/);
});
