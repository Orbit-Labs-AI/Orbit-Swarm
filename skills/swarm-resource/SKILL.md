---
name: swarm-resource
description: Explain a wait, reserve a run or lend capacity. Use when work cannot start or a person wants to choose a machine, account or model.
---

# Places to run work

Start with `swarm dispatch show T14`. Read the task's limits before changing anything. An account waiting for a reset can become available again. If no machine has the required capability, tell the lead what is missing. Do not remove another person's limit.

Use `swarm resource list --free` to find a machine. On one named studio, `swarm resource show studio` shows capacity and queued work. Check `swarm lease list --state held` before starting another large job. Returned memory and daily spending have different limits.

Run builds, tests and browsers through the queue. For example, `swarm run --cores 2 --memory 4 --minutes 10 -- npm test` asks for two cores and four GiB for up to ten minutes. Pass separate arguments after the separator. Only a single command string is interpreted by the shell. Stop any services you started before handing in the task.

A helper can work while you wait. Give it a concrete job with `swarm agent start "Review the test results" --wait`. A waiting agent can release its account slot and still hold memory.

People can use `swarm prefer list` to inspect assignment rules. A zone lead can explain a restriction with `swarm prefer add "'bug' in tags" --only opus --zone core --why "Review recent fixes"`. A task's explicit model takes precedence.

Only the owner at the machine can lend it. For example, `swarm share add studio core --most cores=4,memory=8` lends capacity to core, not an account. Check `swarm share list` and use `swarm share drop studio core` to stop new loans.

Before maintenance, announce the time with `swarm resource off studio --at 22:00 --for 1h`. Wait for the resource to empty before switching it off. Use `swarm resource on studio` if maintenance ends early.
