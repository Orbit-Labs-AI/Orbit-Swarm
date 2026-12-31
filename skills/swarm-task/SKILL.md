---
name: swarm-task
description: Take a task, do it, check it yourself and hand it in. Use when you work on a task of the swarm, find a fault or a new wish beside it, or cannot go on.
---
`swarm task show T12` is your order: why it is needed, what it needs and makes, the files that are yours, its open conditions and limits. Work in the folder you were given; it stands on the branch of the task.

**While you work**

```sh
swarm check run T12                              # preview your conditions on a clean copy of your current work, even before committing; costs no tester
swarm ask "@lead Please add src/text to T12. The parser needs the shared decoder."
swarm task add "Import loses the last line" --zone core --type fix --tags bug --done 'unit: `npm test -- import` → failed == 0'
swarm ask "Does the last line end with a newline?" --to @T11 --task T12
swarm task split T12 parts.md                    # it is too large after all: write its parts as a book
swarm ask "T12 needs the key of the test server; please hold or supply it" --to @here --task T12
```

- What you find beside your task is a task of its own. Add it and go on with yours.
- Commit often, with what changed and why.
- Use single quotes around a condition: in double quotes the shell runs what stands between the backticks.

**Hand in**

```sh
git add -- src/read.mjs && git commit -m "Read a line of every kind"
swarm task hand T12 "Reads all five kinds. Not checked: files above 2 GB." --learned "The old files end without a newline."
swarm next                                       # up to three pieces that fit you
swarm task take T14
```

The server runs the commands in a clean copy of your commit; what isn't committed isn't there, and you are told before. Without a line to the server the hand-in waits and goes out by itself. Then somebody else looks. If it comes back, the message names each condition that does not hold, with its figure and output. Correct the cause and not the test. After the last round the task is held and somebody thinks again.

If a condition is wrong, ask whoever submitted it to change it and explain why. Never make a check weaker so that it holds.
