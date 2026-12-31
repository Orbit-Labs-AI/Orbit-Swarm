// What stands in a terminal on the harbour map: the same commands as from a shell, answered by the board that plays the scene, and a window to show them in.
import { readFileSync } from "node:fs";
import { colors } from "./style.mjs";

/** The frame of swarm top and the answers to LINES, as [line, answer], for CALLER. */
export async function answers(hub, load, caller, lines) {
  const [{ command }, { applySnapshot, createTopModel, renderTopFrame }, { table }, { format }] = await Promise.all(["surface/command.mjs", "surface/top.mjs", "core/table.mjs", "core/answer.mjs"].map(load));
  const client = {
    table: table(hub, { visible: () => true }),
    async do(name, args) { const [key, read] = [...hub.reads].find(([, one]) => one.command === name); return format({ ...read, name, kind: "read" }, await hub.read(key, args, caller)); }
  };
  const snap = await hub.read("boot", {}, caller);
  const top = renderTopFrame(applySnapshot(createTopModel({ cols: 112, rows: 24, lang: hub.setting("userLanguage") }),
    { ...snap, asks: await hub.read("asks", {}, caller) }));
  const said = [];
  for (const line of lines) said.push([line, String(await command(client, line.split(" ").slice(1)))]);
  return { top, said };
}

const letters = JSON.parse(readFileSync(new URL("letters.json", import.meta.url), "utf8")), night = colors("dark"), safe = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
function marked(text) {
  return safe(text.replace(/\x1b\[[\d;?]*[A-HJKhl]/g, "").replace(/\r/g, "")).replace(/\x1b\[([\d;]+)m(.*?)\x1b\[0m/gs, (_, codes, words) => {
    const style = codes.startsWith("1") ? ["font-weight:600"] : [];
    for (const [, layer, rgb] of codes.matchAll(/([34]8);2;([\d]+;[\d]+;[\d]+)/g))
      style.push((layer === "38" ? "color" : "background") + ":rgb(" + rgb.replaceAll(";", ",") + ")");
    return `<span style="${style.join(";")}">${words}</span>`;
  }).replace(/[━─●◆○✓›]/g, sign => `<span class="cell">${sign}</span>`);
}

/** A window with TITLE and, below it, either a whole frame or commands with their answers. It is dark on every ground, as a terminal is. */
export const shown = (title, content) => `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: Code; font-weight: 400 700; src: url(data:font/woff2;base64,${letters.code}); }
@font-face { font-family: Han; src: local("PingFang SC"), local("Noto Sans CJK SC"); size-adjust: 120%; unicode-range: U+3000-9FFF,U+FF01-FF60; }
html, body { margin: 0; height: 100%; background: ${night.ground}; color: ${night.ink}; font: 13px/20px Code, Han, "PingFang SC", "Noto Sans CJK SC", monospace; }
 .cell { display: inline-block; width: 1ch; text-align: center; }
header { padding: 14px 20px 12px; color: ${night.soft}; border-bottom: 1px solid ${night.line}; }
pre { margin: 0; padding: 14px 20px; font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; } b { color: ${night.blue}; font-weight: 600; } i { color: ${night.gold}; font-style: normal; }
</style><header>${safe(title)}</header><pre>${typeof content === "string" ? marked(content) : content.map(([line, answer]) => `<i>$</i> <b>${safe(line)}</b>\n${safe(answer)}`).join("\n\n")}</pre>`;
