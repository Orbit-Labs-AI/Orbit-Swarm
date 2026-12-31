# 3. Checks and merging

English | [简体中文](03-checks-and-landing.zh-CN.md) | [All chapters](../README.md#wiki)

For whoever asks how he can rely on “done”. Afterwards you know what a proof consists of, how to add a check of your own, and how a merged change is undone.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/proof-en-dark.svg">
    <img src="../assets/diagrams/proof-en-light.svg" alt="Above: the check node --test ferry is new. Somebody allows it to run, and it has to pass three times in a row on the same state; only then it counts and guards the folder ferry. Small faults planted in the code show how much it notices: it finds 9 of 10. Below: the work of ferry-t23-claude is joined with today’s main line in an empty folder, the check runs there with 36 tests, and an agent of another model judges what no command can. Together they are the proof: which state, which check, which run, whose word. If one file changes, it is void. A test that fails sends the work back with its reason." width="100%">
  </picture><br>
  <em>A check has to prove itself before it may prove anything else.</em>
</p>

## What a proof is

A task is done when each of its conditions has a passed verdict for exactly the state that was handed in. A condition is either a command or a sentence. The command runs on a clean copy, never in the author's folder. The sentence is judged by an agent that had no part in the work, if possible by a model of another make, and it has to say what it saw and where:

```sh
swarm proof show T32
```

```text
P6  met  task/T32  round 2
unit: node unit.mjs
  pass  hub  R5
clear: A reader can tell how distances are converted.
  pass  core-t32-play-2  Three grid squares now span six map units; the multiplier reads directly as the scale.  map.mjs:2
```

A missing verdict isn't a passed one. If you accept something although a condition fails, that is written down with your reason, and it doesn't turn into a success.

## Add a check

```sh
swarm check add 'unit: `npm test` → failed == 0 (read tests)' --zone harbour --covers src/
swarm check allow C1
swarm check list
```

```text
C1  unit  on  land  harbour
```

A new check stays `new` until it passes three times in a row on the same state, because a test that fails at random hides the one that fails for a reason; once those three runs pass, it turns `on`. `swarm check try C1` plants small faults in the source files listed by `--covers` and tells how many of them the check notices (inspect results with `swarm check show C1 --faults`). The word in brackets says how the output is read: ordinary test output, JUnit, JSON, coverage, or the answer of Lean, TLA+, Dafny and SMT provers.

## Run something heavy

```sh
swarm run --minutes 5 --memory 4 -- npm test
swarm run list
```

```text
R4  failed  core  1 s
R3  passed  core  3 s
```

A run takes a place on the machine with the limits you name, waits when there is none, and is ended when it goes beyond them. So twenty agents don't start twenty test suites at once.

## How changes are merged

Tasks that have passed wait in a line. The server joins up to eight of them with the newest main line in an empty folder, runs the checks on the joined result, and only then moves the main line. If the group fails, it finds the task that doesn't fit and returns that one alone. The result lies in your repository as `refs/swarm/main`, or on GitHub as pull requests, as you set it for the zone:

```sh
swarm repo set harbour --path ~/code/harbour --base main --remote owner/harbour --pulls open
swarm repo show --zone harbour
```

To talk to GitHub, store a personal access token as secret `github` and allow the repository to use it (classic `repo` scope, or fine-grained: `Contents` Read and write, `Pull requests` Read and write, `Issues` Read and write, `Checks` and `Commit statuses` Read-only, plus `Administration` Read-only for protected branches):

```sh
swarm key add github --unchecked
swarm secret allow github --zone harbour --for repo/harbour/default/github
```

A task can also ask that a pull request is approved or that the checks of GitHub are green: `swarm task set T12 --line 'before: ci and approved >= 1'`.

## Undo a change

```sh
swarm repo revert T32 "The old scale was right after all"
```

This makes a change that undoes the first one, and it goes through the same checks. History isn't rewritten.
