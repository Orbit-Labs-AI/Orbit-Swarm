// Takes the pictures of the documents anew: node tools/pictures/take.mjs [en|zh] [light|dark] [plate or step …]
// The word social takes only the picture for links, docs/assets/social-LANGUAGE.jpg; with no name everything is taken.
// It plays the harbour map, photographs the windows of each plate and writes them joined to docs/assets/plates/NAME-LANGUAGE-GROUND.webp, and what a tutorial shows after a step to
// docs/assets/steps. Some of the steps come from the board of swarm demo, which needs a minute until its first request is finished. A picture that fails is named and leaves the others alone.
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { openCamera } from "./camera.mjs";
import { board, card, cut, demo, develop } from "./darkroom.mjs";
import { plates, steps } from "./plates.mjs";

const out = resolve(import.meta.dirname, "../../docs/assets"), wrong = [], sides = ["en", "zh"];
const asked = new Set(process.argv.slice(2)), only = (all) => { const some = all.filter((one) => asked.has(one)); return some.length ? some : all; };
const named = (all) => { const some = Object.keys(all).filter((one) => asked.has(one)); return some.length || asked.has("social") || [plates, steps].some((others) => Object.keys(others).some((one) => asked.has(one))) ? some : Object.keys(all); };

const camera = await openCamera();
/** Boards that play: whoever ends this program early ends them too, with the agents of a demo. */
const playing = new Set(), ends = async (stage) => { playing.delete(stage); await stage.close(); };
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, async () => { await Promise.allSettled([...playing].map(ends)); await camera.close(); process.exit(130); });
for (const folder of ["plates", "steps"]) await mkdir(join(out, folder), { recursive: true });

/** Three at a time: each JOB is a folder, the name in it, the ground, how it is developed and from which board. */
async function take(jobs) {
  await Promise.all([1, 2, 3].map(async () => {
    while (jobs.length) {
      const [folder, name, language, ground, work] = jobs.shift(), file = name + "-" + language + "-" + ground + ".webp", began = Date.now();
      try {
        const { picture, quality, size } = await work(ground);
        await writeFile(join(out, folder, file), picture);
        console.log(file + ": " + size.join(" x ") + ", " + Math.round(picture.length / 1000) + " KB" + (quality < 1 ? " at " + quality : "") + ", " + ((Date.now() - began) / 1000).toFixed(1) + " s");
      } catch (error) { wrong.push(file + ", " + error.message); }
    }
  }));
}
/** A trouble of the server itself stands in the pictures and has to be told: they are taken again. */
const honest = async (stage) => { for (const what of await stage.strange()) wrong.push("the board in " + stage.language + " had a trouble of its own, take its pictures again: " + what); };
const jobsOf = (folder, all, names, stage, language, work) => names.flatMap((name) => only(["light", "dark"]).filter((ground) => all[name].grounds.includes(ground)).map((ground) => [folder, name, language, ground, (ground) => work(camera, all[name], ground, stage)]));

const ours = named(plates), parts = named(steps), here = parts.filter((name) => steps[name].on === "harbour"), there = parts.filter((name) => steps[name].on === "demo"), isLinked = asked.has("social") || !asked.size || ours.length === Object.keys(plates).length;
await Promise.all([
  ...only(sides).filter(() => ours.length || here.length || isLinked).map(async (language) => {
    const stage = await board(language);
    playing.add(stage);
    if (isLinked) await card(camera, stage).then((picture) => writeFile(join(out, "social-" + language + ".jpg"), picture), (error) => wrong.push("social-" + language + ", " + error.message));
    await take([...jobsOf("plates", plates, ours, stage, language, develop), ...jobsOf("steps", steps, here, stage, language, cut)]);
    await honest(stage);
    await ends(stage);
  }),
  ...only(sides).filter(() => there.length).map(async (language) => {
    try {
      const stage = await demo(language);
      playing.add(stage);
      try {
        for (const moment of ["begun", "finished"]) {
          const now = there.filter((name) => steps[name].since === moment);
          if (now.length) await stage.since(moment);
          await take(jobsOf("steps", steps, now, stage, language, cut));
        }
        await honest(stage);
      } finally { await ends(stage); }
    } catch (error) { wrong.push("the demo in " + language + ", " + error.message); }
  })
]);
await camera.close();
if (wrong.length) { console.error(wrong.join("\n")); process.exitCode = 1; }
