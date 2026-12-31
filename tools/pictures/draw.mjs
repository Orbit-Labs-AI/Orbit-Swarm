// Draws the diagrams of the documents anew: node tools/pictures/draw.mjs [name …]. Each file of diagrams/ holds one, with its words in both languages side by side; it is written
// four times, to docs/assets/diagrams/NAME-LANGUAGE-GROUND.svg.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { picture } from "./pen.mjs";
import { colors } from "./style.mjs";

const folder = join(import.meta.dirname, "diagrams"), out = resolve(import.meta.dirname, "../../docs/assets/diagrams"), asked = process.argv.slice(2);
mkdirSync(out, { recursive: true });
for (const file of readdirSync(folder).filter((one) => one.endsWith(".mjs"))) {
  const name = file.slice(0, -4);
  if (asked.length && !asked.includes(name)) continue;
  const { default: draw } = await import(join(folder, file));
  for (const language of ["en", "zh"]) for (const ground of ["light", "dark"])
    writeFileSync(join(out, `${name}-${language}-${ground}.svg`), picture(draw((en, zh) => language === "zh" ? zh : en, colors(ground)), ground, language));
  console.log(name);
}
