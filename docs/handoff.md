# Handoff

## Current state (2026-11-21)

- Z1 through Z3b are committed. Z3c is implemented and awaits Claude's independent review and commit. It adds metadata-only Zotero search translator imports by DOI, ISBN, PMID and arXiv ID, with duplicate refusal and guarded trash undo. URL adds are deferred.
- Regression tests use generated data. Claude owns `export:local`, `verify-local` and native acceptance on a generated Zotero profile.
- Z3c limits. Aborting stops waiting, and Zotero may finish translator requests already in flight. Duplicate detection scans library DOI, ISBN and Extra values several times per add, including once inside the write transaction. This is acceptable for typical libraries and a candidate for a future index.

## Next steps

1. **Z4 metrics.** Implement the `Metrics v1` table codec from decision 13 with list, validate, definitions and propose, built on Z2 and Z3.
2. **Z5 tier 2 and automation.** Add explicitly confirmed user-note edits, trash, merge and collection deletion, plus Citation Tracker-triggered extraction. Reuse Z2's tier policy and review.
3. **Native acceptance.** On a generated profile, verify real DOI and ISBN lookups, duplicate refusal during preparation and approval, metadata-only creation, undo of an add and real `fromJSON` behavior with invalid-for-type fields. Retain Z3b checks for metadata normalization, creator modes, review, conflicts, citation refresh in Word and LibreOffice, and note replacement and editor behavior. Retain Z3a checks for tag types, membership, collection trash, rollback cache recovery, tag re-add and dateModified. The user's daily Zotero requires separate approval.

Use Node 24.19 per process as described in AGENTS.md.

Known follow-up (Z3b re-review, low): tier and automatic eligibility are decided before `makeRoom` may drop no-undo history; dropping a note-chain row can then make an admitted tier 1 append or replace fail FORBIDDEN at execution. Safe, but confusing: decide tier after `makeRoom` in a later package.
