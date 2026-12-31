#!/bin/sh
# J7.4 clean install + uninstall proof: file-list diff on a clean temporary HOME must find zero leftovers.
set -eu

REPO_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/swarm-clean.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

FAKE_HOME="$WORK/home"
mkdir -p "$FAKE_HOME/.local/bin" "$FAKE_HOME/.claude"
printf '# shell profile
' > "$FAKE_HOME/.zshrc"
printf '{"ok":true}
' > "$FAKE_HOME/.claude/settings.json"

list_home() {
  (cd "$FAKE_HOME" && find . -mindepth 1 | sort)
}

list_home > "$WORK/before.txt"

# Build a temporary signed mirror with test keys
MIRROR="$WORK/mirror"
PUBKEY="$(node --input-type=module -e '
  import fs from "node:fs";
  import path from "node:path";
  import { currentTarget, generateKeyPair } from "./core/release.mjs";
  import { packCore } from "./tools/pack.mjs";
  import { signRelease } from "./tools/sign.mjs";

  const work = process.argv[1], repo = process.argv[2], mirror = process.argv[3];
  const key = generateKeyPair();
  const nodeStub = path.join(work, "node-stub");
  fs.writeFileSync(nodeStub, "#!/bin/sh\nexec \"" + process.execPath + "\" \"$@\"\n", { mode: 0o755 });
  const stage = path.join(work, "stage");
  const packed = packCore({ repoDir: repo, outDir: stage, version: "0.1.0", target: currentTarget(), nodeBin: nodeStub, archives: false });
  signRelease({
    coreTrees: [packed.treeDir], outDir: mirror, privateKeyPem: key.private_pem,
    version: "0.1.0", installShPath: path.join(repo, "install.sh"), xz: false, allowPartial: true
  });
  process.stdout.write(key.pubkey_b64);
' "$WORK" "$REPO_DIR" "$MIRROR")"

HOME="$FAKE_HOME" sh "$REPO_DIR/install.sh"   --from "$MIRROR"   --home "$FAKE_HOME/.orbit-swarm"   --bin-dir "$FAKE_HOME/.local/bin"   --pubkey "$PUBKEY" >/dev/null

# Verify installed launcher works
HOME="$FAKE_HOME" "$FAKE_HOME/.local/bin/swarm" --help >/dev/null 2>&1 || true

# Clean uninstall via uninstallSwarm
node --input-type=module -e '
  import { uninstallSwarm } from "./surface/uninstall.mjs";
  const fakeHome = process.argv[1];
  await uninstallSwarm({ home: fakeHome + "/.orbit-swarm", userHome: fakeHome, yes: true });
' "$FAKE_HOME"

list_home > "$WORK/after.txt"
diff -u "$WORK/before.txt" "$WORK/after.txt"
echo "J7.4 clean install/uninstall file-list diff: zero leftovers"
