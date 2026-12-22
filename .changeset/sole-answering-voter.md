---
'nexus-agents': patch
---

When a panel's default adapter fails and only one other primary answers, consensus_vote and pr_review can use that adapter for the existing retry of an unpinned role. Each role still gets its own call under the shared deadline, with its original assignment and fallback recorded.
