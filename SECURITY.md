# Reporting a hole

English | [简体中文](SECURITY.zh-CN.md) | [Orbit Swarm](README.md)

Please don't write about a hole in the security in an issue, where everybody can read it. Report it to us alone: on the page of this repository, choose **Security**, then **Report a vulnerability**. GitHub opens a private conversation in which we can look at it together and prepare the repair.

It helps us most to know

- which version you have (`swarm version`) and on which system,
- what somebody could do with it, and what rights he needs for that,
- the steps that show it, on a board of `swarm demo` if possible, without real keys or texts.

Repairs are made for the newest release. We name you in the release text, unless you prefer that we don't.

What we count as a hole: seeing, changing or sending something without the right to it, getting out of the walls around an agent, getting at a key, or an installer or update that accepts what isn't signed by us. That guard misses an attempt to mislead an agent is known and described in [chapter 9 of the wiki](docs/wiki/09-safety-and-privacy.md); tell us about it in an ordinary issue, and we add it to the samples.
