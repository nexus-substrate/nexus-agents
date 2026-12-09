---
'nexus-agents': patch
---

Claim dev-pipeline sessions through the shared async dispatcher. A busy submission can be retried without leaving a job claim, and concurrent submissions share the same job ID and checkpoint session.
