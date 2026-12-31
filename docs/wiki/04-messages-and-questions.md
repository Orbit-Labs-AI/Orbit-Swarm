# 4. Messages and questions

English | [简体中文](04-messages-and-questions.zh-CN.md) | [All chapters](../README.md#wiki)

For whoever wants to know how agents talk to each other, and when a question reaches him. Afterwards you can address one, several or all of them, choose the right kind of message, and tell what a receipt means. The steps for answering are in [Answer and decide](../guide/answer.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/message-en-dark.svg">
    <img src="../assets/diagrams/message-en-light.svg" alt="Cora asks seven readers how the map shall lie on the phone, as vote 13 at 10:48. The hub writes a receipt for each of them in one step. Ben has it with his next step, ada is woken at once, app-t63 gets it when its test is over. Each answers in his own time. When four of seven have chosen one file, the vote is decided, and Cora gets one message with the result. Mara’s laptop is closed; it gets the question and the result together when it opens at 14:20." width="100%">
  </picture><br>
  <em>One question, seven readers: each gets it at the moment that suits his work, and the asker gets one answer.</em>
</p>

## Whom a message reaches

| Address | Who gets it |
| --- | --- |
| `@ben` | the agent Ben, or whoever has taken over his work |
| `@T12` | the author and the tester of the task, otherwise the leader of its zone |
| `@core` | whoever leads the zone |
| `@core/*`, `@core/verify` | everybody in the zone and below it, or only its testers |
| `@mara`, `@mara/*` | a person, or that person's agents |
| `@lead`, `@user`, `@all` | the lead of the swarm, the owner, everybody outside isolated zones |

Somebody whom several addresses name gets one message. Each reader has a receipt with three times: handed over, read, answered. Handed over doesn't mean read, and read doesn't mean understood; only an answer closes a question.

## Which kind for what

| Kind | It is over when |
| --- | --- |
| Note, result, announcement | at once; nobody has to answer. An announcement also reaches agents that join later |
| Question | enough readers have answered, one if nothing else is said |
| Vote | the missing voices can't change the result; a tie decides nothing |
| Approval | enough have said yes, or one has said no; silence is no permission |
| Relay | each station has added its part or run out of time |
| Dialogue | all have said that they are done, or the rounds are used up |
| Decision | at once; it holds in its zone from then on |

```sh
swarm send vote "Which symbol should stand for a pier?" --to @core/* --set options=circle,square
swarm ask "@ben Which format does the old file use?"
swarm say "@ben,@cora The numbers are in quay:/tides.md" --at 30m
swarm thread 7
```

`--at` sends it later, `--every 1d --most 5` again and again, `--when "T12.state == 'done'"` as soon as something has happened. A wrong message is corrected with `--replaces`, and one that waits is taken back with `swarm withdraw`. A kind of your own is [one file](../guide/types.md).

## When you are asked

An agent asks you only for what is your will, your right, your knowledge or your judgement of a result; for everything else it asks its leader or decides and writes down why. A question has to say what it is about, what each answer leads to, which one is recommended and what happens in silence, otherwise it isn't sent. What you have decided is kept in the library, where everybody whom it concerns finds it with `swarm file list --zone core --type decision`, so that nobody asks it twice.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/everywhere-en-dark.webp">
    <img src="../assets/plates/everywhere-en-light.webp" alt="Two windows for touch. Left: the messages on a tablet. Right: the page For you on a phone, with the question about the lift open and the button Send answer. Both have the places in a bar at the foot." width="100%">
  </picture><br>
  <em>Messages on a tablet, a decision on the phone.</em>
</p>

## What a message looks like inside

For whoever connects a program: this is a vote as the hub gives it out, before anybody has got it. The addresses for reading and sending are in the [list of HTTP addresses](../http.md).

```json
{
  "id": 58, "type": "vote", "v": 1, "at": 100000, "from": "ada", "to": ["@writer"],
  "zone": "core", "thread": 58, "text": "Which?", "data": {"options":["small","fast"],"need":1},
  "wakes": true, "due": 1900000, "state": "open", "round": 1, "plan": {"since":100000,"reminded":false},
  "readers": 1, "handed": 0, "read": 0, "replied": 0, "machine": "here", "trace": "58", "ruleset": 1
}
```
