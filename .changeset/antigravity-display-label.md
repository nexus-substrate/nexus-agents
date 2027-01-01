---
'nexus-agents': patch
---

`doctor`, `status`, `login` and `visualize` now show "Antigravity (agy)" for the `gemini` slot, which runs the Antigravity binary `agy`. They used to say "Gemini CLI".

The slot id stays `gemini` in configuration, in `NEXUS_DISABLED_CLIS` and in messages that quote the id. The `name` of that row in the `status` result changes from `Gemini CLI` to `Antigravity (agy)`; a script that matches on the old text must be updated.
