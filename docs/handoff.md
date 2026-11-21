# Handoff

## Current state (2026-11-21)

- Z1 is committed. Decision 20 refines the Library write permissions originally defined in decision 19.
- Z2 is committed after two independent reviews; the second review's fixes (undo-first retention, history cap on finished batches only, pause clears Tier 2 allowed) are included. The schema-1 operation log, batch review, per-capability automatic switches, group and note provenance gates, and undo currently serve only `note.create` and `note.append`. Write-enabled MCP clients have four operation tools alongside the nine read tools.
- Regression tests use generated data. Native create, append, trash/restore, and batch review still need acceptance on a generated Zotero profile.

## Next steps

1. **Z3: tier 1 capabilities.** AI-written note updates, tags, collection membership, collection creation and rename, manual metadata edits, and Zotero translator adds by DOI, ISBN or URL. Check identifiers for duplicates before creating items and fetch metadata only.
2. **Z4: metrics.** The `Metrics v1` table codec from decision 13 with list, validate, definitions and propose, built on Z2 and Z3.
3. **Z5: tier 2 and automation.** Additional explicitly confirmed user-note edits, trash, merge and collection deletion, plus Citation Tracker-triggered extraction. Reuse Z2's tier policy and review.
4. **Native acceptance.** On a generated profile, force a save failure partway through a batch and verify the in-memory note state after rollback. Check how an open editor with unsaved typing interacts with automatic appends. The user's daily Zotero requires separate approval.

Use Node 24.19 per process as described in AGENTS.md.
