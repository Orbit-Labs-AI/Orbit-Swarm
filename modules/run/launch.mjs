import { spawn } from "node:child_process";

// The parent publishes our identity before sending the only executable request.
// Losing the control pipe also stops the group while we still own its id.
process.once("disconnect", () => process.kill(-process.pid, "SIGKILL"));
process.once("message", ({ argv: [exe, ...args], env, cwd }) => {
  const child = spawn("/bin/sh", ["-c", 'read -r release && exec "$@"', "launch", exe, ...args],
    { env, cwd, stdio: ["pipe", "inherit", "inherit"] });
  child.once("spawn", () => process.send({ pid: child.pid }));
  process.once("message", () => child.stdin.end("go\n"));
  child.once("error", error => process.send({ error: error.code }));
  child.once("exit", (code, signal) => process.send({ code, signal }));
});
