import { board, get } from "../type.mjs";
import { registry } from "../type/registry.mjs";

export function types(hub) {
  if (board(hub, "env")) return;
  board(hub, "env", {
    folder: new URL("../../types/env/", import.meta.url),
    keys: {
      from: { type: "list", order: "adds", about: "files whose contents decide what setup makes; patterns allowed" },
      setup: { type: "list", each: { type: "command" }, order: "adds", starts: true, say: "a command, or a list of them", about: "prepares the folder and sees only the files in from; the commands of the base come first" },
      keeps: { type: "list", order: "adds", about: "folders that setup fills" },
      sources: { type: "list", order: "part", value: [], about: "hosts that setup may reach" },
      net: { type: "one", choices: ["all", "local", "none"], order: "up", value: "none", say: "`all`, a list of hosts, `local`, `none`", about: "network while a command runs; two lists of hosts are compared as sets" },
      tools: { type: "names", order: "adds", say: "names with versions", about: "programs that must be there" },
      read: { type: "list", order: "part", value: [], about: "further folders that can be read" },
      vars: { type: "list", order: "part", value: ["PATH", "LANG", "TZ"], say: "names, or names with fixed values", about: "variables that are handed on; a fixed value may always be added" },
      secrets: { type: "list", order: "part", value: [], about: "names of secrets that become variables" },
      services: { type: "names", order: "adds", starts: true, say: "names with image, command, port", about: "programs beside the command, such as a database" },
      image: { type: "text", order: "fixed", starts: true, about: "container image with its digest" },
      lfs: { type: "flag", order: "free", value: false, about: "large files are fetched; submodules in the same way" },
      submodules: { type: "flag", order: "free", value: false, about: "also fetch submodules" }
    }
  });
}

export function environment(hub, ref, zone) {
  if (!registry(hub).boards.has("env")) types(hub);
  const t = typeof ref === "string" ? get(hub, "env", ref, undefined, { zone }) : get(hub, "env", ref.id, ref.v, { zone });
  if (t.aside || t.abstract || typeof ref !== "string" && t.digest !== ref.digest) throw Error("environment version unavailable");
  const scope = t.scope ?? "";
  const rules = Object.fromEntries(Object.keys(t.rules).map(key => [key, t.take(key)]));
  return { ...rules, id: "env/" + scope + ":" + t.id + "@" + t.v, digest: t.digest,
    starts: t.starts, by: t.by, base: ["here", "container", "work", "clean", "folder"].find(name => t.is(name)) };
}
