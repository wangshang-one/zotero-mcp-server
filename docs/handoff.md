# Handoff

## Current state (2026-11-21)

- Z1, Z2 and Z3a are committed. Z3b is uncommitted and awaits Claude's final review. It adds reviewed metadata and creator edits, regular-item metadata etags in `library_details`, provenance-based note replacement, and guarded undo and history previews. The second review fixes reclaim terminal history without available undo under byte pressure, refuse metadata inverses that normalize to a no-op, and allow soft hyphens and emoji tag characters alongside ZWNJ and ZWJ.
- Regression tests use generated data. Claude owns `export:local`, `verify-local` and native acceptance on a generated Zotero profile.

## Next steps

1. **Z3c.** Implement Zotero translator adds by DOI, ISBN or URL. Check identifiers for duplicates before creating items and fetch metadata only.
2. **Z4: metrics.** The `Metrics v1` table codec from decision 13 with list, validate, definitions and propose, built on Z2 and Z3.
3. **Z5: tier 2 and automation.** Additional explicitly confirmed user-note edits, trash, merge and collection deletion, plus Citation Tracker-triggered extraction. Reuse Z2's tier policy and review.
4. **Native acceptance.** On a generated profile, verify metadata field validation and clearing, date normalization, personal and group review, creator ordering and name modes, stale metadata and undo conflicts, and preservation of unrelated edits on undo. In Word, refresh a document's Zotero citation and bibliography after title, date and creator edits and again after undo. Check the corresponding LibreOffice refresh. Verify replacement previews, automatic own-note replacement, exact HTML undo, and open-editor behavior for automatic append and replacement. Retain the Z3a checks for tag types, membership, empty-collection trash, cache reload and collection registry after mixed-batch rollback, tag re-add after rollback, and dateModified behavior. The user's daily Zotero requires separate approval.

Use Node 24.19 per process as described in AGENTS.md.

Known follow-up (Z3b re-review, low): tier and automatic eligibility are decided before `makeRoom` may drop no-undo history; dropping a note-chain row can then make an admitted tier 1 append or replace fail FORBIDDEN at execution. Safe, but confusing: decide tier after `makeRoom` in a later package.
