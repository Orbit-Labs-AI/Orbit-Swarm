# 6. Agents and accounts

English | [简体中文](06-agents-and-accounts.zh-CN.md) | [All chapters](../README.md#wiki)

This chapter explains how the dispatcher assigns tasks to sessions, detects stalled or off-track runs, enforces subscription quotas and spending ceilings, scopes agent permissions, and connects native and ACP harnesses. For setup steps, see [Connect your agents](../guide/connect.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/figures-en-dark.webp">
    <img src="../assets/plates/figures-en-light.webp" alt="Three windows. Above: 67 finished tasks over one day. Lower left: the module A route within 200 ms after two rounds, 410 and then 230 milliseconds against a dashed target line, with the time and cost of each round. Lower right: the agents at work over the day, split by model." width="100%">
  </picture><br>
  <em>Throughput, cost per round, and target convergence across connected models.</em>
</p>

## Who gets a task

For each `ready` task, `dispatch` filters eligible agents and ranks them across four signals: historical pass rate on comparable work, estimated cost, remaining account quota, and available machine capacity. A task stays queued rather than running on a disallowed model, and its page shows the exact blocking reason.

```sh
swarm dispatch show T34
swarm prefer add "type == 'docs'" --only pi --why "The guide is written in one voice."
swarm prefer list
```

Preference rules match against task type, zone, tags, and priority. Verification independence is enforced automatically: a task's reviewer is never its author, and uses a different model family whenever one is available.

## When work stops moving

The hub separates deterministic stall detection from optional model-assisted detour checks:

| Signal | Mechanism | Action |
| --- | --- | --- |
| Repeated identical call/output without file edits | Deterministic rule (zero model tokens) | Prompts the agent to report what blocks progress |
| Out-of-scope edits or anomalous time/cost | Screened, masked excerpt sent to a connected harness with no tools or checkout access (billed to the task) | Ignores uncertain replies; sends a reminder on confirmed detour; pauses further checks to that model after 3 failed checks |

## What an account runs out of

Subscription accounts track both short-horizon and weekly quota windows; API keys track monetary budgets. The hub monitors reported usage in **Operations** and pauses new dispatch before a window hits zero, leaving headroom for interactive work. Active sessions keep their conversation state and wait or let new tasks route to other accounts.

## Limits

```sh
swarm set dayBudget '$20'
swarm harness set codex --most 2
swarm task set T12 --line 'budget: $3'
swarm price list
swarm stats show usage --by zone
```

Limits compose from board level down to an individual session tree (including all helper sub-sessions):

| Limit scope | Default / setting | Effect when reached |
| --- | --- | --- |
| Daily board spend | `dayBudget` | Stops dispatching new paid work for the day |
| Harness concurrency | `--most N` per harness | Queues additional sessions on that harness |
| Task budget | `budget:` line on task | Moves task to `held` pending human approval |
| Session `ceiling` | `$20`, `300` turns, `8` active hours (idle and sleep excluded) | Warns leader at 80%; pauses session and active task at 100% with a notice under **For you** |

Inspect defaults via `swarm setting list ceiling`. Double a paused session's ceiling and resume with `swarm agent go NAME --more 2`, or stop it with `swarm agent close NAME`. Unknown provider prices are reported as unknown instead of estimated; subscription runs report equivalent API spend.

## What an agent may do

| `--trust` level | Allowed without asking |
| --- | --- |
| `look` | Read-only inspection; no file edits |
| `work` (default) | Edit files inside its own task worktree; asks before anything else |
| `all` | Everything permitted by the underlying harness |

```sh
swarm harness set pi --trust look
swarm agent set ada --effort high
swarm agent hold ada --why "Let us talk first"
swarm agent go ada --say "Go on with the west pier"
```

Delegated helpers can never exceed the trust level of the calling agent. Helper outputs return to the caller as messages.

## Which programs

Built-in adapters live under `harness/` (with `play` reserved for deterministic tests and `gemini` deprecated in favor of `agy`):

| Integration | Harnesses |
| --- | --- |
| Native adapters | Claude Code (`claude`), Codex (`codex`), Pi (`pi`) |
| Agent Client Protocol (ACP) | Antigravity (`agy`), DeepSeek Harness (`dsh`), OpenCode (`opencode`), GitHub Copilot CLI (`copilot`), Qwen Code (`qwen`), Kimi (`kimi`), goose (`goose`) |

Verification status and dates are recorded in the [README](../../README.md). Register additional harnesses with `swarm harness add FILE`.
