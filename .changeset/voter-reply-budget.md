---
'nexus-agents': patch
---

Voters respect smaller advertised model output limits on each attempt. Set `NEXUS_VOTE_REPLY_TOKENS` to `6000`, `8000`, `16000`, or `32000` for longer findings on known models. PR review reserves the extra space before packing the diff. The default stays at 4,000 tokens.
