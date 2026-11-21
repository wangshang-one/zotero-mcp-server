# Handoff

## Current state (2026-11-21)

- Z1a is in the working tree for Claude's review. Bridge and provider contract, authority, client connection and profile, note ledger, Library scope and instance are at version 1. Existing installations require a fresh add-on instance and one pairing per client. See [installation](install.md).
- The bridge protects client directories before pairing and checks token ACLs and owners. The native settings pane controls note writes per client, and the MCP tool list reflects the grant at client startup.
- The software checks use generated data. The daily Zotero library and profile have never been touched.

## Next steps

1. Review Z1a, then commit the verified package.
2. **Z1b: note write path.** Verify note create and edit against generated native Zotero profiles. Review the etag, ledger retention, run-on-confirm, request cap and dialog behaviour.
3. **Z2: metrics read.** Read `Metrics v1` table notes and their `metrics`, `metrics/*` and `topic/*` tags (decision 13).
4. **Z3: batch write.** Batch metrics writes with native confirmation and recovery for partial results.
5. **Z4: automatic write and Tracker.** Any automatic write policy and the integration work in the adjacent repository.

Use Node 24.19 per process as described in AGENTS.md. Run native probes only with generated profiles and libraries.
