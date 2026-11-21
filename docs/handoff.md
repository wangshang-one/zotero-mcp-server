# Handoff

Current state and next steps only. History is in git and CHANGELOG.md.

## Current state (2026-11-21)

- Product: `src/live-cli.ts` bridge plus the Zotero add-on built from `plugin/` and `shared/`; bridge 4 / provider contract 5, read authority schema 5, client profile schema 3, note ledger schema 1. Library reads, Tracker reads and confirmed single-note create/edit work on generated Windows profiles.
- Z0 cleanup is done in the working tree and awaits independent review and the coordinator's commit: legacy and synthetic code, scripts, tests and the old Chinese documents were removed; product behaviour, wire protocol, persisted formats and tools are unchanged (packaged bundle diff and identical tool listing recorded in the Z0 report).
- `typecheck` covers the TypeScript sources and, through `plugin/tsconfig.json` (checkJs, non-strict), the shipped plugin JavaScript. `npm.cmd test` runs 161 tests, including an independent review's follow-up coverage (live client ordering, gateway budgets, Tracker record validation, MCP error boundary).
- Nothing is installed in the user's Zotero; the user's daily library has never been touched.

## Next steps

1. **Z1: fix the write path, with the protocol and version reset.** Review note create/edit against real Zotero behaviour. Remove the retired `query` route and unused legacy branches: profile schemas 1 and 2 and the `legacy-v2` default in `src/pairing-client.ts`, the synthetic `ZMC1` credential namespace (needs a helper rebuild), the `zotero-mcp-synthetic-confirmation` dialog name and unused Fluent strings. Decide whether the reset requires re-pairing, and whether `Gateway.revokeClient` keeps aborting Tracker reads before deleting their grant (kept in Z0 for parity).
2. **Z2: metrics read.** Read `Metrics v1` table notes and their `metrics`, `metrics/*` and `topic/*` tags (decision 13).
3. **Z3: batch write.** Batch metrics writes with a native confirmation per batch and a proven recovery path for partial results.
4. **Z4: automatic write and Tracker.** Any automatic write policy, and the Tracker integration work in the adjacent repository.

## Cautions

- Use Node 24.19 from `%LOCALAPPDATA%\Programs\nodejs-24.19.0` per process; see AGENTS.md.
- Native probes only on generated profiles. Never touch the user's daily library without explicit approval.
- The upstream review conclusion now lives in THIRD_PARTY_NOTICES.md (NOTICE points there).
