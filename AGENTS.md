# AGENTS.md

Rules for every AI assistant working in this repository (Claude reads them through `CLAUDE.md`). Start each session with `git status`, then read `docs/roadmap.md` and `docs/handoff.md`. Read every other document with the work that needs it (Documentation, below).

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

- Commit a coherent change on your own judgment once it has passed its checks and, for a work package, the stages the shared rules require (Shared rules, below). Never commit unverified or unrelated work. This replaces the former rule that commits wait for the user's request.
- Pushing main is also the AI's call (user decision 2026-11-21): push only commits that passed their checks and those stages, never force-push or rewrite pushed history. The repository becomes public (user decision 2026-12-24), and what was pushed once cannot be taken back: no commit, message or document holds a secret, a personal e-mail address, a path of a user's folder, or anything from the user's library or accounts. Tags, branches, remotes and repository visibility changes still need the user's explicit request.
- End commit messages with a `Co-Authored-By:` line naming the model.

## Shared rules (from agent-config)

The user's working rules for every model are in the `agent-config` repository beside this one: `../agent-config`, relative to the folder of this file. Before leading work, read its `AGENTS.md` and every file on its read list, in order. If it is not there, use the location in your global instruction file. If you still cannot tell where it is, do not lead, and tell the user.

## Documentation

- Documentation is written in English and kept minimal. The set and its owners:

| File | Owns | Read it |
| --- | --- | --- |
| `docs/handoff.md` | The current item, its state and its next step | At the start |
| `docs/roadmap.md` | The work that remains, in order, with what each item waits for | At the start |
| `README.md` | Purpose, requirements, development commands, capabilities and limits | Before work on commands, requirements or capabilities |
| `docs/install.md` | Installation, pairing, note confirmation, uninstall (bundled as `LOCAL-INSTALL.md`) | Before work on installing, pairing or what the user does in Zotero |
| `docs/architecture.md` | Components, processes, trust boundaries, file map, invariants | Before a design or a change of code |
| `docs/contract.md` | Tools, wire protocol, persisted formats and versions, errors, budgets | The section concerned, before a change of a tool, format, error or limit |
| `docs/decisions.md` | Numbered, dated decisions; supersede rather than rewrite | The decisions concerned, before a design or a change of behaviour |
| `docs/notebook-dictionary.md` | The first AI Notebook dictionary: categories, fields and units | Before work on the dictionary |
| `CHANGELOG.md` | From the first public version on, one short entry under its version for each change users notice | When a version is released |
| `THIRD_PARTY_NOTICES.md`, `NOTICE`, `LICENSE`, `licenses/` | Legal material; `licenses/` is kept byte for byte | Before a change of dependencies or licences |

- Update the owning document in the same change as the code. Do not add new documents, history logs or validation journals; git history and tags keep the past.
- When an item closes, remove it from both the handoff and the roadmap in the same commit. What is still open becomes or joins a roadmap item, a fact goes to the document that owns it, and the commit says what users notice.
- Search the history instead of reading it: `git log -- <file>` for what changed a file and why, `git blame` for a line, `docs/decisions.md` for a reason.

## Code boundaries

- Only the product lives in `src/` and `shared/`: everything there must be reachable from `src/live-cli.ts` or the add-on entries in `scripts/package-local.mjs` (`tests/workspace-boundaries.test.ts` enforces this). A `shared/` module loaded from `plugin/` also needs its entry in `nativeEntries` there; a brief that adds one names that test, because focused tests missed such a gap on 2026-11-21.
- Model-facing tools never carry identity, scope, authorization, paths or operation names. Management actions stay in the native Zotero UI.
- Persisted formats and protocol versions change only in a dedicated, documented package; unknown or damaged state is refused and preserved, never migrated silently.
- Changes to the Citation Tracker repository follow that repository's own rules and are never mixed into this one.
