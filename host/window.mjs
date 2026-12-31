import { spawn } from "node:child_process";
import { once } from "node:events";
import { identity, signal } from "./identity.mjs";

const gate = 'IFS= read -r gate <&4 && [ "$gate" = go ] || exit 1; exec 4<&-; exec "$@"';

export function window({ argv, cwd, env, stdio = ["inherit", "inherit", "inherit"] }) {
  const child = spawn("/bin/sh", ["-c", gate, "visit", ...argv], { cwd, env, detached: true,
    stdio: [...stdio, "ignore", "pipe"] });
  const pipe = child.stdio[4];
  if (!child.pid) {
    child.once("error", () => pipe.destroy());
    throw Error("the native interface could not start");
  }
  const claim = identity(child.pid);
  if (!claim || claim.group !== child.pid) {
    pipe.destroy();
    throw Error("cannot establish native interface ownership");
  }
  let open = false;
  const done = once(child, "exit").then(([code]) => code ?? 1);
  return {
    claim, process: child, done,
    release() {
      if (open || pipe.destroyed) throw Error("visit gate is closed");
      open = true;
      pipe.end("go\n");
    },
    resize() { if (open) signal(claim, "SIGWINCH"); },
    async cancel() {
      if (!open) pipe.destroy();
      if (open && child.exitCode == null && child.signalCode == null) signal(claim, "SIGHUP");
      let timer;
      try {
        await Promise.race([done, new Promise((resolve, reject) => {
          timer = setTimeout(() => {
            try { signal(claim, "SIGKILL"); resolve(); }
            catch (error) { reject(error); }
          }, 10000);
        })]);
      } finally { clearTimeout(timer); }
      return done;
    }
  };
}
