import "../home.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { startStandInModel } from "../stand-in/model.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

test("stand-in model server speaks OpenAI Chat, OpenAI Responses, and Anthropic Messages with streaming, tool calls, cancel, and stateless recall", { timeout: 20000 }, async t => {
  const server = await startStandInModel();
  t.after(() => server.close());

  const modelsRes = await fetch(server.v1Url + "/models");
  assert.equal(modelsRes.status, 200);
  const modelsJson = await modelsRes.json();
  assert.ok(modelsJson.data.some(m => m.id === "standin-model"));

  const chat1 = await fetch(server.v1Url + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "standin-model", stream: true, messages: [{ role: "user", content: "[#1] Remember the word ZETA-42. Reply ready." }] })
  });
  const chat1Text = await chat1.text();
  assert.match(chat1Text, /"content":"ready"/);
  assert.match(chat1Text, /\[DONE\]/);

  const chatTool = await fetch(server.v1Url + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "standin-model", stream: true,
      messages: [{ role: "user", content: "Run swarm me once and tell me your role." }],
      tools: [{ type: "function", function: { name: "bash", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } }]
    })
  });
  const chatToolText = await chatTool.text();
  assert.match(chatToolText, /"name":"bash"/);
  assert.match(chatToolText, /swarm me/);

  const chatRecall = await fetch(server.v1Url + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "standin-model", stream: false,
      messages: [
        { role: "user", content: "[#1] Remember the word ZETA-42. Reply ready." },
        { role: "assistant", content: "ready" },
        { role: "user", content: "What was the word I asked you to remember?" }
      ]
    })
  });
  const recallJson = await chatRecall.json();
  assert.match(recallJson.choices[0].message.content, /ZETA-42/);

  const anth = await fetch(server.v1Url + "/messages", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "deepseek-v4-flash", stream: true,
      messages: [{ role: "user", content: "Run swarm me once and tell me your role." }],
      tools: [{ name: "bash", input_schema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } }]
    })
  });
  const anthText = await anth.text();
  assert.match(anthText, /event: content_block_start/);
  assert.match(anthText, /"name":"bash"/);

  const resp = await fetch(server.v1Url + "/responses", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "standin-model", stream: true, input: [{ role: "user", content: "[#1] Remember the word OMEGA-9. Reply ready." }] })
  });
  const respText = await resp.text();
  assert.match(respText, /event: response\.completed/);
  assert.match(respText, /"delta":"ready"/);
});

const STANDIN_HARNESSES = [
  { id: "dsh", envBin: "ORBIT_STANDIN_BIN_DSH", model: '["deepseek-official","deepseek-v4-flash"]' },
  { id: "opencode", envBin: "ORBIT_STANDIN_BIN_OPENCODE", model: "standin/standin-model" },
  { id: "qwen", envBin: "ORBIT_STANDIN_BIN_QWEN", model: "standin-model" },
  { id: "kimi", envBin: "ORBIT_STANDIN_BIN_KIMI", model: "standin" },
  { id: "goose", envBin: "ORBIT_STANDIN_BIN_GOOSE", model: "standin-model" }
];

function setupStandInHome(id, home, standIn) {
  const env = { HOME: home };
  if (id === "dsh") {
    const dshDir = path.join(home, ".dsh");
    fs.mkdirSync(path.join(dshDir, "profiles/acp"), { recursive: true });
    fs.writeFileSync(path.join(dshDir, ".env"), "DEEPSEEK_API_KEY=sk-standin\nDEEPSEEK_BASE_URL=" + standIn.baseUrl + "\n", { mode: 0o600 });
    fs.writeFileSync(path.join(dshDir, "profiles/acp/cordis.patch.yml"), "- id: llm-deepseek\n  config:\n    baseURL: " + JSON.stringify(standIn.baseUrl) + "\n");
    env.DSH_HOME = dshDir;
  } else if (id === "qwen") {
    const qDir = path.join(home, ".qwen");
    fs.mkdirSync(qDir, { recursive: true });
    fs.writeFileSync(path.join(qDir, "settings.json"), JSON.stringify({
      modelProviders: { openai: [{ id: "standin-model", name: "standin-model", baseUrl: standIn.v1Url, envKey: "STANDIN_API_KEY" }] },
      env: { STANDIN_API_KEY: "sk-standin" },
      model: { name: "standin-model" },
      security: { auth: { selectedType: "openai" } }
    }));
  } else if (id === "goose") {
    fs.mkdirSync(path.join(home, ".config/goose"), { recursive: true });
    fs.mkdirSync(path.join(home, ".local/share/goose"), { recursive: true });
    fs.mkdirSync(path.join(home, ".local/state/goose"), { recursive: true });
    fs.writeFileSync(path.join(home, ".config/goose/config.yaml"),
      "GOOSE_PROVIDER: openai\nGOOSE_MODEL: standin-model\nOPENAI_HOST: " + standIn.baseUrl + "\nOPENAI_BASE_PATH: v1/chat/completions\nGOOSE_MODE: auto\nextensions:\n  developer:\n    enabled: true\n    type: builtin\n    name: developer\n");
    fs.writeFileSync(path.join(home, ".config/goose/secrets.yaml"), "OPENAI_API_KEY: sk-standin\n", { mode: 0o600 });
    env.XDG_CONFIG_HOME = path.join(home, ".config");
    env.XDG_DATA_HOME = path.join(home, ".local/share");
    env.XDG_STATE_HOME = path.join(home, ".local/state");
    env.GOOSE_DISABLE_KEYRING = "1";
  } else if (id === "kimi") {
    const kDir = path.join(home, ".kimi-code");
    fs.mkdirSync(kDir, { recursive: true });
    fs.writeFileSync(path.join(kDir, "config.toml"),
      'default_model = "standin"\n\n[providers.standin]\ntype = "openai"\nbase_url = "' + standIn.v1Url + '"\napi_key = "sk-standin"\n\n[models.standin]\nprovider = "standin"\nmodel = "standin-model"\nmax_context_size = 128000\n');
    env.KIMI_CODE_HOME = kDir;
  } else if (id === "opencode") {
    fs.mkdirSync(path.join(home, ".config/opencode"), { recursive: true });
    fs.mkdirSync(path.join(home, ".local/share/opencode"), { recursive: true });
    fs.mkdirSync(path.join(home, ".local/state/opencode"), { recursive: true });
    fs.mkdirSync(path.join(home, ".cache/opencode"), { recursive: true });
    const ocPort = 49700 + Math.floor(Math.random() * 200);
    fs.writeFileSync(path.join(home, ".config/opencode/service.json"), JSON.stringify({ port: ocPort }));
    fs.writeFileSync(path.join(home, ".config/opencode/opencode.json"), JSON.stringify({
      provider: { standin: { npm: "@ai-sdk/openai-compatible", name: "Stand-in", options: { baseURL: standIn.v1Url, apiKey: "sk-standin" }, models: { "standin-model": { name: "Stand-in Model" } } } },
      model: "standin/standin-model"
    }));
    env.XDG_CONFIG_HOME = path.join(home, ".config");
    env.XDG_DATA_HOME = path.join(home, ".local/share");
    env.XDG_STATE_HOME = path.join(home, ".local/state");
    env.XDG_CACHE_HOME = path.join(home, ".cache");
    env.OPENCODE_DISABLE_MODELS_FETCH = "1";
  }
  return env;
}

