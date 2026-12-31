# Write a type of your own

English | [简体中文](types.zh-CN.md) | [All tutorials](../README.md#tutorials)

For whoever writes the same kind of message, task or note again and again. Afterwards the board knows your kind: it has a form, a command and a list, and refuses one in which something is missing. You need no programming. The example runs on the board of `swarm demo`.

## 1. Look for a kind that is close to it

```sh
swarm type list --board message
swarm type show message/relay
```

```text
message/relay@1  Relay
Goes along a route. Each station reads everything before it and adds its part; the whole returns to the sender.
A question reaches all readers at once. A relay builds one text, in order.
```

A type of your own always comes from one that is there, takes over its rules and can only make them stricter. Tasks, notes and checks have types as well: `--board task`, `--board context`, `--board check`. On the page you find them in the **Library** under **Types and tags**:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/kinds-en-dark.webp">
    <img src="../assets/steps/kinds-en-light.webp" alt="Four of the eleven kinds of messages, question, relay, result and vote: each says what it is for, how it differs from its neighbour, and how often it has been used." width="868">
  </picture>
</p>

## 2. Write the file

Suppose the people at the harbour often describe a walk together. A relay is close, but it lets one forget where the walk begins. Save this as `walk.json`:

```json
{
  "board": "message", "id": "walk", "base": "relay", "title": "Walk", "zh": "走一遍",
  "about": "Everybody at the harbour adds the landmark where he stands and passes the way on.",
  "differs": "A relay takes any text. A walk needs the pier it begins at, and nobody waits longer than an hour.",
  "fields": { "from": { "type": "text", "must": true, "zh": "起点", "about": "the pier where the walk begins" } },
  "rules": { "due": "1h" }
}
```

`about` says what it is, `differs` how it differs from its neighbour; both are read by the agents when they choose. `fields` are the questions that the form asks, `rules` the settings that hold unless somebody says otherwise.

## 3. Add it to the board

```sh
swarm type add walk.json
```

```text
message/walk  valid
```

It is checked before it counts. A field that is misspelled, or a rule looser than that of the relay, is refused with the place where it stands. The server doesn't have to be restarted. With `--zone quay` it holds only in that part of the project, for messages written with the command.

## 4. Use it

```sh
swarm send walk "From Bay to the market" --set "from=Bay" --to @ben,@cora --zone quay
```

```text
#4 to @ben, @cora, 1 readers, open
```

One reader, because a relay goes to the next only when the first has added his part. Leave out the pier, and it isn't sent:

```text
a walk needs from: --set from=…
```

On the page, open **Write a message**: the kind stands there under **Your own**, with a field for the pier:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/own-en-dark.webp">
    <img src="../assets/steps/own-en-light.webp" alt="The form for a message of the kind Walk: what it is for, the fields for the readers and the text, and the field From, which comes from the file." width="100%">
  </picture>
</p>

## 5. Give it up again

```sh
swarm type drop message/walk "The walks are over"
```

No new ones can be written. Those that exist stay as they are, with the rules under which they began.

More examples lie in [examples/types](../../examples/types), among them an approval for a release and a task that is repeated until a figure is reached. [Chapter 10 of the wiki](../wiki/10-types-modules-scripts.md) explains rules, commands and scripts.
