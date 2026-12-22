---
'nexus-agents': patch
---

With `NEXUS_DYNAMIC_MODELS=true`, both Codex transports list visible models from
`codex debug models` in the CLI's own order. A failed or empty probe yields no
native candidates for 30 seconds. Successful lists refresh after five minutes.
Explicit model settings remain unchanged. The default inventory still uses the
bundled snapshot when discovery is disabled.
