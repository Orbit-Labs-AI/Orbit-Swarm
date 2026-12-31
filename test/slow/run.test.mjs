// These commands cross the real CLI socket and exercise the keeper's run deadlines and retention limit.
import "../home.mjs";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { playground } from "../../surface/harbour.mjs";
import { trackBoard } from "../cleanup.mjs";

test("C10 a quiet command honours fractional minutes and large JSON runs leave an accessible log", { timeout: 35000 }, async t => {
  const world = await playground();
  trackBoard(world, t);
  const { swarm, client } = world;
  await t.test("time stops a non-CPU-bound command once", async () => {
    const response = await swarm("run", "sleep 15", "--minutes", "0.02", "--env", "here", "--json")
      .then(() => assert.fail("the command did not time out"), error => {
        assert.equal(error.code, 124, error.stderr?.slice(-200));
        return JSON.parse(error.stdout);
      });
    assert.equal(response.why, "time");
    assert.equal(response.state, "over");
    assert.equal(response.epoch[1], 1);
  });
  await t.test("a live reader receives all bytes even when the pipe fills", async () => {
    let bytes = 0;
    const done = await client.do("run", { command: "node -e 'process.stdout.write(Buffer.alloc(3000000, 65))'", read: "exit", env: "here" },
      { cwd: world.dir, tell: row => { if (row.stdout) bytes += Buffer.byteLength(row.stdout, "base64"); } });
    assert.equal(done.state, "passed");
    assert.equal(bytes, 3000000);
  });
  await t.test("large output has one bounded receipt and the retained tail", async () => {
    const script = "const b=Buffer.alloc(1<<20,65);for(let i=0;i<60;i++)process.stdout.write(b);console.log('end')";
    const result = JSON.parse(await swarm("run", `node -e "${script}"`, "--env", "here", "--read", "exit", "--json"));
    assert.equal(result.state, "unknown");
    assert.ok(result.cut);
    assert.ok(result.output.endsWith("end\n"));
    assert.ok(result.log);
    const excerpt = await client.read("run", { id: "R" + result.id, log: true });
    assert.ok(excerpt.output.endsWith("end\n"));
  });
});

test("S114 S118 two matching offline preparations supply independent runs and can be cleared", { timeout: 32000 }, async t => {
  const world = await playground();
  trackBoard(world, t);
  const { swarm, git, repo, dir } = world;
  const query = async (...args) => JSON.parse(await swarm(...args, "--json"));
  await mkdir(repo);
  await git("init", "-q", "-b", "main");
  await writeFile(join(repo, "build.mjs"), `import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("pkg"); writeFileSync("pkg/ok", "built");`);
  await git("add", "build.mjs");
  await git("-c", "user.name=Builder", "-c", "user.email=builder@example.invalid", "commit", "-qm", "Build");
  await swarm("zone", "open", "cache", "Cache");
  await swarm("repo", "set", "cache", "--path", repo, "--base", "main");
  const file = join(dir, "environment.json"), id = "env/cache:package";
  await writeFile(file, JSON.stringify({ board: "env", id: "package", base: "clean", title: "Package", zh: "依赖包",
    about: "Local build", differs: "Prepare pkg", rules: { from: ["build.mjs"], setup: "node build.mjs", keeps: ["pkg"] } }));
  await swarm("type", "add", file, "--zone", "cache");
  const approval = await query("type", "allow", id);
  if (approval.ticket) await swarm("type", "allow", id, "--ticket", approval.ticket, "--confirmed", approval.confirmed);
  const trial = await query("env", "try", id, "--zone", "cache");
  assert.equal(trial.same, true);
  const tasks = await query("task", "add", "Build a package", "--zone", "cache");
  const run = () => query("run", "cat pkg/ok; echo different > pkg/ok", "--task", tasks.id, "--env", id, "--read", "exit");
  for (const result of await Promise.all([run(), run()])) assert.equal(result.output, "built");
  const entries = (await query("env", "show")).caches;
  assert.equal(entries.length, 1);
  assert.equal(entries[0].size, 5);

  // Unprimed concurrent offline setup (no prior env try) builds once and auto-seals cache
  await writeFile(join(repo, "conc.mjs"), 'import { mkdirSync, writeFileSync } from "node:fs";\nmkdirSync("pkg"); writeFileSync("pkg/ok", "setup-" + process.pid);');
  await git("add", "conc.mjs");
  await git("-c", "user.name=Builder", "-c", "user.email=builder@example.invalid", "commit", "-qm", "Concurrent build");
  const concFile = join(dir, "env-conc.json"), concId = "env/cache:conc";
  await writeFile(concFile, JSON.stringify({ board: "env", id: "conc", base: "clean", title: "Conc", zh: "并发包",
    about: "Concurrent offline build", differs: "Prepare conc pkg", rules: { from: ["conc.mjs"], setup: "node conc.mjs", keeps: ["pkg"] } }));
  await swarm("type", "add", concFile, "--zone", "cache");
  const concApprove = await query("type", "allow", concId);
  if (concApprove.ticket) await swarm("type", "allow", concId, "--ticket", concApprove.ticket, "--confirmed", concApprove.confirmed);
  const runConc = () => query("run", "cat pkg/ok", "--zone", "cache", "--env", concId, "--read", "exit");
  const concurrent = await Promise.all([runConc(), runConc(), runConc()]);
  const stamp = concurrent[0].output;
  assert.match(stamp, /^setup-\d+$/);
  for (const result of concurrent) assert.equal(result.output, stamp);
  assert.equal((await runConc()).output, stamp);
  assert.equal((await query("env", "show")).caches.length, 2);

  await swarm("env", "clear", "--older", "0s");
  assert.deepEqual((await query("env", "show")).caches, []);
});