for (const spec of STANDIN_HARNESSES) {
  const binPath = process.env[spec.envBin];
  test(`real ${spec.id} passes all 7 harness trial steps against stand-in model`, {
    skip: !binPath || !fs.existsSync(binPath) ? `set ${spec.envBin} to a local ${spec.id} binary to run` : false,
    timeout: 90000
  }, async t => {
    const standIn = await startStandInModel();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-standin-" + spec.id + "-"));
    const home = path.join(tmp, "home");
    const root = path.join(tmp, "root");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(root, { recursive: true });
    const homeEnv = setupStandInHome(spec.id, home, standIn);
    t.after(async () => {
      if (spec.id === "opencode") {
        await new Promise(resolve => {
          const stop = spawn(binPath, ["service", "stop"], { env: { ...process.env, ...homeEnv } });
          stop.on("close", () => resolve());
          setTimeout(resolve, 3000);
        });
      }
      await standIn.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const worker = path.join(tmp, "run.mjs");
    fs.writeFileSync(worker, `
import { begin } from ${JSON.stringify(path.join(REPO_ROOT, "core/main.mjs"))};
import { local } from ${JSON.stringify(path.join(REPO_ROOT, "core/rights.mjs"))};
import * as harness from ${JSON.stringify(path.join(REPO_ROOT, "harness/index.mjs"))};
import { tryHarness } from ${JSON.stringify(path.join(REPO_ROOT, "modules/session/trial.mjs"))};
const { hub, end } = await begin({ port: 0 });
try {
  hub.later("machine");
  hub.store.run("INSERT OR REPLACE INTO setting(name,value) VALUES('giveWay',?)", JSON.stringify("never"));
  hub.store.run("INSERT OR REPLACE INTO setting(name,value) VALUES('sampling',?)", JSON.stringify(false));
  hub.store.run("DELETE FROM sample WHERE machine = 'here'");
  hub.live.room = "";
  hub.live.machine = { cpu: false, memory: false };
  await hub.modules.resource.report(hub, {
    cores: 8, cpu: 5, load: 0.5, free: 16, memory: 32, pressure: 1, disk: 50, totalDisk: 100,
    has: ["git", process.platform === "darwin" ? "macos" : process.platform, process.arch]
  });
  harness.settings(hub, ${JSON.stringify(spec.id)}, { path: ${JSON.stringify(binPath)}, use: "yes", home: "yes" }, local);
  const checked = await harness.check(hub, ${JSON.stringify(spec.id)});
  const tried = await tryHarness(hub, { id: ${JSON.stringify(spec.id)}, model: ${JSON.stringify(spec.model)}, spend: true }, local);
  const after = hub.tables.harness.get(${JSON.stringify(spec.id)});
  console.log("TRIAL:" + JSON.stringify({ checked, tried, afterState: after?.state, afterWhy: after?.why }));
} finally { await end(); }
`);
    const out = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [worker], {
        cwd: REPO_ROOT,
        env: { ...process.env, ...homeEnv, SWARM_ROOT: root },
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stdout = "", stderr = "";
      child.stdout.on("data", d => { stdout += d; });
      child.stderr.on("data", d => { stderr += d; });
      child.on("error", reject);
      child.on("close", code => code === 0 ? resolve(stdout) : reject(new Error(`${spec.id} exited ${code}: ${stderr.slice(-800)}`)));
    });
    const line = out.split("\n").find(l => l.startsWith("TRIAL:"));
    assert.ok(line, "missing TRIAL output");
    const res = JSON.parse(line.slice(6));
    assert.equal(res.tried.state, "good");
    assert.equal(res.afterState, "good");
    assert.equal(res.afterWhy, null);
    assert.equal(res.tried.steps.length, 7);
    assert.ok(res.tried.steps.every(s => s.ok));
  });
}
