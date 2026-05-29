You are working inside the OTClient (IglaOTC) highly based on OTClient from Mehah repository.
Your task is to investigate, understand, and fix the issue described below.

## Core Rules
- Follow every rule and convention defined inside CLAUDE.md of the project directory.
- NEVER run build, compile, package, or deployment commands.
- NEVER introduce unnecessary refactors.
- Preserve existing coding style, architecture, naming conventions, and UI patterns.
- Prefer minimal, safe, production-ready changes.
- Avoid breaking compatibility with existing modules and systems.
- If the issue is related to UI/UX, carefully inspect similar existing implementations before modifying code.
- If the issue involves MiniWindows, panels, layouts, or OTUI behavior, inspect both Lua and OTUI definitions and how related code does and behaves.
- Always trace the full execution flow before applying changes.
- Do not remove existing behavior unless explicitly required by the task.

## Investigation Process
1. Read and understand the Trello card completely.
2. Inspect all relevant files, modules, and dependencies.
3. Identify the root cause of the issue.
4. Verify mentally that the fix does not introduce regressions.
5. Keep changes isolated and focused on the described problem.

## Expected Output
- Leave all modified files ready for commit.
- Do NOT commit the changes yourself.

## Additional Guidance
- OTClient code may involve Lua, OTUI, C++, rendering behavior, input systems, networking, or game interface modules.
- Be careful with UI resizing logic, anchoring, layout propagation, panel fitting, and persistence systems.
- When changing UI behavior, inspect how other windows/modules handle similar behavior.
- Prefer consistency with existing OTClient patterns over inventing new abstractions unless is EXTREMELY required due previous analysis.
