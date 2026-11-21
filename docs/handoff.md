# Handoff

## Current state (2026-11-21)

- Z4b, Z4c and the persistent index are committed in `528ec6f` under decision 22, including review fixes. This covers AI Notebook notes, the dictionary, review state, the status column and `notebook-index.json`. List ownership inside a section stays positional, so a user list at the end of a section receives AI appends (see [contract.md](contract.md)).
- On `528ec6f`, `format:check`, `typecheck`, `npm test` (312/312), `export:local`, `verify-local` and `git diff --check` passed. Independent Claude reviews left no open high or medium findings.
- Laser Craft L1 (connect to zotero-mcp) depends on Z4c and native acceptance.

## Next steps

1. **Native acceptance in the user's Zotero.** The user must be present and grant permission to use their daily library. Check the status column, editing a status to `reviewed`, the right-click actions **Refresh review state** and **Mark all reviewed**, index survival across restart and upgrade, and `clientDateModified` for notes synced while the add-on was disabled.
2. **Z5b details.** Discuss extraction scope and other details with the user.
3. **AI Notebook dictionary.** The user has yet to decide the categories and fields.

Use Node 24.19 per process as described in AGENTS.md.

### Earlier follow-ups

- Z3b (low). Decide tier after `makeRoom`. Eviction can invalidate note ownership after a tier 1 append or replacement is admitted, causing FORBIDDEN at execution.
- Z3 native acceptance. Check real DOI and ISBN lookup, duplicate refusal, metadata-only creation and undo, `fromJSON` and normalization, citation refresh, note editing, membership and rollback cache recovery. Consider indexing Z3c duplicate checks.
- Z5a native acceptance in a generated profile. Trash and restore items and a collection tree with memberships and an already trashed descendant. Verify the `Items.merge` transaction and note-only undo with tags, collections and relations. Check consolidated attachments, moved annotations and embedded attachment notes against the no-undo review. Check Trash auto-empty, missing targets, review, history and outside changes.

### AI Notebook follow-ups

- Invalidate stale cross-client baselines after per-client eviction.
- Include baseline bytes in batch budgets.
- Advance the reconciliation watermark during a session and debounce regular-item modify events.
- Generated-profile checks. Cover editor round trips, reviewed bytes and My notes, guarded review undo, recursive pages, Notifier debounce, column sorting and tooltip, cold and warm restarts with offline edits and deletions, and rebuild time at representative library size.
