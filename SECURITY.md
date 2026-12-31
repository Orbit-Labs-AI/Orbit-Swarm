# Security Policy

English | [简体中文](SECURITY.zh-CN.md) | [Orbit Swarm](README.md)

## Reporting a vulnerability

Do not disclose security vulnerabilities in public GitHub issues. Report them privately: open this repository on GitHub, select **Security**, then select **Report a vulnerability**. That opens a private advisory thread where maintainers can reproduce, coordinate, and ship a fix.

Include the following so we can verify quickly:

- Installed version (`swarm version`), operating system, and architecture.
- Impact and the minimum privileges an attacker requires.
- Minimal reproduction steps, preferably on `swarm demo`, with no real keys, tokens, or private data.

## Scope

| Category | Handling |
| --- | --- |
| Unauthorized read, write, or send across zones or members | Private advisory (in scope) |
| Escaping the OS sandbox around an agent or test run | Private advisory (in scope) |
| Exposing stored keys, credentials, or session tokens | Private advisory (in scope) |
| Installer or updater accepting unsigned or tampered artifacts | Private advisory (in scope) |
| Prompt-injection patterns missed by `guard` | Ordinary GitHub issue (known limit; added to sample corpus) |

The known limitations of `guard` and the full threat model are documented in [Chapter 9 of the wiki](docs/wiki/09-safety-and-privacy.md).

## Supported versions and credit

Security fixes target the latest release. Reporters are credited in the release notes unless they prefer to remain anonymous.
