import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { stopBoardsUnder, testOwnerToken, trackFolder } from "./cleanup.mjs";

const prevHome = process.env.HOME;
const prevSwarmHome = process.env.SWARM_HOME;
const prevSwarmRoot = process.env.SWARM_ROOT;

export const originalHome = prevHome ?? os.homedir();

let base = process.env.SWARM_TEST_HOME_BASE;
if (!base) {
  const tmpBase = process.platform === "darwin" && os.tmpdir().length > 35 ? "/tmp" : os.tmpdir();
  base = fs.realpathSync(fs.mkdtempSync(path.join(tmpBase, "sw-th-")));
  const release = trackFolder(base);
  if (process.env.NODE_TEST_CONTEXT) {
    after(() => {
      release();
      stopBoardsUnder(base);
      fs.rmSync(base, { recursive: true, force: true });
    });
  }
  const userHome = path.join(base, "h");
  const swarmHome = path.join(base, "s");
  const swarmRoot = path.join(base, "r");
  for (const dir of [userHome, swarmHome, swarmRoot]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const key of [
    "PI_SESSION_FILE", "PI_SESSION_ID", "SWARM_SESSION", "SWARM_KEY", "ORBIT_SESSION",
    "REX_BLOCK", "PI_CODING_AGENT", "REX_AGENT_DEPTH", "SWARM_ZONE", "ORBIT_ZONE",
    "SWARM_DOOR", "SWARM_SHIFT", "ORBIT_SWARM_ROOT"
  ]) delete process.env[key];
  Object.assign(process.env, {
    SWARM_TEST_HOME_BASE: base,
    HOME: userHome,
    SWARM_HOME: swarmHome,
    SWARM_ROOT: swarmRoot,
    SWARM_PORT: "0",
    SWARM_INBOXES: path.join(base, "inbox"),
    SWARM_PI_SESSIONS: path.join(base, "pi"),
    MCP_POOL_HOME: path.join(base, "pool"),
    SWARM_TEST_OWNER: process.env.SWARM_TEST_OWNER ?? testOwnerToken()
  });
}

export const testHomeBase = base;
export const testUserHome = process.env.HOME;
export const testSwarmHome = process.env.SWARM_HOME;
export const testSwarmRoot = process.env.SWARM_ROOT;
export { prevHome, prevSwarmHome, prevSwarmRoot };
