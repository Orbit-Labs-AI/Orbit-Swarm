# Connect your agents

English | [简体中文](connect.zh-CN.md) | [All tutorials](../README.md#tutorials)

For whoever has Claude Code, Codex, Pi or another coding agent on the computer, or an API key. Afterwards the server knows them, has tried them, and gives them work within limits that you set.

## 1. See what is there

```sh
swarm connect --no-try
```

```text
  claude (2.1.358 (Claude Code)) — not signed in: Run 'claude login' to sign in.
  codex (codex-cli 0.180.0) — signed in
  pi (1.12.0) — signed in
  agy (1.6.7) — signed in
```

This only looks. It asks no model and changes nothing in the settings of these programs. Sign in where it says so, as you always do, and run it again.

## 2. Try them

```sh
swarm harness try codex --model gpt-5.6-luna --spend
swarm harness list
```

```text
Codex · 0.180.0 · good · 7/7 steps passed
```

The trial has seven steps: the agent starts, gets a message, uses a tool, is stopped in the middle of a turn, ends, goes on later, and has to remember what was said before. This uses your account, which is why you name the model and say `--spend`; `swarm model list` shows what there is (models on harnesses that have not been tried yet are marked `not tried` until the trial passes). On 31 December 2026 it took 21 seconds and 0.7 cents with Codex, 8 seconds and 0.06 cents with Pi. Only a program that has passed gets work. The page shows it under **Operations**, **Connections**:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/tried-en-dark.webp">
    <img src="../assets/steps/tried-en-light.webp" alt="Three agent programs, Codex, Claude Code and Pi, each with its version, account and models, and a check mark for every step of the trial: starts, gets messages, uses tools, stops, ends, goes on later, remembers." width="1064">
  </picture>
</p>

## 3. No agent yet

```sh
swarm pi install
swarm key add anthropic
```

The first line brings Pi along, in a folder of its own beside the server. The second asks for the key without showing it, checks it and puts it into the keychain of the system. Give it a key with a spending limit. To walk through the workflow without any account or API key, run `swarm demo` (or set `SWARM_DEMO=1` on a temporary board to use the scripted `play` harness).

## 4. Say who does what

```sh
swarm prefer add "type == 'docs'" --first pi --why "It writes well and costs little."
swarm prefer list
```

```text
1  user  type == 'docs'  first  pi  It writes well and costs little.  0 uses  cost unknown
```

`--first` is a wish, `--only` and `--never` are rules. Without any, the server chooses the agent that is likely to do the task well at a price that is worth it, and lets a different kind of model check it.

## 5. Set limits

```sh
swarm set dayBudget '$20'
swarm harness set codex --most 2
```

`swarm set dayBudget` is a board-wide setting for administrators; when the day's money is used up, work waits until the next day and says so. On a joined colleague board, set your own daily spending limit with `swarm member budget '$20'` (clear it with `swarm member budget --off`), and control your computer's concurrency with `--most`, which sets how many agents of this program may work at once. **Operations**, **Allowances** shows how much of the allowance of each account is used, and when it begins anew; what the work has cost stands under **Statistics**.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/limits-en-dark.webp">
    <img src="../assets/steps/limits-en-light.webp" alt="Four accounts, each with its five-hour and its weekly window: how much of it is used, when it begins anew, and whether it lasts until then; one of them is used up at 17:02 at this pace. Beside each stand the buttons Set limits and Don't use it." width="100%">
  </picture>
</p>

## 6. Work with one yourself

```sh
swarm zone open piers "Names of the piers"
swarm agent start "Check the names of both piers" --zone piers --name scout
swarm attach scout
```

The first line opens a zone, a part of the work with agents of its own. The second gives an agent something to do there, outside of any request; without `--name` the server chooses a name and prints it. The third opens the agent's own interface in your terminal, with the whole conversation; when you leave it, the agent goes on. In a conversation of your own that runs already inside a registered repository folder, type `swarm enter` (or pass `--zone` outside one), and it takes part too. Every agent has a page that says what he is doing, what it has cost and what he was given; this one belongs to a larger project:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/agent-en-dark.webp">
    <img src="../assets/steps/agent-en-light.webp" alt="The page of the agent paths-t80-claude: what he does just now, his model, 34 minutes of work, tokens and cost, his output and context over that time, the task he works on, and the instructions, skills and tools he was given." width="860">
  </picture>
</p>

Next: [give a request and follow it](request.md). [Chapter 6 of the wiki](../wiki/06-agents-and-accounts.md) says how an agent is chosen and what an account can run out of.

A zone lead can use `swarm miss list --skill swarm-task` to compare task calls from sessions that opened the skill with calls from sessions that did not. Each version gets its own row. After 30 calls on each side the row shows the share right on the first attempt and its 95% interval. Task difficulty may differ between groups.
