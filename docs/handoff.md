# Handoff

## Current state (2026-11-21)

- Z1 through Z3c are committed at `d8c9bc9`. Z3c adds metadata-only Zotero search translator imports by DOI, ISBN, PMID and arXiv ID, with duplicate refusal and guarded trash undo. URL adds are deferred.
- Z4 is implemented and awaits Claude's independent review and commit. It adds the `Metrics v1` and definitions codecs, scoped reads and validated writes, protected review statuses, parent tags and guarded undo.
- Regression tests use generated data. Claude owns `export:local`, `verify-local` and native acceptance on a generated Zotero profile.
- Z3c limits. Aborting stops waiting, and Zotero may finish translator requests already in flight. Duplicate detection scans library DOI, ISBN and Extra values several times per add, including once inside the write transaction. This is acceptable for typical libraries and a candidate for a future index.

## Next steps

1. **Z5 tier 2 and automation.** Add explicitly confirmed user-note edits, trash, merge and collection deletion, plus Citation Tracker-triggered extraction. Reuse Z2's tier policy and review.
2. **Z4 native acceptance.** In a generated profile, create definitions and verify a Zotero editor save round trip of a metrics note, including a multi-line reviewed cell. Verify typing, paging, native review and history, automatic own-note writes, tier 2 after user review, reviewed cells and surrounding HTML preserved, parent tags and undo of create and replace.
3. **Z3 native acceptance.** Verify real DOI and ISBN lookups, duplicate refusal during preparation and approval, metadata-only creation, undo and real `fromJSON` behavior with invalid-for-type fields. Retain metadata normalization, creator modes, review, conflicts, citation refresh in Word and LibreOffice, note replacement and editor behavior, tag types, membership, collection trash, rollback cache recovery, tag re-add and dateModified. The user's daily Zotero requires separate approval.

Use Node 24.19 per process as described in AGENTS.md.

Known follow-up (Z3b re-review, low): tier and automatic eligibility are decided before `makeRoom` may drop no-undo history; dropping a note-chain row can then make an admitted tier 1 append or replace fail FORBIDDEN at execution. Safe, but confusing: decide tier after `makeRoom` in a later package.

Known follow-ups (Z4 final review, low): (1) the codec checks comments before inert elements, so hand-written HTML such as `<style><!--</style><table>...Metrics v1...</table>-->` hides a table a browser shows; clients cannot produce this because note text and cells are escaped. (2) `metrics_definitions` and topic-only `metrics_validate` still read definitions from every library in scope, while writes use the parent's library only, so they can report a conflict a write would not hit; align them with the write rule.
