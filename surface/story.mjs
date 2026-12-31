/** The words of the story that `swarm demo` plays, in LANGUAGE, "en" or "zh". What an agent does stands in atlas.mjs, crossing.mjs and desks.mjs, what he says in story.LANGUAGE.mjs. */
export const story = async language => (await import("./story." + language + ".mjs")).words;
