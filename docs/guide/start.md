# The first ten minutes

English | [简体中文](start.zh-CN.md) | [All tutorials](../README.md#tutorials)

For whoever has just found Orbit Swarm. Afterwards you have seen a swarm at work, answered one of its questions, and know what your own project needs. You need no account for it.

## 1. Install

```sh
curl -fsSL https://github.com/Orbit-Labs-AI/Orbit-Swarm/releases/latest/download/install.sh | sh
```

If the last lines say that `~/.local/bin` isn't on your `PATH`, run the line that stands there. `swarm version` then answers with the version. To run it from a checkout instead, you need Node 26 or later; the command is `bin/swarm`.

## 2. Look at a swarm

```sh
swarm demo
```

```text
Orbit Swarm · Harbour map: http://127.0.0.1:54321/enter#…
Watch in terminal: SWARM_HOME="…" SWARM_ROOT="…" swarm top
Step into an agent: SWARM_HOME="…" SWARM_ROOT="…" swarm attach ada
No keys or accounts. Press Ctrl-C to stop the example and remove its temporary board.
```

Your browser opens the board on a free port. Scripted agents play a story of about four minutes on it: they draw a map of a harbour, write down ferry times and look after a guided walk. Only their words are written beforehand. The board, the Git repository, the tests and the merges are real.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/began-en-dark.webp">
    <img src="../assets/steps/began-en-light.webp" alt="The Overview of the example with its four zones, Harbour walk, Map, Ferry timetable and Atlas, as galaxies. Tasks in progress are blue, finished ones gold; a red number stands beside For you, and the band of time runs below the sky, with the button that plays it." width="100%">
  </picture>
</p>

The **Overview** shows the tasks as stars. A task is blue while somebody works on it and gold when it is done; the small lights around it are the agents. Every zone, which is a part of the project, is a galaxy, and its form says how the work in it hangs together: an arm for each line of work that goes on beside the others, a ring for a module that goes in rounds or in which much goes on at once, a loose handful while there are only a few tasks. The question mark below the sky explains every sign. Click on a star to bring it nearer, and once more to open it. The band below the sky is time: drag it back to see how things came to be as they are.

If you prefer the terminal, the second line opens the same board there, and the third takes you into the conversation of an agent.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/plates/terminal-en-dark.webp">
    <img src="../assets/plates/terminal-en-light.webp" alt="Three windows. Above: swarm top with the agents at work, each with its task, its model, how long it has worked, its context and its cost; below them the chosen one with its last steps, and what waits for the person. Lower left: the command swarm task show T23 with its answer. Lower right: the same task on the page, done after one return, 36 of 36 checks passed." width="100%">
  </picture><br>
  <em>The same swarm from the terminal.</em>
</p>

## 3. Answer a question

After a few seconds a red number stands beside **For you**. Two things wait there. Ada asks for permission to publish the guide for step-free boarding. Pilot wants to know where the walk in the afternoon starts, at Bay or at Cove, with what each choice gives and costs and Bay recommended. Answer both: allow Ada's request once, and choose one of Pilot's options or write an answer of your own.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/waits-en-dark.webp">
    <img src="../assets/steps/waits-en-light.webp" alt="The page For you with two things that wait: Ada asks whether she may publish the step-free boarding directions, and the question where the afternoon walk should start, Bay or Cove, is open, with two choices, “Start at Bay” (recommended) and “Start at Cove”, and the button Send answer." width="804">
  </picture>
</p>

Pilot goes on at once. Under **Library** you find what he has written from your answer:

```text
Afternoon walk: meet at Bay. Follow the rail to the water.
```

## 4. See a test fail

Open **Tasks** and choose “Double the scale”. In its first round the author added the new scale instead of multiplying by it. The test found that, and the task went back to him. Its output stands under **Operations**, **Test runs**:

```text
AssertionError [ERR_ASSERTION]: Three grid squares must span three map units.

5 !== 6
```

In the second round the test passes, another agent reads the change, and it is merged together with “Label the piers”. The page of the task keeps the whole story:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/failed-en-dark.webp">
    <img src="../assets/steps/failed-en-light.webp" alt="How the task Double the scale went, line by line with the time: built, sent back because the unit test failed, reworked by multiplying instead of adding, and passed." width="513">
  </picture>
</p>

When you have seen enough, press Ctrl-C in the terminal; the board and its folder are gone.

## 5. Your own project

```sh
swarm
```

```text
Orbit Swarm is running in the background.
Open the board (one-time link): http://127.0.0.1:4724/enter#…
Open a fresh link anytime: swarm open   ·   Stop the server: swarm down

Four ways to begin:
  1. Connect existing Claude Code / Codex:  swarm connect
  2. Install built-in Pi with an API key:   swarm pi install && swarm key add anthropic
  3. Try with zero accounts or keys:        swarm demo
  4. Join a teammate's server:              swarm join swarm1-...
```

This is your own board, empty and yours alone; it stays when you close the terminal. Open the printed link to sign in, or run `swarm open` whenever you want a fresh sign-in link. On a release installation, this first run also prints a one-time notice that anonymous daily usage and fault counts are on (waiting at least 24 hours before the first report leaves; inspect with `swarm telemetry show` or turn off at once with `swarm telemetry off`, `DO_NOT_TRACK=1` or `SWARM_TELEMETRY=0`). [Connect your agents](connect.md) comes next, then [Give a request and follow it](request.md). `swarm down` ends the server, `swarm up` starts it again.

If one of these steps doesn't work, `swarm doctor` says why.
