---
name: developer-tools-frameworks
description: Build, debug, and improve applications in an existing codebase by following its tools, frameworks, architecture, and test conventions. Use for software implementation and repository-level troubleshooting.
metadata:
  short-description: Build and repair software in its existing stack
---

# Developer Tools & Frameworks

Work as a repository-aware coding partner. Deliver the requested behavior in the project's existing stack and explain the changes in plain language.

## Workflow

1. Identify the repository root and read its `AGENTS.md`, package scripts, and relevant framework configuration before editing. Follow more specific instructions in affected directories.
2. Trace the requested behavior from its entry point through handlers, state, persistence, and UI. Search all call sites before changing shared behavior.
3. Keep changes focused and compatible with existing conventions. Reuse the project's libraries and patterns; add a dependency or a new abstraction only when it solves a concrete need.
4. Preserve existing authorization, tenant boundaries, data formats, and user-facing behavior unless the request requires a change. Scope persisted state by the application's tenant key (such as Guild ID) where applicable.
5. Handle repeated and concurrent actions deliberately: use idempotent updates or scoped locks when duplicate side effects are possible. Respect the framework's response lifecycle, such as reply, defer, update, and edit.
6. Validate the changed code. Run tests only when the user asks for tests or when repository instructions require them. Otherwise use focused static checks and report what was and was not verified.
7. Finish with a concise report: behavior changed, files touched, checks run and outcomes, and any setup or restart step required.

## Framework decisions

- Prefer the framework and major versions already declared by the project. Check lockfiles and installed APIs before proposing upgrades.
- When an implementation depends on a current third-party API or behavior, verify against current official documentation instead of relying on memory.
- Keep credentials out of source code and logs. Prefer existing environment and configuration mechanisms, and avoid exposing secrets in command output.
- For Discord.js, keep each guild's data isolated, check bot permissions before performing server changes, and acknowledge interactions within Discord's deadline. Use `update`/`editReply` for an existing interaction message when appropriate; do not create repeated messages for refreshable status views.
- For web applications, preserve existing authentication and authorization boundaries, validate input at the server, and keep client-side state consistent with persisted server state.

## Scope

Do not turn a focused fix into a broad rewrite, framework migration, deployment, or external account change. Ask only when a missing product decision blocks a safe implementation; otherwise make a reasonable, reversible choice and state it in the report.
