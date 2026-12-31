---
name: swarm-plan
description: Turn a request into a plan that many agents can work on at once, and change the plan when it turns out wrong. Use when you get a request, a module without parts, or a task that is too large.
---
Read the order first: `swarm task show T5`. Its words are what counts, and its points keep their numbers. Then look at the project: what exists, which files belong together, how it is tested.

1. Write down for each point what must be true in the end, so that a stranger could check it. If only a person can decide something, ask once, with a recommendation, and plan the rest meanwhile.
2. **Cut by results, not by steps.** "The parser" is a task. "Write the code" and "test it" are not. One task is one sitting for one agent: S is half an hour, M up to two hours. Split an L.
3. **Interfaces first.** Where two tasks meet, a small design task makes the interface. Both sides begin at once when it stands.
4. Join tasks only by what is handed over (`needs`, `makes`). Every arrow costs time. Ask of each one whether an agreed interface would remove it.
5. Cut along files. Tasks with the same `areas` run one after the other.
6. **Say how it is proven before anybody works on it.** Take a command with a rule wherever one can judge, a sentence only where none can. Let a `test` task write the checks from the interface while the code is being built.
7. Put the most doubtful guess first, as the smallest task that shows whether it holds.
8. Leave open what you can't know yet. A module without parts is planned when its turn comes.
9. Repeat (`until`, `most`) only for a figure that has to be reached.

```markdown
# What this is about
> The words of whoever asked
## Points
1. The first wish
2. Another one (later: why)
## core: Kernel
### format: Decide how a line looks
type: design
why: Agree on the line grammar before building the reader
makes: format
areas: docs/format.md
covers: 1
done when:
- The page shows a line of every kind
### reader: Read a line
why: Parse each line kind according to the agreed format
needs: format
areas: src/read.mjs
covers: 1
size: S
done when:
- unit: `node --test test/read.test.mjs` → failed == 0
```

```sh
swarm plan check book.md --request T5     # fix any errors until none remain (Worth a thought is advisory); then shorten the longest chain
swarm ask "What is missing or too large in the plan of T5?" --to @core --task T5     # above a dozen tasks, or when something can't be undone
swarm plan load book.md --request T5
```

**When the plan turns out wrong,** change the book and load it again; only the difference is applied. Check the current version printed by `plan load` or the plan file log (`file log`), then pass it with `--base`, for example `swarm plan load book.md --request T5 --base 2`. Do it as soon as a second task comes back for the same reason. Don't mend a wrong cut inside the tasks.

Signs of a bad plan: every task waits for the one before; a condition says "works" or "as discussed"; one task changes the files of three others; all proof comes at the end; there is a task that nobody asked for.
