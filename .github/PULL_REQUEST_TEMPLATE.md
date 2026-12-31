## Summary

- **What changes for users:** <!-- One concise sentence -->
- **Related issue / RFC:** <!-- e.g. Fixes #123 or RFC #456 -->

## Design and contract impact

- [ ] No CLI, HTTP, MCP, error-code, or schema contract change
- [ ] Updated module declarations and regenerated reference docs (`node tools/docs.mjs --installed`)
- [ ] Updated `docs/reference/features.json` and regenerated feature tables (`node tools/features.mjs`)
- [ ] Breaking change, protocol bump, or migration plan approved in an issue/RFC (explain below)

## Verification run

Paste the commands you ran and their pass summary (no local paths, keys, or private names):

- [ ] Targeted tests: `node --test --test-force-exit test/<name>.test.mjs`
- [ ] Full quick suite: `npm test` (and `test/slow/*.test.mjs` if affected)
- [ ] Docs & registry checks: `node tools/docs.mjs --check && node tools/features.mjs --check`
- [ ] Docs test suite: `node --test test/docs.test.mjs test/doc-labels.test.mjs test/features-doc.test.mjs`
- [ ] Guard commit gate: `node tools/check-guard-commit.mjs`

## Security and anti-poisoning checklist

- [ ] Zero new runtime or dev npm dependencies added (Node 26 built-ins only)
- [ ] Zero secrets, tokens, personal emails, local user paths, or `.local`/`.internal` hosts in code, docs, or commit metadata
- [ ] Zero unpinned third-party packages or remote shell pipes (`curl | sh`) in code or tests
- [ ] Any GitHub Actions change pins 40-char commit SHAs, keeps `GITHUB_TOKEN` read-only, and sets `persist-credentials: false`
- [ ] `guard` rule files and sealed `*.jsonl` evaluation sets are not edited in the same commit
- [ ] English and Simplified Chinese strings/docs stay in parity (matching headings, commands, links, glossary)
- [ ] Bug fixes include a regression test that fails without the fix
- [ ] High-risk change (`core/`, `modules/guard/`, `modules/member/`, `host/`, migration, external traffic, credentials, signing) has independent / cross-family review noted
