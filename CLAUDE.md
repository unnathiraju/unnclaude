# unncalude — Vidyarthi Khataa

Static, dependency-free web app (`index.html`, `styles.css`, `script.js`) for recording money received and expenses and showing the available balance. This project is the Claude Code counterpart of `ghcpCapstone-main`, which was driven by GitHub Copilot.

## Commands

- Run the app: open `index.html` in a browser (no build step).
- Run the tests: `node --test tests/`

## Agentic SDLC workflow (Claude Code)

A Jira-driven, eight-stage, human-approval-gated workflow lives in `.claude/`:

- `.claude/agents/` — `sdlc-orchestrator` plus one specialist subagent per stage.
- `.claude/skills/sdlc-*` — the stage skills, preloaded into their specialist.
- `.claude/rules/sdlc-workflow.md` — shared approval, artifact and GitHub rules (loaded automatically).
- `.claude/sdlc/` — `SDLCWorkflowConfig.json` (source of truth for stages, branches, PR markers) and the session checkpoint template.
- `.claude/hooks/sdlc-policy.cjs` — wired in `.claude/settings.json`; reminds agents of the gates, asks before delegation or mutations, and denies edits to the protected workflow files.
- `.mcp.json` — Jira via Atlassian MCP; reads `JIRA_API_TOKEN` from the environment.

Start the workflow by running the orchestrator as the main session so its `Agent(...)` allow-list can delegate to the specialists:

```
claude --agent sdlc-orchestrator
```

Then give it a Jira issue key. Stage artifacts are written to `AgentOutput/<ISSUE_KEY>/` (git-ignored).

## Rules for working here

- Never commit, push or open a PR without explicit authorization for that action.
- Never write secrets (tokens, `.env` values) into any file; use environment variables.
- Do not modify `.claude/agents`, `.claude/skills`, `.claude/rules`, `.claude/hooks` or `.claude/settings.json` as part of ticket work.
