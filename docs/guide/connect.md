# Connect your agents

English | [简体中文](connect.zh-CN.md) | [All tutorials](../README.md)

This tutorial registers coding agents (Claude Code, Codex, Pi, or another supported CLI) or API keys with your server, verifies them with the seven-step runtime trial, sets routing preferences and spending limits, and launches an interactive session.

| Item | Details |
| --- | --- |
| Time | ~10 minutes |
| Prerequisites | A running local board from [The first ten minutes](start.md), plus at least one coding agent CLI or API key |
| Previous / Next | [The first ten minutes](start.md) / [Give a request and follow it](request.md) |

## 1. Discover installed harnesses

Probe which agent CLIs are installed and signed in without calling any model:

```sh
swarm connect --no-try
```

Expected output:

```text
  claude (2.1.358 (Claude Code)) — not signed in: Run 'claude login' to sign in.
  codex (codex-cli 0.180.0) — signed in
  pi (1.12.0) — signed in
  agy (1.6.7) — signed in
```

This command reads only versions and login state; it modifies none of the CLI configs. Sign in to any reported program using its own login command, then re-run the probe.

> **Under the hood:** Orbit Swarm keeps each harness's authentication files and credentials outside the board database. The hub stores only capability metadata, version strings, trial results, and concurrency caps.

## 2. Verify with the seven-step trial

Run the live compatibility trial against a specific model and inspect the registered list:

```sh
swarm harness try codex --model gpt-5.6-luna --spend
swarm harness list
```

Expected output:

```text
Codex · 0.180.0 · good · 7/7 steps passed
```

The trial executes seven required behaviors: starting, receiving a message, calling a tool, stopping mid-turn, exiting cleanly, resuming later, and recalling prior context. Because it sends real model requests, both `--model` and `--spend` are required. Run `swarm model list` to see available models; harnesses that have not passed appear as `not tried` and receive no tasks.

Measured on 31 December 2026, one trial completed in 21 seconds ($0.007) on Codex and 8 seconds ($0.0006) on Pi. Check per-step results under **Operations**, **Connections**:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/tried-en-dark.webp">
    <img src="../assets/steps/tried-en-light.webp" alt="Ten coding harnesses (Codex, Claude Code, Pi, Antigravity, OpenCode, DeepSeek Harness, goose, Qwen Code, Kimi and GitHub Copilot CLI), each with its version, account and models, and a check mark for every step of the trial: starts, gets messages, uses tools, stops, ends, goes on later, remembers." width="1064">
  </picture>
</p>

> **Under the hood:** Only a harness marked `good` enters the dispatcher's candidate pool. Recording all seven checks prevents assigning tasks to an agent that cannot resume sessions or survive interruption.

## 3. Start without an existing agent

If no coding CLI is installed, install the bundled Pi runtime and store a provider API key:

```sh
swarm pi install
swarm key add anthropic
```

`swarm pi install` places Pi in its own directory under `~/.orbit-swarm/pi/`. `swarm key add` reads the key without echoing it, validates it against the provider, and stores it in the OS keychain. Use a key with a provider-side spending cap. To explore workflows with zero accounts or keys, run `swarm demo` instead (`SWARM_DEMO=1` enables only the scripted `play` harness for custom automated tests, not interactive sessions).

## 4. Route work by preference and rules

Declare routing preferences for specific task types and inspect the rule table:

```sh
swarm prefer add "type == 'docs'" --first pi --why "It writes well and costs little."
swarm prefer list
```

Expected output:

```text
1  user  type == 'docs'  first  pi  It writes well and costs little.  0 uses  cost unknown
```

| Flag | Effect |
| --- | --- |
| `--first` | Soft preference; used when eligible and within budget |
| `--only` | Hard requirement; restricts matching tasks to this harness or model |
| `--never` | Hard exclusion; blocks matching tasks from this harness or model |

When no rule matches, the dispatcher selects a harness suited to the task type and price, and pairs it with a different model family for independent review.

## 5. Configure budgets and concurrency

Set a daily spending cap and a per-harness concurrency limit:

```sh
swarm set dayBudget '$20'
swarm harness set codex --most 2
```

- `swarm set dayBudget` applies board-wide (administrator only). Once reached, new tasks pause until the next day with the budget reason recorded.
- On a colleague's shared board, cap your own daily spend with `swarm member budget '$20'` (remove it with `swarm member budget --off`).
- `--most` caps how many concurrent agents of that harness may run on this machine.

Account quotas and reset windows appear under **Operations**, **Allowances**; historical spending appears under **Statistics**.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/limits-en-dark.webp">
    <img src="../assets/steps/limits-en-light.webp" alt="Four accounts, each with its five-hour and its weekly window: how much of it is used, when it begins anew, and whether it lasts until then; one of them is used up at 17:02 at this pace. Beside each stand the buttons Set limits and Don't use it." width="100%">
  </picture>
</p>

## 6. Run an interactive agent session

Open a zone, start a standalone agent inside it, and attach to its terminal UI:

```sh
swarm zone open piers "Names of the piers"
swarm agent start "Check the names of both piers" --zone piers --name scout
swarm attach scout
```

Omitting `--name` lets the hub generate and print a session name. Detaching from `swarm attach` leaves the agent running in the background. To bring an already-running terminal session inside a registered repository into the swarm, run `swarm enter` (or pass `--zone` outside a registered path).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/agent-en-dark.webp">
    <img src="../assets/steps/agent-en-light.webp" alt="The page of the agent paths-t80-claude: what he does just now, his model, 34 minutes of work, tokens and cost, his output and context over that time, the task he works on, and the instructions, skills and tools he was given." width="860">
  </picture>
</p>

> **Under the hood:** Each spawned agent receives a private Unix domain socket (`SWARM_DOOR`) inside a mode-`0700` directory owned by your user ID. All board calls from that agent pass through this door, binding its identity and enforcing zone rights without shared tokens.

Zone leads can evaluate skill effectiveness with `swarm miss list --skill swarm-task`, which compares first-attempt CLI accuracy by version between sessions that opened the skill and those that did not. A 95% confidence interval appears once each side reaches 30 calls (note that task difficulty may differ across groups).

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Harness shows `not signed in` | External CLI session expired or missing | Run the suggested login command (e.g. `claude login`), then re-run `swarm connect --no-try` |
| Harness stays `not tried` and gets no work | Trial has not passed yet | Run `swarm harness try <name> --model <id> --spend` |
| Agent pauses with budget notice | `dayBudget` or personal `member budget` reached | Wait for reset, raise the limit, or check `swarm model list` for lower-cost models |
| `swarm key add` rejects key | Invalid key or missing network access | Confirm provider key permissions and spending cap, then retry |

## Next steps

- **Previous / Next:** [The first ten minutes](start.md) / [Give a request and follow it](request.md).
- **Architecture:** [Chapter 6: Agents and accounts](../wiki/06-agents-and-accounts.md) details dispatch scoring, family separation, and quota windows.
- **CLI reference:** [Commands](../commands.md).
