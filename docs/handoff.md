# Handoff

## Current state (2026-11-21)

- Z1a is committed at `09e19ca`. Bridge and provider contract, authority, client connection and profile, note ledger, Library scope and instance are at version 1. See [installation](install.md) for the fresh-instance pairing procedure.
- Z1b and the review fixes are in the working tree for Claude's follow-up review and commit. The [contract](contract.md) covers sync-stable etags, reconciliation, per-client retention and the ledger byte cap.
- Regression tests use generated data. Z1b has software and local package verification. Native note behavior and editor interaction still need acceptance.

## Next steps

1. Review and commit Z1b. Verify create, append and the approval dialog on generated native Zotero profiles when authorized.
2. **Z2: metrics read.** Read `Metrics v1` table notes and their `metrics`, `metrics/*` and `topic/*` tags (decision 13).
3. **Z3: batch write.** Batch metrics writes with native confirmation and recovery for partial results.
4. **Z4: automatic write and Tracker.** Any automatic write policy and the integration work in the adjacent repository.

Use Node 24.19 per process as described in AGENTS.md. Run native probes only with generated profiles and libraries.
