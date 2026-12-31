/** CODE identifies the checkout. SWARM_HOME holds installed releases; ROOT isolates one swarm's database, files and sockets. */
import { hash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fail } from "./answer.mjs";

export const CODE = path.resolve(import.meta.dirname, "..");
export const HOME = os.homedir();
export const SWARM_HOME = process.env.SWARM_HOME ?? path.join(HOME, ".orbit-swarm");
export const DEFAULT_ROOT = path.join(SWARM_HOME, "data");
export const ROOT = process.env.SWARM_ROOT ?? process.env.ORBIT_SWARM_ROOT ?? DEFAULT_ROOT;
export const STATE = path.join(ROOT, "state");
export const AGENTS = path.join(ROOT, "agents");
export const TMP = path.join(ROOT, "tmp");
export const LOGS = path.join(STATE, "logs");
export const QUOTA = path.join(STATE, "quota");
export const DB = path.join(STATE, "board.db");

export const HOME_STATE = path.join(SWARM_HOME, "state");
export const INSTALL_FILE = path.join(HOME_STATE, "install.json");
export const PI_DIR = path.join(SWARM_HOME, "pi");
export const DEFAULT_FROM = "https://github.com/Orbit-Labs-AI/Orbit-Swarm/releases/latest/download";

/** Computes all installation and instance paths for an explicit home/root without relying on process-wide globals. */
export function pathsFor({ home = SWARM_HOME, root, userHome = HOME } = {}) {
  const swarmHome = path.resolve(home);
  const swarmRoot = path.resolve(root ?? path.join(swarmHome, "data"));
  const homeState = path.join(swarmHome, "state");
  const rootState = path.join(swarmRoot, "state");
  return {
    home: swarmHome,
    homeState,
    versions: path.join(swarmHome, "versions"),
    current: path.join(swarmHome, "current"),
    piDir: path.join(swarmHome, "pi"),
    piHome: path.join(swarmHome, "pi", "home"),
    updateFile: path.join(homeState, "update.json"),
    installFile: path.join(homeState, "install.json"),
    updateLock: path.join(homeState, "update.lock"),
    localBin: path.join(path.resolve(userHome), ".local", "bin", "swarm"),
    root: swarmRoot,
    state: rootState,
    agents: path.join(swarmRoot, "agents"),
    worktrees: path.join(swarmRoot, "wt"),
    repos: path.join(rootState, "repos"),
    backups: path.join(rootState, "backups"),
    objects: path.join(rootState, "objects"),
    tmp: path.join(swarmRoot, "tmp"),
    logs: path.join(rootState, "logs"),
    boardDb: path.join(rootState, path.basename(DB)),
    keeperFile: path.join(rootState, "keeper.json"),
    hubDown: path.join(rootState, "hub.down"),
    keysFile: path.join(rootState, "keys.json"),
    socket: socketAt("hub", swarmRoot, swarmHome)
  };
}

export function guide(name = "common") {
  const read = role => {
    const file = path.join(CODE, "guide", role + ".md");
    if (!/^[a-z-]+$/.test(role) || !fs.existsSync(file)) fail("missing", "no guide named {role}; try swarm guide", { role });
    return fs.readFileSync(file, "utf8").trim();
  };
  return name === "fix" ? [read("build"), read(name)].join("\n\n") : read(name);
}

export const WEB = process.env.SWARM_WEB ?? path.join(CODE, "web");
export const PORT = Number(process.env.SWARM_PORT ?? 4724);

export const socketAt = (name, root = ROOT, home = SWARM_HOME) => {
  const limit = process.platform === "darwin" ? 104 : 108;
  const near = path.join(root, "state", "door", name + ".sock");
  if (Buffer.byteLength(near) < limit) return near;
  const key = hash("sha256", JSON.stringify([root, name]), "base64url").slice(0, 12);
  const inHome = path.join(home, "doors", key, "s");
  if (Buffer.byteLength(inHome) < limit) return inHome;
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : "u";
  const inTmp = path.join(os.tmpdir(), "osw-" + uid + "-" + key, "s");
  return Buffer.byteLength(inTmp) < limit ? inTmp : path.join("/tmp", "osw-" + uid + "-" + key, "s");
};
export const SOCKET = socketAt("hub");

export function shiftFolderPath(board, stateDir, { session, shift, lease }) {
  if (!session?.name || !lease || shift?.session !== session.name || !Number.isSafeInteger(shift.n)) throw Error("invalid agent shift");
  const key = hash("sha256", JSON.stringify([board, stateDir, session.name, shift.n, shift.key ?? null, shift.began ?? null, lease]), "hex").slice(0, 32);
  if (process.platform !== "darwin") return path.join(stateDir, "swarm-shift-" + key);
  const local = path.join(path.dirname(stateDir), "tmp", "swarm-shift-" + key);
  return Buffer.byteLength(path.join(local, "tmp")) <= 88 ? local : path.join("/private/tmp", "swarm-shift-" + key);
}
export const STOPPED = path.join(STATE, "hub.down");
export function checkStop(file = STOPPED) {
  if (fs.existsSync(file)) fail("state", "The hub was stopped. Start it with swarm up.");
}
