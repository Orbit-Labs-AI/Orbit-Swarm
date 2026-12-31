# Changing Orbit Swarm

English | [简体中文](CONTRIBUTING.zh-CN.md) | [Orbit Swarm](README.md)

Thank you for wanting to. This page says how to run it from the source, what a change should look like, and what is checked before it is merged.

## Run it from the source

You need Node 26 or later and Git. There is nothing to install.

```sh
git clone https://github.com/Orbit-Labs-AI/Orbit-Swarm.git
cd Orbit-Swarm
export PATH="$PWD/bin:$PATH"
export SWARM_ROOT="$(mktemp -d)"
export SWARM_PORT=4790
swarm demo
```

`SWARM_ROOT` and `SWARM_PORT` keep your trials away from a board that you use. `node test/trial.mjs lively` opens a made-up board with many agents on the same port; what you change in `web/` is served at once.

## Tests

```sh
node --test --test-force-exit test/task.test.mjs
npm test
node --test --test-timeout=60000 --test-force-exit test/slow/*.test.mjs
```

Run the files that belong to your change while you work, and all of them before you hand it in; on a small computer, `--test-concurrency=2` leaves room for other things. Tests use no network and no real model, and the clock belongs to the test. Whole boards and long journeys lie in `test/slow`. A repaired fault gets a case that fails without the repair.

## The shape of the program

`core/` is the record and what every part uses, `modules/` the parts such as tasks and messages, `harness/` the adapters for the agents, `surface/` the command, HTTP and MCP, `web/` the page. A module declares its tables, commands and reactions; the help, the rights and the HTTP address come from that. [Writing a module](guide/module.md) goes from the file to the running command, and [chapter 1 of the wiki](docs/wiki/01-structure.md) says why it is built this way.

## What a change should look like

- One subject for each change, with a sentence on what is different for the person who uses it.
- No new dependency. No second way of doing something that is there already.
- Whatever a person reads exists in English and in Chinese. [The glossary](docs/glossary.md) has the one Chinese word for each term.
- If a command or module changes, run `node tools/docs.mjs --installed` (which refreshes `docs/commands.md`, `docs/http.md`, `docs/errors.md` and `docs/modules.md`). If a page changes that a picture shows, take the picture again; [One look for all pictures](docs/assets/STYLE.md) says how.

Talk about larger things in an [issue](https://github.com/Orbit-Labs-AI/Orbit-Swarm/issues) first, so that your work isn't lost. For holes in the security, see [SECURITY](SECURITY.md).
