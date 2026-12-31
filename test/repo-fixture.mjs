import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openStore } from "../modules/repo/store.mjs";

export function git(dir, ...args) {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Tester", GIT_AUTHOR_EMAIL: "test@invalid", GIT_COMMITTER_NAME: "Tester", GIT_COMMITTER_EMAIL: "test@invalid" }
  }).trim();
}

export function add(dir, file, text, message = file) {
  writeFileSync(join(dir, file), text);
  git(dir, "add", "--", file);
  git(dir, "commit", "-qm", message);
  return git(dir, "rev-parse", "HEAD");
}

export async function fixture(t, prepare) {
  const root = mkdtempSync(join(process.env.SWARM_ROOT || tmpdir(), "repo-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const user = join(root, "user repo");
  mkdirSync(user);
  git(user, "init", "-qb", "main");
  add(user, "original", "old\n");
  prepare?.(user, root);
  const store = await openStore(root, user, "main");
  return { root, user, store, base: store.tip, bare: store.dir };
}

export function until(hub, done) {
  const timeout = AbortSignal.timeout(12_000);
  return new Promise((resolve, reject) => {
    const off = hub.listen(() => check());
    function check() {
      const failed = hub.events.first("WHERE kind='repo.failed' OR kind='proof.undecided' ORDER BY seq DESC");
      if (!failed && !done() && !timeout.aborted) return;
      off();
      timeout.removeEventListener("abort", check);
      if (!failed && done()) return resolve();
      const states = table => hub.tables[table].all().map(r => [r.id, r.state, r.about, r.why]);
      reject(Error(JSON.stringify({ failed: failed?.detail, tasks: states("task"), proofs: states("proof"),
        runs: states("run"), checks: states("checks"), landings: states("landing") })));
    }
    timeout.addEventListener("abort", check, { once: true });
    check();
  });
}
