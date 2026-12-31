# Project Governance

English | [简体中文](GOVERNANCE.zh-CN.md) | [Orbit Swarm](README.md)

Orbit Swarm is an open-source project created and maintained by Haoyang Ye (`@yhyfhgs`) under Orbit Labs, released under the [MIT License](LICENSE) and copyright Haoyang Ye / Orbit Labs. This document defines who holds authority over repository changes, how breaking or protocol proposals are decided, how releases are signed, and how public repository hygiene is maintained.

## Roles and responsibilities

| Role | Responsibility |
| --- | --- |
| Contributors | Submit issues, RFC proposals, documentation updates, tests, and pull requests following [CONTRIBUTING.md](CONTRIBUTING.md) |
| Project creator & lead maintainer (`Haoyang Ye`, `@yhyfhgs`) | Sets project direction, triages issues, reviews and approves pull requests, enforces repository standards, approves external fork CI runs, and handles private security reports |
| Code owner (`@yhyfhgs`, `.github/CODEOWNERS`) | Provides mandatory approval for protected paths including `core/`, `modules/guard/`, `modules/member/`, `host/`, `.github/`, `install.sh`, `tools/pack.mjs`, `tools/sign.mjs`, `SECURITY*`, and `GOVERNANCE*` |
| Release signing authority | Haoyang Ye (`@yhyfhgs`) and designated organization administrators who hold the offline Ed25519 release signing key in their local keychain and publish verified releases |

Maintainer and code-owner membership is managed under `Orbit-Labs-AI` by project creator Haoyang Ye (`@yhyfhgs`) and existing organization administrators.

## Decision-making and RFC process

1. **Routine changes and bug fixes:** Resolved directly through a focused pull request against `main` with tests and maintainer approval.
2. **Breaking, protocol, or architectural proposals (RFC):** Any change that modifies the wire protocol (`Swarm-Version`), breaks CLI/HTTP contracts, alters the SQLite schema floor (`PRAGMA user_version`), adds or removes a registered module in `core/modules.mjs`, or changes trust/sandbox boundaries must begin with an issue using `.github/ISSUE_TEMPLATE/feature.yml`.
3. **Review and consensus:** Minor proposals proceed after maintainer lazy consensus and resolved feedback. Breaking changes, security-boundary edits, migrations, and governance amendments require explicit approval from code owner `@yhyfhgs` (or additional maintainers designated in `.github/CODEOWNERS`).
4. **High-risk verification:** Changes touching `core/`, `modules/guard/`, `modules/member/`, `host/`, data migration, external network traffic, credentials, or release packaging/signing require independent review (and, in automated development, verification from a second model family separate from the author) before landing.

## Repository permissions and branch protection

GitHub enforces technical controls on `Orbit-Labs-AI/Orbit-Swarm` alongside social review:

- **Forward-only branches:** Ruleset `Guard: main forward-only, no extra branches` blocks branch creation, deletion, and non-fast-forward pushes on the upstream repository.
- **Protected release tags:** Ruleset `Guard: no accidental tags` blocks tag creation, update, and deletion without repository admin bypass.
- **Pull request and CI gate:** Ruleset `Main: PR review, code owners & CI gate` requires pull requests to `main`, at least one approving review, code-owner review, dismissal of stale reviews on new pushes, resolved review threads, extra approval for unattributed changes, and up-to-date required status checks.
- **Actions and supply-chain permissions:** `sha_pinning_required` enforces full 40-character commit SHAs for all GitHub Actions, `GITHUB_TOKEN` defaults to read-only without PR approval rights, every `actions/checkout` sets `persist-credentials: false`, and external contributor workflows require maintainer approval (`all_external_contributors`).
- **Automated security scanning:** Secret scanning, push protection, Dependabot security alerts, and weekly `github-actions` updates via `.github/dependabot.yml` stay enabled.

## Release signing authority

- **CI builds unsigned artifacts only:** Tagging `v*` or dispatching `.github/workflows/release.yml` builds each supported target (`linux-x64`, `linux-arm64`, `darwin-arm64`, `darwin-x64`) twice and compares archives and `MANIFEST` byte-for-byte. The build fails immediately if any `.sig` file appears in CI output. CI never holds release signing keys and uploads only unsigned draft releases.
- **Offline keychain signing:** An authorized maintainer downloads the verified unsigned artifacts onto an offline-controlled machine and signs them locally via `tools/sign.mjs --keychain`, reading the Ed25519 private key from the macOS Keychain (never from repository files, environment variables in CI, or cloud secrets).
- **Published artifacts and manual release:** The maintainer uploads `.sig` files, `SHA256SUMS`, `releases.json`, `releases.json.sig`, `install.sh`, and `install.sh.sig` to the draft GitHub Release and publishes it by hand after verifying signatures against the pinned public key in `core/release.mjs` and `install.sh`.
- **Key rotation and revocation:** Key-epoch rotation uses the signed `next_key` field in `releases.json`. Compromised or defective releases are revoked via `yanked` entries and an updated signed `releases.json`.

## Public repository hygiene

- **No private data in source or history:** Contributors and maintainers must keep personal names, local filesystem paths, agent cache paths, private hostnames (`.local` / `.internal`), personal email addresses, session transcripts, and secrets out of both file contents and Git commit metadata. The L1 test suite in `test/docs.test.mjs` and GitHub push protection enforce this boundary.
- **Guard evaluation integrity:** `tools/check-guard-commit.mjs` prevents any single commit from editing `guard` rules and sealed evaluation sets together.
- **Zero runtime npm dependencies:** No third-party runtime packages or build pipelines may be added without amending this governance document through an approved RFC.
- **Bilingual parity:** Governance, security, contribution, and user documentation are maintained in matched English and Simplified Chinese pairs.
- **Security escalation:** Vulnerabilities and Code of Conduct reports are handled privately through GitHub Security Advisories as described in [SECURITY.md](SECURITY.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
