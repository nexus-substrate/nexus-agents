---
'nexus-agents': patch
---

Sandboxed CLI helper commands now start the program directly with the arguments that were validated, instead of passing the original command string to a shell. Nothing is expanded or re-split between the policy check and the execution.

The helpers are used by `vote`, `sprint`, `issue`, `system-review`, the review demo and the indexer's freshness check, for `gh`, `git` and `pnpm` calls.

Behaviour changes:

- Characters a shell would expand in an argument, such as `~` or `*`, are passed literally.
- A backslash outside single quotes escapes the next character, as in a POSIX shell.
- A backslash in the command word, an unterminated quote and a trailing backslash are refused. The command is not run.
- On native Windows, `pnpm` is a `.cmd` shim and cannot be started without a shell, so the `system-review` steps that run `pnpm` report a failed or unmeasured result there. `gh` and `git` are unaffected.
