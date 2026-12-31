// The pictures of the documents: both languages say the same, every picture is there on every ground it promises, and the diagrams are the ones that the program draws today.
import "./home.mjs";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { test } from "node:test";
import { MODULES } from "../core/modules.mjs";
import { words as en } from "../tools/pictures/harbour.en.mjs";
import { CAMERA_FLAGS, cameraEnv } from "../tools/pictures/camera.mjs";
import { words as zh } from "../tools/pictures/harbour.zh.mjs";
import { picture } from "../tools/pictures/pen.mjs";
import { place, plates, steps, WIDTH } from "../tools/pictures/plates.mjs";
import { colors } from "../tools/pictures/style.mjs";
import { shape } from "./both.mjs";

const assets = new URL("../docs/assets/", import.meta.url), diagrams = new URL("../tools/pictures/diagrams/", import.meta.url), HAN = /\p{Script=Han}/u;

test("the harbour map says the same things in English and in Chinese", () => {
  assert.deepEqual(shape(zh), shape(en));
  assert.doesNotMatch(JSON.stringify(en), HAN);
  for (const title of Object.values(zh.tasks)) assert.match(title, HAN);
});

for (const file of readdirSync(diagrams)) test("the diagram " + file.slice(0, -4) + " is drawn as its file says, in both languages and on both grounds", async () => {
  const { default: draw } = await import(new URL(file, diagrams));
  for (const [language, say] of [["en", (one) => one], ["zh", (_, one) => one]]) for (const ground of ["light", "dark"]) {
    const drawn = draw(say, colors(ground)), name = file.slice(0, -4) + "-" + language + "-" + ground + ".svg";
    for (const words of [drawn.title, drawn.about]) assert.equal(HAN.test(words), language === "zh", name + ": " + words);
    assert.ok(readFileSync(new URL("diagrams/" + name, assets), "utf8") === picture(drawn, ground, language), name + " is older than what draws it: node tools/pictures/draw.mjs " + file.slice(0, -4));
  }
});

test("the architecture maps every installed module once and renders a wide layered diagram", async () => {
  const { ARCHITECTURE_DOMAINS } = await import("../tools/pictures/diagrams/architecture.mjs");
  const mapped = Object.values(ARCHITECTURE_DOMAINS).flat();
  assert.equal(new Set(mapped).size, mapped.length, "duplicate module in ARCHITECTURE_DOMAINS");
  assert.deepEqual([...mapped].sort(), MODULES.map((one) => one.name).sort(), "ARCHITECTURE_DOMAINS drifted from core/modules.mjs");
  for (const form of ["en-light", "en-dark", "zh-light", "zh-dark"]) {
    const drawn = readFileSync(new URL("diagrams/architecture-" + form + ".svg", assets), "utf8");
    const [, w, h] = drawn.match(/viewBox="0 0 (\d+) (\d+)"/) ?? [];
    assert.ok(Number(w) >= 1160 && Number(w) > Number(h), form + ": architecture diagram must stay wide and balanced");
    assert.ok(drawn.includes(String(MODULES.length)), form + ": architecture diagram must display live module count");
  }
});

for (const [name, { grounds, layout }] of Object.entries(plates)) test("the plate " + name + " is there as it is laid out", () => {
  const { height } = place(layout);
  for (const language of ["en", "zh"]) for (const ground of grounds) {
    const at = new URL("plates/" + name + "-" + language + "-" + ground + ".webp", assets);
    assert.ok(existsSync(at), "take it: node tools/pictures/take.mjs " + [name, language, ground].join(" "));
    assert.ok(statSync(at).size <= 500_000, name + " is too large");
    const head = readFileSync(at).subarray(0, 30);
    assert.equal(head.toString("latin1", 12, 16), "VP8X");
    assert.deepEqual([head.readUIntLE(24, 3) + 1, head.readUIntLE(27, 3) + 1], [WIDTH * 2.5, height * 2.5], name + "-" + language + "-" + ground);
  }
});

test("what one sees after the steps of the tutorials is there in both languages and on both grounds, equally wide on each", () => {
  const taken = new Set(readdirSync(new URL("steps/", assets)));
  for (const [name, { grounds }] of Object.entries(steps)) for (const language of ["en", "zh"]) {
    const widths = grounds.map((ground) => {
      const file = name + "-" + language + "-" + ground + ".webp", at = new URL("steps/" + file, assets);
      assert.ok(taken.delete(file), "take it: node tools/pictures/take.mjs " + [name, language, ground].join(" "));
      assert.ok(statSync(at).size <= 500_000, file + " is too large");
      return readFileSync(at).readUIntLE(24, 3) + 1;
    });
    assert.equal(new Set(widths).size, 1, name + "-" + language + " has another width by night");
  }
  assert.deepEqual([...taken], [], "no step shows them any more");
});

test("openCamera disables macOS Keychain prompts and restores real HOME on darwin", () => {
  for (const flag of [
    "--password-store=basic", "--use-mock-keychain", "--disable-sync", "--disable-default-apps",
    "--disable-domain-reliability", "--disable-breakpad", "--disable-crash-reporter",
    "--disable-crashpad-for-testing", "--metrics-recording-only", "--no-pings",
    "--disable-features=MediaRouter,OptimizationHints,Translate"
  ]) assert.ok(CAMERA_FLAGS.includes(flag), "missing camera flag: " + flag);
  const isolated = { HOME: "/isolated/home", PATH: "/usr/bin" };
  assert.equal(cameraEnv("darwin", isolated).HOME, userInfo().homedir);
  assert.equal(cameraEnv("darwin", isolated).PATH, "/usr/bin");
  assert.equal(cameraEnv("linux", isolated).HOME, "/isolated/home");
});
