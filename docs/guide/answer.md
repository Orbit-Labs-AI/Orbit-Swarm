# Answer and decide

English | [简体中文](answer.zh-CN.md) | [All tutorials](../README.md)

This tutorial covers every human-in-the-loop control in Orbit Swarm: answering questions, approving or refusing elevated commands, deferring or delegating notices, messaging agents directly, halting work, and configuring quiet hours. Every step runs directly on `swarm demo`.

| Item | Details |
| --- | --- |
| Time | ~10 minutes |
| Prerequisites | A running board with active agents (such as `swarm demo`) |
| Previous / Next | [Give a request and follow it](request.md) / [Invite a colleague](invite.md) |

## 1. List pending notices

Open **For you** in the web UI, or list open notices in the terminal:

```sh
swarm notice list
```

Expected output:

```text
1  open  ada requests permission: Publish the step-free boarding guide  hub  14:12
2  open  Where should the afternoon walk start, Bay or Cove?  pilot  14:12
```

Items blocking the most downstream work sort to the top. Because agents resolve routine questions among themselves first, only decisions requiring human authority surface here.

## 2. Answer a question

Select a proposed option or enter a custom reply, then submit:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/chosen-en-dark.webp">
    <img src="../assets/steps/chosen-en-light.webp" alt="The question what the map shows when the lift at Cove stands still, with three answers and what each of them means, the recommended one chosen, a field for a word of one's own, and the two tasks that wait for it." width="804">
  </picture>
</p>

The hint beneath the buttons specifies the timeout behavior (some questions fall back to the recommended option; others wait indefinitely). In the terminal, `swarm inbox` prints the message ID required to reply:

```text
[#7] from pilot, question: "Where should the afternoon walk start, Bay or Cove?"
(swarm answer 7 "…")
```

```sh
swarm answer 7 "Start at Bay"
```

Pilot receives the reply immediately and continues execution.

> **Under the hood:** When a notice type requires passkey verification (`proof: touch`), run `swarm open N12` (substituting your notice ID) locally or open the signed-in HTTPS page. The browser registers a WebAuthn passkey for that origin on first use, then binds your assertion directly to the settlement request. Changing the choice, origin, or notice revision invalidates the assertion; cancelling submits nothing.

## 3. Approve or refuse an elevated action

When an agent requests an action beyond its granted scope, execution pauses until you inspect the exact command string. Approve and refuse buttons have equal size and neither is pre-selected:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/allowed-en-dark.webp">
    <img src="../assets/steps/allowed-en-light.webp" alt="An agent asks whether it may run npm install pmtiles@4; the command, folder, effect and scope are shown word for word, with the buttons Allow once, Allow for this session and Don't allow it." width="804">
  </picture>
</p>

From the terminal:

```sh
swarm agent asks
swarm agent allow ada --ask 1:1
```

Expected output:

```text
name: ada
ask: 1:1
choice: once
```

This grants a single-use approval bound to that exact command. Run `swarm agent refuse ada --ask 1:1` to deny it. Unanswered permission requests default to refusal.

## 4. Defer, delegate, or redirect a notice

| Button | Behavior |
| --- | --- |
| You decide | Instructs the agent to adopt its recommended option (or a better one) and record the choice |
| Ask back | Sends a follow-up question to the requester and returns the thread once answered |
| Later | Snoozes the notice until the selected time |
| Pass on | Reassigns the notice to another person |
| Not for me | Routes the notice to the zone lead; after two in a week, the zone lead filters which similar questions escalate to you |

In an interactive local terminal, running `swarm notice show N2` marks the notice read so you can settle it immediately:

```sh
swarm notice show N2
swarm settle N2 --yours
```

## 5. Send messages to agents and zones

Press `M` in the web UI, or send from the terminal. `ask` wakes recipients and stays open until answered; `say` delivers without blocking:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/written-en-dark.webp">
    <img src="../assets/steps/written-en-light.webp" alt="The form for a message: the kind Question is chosen, with a sentence saying what it does; the reader is @pilot, the text asks when the way at both piers can be tried on a phone, and it ends with one answer, at the latest in a day." width="788">
  </picture>
</p>

```sh
swarm ask "@pilot When does the walk begin?"
swarm say "@quay/* The walk is on Saturday."
```

Expected output:

```text
#14 to @pilot, 1 readers, open
#16 to @quay/*, 7 readers, done
```

## 6. Halt and resume work

Pause a single zone (or person, agent, or task), then lift the halt:

```sh
swarm halt quay --why "The ferry office changes its times"
swarm halt quay --off
```

Expected output:

```text
halt #1 on zone/quay
lifted 1 halt(s)
```

> **Under the hood:** Running `swarm halt` with no target (or clicking the halt button on any page) stops the entire board immediately by writing a durable halt marker. Active agents finish or freeze their current step cleanly, no new work starts, and nothing lands while halted.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/stopped-en-dark.webp">
    <img src="../assets/steps/stopped-en-light.webp" alt="The window Stop everything. It says that nobody begins anything new, running steps end or freeze and nothing lands, asks why, and offers to freeze the step under way as well." width="584">
  </picture>
</p>

## 7. Configure quiet hours and delegation

Restrict notifications to urgent items during quiet hours, and delegate decisions while away:

```sh
swarm bell set --calls urgent --quiet 22:30-08:00
swarm away on --ends 2027-01-04T09:00 --to mara --may decide
```

In the web UI, under **For you**, open **When it calls you** to edit the same alert policy:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/called-en-dark.webp">
    <img src="../assets/steps/called-en-light.webp" alt="The window When it calls you: on this device only what is urgent, quiet hours from 22:30 to 08:00, and a tick for showing the title of the first thing." width="584">
  </picture>
</p>

Delegation requires an invited [colleague](invite.md) on the board. When you return, a summary banner above **For you** lists every decision taken during your absence.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `settle` refused as unread | Terminal settlement requires reading the notice first | Run `swarm notice show <id>` before `swarm settle` |
| Browser prompts for passkey on settle | Notice type specifies `proof: touch` | Complete WebAuthn verification via `swarm open <id>` or HTTPS |
| Agent stays paused after approval | Board or zone halt is still active | Run `swarm halt <target> --off` to lift active halts |

## Next steps

- **Previous / Next:** [Give a request and follow it](request.md) / [Invite a colleague](invite.md).
- **Architecture:** [Chapter 4: Messages and questions](../wiki/04-messages-and-questions.md) explains message kinds, delivery routing, and escalation.
- **CLI reference:** [Commands](../commands.md).
