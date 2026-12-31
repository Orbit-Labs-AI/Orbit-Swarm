import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { prepare, manifest, evidence, sweep } from "../modules/env/cache.mjs";

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "build-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const work = root + "/work";
  await fs.mkdir(work);
  await fs.writeFile(work + "/package.json", "{}");
  await fs.writeFile(work + "/package-lock.json", JSON.stringify({ lockfileVersion: 3, packages: {
    "": {}, "node_modules/x": { version: "1.0.0", resolved: "https://registry.npmjs.org/x.tgz", integrity: "sha512-" + Buffer.alloc(64).toString("base64") }
  } }));
  await fs.writeFile(work + "/private", "not an input");
  const options = { root: root + "/cache", work, setup: ["npm ci"], keeps: ["node_modules"],
    from: ["package*.json"], sources: ["registry.npmjs.org"], scope: { person: "a", zone: "dev", access: "own" },
    tools: { npm: "11" }, envd: "node", authorize: () => true };
  return { root, work, options };
}

test("S114 single publication, recheck consent and content on hits, give every consumer a separate copy", async t => {
  const { root, work, options } = await fixture(t);
  let n = 0;
  const build = async dir => {
    n++;
    await assert.rejects(fs.readFile(dir + "/private"), { code: "ENOENT" });
    await fs.mkdir(dir + "/node_modules");
    await fs.writeFile(dir + "/node_modules/output", "ok");
  };
  const take = async id => {
    const dest = root + "/dest-" + id;
    await fs.mkdir(dest);
    return prepare({ ...options, dir: root + "/setup-" + id, dest }, build);
  };
  const both = await Promise.all([take(1), take(2)]);
  assert.equal(n, 1);
  assert.deepEqual(both.map(x => x.setup).sort(), ["made", "taken"]);
  await fs.writeFile(root + "/dest-1/node_modules/output", "no");
  assert.equal(await fs.readFile(root + "/dest-2/node_modules/output", "utf8"), "ok");
  options.authorize = () => false;
  await assert.rejects(take(3), /permission/);
  options.authorize = () => true;
  const hit = root + "/cache/" + both[0].key;
  await fs.writeFile(hit + "/tree/node_modules/output", "no");
  assert.equal((await take(4)).setup, "made");
  assert.equal(n, 2);
  await fs.rm(hit + "/manifest");
  assert.equal((await take(7)).setup, "made");
  assert.equal(n, 3);
  await fs.writeFile(work + "/package-lock.json", "{}");
  await take(5);
  await take(6);
  assert.equal(n, 5);
});

test("S114 unpinned online setups never cache; trials require two matching offline builds; unprimed offline setups dedup and seal per scope", async t => {
  const { root, options } = await fixture(t);
  let attempts = 0, builds = 0;
  const take = async (trial, offline, text, delay = 0) => {
    const id = ++attempts;
    const dest = root + "/dest-" + id;
    await fs.mkdir(dest);
    return prepare({ ...options, setup: ["node build.mjs"], trial, dir: root + "/setup-" + id, dest }, async dir => {
      builds++;
      if (delay) await new Promise(r => setTimeout(r, delay));
      await fs.mkdir(dir + "/node_modules");
      await fs.writeFile(dir + "/node_modules/output", text);
      return { offline };
    });
  };
  const trial = {};
  await take(trial, false, "same");
  await take(trial, false, "same");
  assert.equal((await take(null, false, "same")).setup, "made");
  assert.equal((await take(null, false, "same")).setup, "made");
  assert.deepEqual(await sweep(options.root, { list: true }), []);

  await take(trial, true, "one");
  await take(trial, true, "two");
  assert.deepEqual(await sweep(options.root, { list: true }), []);
  await take(trial, true, "two");
  assert.equal((await sweep(options.root, { list: true })).length, 1);
  assert.equal((await take(null, true, "other")).setup, "taken");

  options.scope = { ...options.scope, person: "another" };
  const before = builds;
  const both = await Promise.all([take(null, true, "conc", 40), take(null, true, "conc", 40)]);
  assert.equal(builds - before, 1);
  assert.deepEqual(both.map(x => x.setup).sort(), ["made", "taken"]);
  assert.equal((await take(null, true, "other")).setup, "taken");
  assert.equal((await sweep(options.root, { list: true })).length, 2);
});

test("S118 retire least-recently used caches first without touching an in-flight setup", async t => {
  const { work, options } = await fixture(t);
  await fs.mkdir(options.root);
  const write = async n => {
    const dir = path.join(options.root, String(n).repeat(64));
    await fs.mkdir(dir);
    await fs.writeFile(dir + "/manifest", JSON.stringify([["a", 420, 9, "digest"]]));
    await fs.utimes(dir, n, n);
  };
  await write(1);
  await write(2);
  const result = await sweep(options.root, { limit: 9 });
  assert.deepEqual(result.map(entry => entry.key), ["2".repeat(64)]);
  const dest = work + "/output";
  await fs.mkdir(dest);
  await prepare({ ...options, dest, dir: options.root + "-setup" }, async dir => {
    await fs.mkdir(dir + "/node_modules");
    await sweep(options.root, { limit: 0 });
    assert.deepEqual(await fs.readdir(options.root), []);
  });
  assert.equal((await fs.readdir(options.root)).length, 1);
});

test("S114 a failed setup, credentials and links cannot publish a partial entry; secret runs never use a cache", async t => {
  const { root, work, options } = await fixture(t);
  await assert.rejects(prepare({ ...options, dir: root + "/setup", dest: work }, async () => { throw Error("interrupted"); }), /interrupted/);
  assert.deepEqual(await fs.readdir(options.root), []);
  await prepare({ ...options, secrets: ["TEST"], dir: root + "/one", dest: work }, dir => fs.mkdir(dir + "/node_modules"));
  assert.deepEqual(await fs.readdir(options.root), []);
  await fs.writeFile(work + "/package.json", '{"url":"https://user:pass@example.invalid/"}');
  await assert.rejects(prepare({ ...options, dir: root + "/two", dest: work }, () => assert.fail()), /credential/);
  await fs.symlink(work + "/private", work + "/alias");
  await assert.rejects(manifest(work), /link/);
  await assert.rejects(evidence(work, ["alias"]), /link/);
  await assert.rejects(evidence(work, ["../file"]), /path/);
  assert.equal((await evidence(work, ["private"])).private.toString(), "not an input");
});
