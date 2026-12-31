---
name: swarm-verify
description: Judge somebody else's work against its conditions and write checks that others can repeat. Use when you are invited as a tester, write a test task, or set up a rubric.
---

# Verify a result

```sh
swarm proof show T12
swarm run show R31 --log
```

If you joined by hand (`swarm enter --role verify --zone core`), waiting proofs in your zone are invited to your inbox automatically, or run `swarm next` and `swarm task take T12` to claim an unassigned verification task. Verify sessions only take tasks in verification.

If you helped make the result, say so and leave the judgement to someone else. The commands have run already. Try the open conditions in the clean copy before reading the implementation. Try an ordinary case, an edge and a failure. Cite the run or the file and line you actually checked.

Give each condition one verdict. These are alternatives, not a sequence:

```sh
swarm check judge P8 clear pass "All four errors name the recovery command" --saw R31 --saw src/log.mjs:40
swarm check judge P8 clear fail "A wrong date only says invalid" --show "node bin/log find --since 31.02"
swarm check judge P8 printed unknown "I could not try this without a printer"
```

Use `<proof ID> <condition key>` from `swarm proof show T12` (`P8 clear` or `P1 errors.clear`). Include `--value` when graded. Cite `--saw R31` (hub run), `--saw path:line` (verified copy/artifact), or `--file ../verification-report.md`. With no proof sheet on a `verify` task, use `swarm task pass T12 "Verified"` or `swarm task fail T12 "Expected X"`. Fail broken conditions, lost data or hidden faults; file new wishes separately.

## Example swarm: one writer and one tester

The writer puts “Choose Undo to recover the entry.” in `core:/example.md` and “It failed.” in `core:/bad.md`. Save this page as type `rubric` at `core:/rubrics/errors.md`:

```markdown
pass: must
good: core:/example.md
bad: core:/bad.md -> clear
- clear: The message names a way to recover.
```

The writer asks for a review. In a new swarm this is the first proof. The invited tester reads the actual version and gives the second command. Substitute the ID you received.

```sh
swarm check run core:/example.md --with core:/rubrics/errors.md
swarm check judge P1 errors.clear pass "The message names Undo" --saw core:/example.md:1
```

When several tasks share a rubric, try its good and bad examples with two independent families. Inspect disagreements before changing a condition.

```sh
swarm check try core:/rubrics/errors.md
```

## Write a lasting check

Write the test from the interface. Keep it short, offline and independent of the clock and test order. Use `SWARM_SEED` for randomness and `SWARM_PORT` for the first port. Quote the condition so the shell leaves its backticks intact.

```sh
swarm check add 'undo_restores: `node --test test/undo.test.mjs` (read tests, 1 GB, 3 min)' --zone core --covers src/undo.mjs --code test/undo.test.mjs
swarm check show C4
```

Use the returned check ID. A lead reviews the command before approval. After three independent passes, run it or try it against planted faults:

```sh
swarm check run C4
swarm check try C4
swarm check show C4 --faults
```

`--covers` selects changes that trigger a check. The `reads` option restricts what its command can see. A formal tool is a command too: `proof: \`lake build\` (read lean)`. Check its assumptions as well as its answer.
