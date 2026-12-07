@AGENTS.md

## Claude Code notes

Everything that governs work on this repo is in `AGENTS.md`, imported above. Keep project rules
there so Codex and other agents see them too. This file holds only what is specific to Claude Code.

- When you start a subagent, give it one job and tell it which files it owns. Never let two
  subagents edit the same file at once.
- Claude-only tools (notepad, project memory) are invisible to other agents. Put durable facts in
  `AGENTS.md` or `ARCHITECTURE.md`, and finished work in `WORKLOG.md`.
- Run `npm run check`, `npm run test:logic` and `npm run build`, and quote the real output.
  Do not report a pass you did not observe.
- Never run a bare `git stash` in a shared worktree. Make a WIP commit instead.
