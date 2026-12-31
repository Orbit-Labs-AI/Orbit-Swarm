# 11. When something fails

English | [简体中文](11-when-something-fails.zh-CN.md) | [All chapters](../README.md#wiki)

For whoever has a problem now. Begin with the first command; if it doesn't help, look for your case in the table.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/operations-en-dark.webp">
    <img src="../assets/plates/operations-en-light.webp" alt="Two windows. Above: Codex, Claude Code and Pi with the number of their agents, each tried in seven steps from starting to remembering, all of them passed. Below: a trouble, the ferry tests fail about once in twenty runs; it has been open for 34 minutes, a repair is assigned, and the task and the agent it holds up stand beside it." width="100%">
  </picture><br>
  <em>What is connected, and what is being repaired.</em>
</p>

```sh
swarm doctor
```

It looks at the computer, the program, the folders, the server, the board and the backups, changes nothing, and names the way out for whatever it finds. `swarm doctor --install --fix` repairs what is safe to repair.

| What you see | Why | What helps |
| --- | --- | --- |
| `swarm: command not found` | `~/.local/bin` isn't on your `PATH` | `export PATH="$HOME/.local/bin:$PATH"` |
| Port 4724 is already in use | another board or program has it | `SWARM_PORT=4725 swarm up` |
| The hub was stopped | somebody said `swarm down` | `swarm up` |
| No agent program is signed in | the task has nobody to do it | sign in, then `swarm connect` |
| A task doesn't begin | its page says why | `swarm dispatch show T34` |
| An agent has stood still for long | it waits for you, or for an account | `swarm notice list`, `swarm agent show ada` |
| Everything stands still | somebody has halted it | `swarm halt list`, `swarm halt --off` |
| A message was held back | guard found it suspicious | `swarm guard list`, then pass or drop it |
| The page says that your rights have ended | a used link, or a right that was taken | `swarm open` makes a new link |
| `the member line is offline` | the server can't be reached, or you were cut off | ask whoever invited you |
| The page looks old after an update | the browser still holds the old one | load it again |
| Tunnel visits get `403` or `404` | tunnel points at local `SWARM_PORT` instead of the `public on` port | point the tunnel at the port shown by `swarm public show` |
| Different external visitors share one `429` limit | `--from-header` wasn't set behind a loopback tunnel | reopen with `--from-header cf-connecting-ip` (or your proxy's header) |
| `no bubblewrap (bwrap) on this machine`, or it `cannot create an isolated namespace` | the walls for agents and tests are missing on this Linux | see [Walls on Linux](#walls-on-linux) |
| `the system's keychain is locked or missing` | a computer without a desktop has no keychain | `swarm key add anthropic --store file` keeps the key in a file that only you can read |
| Phone QR code says expired | phone links work once and expire after five minutes | generate a fresh code with `swarm open --phone` |

## Faults that the server sees itself

A lost connection, an account that is used up, a full disk, a test that fails at random: the server writes down each cause once, tries again by itself where that can help, and lets an agent repair what is a mistake in your project. You hear of it only when nobody else can do anything.

```sh
swarm trouble list
swarm trouble add "The ferry office answers with an empty page" --thing ferry-office --zone harbour
swarm trouble note 1 "Since this morning; the old address still works."
swarm trouble close 1 "They have repaired it"
```

To follow one thing from the wish to the result, or to see what happened in the last hour:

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

On Linux, agents and tests run inside `bubblewrap`, in a unit of your systemd user session that also limits their memory. Where one of the two is missing they don't start, and the task says why. On Debian 12 the package is enough:

```sh
sudo apt install bubblewrap
```

Ubuntu 24.04 forbids programs to make such a room for themselves. This profile for AppArmor allows it to `bubblewrap` alone:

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

If a command answers “this is a defect of ours”, it is one. Open an [issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues) and put in what this prints; it contains no texts, names or keys:

```sh
swarm doctor --json
```
