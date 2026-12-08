---
'nexus-agents': patch
---

Honor MCP request and detached job deadlines throughout graph workflows while retaining the 60-second graph limit. Abort active graph work and prevent cancelled super-steps and late results from publishing completion or saving checkpoints.
