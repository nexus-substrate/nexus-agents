---
title: 'Agent Harness Compatibility Matrix'
description: 'Repository entry points, generated instructions, and task-scoped references for AI coding harnesses.'
diataxis: explanation
audience: user
tier: 2
keywords:
  - agents-md
  - harness-compat
  - cursor
  - windsurf
  - aider
  - cline
  - continue
  - goose
  - opencode
  - claude-code
  - codex-cli
  - gemini-cli
---

# Agent Harness Compatibility Matrix

**Status:** Canonical

[AGENTS.md](../../AGENTS.md) is the common behavioral entry point for this repository.
Detailed rules and operating references have their own canonical files. Agents read
those files when the root instructions' task triggers apply.

`CLAUDE.md` contains a generated copy of the common body plus a Claude-specific
overlay. Other configured harness entry points direct the agent to `AGENTS.md`.
This keeps the common instructions authored once without depending on every
harness implementing the same import syntax.

## Repository entry points

This table describes the files and configuration shipped here. It does not claim
that every harness/version has been exercised or that a Markdown link eagerly
loads its target.

| Harness          | Entry point in this repository | How it reaches the common instructions                                                        |
| ---------------- | ------------------------------ | --------------------------------------------------------------------------------------------- |
| Claude Code      | `CLAUDE.md`                    | Generated `AGNOSTIC:BODY` copy, followed by a Claude-specific overlay                         |
| Codex CLI        | `AGENTS.md`                    | Native project instruction file                                                               |
| Gemini CLI       | `GEMINI.md`                    | Explicit instruction to read `AGENTS.md`; operators may configure `context.fileName` directly |
| OpenCode         | `AGENTS.md`                    | Project instruction file                                                                      |
| Cursor           | `.cursor/rules/agents.mdc`     | `alwaysApply: true` rule directs the agent to `AGENTS.md`                                     |
| Windsurf         | `.windsurf/rules/agents.md`    | `always_on` rule directs the agent to `AGENTS.md`                                             |
| Aider            | `.aider.conf.yml`              | `read: [AGENTS.md]`; do not also load the generated Claude copy                               |
| Continue         | `.continue/rules/agents.md`    | Rule directs the agent to `AGENTS.md`                                                         |
| Cline / Roo Code | `.clinerules/agents.md`        | Rule directs the agent to `AGENTS.md`                                                         |
| Goose            | No repository-specific recipe  | Include `AGENTS.md` using the operator's configured context mechanism                         |

## Conditional guidance

| File                                     | Purpose                                                      | When to read                                                 |
| ---------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| `.rules/*.md`                            | Topic-specific rules                                         | Task purpose or changed paths match the root rule index      |
| `skills/index.yaml`, `skills/*/SKILL.md` | Workflow discovery and instructions                          | A task matches a skill's trigger                             |
| `docs/development/AGENT_REFERENCE.md`    | Canonical operations, memory boundaries, environment details | Selecting an implementation entry point or configuring a run |
| `docs/development/AGENT_OPERATIONS.md`   | Detailed execution and evidence procedures                   | The corresponding workflow is needed                         |
| `docs/ENTRYPOINTS.md`                    | CLI and MCP reference                                        | Selecting or invoking a command/tool                         |

The repository's `.rules/` directory is a shared content convention. It is not
wired here as Claude's native `.claude/rules/` directory. The generated rule
index exposes file paths and descriptions; it instructs an agent which files to
open. Neither that index nor a rule's `paths:` metadata proves that a harness
has loaded the rule. Do not assume keyword-based automatic loading.

See [Rule-Loading Precedence](../guides/RULE_PRECEDENCE.md) for the loading
contract and the relevant native documentation.

## Generation and drift checks

Author common behavioral instructions in `AGENTS.md`. Author detailed rules in
their canonical reference files. Run `pnpm governance:inject` after changing a
generated input; do not edit the `GENERATED:FROM_AGENTS` block in `CLAUDE.md`.

`pnpm governance:check` checks the generated common body, registry-derived
indexes, and canonical-path references. The generator requires its markers and
checks that missing or empty inputs do not silently become successful scans.

`scripts/check-harness-alignment.ts` and `nexus-agents doctor` inspect the known
redirect files. Their alignment check is deliberately limited: it checks for the
literal text `AGENTS.md`. A passing result does not prove semantic loading,
successful file access, absence of duplicated context, or compliance with the
instructions. Verify those properties in the harness when changing its setup.

New harness integrations should include a small observed loading check: start a
session in the repository, confirm the root instruction file is available, then
ask the agent to open one relevant reference and report its path. Distinguish that
evidence from a configuration-only check.

## References

- [AGENTS.md format](https://agents.md/)
- [Claude Code memory and rules](https://code.claude.com/docs/en/memory)
- [Codex AGENTS.md guide](https://developers.openai.com/codex/guides/agents-md)
- [Gemini CLI context files](https://geminicli.com/docs/cli/gemini-md/)
- [OpenCode rules](https://opencode.ai/docs/rules/)
- [Aider conventions](https://aider.chat/docs/usage/conventions.html)
- [Harness setup guide](../guides/HARNESS_COMPATIBILITY.md)
