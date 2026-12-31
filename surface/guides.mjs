import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fail, tokens } from "../core/answer.mjs";
import { CODE, guide as role } from "../core/paths.mjs";

const directory = join(CODE, "skills");
const bundled = () => readdirSync(directory, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && /^swarm-[a-z\d-]+$/.test(entry.name)).map(entry => entry.name).sort();

export function skill(name, source) {
  const match = /^---\nname: ([a-z\d-]+)\ndescription: (.+)\n---\n/.exec(source);
  if (!match || name !== match[1]) throw Error(name + ": expected only name and description");
  const description = match[2];
  if (!description.includes("Use when") || [...description].length > 300) throw Error(name + ": include Use when within 300 characters");
  if (source.trimEnd().split("\n").length > 90) throw Error(name + ": more than 90 lines");
  if (tokens(source) > 1200) throw Error(name + ": more than 1200 tokens");
  return { name, description };
}

export function guide(name) {
  if (!name) return skills().map(p => p.name + "  " + p.description).join("\n") + "\n\nRole guides: " + ROLES.join(", ") + " (run swarm guide <role>; valid roles: swarm type list --board role)";
  if (bundled().includes(name)) return readFileSync(join(directory, name, "SKILL.md"), "utf8");
  if (!/^[a-z-]+$/.test(name)) fail("missing", "no such guide; try swarm guide");
  const text = role(name);
  if (name === "common" || ROLES.includes(name)) roleGuide(name, text);
  return text;
}

export const ROLES = Object.freeze(["build", "coord", "design", "docs", "fix", "lead", "plan", "reader", "research", "verify"]);

export function roleGuide(name, source) {
  const text = source.trim();
  if (!/^You\b/.test(text)) throw Error(name + ": must begin with 'You ...'");
  if (text.split("\n").length > 25) throw Error(name + ": more than 25 lines");
  if (tokens(text) > 400) throw Error(name + ": more than 400 tokens");
  return { name, lines: text.split("\n").length, tokens: tokens(text) };
}

export function skills() {
  return bundled().map(name => skill(name, guide(name)));
}
