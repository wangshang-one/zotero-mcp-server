# Handoff

## Current state (2026-11-21)

- Z1 through Z3c are committed at `d8c9bc9`. Z3c adds metadata-only Zotero search translator imports by DOI, ISBN, PMID and arXiv ID, with duplicate refusal and guarded trash undo. URL adds are deferred.
- Z4b and Z4c implement the AI Notebook under decision 22 and await Claude's final review and commit.
- The review index now persists in the profile's add-on state directory. Warm startup displays cached statuses and reconciles changed notes and stale entries. A cache miss, version mismatch or identity change triggers a chunked background rebuild.
- Z5a is committed at `a975edb`. Item trash, collection deletion and standalone merge require tier 2 native confirmation.
- Regression tests use generated data. Claude owns `export:local`, `verify-local` and native acceptance on a generated Zotero profile.
- Z3c limits. Aborting stops waiting, and Zotero may finish translator requests already in flight. Duplicate detection scans library DOI, ISBN and Extra values several times per add, including once inside the write transaction. This is acceptable for typical libraries and a candidate for a future index.

## Next steps

1. **Z5a native acceptance.** In a generated profile, trash and restore items and a collection tree with memberships and an already trashed descendant. Verify `Items.merge` runs in its own transaction and verify note-only undo with tags, collections and relations. Check attachment consolidation, moved annotations and embedded attachment notes against the no-undo review. Check configured Trash auto-empty and missing-target results, plus review, history and outside changes.
2. **Z5b is next** once the user decides extraction scope.
3. **Z4b/Z4c native acceptance.** In a generated profile check editor round trips, reviewed bytes and My notes, guarded native review undo, and recursive pages. Verify Notifier debounce, the sortable column and tooltip, cold and warm restarts with offline edits and deletions, and rebuild time at representative library size.
4. **Z3 native acceptance.** Verify real DOI and ISBN lookups and duplicate refusal, metadata-only creation and undo, native `fromJSON` and value normalization, citation refresh, note editing, membership and rollback cache recovery. The user's daily Zotero requires separate approval.

Use Node 24.19 per process as described in AGENTS.md.

Z3b follow-up (low). Decide tier after `makeRoom`. Eviction can invalidate note ownership after a tier 1 append or replacement is admitted, causing FORBIDDEN at execution.

### AI Notebook follow-ups

- List ownership inside a section is positional. A user list at the end of a section receives AI appends. A baseline-based rule was tried on 2026-11-21 and rejected because reads and writes would diverge.
- Invalidate stale cross-client baselines after per-client eviction.
- Include baseline bytes in batch budgets.
- Advance the reconciliation watermark during a session and debounce regular-item modify events.
- In native acceptance, verify `clientDateModified` for notes synced while the add-on was disabled.
