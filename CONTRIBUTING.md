# Changing Orbit Swarm

Thank you for wanting to. This page says how to run it from the checkout, what a change should look like, and what is checked before it is merged.

## Run it from the checkout

You need Node 26 or later and Git. There is nothing to install.

```sh
export PATH="$PWD/bin:$PATH"
export SWARM_ROOT="$(mktemp -d)"
export SWARM_PORT=4790
swarm demo
```

`SWARM_ROOT` keeps your trials away from a board that you use. `node test/trial.mjs lively` opens a made-up board with many agents; what you change in `web/` is served at once.

## Tests

```sh
node --test test/task.test.mjs
npm test
node --test test/slow/*.test.mjs
```

Run the files that belong to your change while you work, and all of them before you hand it in. Tests use no network, no real model and no waiting: the clock belongs to the test. What takes longer than two seconds lies in `test/slow`. A repaired fault gets a case that fails without the repair.

## The shape of the program

`core/` is the record and what every part uses, `modules/` the parts such as tasks and messages, `harness/` the adapters for the agents, `surface/` the command, HTTP and MCP, `web/` the page. A module declares its tables, commands and reactions; the help, the rights and the HTTP address come from that. [Writing a module](guide/module.md) has a whole example, and [chapter 1 of the wiki](docs/wiki/01-structure.md) says why it is built this way.

## What a change should look like

- One subject for each change, with a sentence on what is different for the person who uses it.
- No new dependency. No second way of doing something that is there already.
- Whatever a person reads exists in English and in Chinese.
- If a command or module changes, run `node tools/docs.mjs --installed` (which refreshes `docs/commands.md`, `docs/http.md`, `docs/errors.md` and `docs/modules.md`). If a page changes that a picture shows, take the picture again; [One look for all pictures](docs/assets/STYLE.md) says how.

Talk about larger things in an [issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues) first, so that your work isn't lost. For holes in the security, see [SECURITY](SECURITY.md).
