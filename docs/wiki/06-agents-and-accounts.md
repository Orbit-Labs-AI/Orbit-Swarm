# 6. Agents and accounts

English | [简体中文](06-agents-and-accounts.zh-CN.md) | [All chapters](../README.md#wiki)

For whoever pays for the agents. Afterwards you know how the server chooses who does a task, what an account can run out of, and where to set the limits. How to connect an agent is in [Connect your agents](../guide/connect.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/figures-en-dark.webp">
    <img src="../assets/plates/figures-en-light.webp" alt="Three windows. Above: 67 finished tasks over one day. Lower left: the module A route within 200 ms after two rounds, 410 and then 230 milliseconds against a dashed target line, with the time and cost of each round. Lower right: the agents at work over the day, split by model." width="100%">
  </picture><br>
  <em>How far the work is, what it costs, and whether a target comes closer.</em>
</p>

## Who gets a task

For every task that is ready the server compares the agents that may do it: how well a model has done this kind of work so far, what an attempt is likely to cost, how much is left of the account, and whether the computer has room. A task waits rather than go to an agent that isn't allowed to do it, and its page says for whom it waits.

```sh
swarm dispatch show T34
swarm prefer add "type == 'docs'" --only pi --why "The guide is written in one voice."
swarm prefer list
```

Rules can look at the type, the zone, the tags and the priority of a task. The one who checks is never the one who built, and is of another make if you have one.

## When work stops moving

When an agent repeats the same call and gets the same result without changing a file, the server asks the agent what is blocking it. This needs no model.

Edits outside the task or unusually high time and cost are less conclusive. If the task permits it and the budget covers it, the server can ask a model through a connected harness on the same machine. The model gets a screened, masked excerpt, no tools and no access to the checkout. The task pays for the check. An uncertain answer leaves the agent alone. If the model confirms a detour, the agent gets a reminder first. Three failed checks pause further questions to that model until the harness is checked again.

## What an account runs out of

A subscription has a window of some hours and one of a week; an API key has money. The server reads what the program reports, shows it under **Operations**, and stops handing out work before a window is empty, so that something is left for you. When it is empty, the tasks go to other agents or wait until the time the provider named. An agent that is in the middle of a task keeps its conversation.

## Limits

```sh
swarm set dayBudget '$20'
swarm harness set codex --most 2
swarm task set T12 --line 'budget: $3'
swarm price list
swarm stats show usage --by zone
```

There is a limit for the day, for a task, for a group and for each agent together with all its helpers. Each new agent session starts with the default `ceiling` setting — `$20`, `300` turns, and `8` hours of active working time (idle waits and laptop sleep are not charged; inspect with `swarm setting list ceiling`). At 80 percent its leader hears of it; at 100 percent the session and its active task pause and a notice appears under **For you**. Double the ceiling and continue with `swarm agent go NAME --more 2`, or end it with `swarm agent close NAME`. Prices come from the lists of the providers; where one is missing, the figures say “unknown” and don't guess. With a subscription, the amount shows what the same work would cost through the API.

## What an agent may do

| `--trust` | Without asking it may |
| --- | --- |
| `look` | read, and change nothing |
| `work`, the usual one | change files in its own checkout; it asks before anything else |
| `all` | everything the program allows |

```sh
swarm harness set pi --trust look
swarm agent set ada --effort high
swarm agent hold ada --why "Let us talk first"
swarm agent go ada --say "Go on with the west pier"
```

A helper never gets more than the agent that called it. Agents call helpers of another make when they are better at something; the result comes back to them as a message.

## Which programs

Claude Code, Codex and Pi have adapters of their own. Antigravity, Gemini CLI, OpenCode, DeepSeek Harness, goose, Qwen Code, Kimi and GitHub Copilot CLI are reached through the Agent Client Protocol. What has been tried, and when, stands in the [README](../../README.md#which-agents). `swarm harness add FILE` takes the description of another one.
