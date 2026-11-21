# Handoff

## Current state (2026-11-21)

- Z1 through Z3c are committed at `d8c9bc9`. Z3c adds metadata-only Zotero search translator imports by DOI, ISBN, PMID and arXiv ID, with duplicate refusal and guarded trash undo. URL adds are deferred.
- Z4 is committed at `0196022`. It adds the `Metrics v1` and definitions codecs, scoped reads and validated writes, protected review statuses, parent tags and guarded undo.
- Z5a review fixes are done and await Claude's re-review and commit. Item trash, collection deletion and standalone merge require tier 2 native confirmation.
- Regression tests use generated data. Claude owns `export:local`, `verify-local` and native acceptance on a generated Zotero profile.
- Z3c limits. Aborting stops waiting, and Zotero may finish translator requests already in flight. Duplicate detection scans library DOI, ISBN and Extra values several times per add, including once inside the write transaction. This is acceptable for typical libraries and a candidate for a future index.

## Next steps

1. **Z5a native acceptance.** In a generated profile, trash and restore items and a collection tree with memberships and an already trashed descendant. Verify `Items.merge` runs in its own transaction and verify note-only undo with tags, collections and relations. Check attachment consolidation, moved annotations and embedded attachment notes against the no-undo review. Check configured Trash auto-empty and missing-target results, plus review, history and outside changes.
2. **Z5b awaits the user's decision** on Citation Tracker-triggered extraction.
3. **Z4 native acceptance.** Verify definitions and editor round trips, including a multiline reviewed cell. Check paging, native review and history, provenance, preservation of reviewed cells and surrounding HTML, parent tags and undo.
4. **Z3 native acceptance.** Verify real DOI and ISBN lookups and duplicate refusal, metadata-only creation and undo, native `fromJSON` and value normalization, citation refresh, note editing, membership and rollback cache recovery. The user's daily Zotero requires separate approval.

Use Node 24.19 per process as described in AGENTS.md.

Known follow-up (Z3b re-review, low): tier and automatic eligibility are decided before `makeRoom` may drop no-undo history; dropping a note-chain row can then make an admitted tier 1 append or replace fail FORBIDDEN at execution. Safe, but confusing: decide tier after `makeRoom` in a later package.

Known follow-ups (Z4 final review, low): (1) the codec checks comments before inert elements, so hand-written HTML such as `<style><!--</style><table>...Metrics v1...</table>-->` hides a table a browser shows; clients cannot produce this because note text and cells are escaped. (2) `metrics_definitions` and topic-only `metrics_validate` still read definitions from every library in scope, while writes use the parent's library only, so they can report a conflict a write would not hit; align them with the write rule.
