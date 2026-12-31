# Answer and decide

English | [简体中文](answer.zh-CN.md) | [All tutorials](../README.md#tutorials)

For whoever has agents at work. Afterwards you know where their questions wait, how to answer, hand back or put off one, and how to stop everything. You can try each step on the board of `swarm demo`; the examples come from there.

## 1. See what waits

On the page, open **For you**. In the terminal:

```sh
swarm notice list
```

```text
1  open  ada requests permission: Publish the step-free boarding guide  hub  14:12
2  open  Where should the afternoon walk start, Bay or Cove?  pilot  14:12
```

What holds up most stands first. Agents ask each other before they ask you, so this list stays short.

## 2. Answer a question

Choose an answer or write one of your own, and send it.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/chosen-en-dark.webp">
    <img src="../assets/steps/chosen-en-light.webp" alt="The question what the map shows when the lift at Cove stands still, with three answers and what each of them means, the recommended one chosen, a field for a word of one's own, and the two tasks that wait for it." width="804">
  </picture>
</p>

The line below the buttons says what happens if you don't answer: some questions are then decided as recommended, others wait. In the terminal, `swarm inbox` shows a question with the number by which you answer it:

```text
[#7] from pilot, question: "Where should the afternoon walk start, Bay or Cove?"
(swarm answer 7 "…")
```

```sh
swarm answer 7 "Start at Bay"
```

Pilot gets the answer as a message and goes on.

If a notice type requires a passkey (`proof: touch`), run `swarm open N12` locally with your notice number, or use the public HTTPS page where you are signed in. The browser registers a passkey for your account at that address on first use, then asks you to confirm this answer. A changed choice, another page or a new revision requires fresh confirmation. Cancelling sends no answer.

## 3. Allow something, or not

An agent that wants to run something beyond its rights stands still until you have seen the exact command. Yes and no have buttons of the same size, and neither is chosen beforehand.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/allowed-en-dark.webp">
    <img src="../assets/steps/allowed-en-light.webp" alt="An agent asks whether it may run npm install pmtiles@4; the command, folder, effect and scope are shown word for word, with the buttons Allow once, Allow for this session and Don't allow it." width="804">
  </picture>
</p>

In the terminal:

```sh
swarm agent asks
swarm agent allow ada --ask 1:1
```

```text
name: ada
ask: 1:1
choice: once
```

This holds once, for this command. `swarm agent refuse ada --ask 1:1` says no. Nobody answering counts as no.

## 4. Not now, or not you

| Button | What it does |
| --- | --- |
| You decide | The agent takes what it recommended, or something better, and says which |
| Ask back | Your question goes to the asker, and his comes back with the answer |
| Later | It comes back at the time you choose |
| Pass on | Somebody else gets it |
| Not for me | Whoever leads that zone settles it. After the second one in a week, he decides which of its questions still reach you |

In an interactive local terminal, reading a notice with `swarm notice show N2` counts as having read it, so you can settle it right away:

```sh
swarm notice show N2
swarm settle N2 --yours
```

## 5. Say something yourself

Press M on the page, or write in the terminal. `ask` wakes the reader and stays open until he answers, `say` can wait.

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

```text
#14 to @pilot, 1 readers, open
#16 to @quay/*, 7 readers, done
```

## 6. Stop, and go on

```sh
swarm halt quay --why "The ferry office changes its times"
swarm halt quay --off
```

```text
halt #1 on zone/quay
lifted 1 halt(s)
```

`quay` is a part of the project; a person, an agent or a task can stand there as well. `swarm halt` alone stops everything, as does the button on every page. Agents finish the step they are in, and nothing they have done is lost.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/stopped-en-dark.webp">
    <img src="../assets/steps/stopped-en-light.webp" alt="The window Stop everything. It says that nobody begins anything new, running steps end or freeze and nothing lands, asks why, and offers to freeze the step under way as well." width="584">
  </picture>
</p>

## 7. When you are away

```sh
swarm bell set --calls urgent --quiet 22:30-08:00
swarm away on --ends 2027-01-04T09:00 --to mara --may decide
```

The first line lets only urgent things call you, and at night, too, nothing else. On the page, under **For you**, **When it calls you** opens the same:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/called-en-dark.webp">
    <img src="../assets/steps/called-en-light.webp" alt="The window When it calls you: on this device only what is urgent, quiet hours from 22:30 to 08:00, and a tick for showing the title of the first thing." width="584">
  </picture>
</p>

The second line lets somebody else answer until Monday; it needs a [colleague](invite.md) on the board. When you come back, a band above **For you** says what was decided without you.

[Chapter 4 of the wiki](../wiki/04-messages-and-questions.md) explains the kinds of messages and how one reaches its readers.
