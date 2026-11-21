# Handoff

## Current state (2026-11-21)

- Z1 is committed. Decision 20 refines the Library write permissions originally defined in decision 19.
- Z2 is committed after two independent reviews; the second review's fixes (undo-first retention, history cap on finished batches only, pause clears Tier 2 allowed) are included. Z3a implementation and Claude's first review fixes are ready for follow-up review. The schema-2 operation log, batch review, per-capability automatic switches, group tier rule and undo now cover manual tags, collection membership, and collection create and rename alongside the two note capabilities. The existing collection read addresses write targets.
- Regression tests use generated data. Packaging verification and native acceptance remain with Claude, including tag types, membership, empty-collection trash and rollback on a generated Zotero profile.

## Next steps

1. **Z3b and Z3c: remaining tier 1 capabilities.** Implement AI-written note replacement, manual metadata edits, and Zotero translator adds by DOI, ISBN or URL. Check identifiers for duplicates before creating items and fetch metadata only.
2. **Z4: metrics.** The `Metrics v1` table codec from decision 13 with list, validate, definitions and propose, built on Z2 and Z3.
3. **Z5: tier 2 and automation.** Additional explicitly confirmed user-note edits, trash, merge and collection deletion, plus Citation Tracker-triggered extraction. Reuse Z2's tier policy and review.
4. **Native acceptance.** On a generated profile, force save failures in mixed note, tag, membership and collection-create batches. Check cache state and the collection registry after rollback, and re-add the same new tag after a forced rollback (tag name cache). Compare dateModified and membership behavior with Zotero's own add-to-collection. Check how an open editor with unsaved typing interacts with automatic appends. The user's daily Zotero requires separate approval.

Use Node 24.19 per process as described in AGENTS.md.
