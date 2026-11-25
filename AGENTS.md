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

- Commit a coherent change on your own judgment once it has passed its checks and, for a work package, its independent review. Never commit unverified or unrelated work. This replaces the former rule that commits wait for the user's request.
- Pushing main is also the AI's call (user decision 2026-11-21): push only commits that passed their checks and review, never force-push or rewrite pushed history, and confirm the repository stays private. Tags, branches, remotes and repository visibility changes still need the user's explicit request.
- End commit messages with a `Co-Authored-By:` line naming the model.

## Division of labour

- Claude leads: it discusses requirements with the user, designs, splits work into tasks and reviews results.
- Codex executes implementation tasks from Claude's briefs.
- Only one executor works in the repository at a time.
- Code written by Codex gets an independent read-only review by a different model before its work package closes.

## Codex-led work and sub-agents (shared core rules)

Version: agent-config `b95f418` (copied from `rules/shared.md` "Codex as lead" and Reviews, and `rules/codex.md` "Sub-agents"). This section is identical in every project; only the user changes it, directly or through Claude.

- **When Codex leads** (the user works with Codex directly), Codex does not call Claude. It classifies risk, writes tests, verifies findings and keeps records, and its reviewers are fresh Codex sub-agents.
- **Risk classes.** Critical: safety failures (Stop, watchdogs, device hard limits) or irreversible loss of unique data. High: authority, permits, credentials, guarded writes, or recoverable data integrity. Normal: other code. Low: routine docs and tests.
- **Reviewers.** "The other model" is the Codex model that did not write the part: Astra for Sol's work, Sol for work by Astra, Claude, Terra or Luna; for a part Sol and Astra both wrote, Astra, counted as same-model. Low: none, full checks only. Normal: the other model at medium. High: the other model at high. Critical: the other model at high (full review) plus the author's model at high in a fresh sub-agent (adversarial "break it" review), with separate briefs and independent reports. A new or changed critical design, or a new or materially changed high design, gets a design review by the other model at high before implementation.
- **Review mechanics.** Spawn each reviewer with `fork_turns: "none"` and an explicit model and effort; reviewers never edit files. For high and critical risk, the candidate passes the project's full gates before the review as well as on the final candidate. Stage exactly the content to commit, record the base commit (`git rev-parse HEAD`) and `git write-tree`, have the reviewer review `git diff <base> <tree id>`, and check afterwards that HEAD and the tree id are unchanged (a design draft not yet committed is named by path and SHA-256 hash). Verify every finding before acting. A fix author joins the author set and reviewers are reassigned for it; material fixes get a fresh re-review that checks the original failure on the fixed candidate, at high after a high finding. A review counts only if its report covers the whole assigned scope; failed, partial or quota-blocked reviews stay pending, and nothing is committed or pushed until every required review has passed.
- **Sub-agents.** Two at a time by default, never more than Codex allows, never nested. Use `fork_turns: "none"` and name the model and effort: the newest Sol, Astra, Terra (images and computer use) or Luna (easy, fully specified tasks; never reviews or high-risk work), at low, medium or high. xhigh only after the same task ran at high and a specific reasoning error remains, at normal quota, with the reason recorded; max and ultra only for critical work after xhigh failed, and only after the user agrees. Each writing sub-agent owns a disjoint file list; the lead integrates and runs the checks; sub-agents never commit or push. At 80 % or more of the weekly Codex quota, spawn only required reviewers; at 90 % or more, one at a time; at 95 % or more, none. If the quota cannot be read, act as at 80 %.
- **Records.** Commit messages, the handoff and the report name the author and reviewer models with their effort and findings, and mark same-model reviews.
- **Git protection.** The sandbox cannot write `.git`, an in-tree hooks folder or the root `.claude\` (Claude Code's configuration); this is intended, so never work around it. Git commands that write `.git` (staging, `git write-tree`, commits) run outside the sandbox only when the user approves each one; the review mechanics above then continue with the recorded base and tree. Such a command runs with the user's rights, so before asking, name any changed `.gitattributes`, hooks-folder file or file a hook calls. Create no repository inside the working tree and never set `safe.directory`. Hooks, `core.hooksPath`, remote URLs and push destinations are changed only by the user, outside the sandbox. A later Claude session checks the Git state before its first git command.
- **Never edit** this section or any other division-of-labour, review or quota rule: `~/.codex/AGENTS.md`, `~/.codex/rules`, `~/.claude/CLAUDE.md`, or the agent-config repository.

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
