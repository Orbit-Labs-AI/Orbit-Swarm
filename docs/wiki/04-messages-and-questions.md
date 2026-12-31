# 4. Messages and questions

English | [简体中文](04-messages-and-questions.zh-CN.md) | [All chapters](../README.md#wiki)

This chapter documents message addressing, per-recipient delivery receipts, the 11 built-in message types, scheduling modifiers, human escalation rules, and the canonical JSON payload. For answering messages in the UI, see [Answer and decide](../guide/answer.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/message-en-dark.svg">
    <img src="../assets/diagrams/message-en-light.svg" alt="Cora asks seven readers how the map shall lie on the phone, as vote 13 at 10:48. The hub writes a receipt for each of them in one step. Ben has it with his next step, ada is woken at once, app-t63 gets it when its test is over. Each answers in his own time. When four of seven have chosen one file, the vote is decided, and Cora gets one message with the result. Mara’s laptop is closed; it gets the question and the result together when it opens at 14:20." width="100%">
  </picture><br>
  <em>One vote, seven recipients: receipts commit atomically; each agent wakes according to its active state.</em>
</p>

## Whom a message reaches

| Address | Resolved recipients |
| --- | --- |
| `@ben` | Agent `ben`, or its active handover successor |
| `@T12` | Author and tester of `T12`, otherwise the lead of its zone |
| `@core` | Lead of zone `core` |
| `@core/*`, `@core/verify` | Everyone in `core` and child zones, or only verifiers in `core` |
| `@mara`, `@mara/*` | Person `mara`, or all agents belonging to `mara` |
| `@lead`, `@user`, `@all` | Swarm lead, owner, or everyone outside isolated zones |

Recipients matched by multiple addresses receive one copy. The hub records a three-stage receipt per recipient:

| Receipt field | Meaning |
| --- | --- |
| `handed` | Delivered to the recipient's pipe, inbox, or offline queue |
| `read` | Marked opened or processed by the recipient |
| `replied` | Answered explicitly (the only stage that closes questions, votes, or approvals) |

## Which kind for what

All 11 built-in message types live under `types/message/`. Choose the type whose closure rule matches the coordination step:

| Type | Extra fields | Closure rule |
| --- | --- | --- |
| `note`, `result`, `notice` | — | Closed immediately; no reply required |
| `announcement` | — | Closed immediately; also delivered to agents joining later |
| `decision` | — | Closed immediately; persisted in the zone library as binding context |
| `answer` | — | Closes or advances the referenced question, vote, or approval |
| `question` | `options`, `need`, `recommend`, `because`, `propose` | Met when `need` recipients reply (default `1`) |
| `vote` | `options`, `need` | Closed when remaining votes cannot alter the outcome; ties stay undecided |
| `approval` | `subject` | Closed when required approvals arrive or a single rejection vetoes; silence never approves |
| `relay` | — | Closed after every station appends its output or times out |
| `dialogue` | `rounds` | Closed when participants mark done or `rounds` is exhausted |

```sh
swarm send vote "Which symbol should stand for a pier?" --to @core/* --set options=circle,square
swarm ask "@ben Which format does the old file use?"
swarm say "@ben,@cora The numbers are in quay:/tides.md" --at 30m
swarm thread 7
```

| Modifier | Effect |
| --- | --- |
| `--at 30m` | Schedule delayed delivery |
| `--every 1d --most 5` | Repeat on an interval up to `most` times |
| `--when "T12.state == 'done'"` | Hold delivery until the rule expression evaluates true |
| `--replaces` | Mark an earlier message superseded |
| `swarm withdraw` | Cancel a scheduled message before dispatch |

Custom message workflows are defined as a single JSON [type](../guide/types.md).

## When you are asked

Agents escalate to a human only for decisions requiring owner intent, authority, private knowledge, or result judgement. Routine coordination goes to the zone lead or is recorded as a reasoned decision.

A question addressed to a person is rejected at send time unless it supplies: what is being decided, the consequence of each option, the recommended choice, and the default on silence. Accepted decisions persist in the zone library and remain queryable via `swarm file list --zone core --type decision`.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/everywhere-en-dark.webp">
    <img src="../assets/plates/everywhere-en-light.webp" alt="Two windows for touch. Left: the messages on a tablet. Right: the page For you on a phone, with the question about the lift open and the button Send answer. Both have the places in a bar at the foot." width="100%">
  </picture><br>
  <em>Messages on a tablet alongside a human decision card on a phone.</em>
</p>

## What a message looks like inside

Canonical representation of an open vote returned by the hub (see [HTTP reference](../http.md) for send/read endpoints):

```json
{
  "id": 58, "type": "vote", "v": 1, "at": 100000, "from": "ada", "to": ["@writer"],
  "zone": "core", "thread": 58, "text": "Which?", "data": {"options":["small","fast"],"need":1},
  "wakes": true, "due": 1900000, "state": "open", "round": 1, "plan": {"since":100000,"reminded":false},
  "readers": 1, "handed": 0, "read": 0, "replied": 0, "machine": "here", "trace": "58", "ruleset": 1
}
```
