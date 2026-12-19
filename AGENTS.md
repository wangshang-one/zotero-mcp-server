# AGENTS.md

Rules for every AI assistant working in this repository (Claude reads them through `CLAUDE.md`). Start each session with `git status`, then read `docs/handoff.md`.

## Environment

- Use Node.js 24.19 from `%LOCALAPPDATA%\Programs\nodejs-24.19.0`, prepended to `PATH` for the current process only: `$env:PATH = "$env:LOCALAPPDATA\Programs\nodejs-24.19.0;$env:PATH"`. Use `npm.cmd`.
- Never change the persistent `PATH`, the system Node (24.15), execution policy, global npm packages or other system settings.
- Do not add or upgrade dependencies without the user's approval. Install with `npm.cmd ci --ignore-scripts`.
- Before handing work back or committing, run `npm.cmd run format:check`, `npm.cmd run typecheck` and `npm.cmd test`. For packaging changes, also run `npm.cmd run export:local`.

## Data safety

- Never touch the user's daily Zotero profile or library, Zotero accounts or Windows credentials without the user's explicit approval for that specific action.
- Native probes (`scripts/probe-*.ps1`) run only on freshly generated profiles and libraries, and clean up only the exact processes and test credentials they created.
- Never delete `.artifacts/` wholesale; it holds deliveries and evidence, not a cache.

## Commits and publishing

- Commit a coherent change on your own judgment once it has passed its checks and, for a work package, the stages the shared rules require (Division of labour, below). Never commit unverified or unrelated work. This replaces the former rule that commits wait for the user's request.
- Pushing main is also the AI's call (user decision 2026-11-21): push only commits that passed their checks and those stages, never force-push or rewrite pushed history, and confirm the repository stays private. Tags, branches, remotes and repository visibility changes still need the user's explicit request.
- End commit messages with a `Co-Authored-By:` line naming the model.

## Division of labour

- Claude leads: it discusses requirements with the user, designs, splits work into tasks and reviews results.
- Codex executes implementation tasks from Claude's briefs.
- Only one executor works in the repository at a time.
- A work package is closed as the shared rules say (agent-config `rules/l3-stages.md`, Stages of a work package; user decision 2026-12-07): work that had a discussion ends when its discussants confirm it against the design, work without one ends with the lead's decision, and only R3 work gets an independent review.

## Shared rules (from agent-config)

The user's working rules for every model are in `D:\GitHub\agent-config`: Claude Code reads its `CLAUDE.md` and Codex its `AGENTS.md`.

## Documentation

- Documentation is written in English and kept minimal. The set and its owners:

| File | Owns |
| --- | --- |
| `README.md` | Purpose, requirements, development commands, capabilities and limits |
| `docs/install.md` | Installation, pairing, note confirmation, uninstall (bundled as `LOCAL-INSTALL.md`) |
| `docs/architecture.md` | Components, processes, trust boundaries, file map, invariants |
| `docs/contract.md` | Tools, wire protocol, persisted formats and versions, errors, budgets |
| `docs/decisions.md` | Numbered, dated decisions; supersede rather than rewrite |
| `docs/handoff.md` | Current state and next steps only, at most about 3 KB |
| `CHANGELOG.md` | One dated line per change |
| `THIRD_PARTY_NOTICES.md`, `NOTICE`, `LICENSE`, `licenses/` | Legal material; `licenses/` is kept byte for byte |

- Update the owning document in the same change as the code. Do not add new documents, history logs or validation journals; git history and tags keep the past.

## Code boundaries

- Only the product lives in `src/` and `shared/`: everything there must be reachable from `src/live-cli.ts` or the add-on entries in `scripts/package-local.mjs` (`tests/workspace-boundaries.test.ts` enforces this).
- Model-facing tools never carry identity, scope, authorization, paths or operation names. Management actions stay in the native Zotero UI.
- Persisted formats and protocol versions change only in a dedicated, documented package; unknown or damaged state is refused and preserved, never migrated silently.
- Changes to the Citation Tracker repository follow that repository's own rules and are never mixed into this one.
