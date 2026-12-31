# Errors

<!-- Generated from the installed command table for 0.1.0-rc.1. Run node tools/docs.mjs --installed to refresh. -->

Use the error code, not the wording, in scripts. HTTP 202 with held or kept is an accepted request, not a failure.

Code | HTTP | Exit | Meaning
--- | --- | --- | ---
`usage` | 400 | 2 | Check the command, arguments and options.
`unknown` | 404 | 2 | No such command is available to this caller. Check the command table.
`place` | 400 | 2 | Specify the zone or use the required entrance.
`content` | 422 | 2 | The supplied content failed validation or a guard rule.
`missing` | 404 | 3 | The requested item is absent or not visible to this caller.
`auth` | 401 | 4 | Sign in again. Discard local browser data only on confirmed revocation.
`right` | 403 | 4 | This action requires additional permission.
`person` | 403 | 4 | A person must perform or confirm this action.
`state` | 409 | 5 | The item has moved on. Read its current state.
`clash` | 409 | 5 | The input version is stale. Read and reconcile it before retrying.
`again` | 409 | 5 | This key has already been used for another call or a one-time result.
`maybe` | 409 | 5 | The outcome is uncertain. Check what happened before retrying.
`large` | 413 | 6 | Reduce the request size or send a file.
`much` | 429 | 6 | Wait for the indicated interval before retrying.
`full` | 507 | 6 | Free space or check the applicable quota.
`away` | 503 | 7 | A machine or connection is unavailable. Retry with the same key.
`time` | 504 | 7 | The operation exceeded its time limit.
`old` | 426 | 8 | The protocol ranges do not overlap. Update the indicated client or hub.
`broken` | 500 | 9 | An internal operation failed. Report the trouble number if provided.
