# Security Policy

English | [简体中文](SECURITY.zh-CN.md) | [Orbit Swarm](README.md)

## Reporting a vulnerability

Do not disclose security vulnerabilities in public GitHub issues, discussions, or pull requests. Report them privately via GitHub Security Advisories: open [Report a vulnerability](https://github.com/Orbit-Labs-AI/Orbit-Swarm/security/advisories/new) (or navigate to **Security** -> **Report a vulnerability** on `Orbit-Labs-AI/Orbit-Swarm`).

Include the following so maintainers can reproduce and triage quickly:

- Installed version (`swarm version`), operating system, and CPU architecture.
- Impact and the minimum privileges an attacker requires.
- Minimal reproduction steps, preferably on `swarm demo`, with no real keys, tokens, or private data.

## Response SLA

| Milestone | Target |
| --- | --- |
| Initial acknowledgement | Within 48 hours (2 business days) |
| Triage and severity assessment | Within 5 business days |
| Critical fix and advisory | Target within 7 days |
| High fix and advisory | Target within 14 days |
| Moderate or low fix | Scheduled for the next minor or patch release |

These targets reflect best-effort open-source maintainer commitments. Coordinated disclosure waits until a fixed release and signed artifacts are available, unless active exploitation requires earlier guidance.

## Scope

| Category | Handling |
| --- | --- |
| Unauthorized read, write, or send across zones or members | Private advisory (in scope) |
| Escaping the OS sandbox around an agent or test run | Private advisory (in scope) |
| Exposing stored keys, credentials, or session tokens | Private advisory (in scope) |
| Installer or updater accepting unsigned or tampered artifacts | Private advisory (in scope) |
| CI/CD poisoning, SHA-pin bypass, or release-artifact substitution | Private advisory (in scope) |
| Prompt-injection patterns missed by `guard` | Ordinary GitHub issue (known limit; added to sample corpus) |

The known limitations of `guard` and the full threat model are documented in [Chapter 9 of the wiki](docs/wiki/09-safety-and-privacy.md).

## Supported versions

| Version | Supported |
| --- | --- |
| `0.1.x` (`v0.1.0-rc.1` prereleases, `v0.1.0`, upcoming `v0.1.1-rc.1`+) | Yes |
| Earlier development builds | No |

Security fixes ship on the latest supported `0.1.x` release.

## Verifying signed releases offline

Release archives and installer scripts are signed offline using Ed25519 keys held only in the maintainer's local keychain (`tools/sign.mjs --keychain`). CI builds unsigned archives twice per target to verify reproducibility and never holds signing keys.

The epoch-1 trusted Ed25519 public key (32 raw bytes, base64, pinned in `core/release.mjs` and `install.sh`) is:

```text
xU70+U6UJscZRg36TxcL9QU80j4qtyRz9UiLJtjFxwM=
```

Every signed release ships `SHA256SUMS`, `releases.json` + `releases.json.sig`, `install.sh` + `install.sh.sig`, per-archive `.sig` files, and `MANIFEST` + `MANIFEST.sig` inside each archive. To verify `install.sh`, `releases.json`, and a downloaded archive offline before executing anything:

```sh
# 1. Verify archive checksums against SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing   # Linux (on macOS use: shasum -a 256 -c SHA256SUMS --ignore-missing)

# 2. Verify Ed25519 signatures offline with Node 26 built-ins (repeat for releases.json and archives)
node -e '
const crypto = require("node:crypto"), fs = require("node:fs");
const pub = "xU70+U6UJscZRg36TxcL9QU80j4qtyRz9UiLJtjFxwM=";
const key = crypto.createPublicKey({
  key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pub, "base64")]),
  format: "der", type: "spki"
});
for (const file of ["install.sh", "releases.json"]) {
  const ok = crypto.verify(null, fs.readFileSync(file), key, fs.readFileSync(file + ".sig"));
  if (!ok) { console.error("INVALID signature:", file); process.exit(1); }
  console.log("OK:", file);
}
'
```

You can also verify any release archive signature `<archive>.sig` with the same Node snippet by adding the archive filename to the list. `install.sh` performs these Ed25519 and SHA-256 checks automatically before unpacking or switching `~/.orbit-swarm/current`.

## Supply-chain and runtime defenses

| Defense | Enforcement |
| --- | --- |
| Zero runtime npm dependencies | `package.json` has no `dependencies` or `devDependencies`; Node 26 built-ins only |
| SHA-pinned GitHub Actions | Full 40-character commit SHAs required by repository policy (`sha_pinning_required`) and monitored weekly by `.github/dependabot.yml` |
| Least-privilege CI tokens | Default read-only `GITHUB_TOKEN`, `persist-credentials: false` on every checkout step, Actions forbidden from approving PRs |
| Fork workflow gate | Maintainer approval required for all external contributor workflow runs (`all_external_contributors`) |
| Offline release signing | CI rejects any `.sig` file in build artifacts; signing uses `tools/sign.mjs --keychain` offline and draft-only uploads |
| Secret and privacy scanning | GitHub secret scanning, push protection, Dependabot security alerts, and L1 private-data scan in `test/docs.test.mjs` |
| Guard commit isolation | `tools/check-guard-commit.mjs` blocks editing `guard` rules and sealed evaluation sets in the same commit |
| OS sandbox walls | Seatbelt (macOS) and `bubblewrap` with systemd user slices (Linux) isolate agent and test processes from user keys and sibling worktrees |
| Storage and credential boundaries | `board.db` runs inside one locked hub process with `secure_delete=ON` and `trusted_schema=OFF`; credentials live in OS Keychain / Secret Service or `0600` files |

## Disclosure and credit

Reporters are credited in the release notes and security advisory once a fix ships, unless they prefer to remain anonymous.
