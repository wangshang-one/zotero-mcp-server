# Handoff

## Current state (2026-11-21)

- Z4b, Z4c and the persistent index are committed in `528ec6f` under decision 22, including review fixes. This covers AI Notebook notes, the dictionary, review state, the status column and `notebook-index.json`. List ownership inside a section stays positional, so a user list at the end of a section receives AI appends (see [contract.md](contract.md)).
- On `528ec6f`, `format:check`, `typecheck`, `npm test` (312/312), `export:local`, `verify-local` and `git diff --check` passed. Independent Claude reviews left no open high or medium findings.
- Laser Craft L1 (connect to zotero-mcp) depends on Z4c and native acceptance.

## Next steps

1. **Native acceptance (2026-11-21, test profile).** Editing every status to `reviewed` turns the column from yellow to green. Refresh cleared the dots because the rebuild used `performance.now()` in a Zotero system module. The rebuild now uses `Date.now()` and a failed refresh preserves the index. This fix also adds clearer failure alerts and removes the duplicate Fluent IDs. It is committed after Codex checks (export + verify ok, `zotero-mcp-server_11212047.xpi`), an independent Claude review with no high or medium findings, and Claude's `npm test` outside the sandbox (318/318). The startup scan used the same rebuild, which is why the dots stayed blank after a restart. Next, the user installs the new xpi in the test profile and rechecks **Refresh review state**, then check **Mark all reviewed**, restart, upgrade, and `clientDateModified` for notes synced while the add-on was disabled. Daily-library checks require the user's permission and presence.
2. **Single review status (decision 23).** Implement one overall `Status:` line per AI Notebook, the automatic return to `unreviewed` after an AI write, and reading of existing notes with per-part statuses. Then repeat the native acceptance items for the status column.
3. **Z5b details.** Discuss extraction scope and other details with the user.
4. **AI Notebook dictionary.** The user has yet to decide the categories and fields.

Use Node 24.19 per process as described in AGENTS.md.

### Earlier follow-ups

- Z3b (low). Decide tier after `makeRoom`. Eviction can invalidate note ownership after a tier 1 append or replacement is admitted, causing FORBIDDEN at execution.
- Z3 native acceptance. Check real DOI and ISBN lookup, duplicate refusal, metadata-only creation and undo, `fromJSON` and normalization, citation refresh, note editing, membership and rollback cache recovery. Consider indexing Z3c duplicate checks.
- Z5a native acceptance in a generated profile. Trash and restore items and a collection tree with memberships and an already trashed descendant. Verify the `Items.merge` transaction and note-only undo with tags, collections and relations. Check consolidated attachments, moved annotations and embedded attachment notes against the no-undo review. Check Trash auto-empty, missing targets, review, history and outside changes.

### Build output follow-ups (low)

- `local-delivery-` cleanup under `.artifacts` is a prefix match; tighten it to the generated name format.
- A Ctrl-C between the ZIP move and the XPI publish leaves an orphan ZIP until the next `-IncludeZip` export.

### Refresh fix follow-ups (low, review of 2026-11-21)

- The "failed notebook refresh" test fails inside `liveEntry`, before any `setEntry`, so the rollback `catch` in `refreshReview` is untested. Add a case where `changed()` or `markDirty()` throws after the new entry is set, then assert that old entries are restored and the new note is absent.
- After a `changed()` failure, the rollback leaves the `dirty` flag set. The resulting save writes the restored state, so this is harmless. Calling `markDirty()` after `changed()` would avoid the save.
- `refreshReview` no longer calls `ensureLibrary`. Without a built library it indexes only the refreshed parent until a later query rebuilds. Confirm that this is intended and document it.
- The post-write refresh now rethrows metadata errors instead of rebuilding. The error is logged, and the index stays stale until the modify event.
- The failure alert shows up to 160 characters of the raw error message, which can include paths or SQL. Consider showing only the reason code and keeping the message in the debug log.

### AI Notebook follow-ups

- Invalidate stale cross-client baselines after per-client eviction.
- Include baseline bytes in batch budgets.
- Advance the reconciliation watermark during a session and debounce regular-item modify events.
- Generated-profile checks. Cover editor round trips, reviewed bytes and My notes, guarded review undo, recursive pages, Notifier debounce, column sorting and tooltip, cold and warm restarts with offline edits and deletions, and rebuild time at representative library size.
