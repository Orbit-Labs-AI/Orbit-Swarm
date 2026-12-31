# 11. When something fails

English | [简体中文](11-when-something-fails.zh-CN.md) | [All chapters](../README.md#wiki)

Start with `swarm doctor` for read-only diagnostics, then match symptoms, CLI exit codes, Linux sandbox setup, or event traces below.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/operations-en-dark.webp">
    <img src="../assets/plates/operations-en-light.webp" alt="Two windows. Above: all ten coding harnesses (Codex, Claude Code, Pi, Antigravity, OpenCode, DeepSeek Harness, goose, Qwen Code, Kimi and GitHub Copilot CLI) with their agent counts, each tried in seven steps from starting to remembering, all passed. Below: a trouble, the ferry tests fail about once in twenty runs; it has been open for 34 minutes, a repair is assigned, and the task and the agent it holds up stand beside it." width="100%">
  </picture><br>
  <em>Harness self-tests and active trouble tracking in one operational view.</em>
</p>

```sh
swarm doctor
```

`swarm doctor` inspects the host, installation, directories, hub, database, and backups without changing state, and prints targeted remedies. Pass `swarm doctor --install --fix` to apply safe automated repairs.

| Symptom | Cause | Fix |
| --- | --- | --- |
| `swarm: command not found` | `~/.local/bin` is missing from `PATH` | `export PATH="$HOME/.local/bin:$PATH"` |
| Port 4724 is already in use | Another board or process holds the port | `SWARM_PORT=4725 swarm up` |
| The hub was stopped | Stopped via `swarm down` | `swarm up` |
| No agent program is signed in | No harness credentials available | Sign in, then run `swarm connect` |
| A task does not start | Waiting on prerequisites, quota, or rule | `swarm dispatch show T34` |
| An agent appears stalled | Waiting on human decision or quota window | `swarm notice list`, `swarm agent show ada` |
| Everything stopped | Explicit board halt active | `swarm halt list`, then `swarm halt --off` |
| A message was held | Guard flagged possible secret or injection | `swarm guard list`, then pass or drop |
| Page says rights ended | Expired link or revoked grant | `swarm open` to generate a fresh link |
| `the member line is offline` | Hub unreachable or device revoked | Contact the board administrator |
| Stale web UI after update | Cached browser assets | Hard-reload the browser tab |
| Tunnel visits return `403` or `404` | Tunnel targets local `SWARM_PORT` instead of public port | Point tunnel to the port printed by `swarm public show` |
| External visitors share one `429` limit | Loopback tunnel lacks `--from-header` | Reopen with `--from-header cf-connecting-ip` (or proxy header) |
| `no bubblewrap (bwrap) on this machine` or namespace error | Sandbox tooling or user-namespace policy missing on Linux | See [Walls on Linux](#walls-on-linux) |
| `the system's keychain is locked or missing` | Headless host without desktop keychain | `swarm key add anthropic --store file` |
| Phone QR code expired | Phone links are single-use and expire after 5 min | Run `swarm open --phone` |

### Exit codes and error classes

Scripts should branch on error codes rather than prose. Summary from [errors](../errors.md):

| Exit | HTTP | Codes | Meaning |
| --- | --- | --- | --- |
| `2` | `400`, `404`, `422` | `usage`, `unknown`, `place`, `content` | Invalid command, unknown verb, missing zone, or guard/validation rejection |
| `3` | `404` | `missing` | Target absent or hidden by permissions |
| `4` | `401`, `403` | `auth`, `right`, `person` | Sign in again, insufficient grant, or human action required |
| `5` | `409` | `state`, `clash`, `again`, `maybe` | State moved on, version conflict, idempotency clash, or uncertain outcome |
| `6` | `413`, `429`, `507` | `large`, `much`, `full` | Payload too large, rate-limited, or disk/quota full |
| `7` | `503`, `504` | `away`, `time` | Host offline or timeout; retry safely with the same `--once` key |
| `8` | `426` | `old` | Protocol version mismatch; update client or hub |
| `9` | `500` | `broken` | Internal failure; report with trouble number |

## Faults that the server sees itself

Dropped links, exhausted accounts, full disks, and flaky tests are deduplicated into tracked troubles. The hub retries transient failures automatically and dispatches repair tasks for project defects, escalating to humans only when automation cannot proceed.

```sh
swarm trouble list
swarm trouble add "The ferry office answers with an empty page" --thing ferry-office --zone harbour
swarm trouble note 1 "Since this morning; the old address still works."
swarm trouble close 1 "They have repaired it"
```

Trace an entity end to end or review recent events:

```sh
swarm log trace T32
swarm log list --since 1h
```

```text
#92  14:13  core  The hub returned “Double the scale” for correction: unit.
#91  14:13  core  Round 1 of “Double the scale” ended.
#90  14:13  core  Some conditions are not met.
```

## Walls on Linux

On Linux, agents and checks execute inside `bubblewrap` within a systemd user unit enforcing memory limits. If either is unavailable, tasks fail fast with an explicit error. On Debian 12, installing the package suffices:

```sh
sudo apt install bubblewrap
```

Ubuntu 24.04 restricts unprivileged user namespaces by default. Grant namespace creation solely to `bubblewrap` via AppArmor:

```sh
sudo tee /etc/apparmor.d/bwrap > /dev/null <<'END'
abi <abi/4.0>,
include <tunables/global>
profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
END
sudo systemctl reload apparmor
```

## Report a fault of Orbit Swarm

When a command reports "this is a defect of ours", open an [issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues) and attach the anonymized output of:

```sh
swarm doctor --json
```
