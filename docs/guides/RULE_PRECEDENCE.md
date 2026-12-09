---
title: Rule-Loading Precedence Across Harnesses
description: Repository instruction entry points, explicit reference loading, and harness-specific precedence.
diataxis: reference
audience: user
tier: 2
keywords: [rules, precedence, claude, codex, gemini, opencode, agents.md, autoload]
related_files: [AGENTS.md, CLAUDE.md, docs/guides/HARNESS_COMPATIBILITY.md]
---

# Rule-Loading Precedence Across Harnesses

**Status:** Canonical

The repository provides a common instruction entry point and explicit routes to
task-specific guidance. Native discovery and instruction precedence belong to
each harness. A repository file cannot override higher-priority platform
instructions or grant permissions the operator has not authorized.

## Shared loading contract

1. Read the configured entry point for this repository.
2. Follow its task triggers to the relevant `.rules/`, skill, or reference file
   before making the affected decision or edit.
3. Use both task purpose and changed paths to select references. A broad
   `paths: ['**/*']` entry does not mean every rule is relevant to every task.
4. If required guidance is unavailable, report the missing path and pause the
   affected decision. Continue independent authorized work where possible.
5. Treat ordinary links as navigation. Do not claim a linked rule was read unless
   its content was actually available.

The `paths:` and `description:` fields in `.rules/*.md` generate the root rule
index. They do not install a loader or establish a trust boundary. This
repository does not ship a `.claude/rules/` bridge or a custom hook that
automatically injects `.rules/` by keyword.

## Claude Code

Claude's repository entry point here is `CLAUDE.md`. Its common body is generated
from the `AGNOSTIC:BODY` slice of `AGENTS.md`; only the Claude-specific overlay is
authored separately. The agent should read task-specific references using the
same triggers as other harnesses.

Claude's documented native modular-rule directory is `.claude/rules/`, which is
different from this repository's `.rules/`. Native import syntax such as
`@path/to/file` also differs from an ordinary Markdown link. Consult the
[Claude memory documentation](https://code.claude.com/docs/en/memory) for native
loading, path scoping, and imports; do not infer those mechanisms from a
repository file's name or frontmatter.

## Codex CLI

The common entry point is `AGENTS.md`. Codex supports directory-scoped
`AGENTS.md` files and `AGENTS.override.md`; configured fallbacks and document size
limits can also affect what reaches a session.

The `.rules/` index is an instruction to open relevant files. It is not native
discovery of that directory, and a listed path is not evidence the file was read.
Use the [Codex AGENTS.md guide](https://developers.openai.com/codex/guides/agents-md)
for the precise discovery order and active configuration.

## Gemini CLI

The tracked `GEMINI.md` directs the agent to read `AGENTS.md`. Operators may
instead configure Gemini's `context.fileName` to use `AGENTS.md` directly.
Read task-specific references explicitly after the common instructions are
available.

Check the active settings and
[Gemini context-file documentation](https://geminicli.com/docs/cli/gemini-md/)
when changing discovery. The presence of both filenames does not prove which
one was loaded in a particular session.

## OpenCode

This repository supplies `AGENTS.md` as its project instructions. Read the
referenced rules and skills when their task triggers apply.

OpenCode also has user-level rules, compatibility behavior, and instruction
configuration. Use the [OpenCode rules documentation](https://opencode.ai/docs/rules/)
for the active version rather than assuming a universal precedence order across
harnesses.

## Other harnesses and verification

The [compatibility matrix](../architecture/AGENT_COMPATIBILITY.md) lists the
tracked Cursor, Windsurf, Aider, Continue, Cline, and Gemini entry points.
Aider's `read:` list contains only `AGENTS.md`, because `CLAUDE.md` repeats the
common body.

The alignment check verifies that present redirect files mention `AGENTS.md`.
It does not prove that a harness opened the target, followed conditional
references, or enforced any rule. When changing integration behavior, record
which entry point and reference the harness actually loaded, along with any
configuration-dependent limitation.

For server and tool configuration, see
[Harness Compatibility](./HARNESS_COMPATIBILITY.md).

### Aider task references

Aider operators can add the relevant guidance as read-only context with `/read`,
`--read`, or the configuration `read:` list. For example, before work on routing
or environment configuration:

```text
/read docs/development/AGENT_REFERENCE.md
/read .rules/governance.md
```

Add only the references needed by the task. If required guidance is unavailable
and the harness cannot retrieve it, pause that affected work and identify the
missing file; a link in `AGENTS.md` is not evidence it was loaded.
