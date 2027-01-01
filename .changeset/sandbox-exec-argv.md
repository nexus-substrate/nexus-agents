---
'nexus-agents': patch
---

Sandboxed CLI helper commands now start the program directly with the arguments that were validated, instead of passing the original command string to a shell. Nothing is expanded or re-split between the policy check and the execution. A backslash in the command word is refused.

The helpers are used by `vote`, `sprint`, `issue` and `system-review` for `gh`, `git` and `pnpm` calls. A command that relied on shell expansion in its arguments, such as `~` or `*`, now receives those characters literally.
