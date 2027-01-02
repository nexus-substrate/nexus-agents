---
'nexus-agents': patch
---

The `gemini` slot runs the Antigravity binary `agy`, and the commands that list it now say so. `doctor` and `status` show "Antigravity (agy)", `login` shows "Antigravity" and `visualize` shows "Antigravity CLI". They used to say "Gemini CLI".

The slot id stays `gemini` in configuration, in `NEXUS_DISABLED_CLIS` and in messages that quote the id. The `name` of that row in the `status` result changes from `Gemini CLI` to `Antigravity (agy)`; a script that matches on the old text must be updated.
