# Handoff

## Current state (2026-11-21)

- Z1 is committed: Z1a `09e19ca` (credential files, version reset, per-client writes) and Z1b `6e8d4ee` (etag-guarded append-only notes that run on native approval, bounded ledger).
- Decision 19 opens Zotero to AI clients by risk tier, with network access for adding items. Nothing from it is implemented yet.
- Regression tests use generated data. Native create, append and the approval dialog still need acceptance on a generated Zotero profile.

## Next steps

1. **Z2: operation log and tiers.**
   - Generalize the note ledger into an operation log with before-values and undo, per batch and per entry.
   - Add a capability catalog with tiers, per-client and per-tier switches (automatic off by default), batch confirmation, and rate and batch limits.
2. **Z3: tier 1 capabilities.**
   - Notes, including updates to AI-written notes.
   - Tags, collection membership, and creating or renaming collections.
   - Metadata edits.
   - Adding items by DOI, ISBN or URL through Zotero's translators.
3. **Z4: metrics.** The `Metrics v1` table codec (decision 13) with list, validate, definitions and propose, built on Z2 and Z3.
4. **Z5: tier 2 and automation.**
   - Edits to user notes, moving items to the trash, merging duplicates and deleting collections, each confirmed every time.
   - Per-client automatic tier 1.
   - Citation Tracker-triggered extraction.
5. **Native acceptance.** On a generated profile first, then the user's own Zotero after the user approves.

Use Node 24.19 per process as described in AGENTS.md. Run native probes only with generated profiles and libraries.
