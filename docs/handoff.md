# Handoff

## Current state (2026-11-21)

- Z4b, Z4c and the persistent index are committed in `528ec6f` under decision 22, including review fixes. This covers AI Notebook notes, the dictionary, review state, the status column and `notebook-index.json`. List ownership inside a section stays positional, so a user list at the end of a section receives AI appends (see [contract.md](contract.md)).
- On `528ec6f`, `format:check`, `typecheck`, `npm test` (312/312), `export:local`, `verify-local` and `git diff --check` passed. Independent Claude reviews left no open high or medium findings.
- Laser Craft L1 (connect to zotero-mcp) depends on Z4c and native acceptance.

## Next steps

1. **Native acceptance (2026-11-21, test profile).** Editing every status to `reviewed` turns the column from yellow to green. Refresh cleared the dots because the rebuild used `performance.now()` in a Zotero system module. The rebuild now uses `Date.now()` and a failed refresh preserves the index. This fix also adds clearer failure alerts and removes the duplicate Fluent IDs. It is committed after Codex checks (export + verify ok, `zotero-mcp-server_11212047.xpi`), an independent Claude review with no high or medium findings, and Claude's `npm test` outside the sandbox (318/318). The startup scan used the same rebuild, which is why the dots stayed blank after a restart. Next, the user installs `zotero-mcp-server_11212136.xpi` (step 2, which replaced the earlier xpi) in the test profile and rechecks **Refresh review state**, then check **Mark all reviewed**, restart, upgrade, and `clientDateModified` for notes synced while the add-on was disabled. Daily-library checks require the user's permission and presence.
2. **Single review status (decision 23).** Committed on 2026-11-21. It adds one overall `Status:` line, legacy migration on write, an automatic reset after AI content changes, and a format-2 index rebuild. Reviewed parts stay protected after a reset through the profile-local `notebook-protection.json`, which has a confirmation-gated **Reset review protection** in settings. Three Claude review rounds left no high or medium findings. Outside the sandbox Claude ran `format:check`, `typecheck` and `npm test` (332/332), plus `export:local` (`zotero-mcp-server_11212136.xpi`, which contains `notebook-protection.sys.mjs`). The full check found the new module missing from `nativeEntries` in `scripts/package-local.mjs`, and Claude fixed that. Next is native acceptance with this xpi, which also carries the step 1 fix. Check the single status line and column, the reset after an AI write, protected parts being refused, Mark all reviewed on several items with undo, legacy notes, the index upgrade after a restart, and Reset review protection.
3. **Z5b extraction (decision 25).** Scope is on demand from user-selected collection trees or individual papers, counting each paper once. Markers have no timed recheck. Laser Craft's L2 job still needs to implement extraction.
4. **AI Notebook dictionary (decision 24).** Unit-aware number cells and the paste-ready dictionary note are implemented, pending Claude's review. Run `npm.cmd run dictionary:html` to generate `.artifacts/ai-notebook-dictionary.html` from [notebook-dictionary.md](notebook-dictionary.md) for the test profile.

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

### Decision 23 follow-ups (low)

- An identifier paragraph containing `<br>` makes the parser check its second line only. A separate status paragraph can be ignored and duplicated on write. An unrecognised line such as `Status: done` is also retained on write.
- Migration drops the old per-result `corrected` and `rejected` markers. The contract records this loss and their unreviewed interpretation.
- Multi-item **Mark all reviewed** reports aggregate outcomes after a partial failure. The menu stays enabled when all selected notebooks are reviewed.
- A missing protection file (new profile or machine, deleted profile data) reads as empty, so earlier reviewed parts of notes now marked unreviewed lose protection. This cannot be detected; documented limitation. Protection is profile-local and does not sync.
- When the protection file reaches 4 MiB, every reset of a reviewed note is refused with `RESULT_TOO_LARGE`. Only permanently deleting notes shrinks the file. Mention the limit in the **Reset review protection** text, or evict the oldest entries.
- On a readable store, **Reset review protection** discards all protection and overwrites the earlier `.bak`. It is confirmation-gated and intended. Keep the confirmation text explicit about it.
- A failed prune is swallowed without a log. The stale entry is harmless because reads filter by present parts. Log it.
- Identical duplicate bullets share one fingerprint, so deleting one copy keeps the other protected. This errs on the safe side.
- Codex fix rounds ran focused tests only, and the packaging test caught the missing `nativeEntries` entry only in Claude's full run. Briefs that add a `shared/` module loaded from `plugin/` should name `tests/workspace-boundaries.test.ts`.

### Decision 24 follow-ups (low)

- `src/notebook-schema.ts` (around lines 28–31) accepts `numberCells: {}`, which the codec rejects. Add a non-empty refinement.
- In the reviewed branch of `readMetricResults` (around lines 705–712 of `shared/notebook-codec.sys.mts`), drop invalid number cells from `fields` as the pending branch does. The reviewed branch currently leaves the raw string.
- Writes preserve the raw text of number cells, so new rows for `1e-3` and `1.50` differ byte for byte from earlier writes. This is intended. Add a note to the CHANGELOG.

### Decision 25 follow-ups (low)

- The `collection` or `items` refinement in `src/library-read-mcp.ts` is absent from the advertised JSON schema. Use a union of two strict objects or state the requirement in the tool description.
- `projectLibraryResult` in `shared/library-read-contract.sys.mts` accepts any row from the selected collection's library. The native reader restricts collection results to the selected tree. Require result rows to belong to the explicit items or the collection tree in the validator too.
- `shared/notebook-native.sys.mts` looks up explicit items individually, up to 10000 per page request. Batch these lookups.
- Reordering `items` changes the cursor key. The stricter match is safe, and order-independent matching would allow reordered requests.
