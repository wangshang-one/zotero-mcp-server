# Roadmap

The work that remains, in the order it is done. [handoff.md](handoff.md) holds the position in it. What became of an item that is no longer listed is in the commit that removed it (`git log -- docs/roadmap.md`).

The user's decisions about the product are numbered in [decisions.md](decisions.md) and are not repeated here. The statements of the user that are not decisions about the product stand under `native-acceptance` and `public-release`.

**Paused by the user on 2026-12-25** ([decision 27](decisions.md)). No item below proceeds until the user takes the project up again; they keep their order and conditions.

## Work, in order

### `open-findings`

- **Purpose.** Settle the low findings of the reviews of 2026-11-21. Each is fixed if that is cheap, or closed once with its reason.
- **State.** Taken over from the old handoff. The code has not changed since the last of them was written. Those marked (seen) were found again in the code on 2026-12-23; the others were not checked again.
- **Order.** First, and before the acceptance, because a fix needs a new XPI. None of them holds up other work.
- **Ends when** the list is empty.
- **Function:** support.

**Writes and the operation log**

- Decide the tier after `makeRoom` (Z3b). Eviction can invalidate note ownership after a tier 1 append or replacement is admitted, which then ends in `FORBIDDEN` at execution.
- Invalidate stale cross-client baselines after per-client eviction.
- Include baseline bytes in batch budgets.
- My notes rows are exempt from the `before` discard in the log budget, so many large edits give `BUSY` rather than evicting old history (`makeRoom` in `shared/note-mutation.sys.mts`, seen). It fails closed. Add a test.
- Consider an index for the duplicate checks of adds by identifier (Z3c).

**Review status and My notes**

- When a note has both the decision 23 status line at the top and a Key Parameters status line, the top line is ignored, never removed, and not updated by **Mark all reviewed**. A stale status can sit by the title (`shared/notebook-codec.sys.mts`, about line 1250, seen). Strip it on the next write.
- An unrecognised `Status: ...` as the first Key Parameters block counts as present. Legacy per-part statuses then do not migrate, and the next AI write inserts a second status line. Nothing is deleted. Base `hasStatusLine` on a recognised status (same place, seen).
- The My notes confirmation shows only text. An image-only or table-only My notes shows "No visible text" although a replace or clear deletes it. Add a hint about non-text content (`plugin/ui/note-confirmation.js`, about lines 113 to 135).

**Review protection**

- When `notebook-protection.json` reaches 4 MiB, every reset of a reviewed note is refused with `RESULT_TOO_LARGE`. Only permanently deleting notes shrinks the file. Mention the limit in the **Reset review protection** text, or evict the oldest entries.
- A failed prune is swallowed without a log (`shared/note-native.sys.mts`, seen). The stale entry is harmless because reads filter by present parts. Log it.

**Review index and refresh**

- The rollback `catch` in `refreshReview` is untested: the "failed notebook refresh" test (`tests/notebook-index.test.ts`) fails inside `liveEntry`, before any `setEntry`. Add a case where `changed()` or `markDirty()` throws after the new entry is set, then assert that old entries are restored and the new note is absent.
- After a `changed()` failure the rollback leaves the `dirty` flag set. The resulting save writes the restored state, so this is harmless. Calling `markDirty()` after `changed()` would avoid the save (`shared/notebook-native.sys.mts`, seen).
- `refreshReview` does not call `ensureLibrary` (seen). Without a built library it indexes only the refreshed parent until a later query rebuilds. Confirm that this is intended and document it in [contract.md](contract.md).
- The refresh after a write rethrows metadata errors instead of rebuilding (seen). The error is logged, and the index stays stale until the modify event. Accept it or rebuild. If it is accepted, correct [contract.md](contract.md), which says without exception that metadata query errors trigger a rebuild.
- The failure alert shows up to 160 characters of the raw error message, which can include paths or SQL (`shared/notebook-ui.sys.mts`, seen). Consider showing only the reason code and keeping the message in the debug log.
- Advance the reconciliation watermark during a session, and debounce regular-item modify events.

**Number cells (decision 24)**

- `src/notebook-schema.ts` accepts `numberCells: {}`, which the codec rejects (seen). Add a non-empty refinement.
- In the reviewed branch of `readMetricResults` (`shared/notebook-codec.sys.mts`, about line 715, seen), drop invalid number cells from `fields` as the pending branch does. The reviewed branch leaves the raw string.

**Queue (decision 25)**

- The rule that `collection` or `items` must be given is a refinement in `src/library-read-mcp.ts` (seen) and is absent from the advertised JSON schema. Use a union of two strict objects or state the requirement in the tool description.
- `projectLibraryResult` in `shared/library-read-contract.sys.mts` accepts any row from the selected collection's library (seen). The native reader restricts collection results to the selected tree. Require result rows to belong to the explicit items or the collection tree in the validator too.
- `shared/notebook-native.sys.mts` looks up explicit items one by one, up to 10000 per page request. Batch these lookups.

**Build output**

- The `local-delivery-` cleanup under `.artifacts` is a prefix match (`scripts/package-local.ps1`, seen). Tighten it to the generated name format.
- A Ctrl-C between the ZIP move and the XPI publish leaves an orphan ZIP until the next `-IncludeZip` export.

### `native-acceptance`

- **Purpose.** Show that the add-on works in a real Zotero, together with its caller.
- **The user's view** (2026-11-25), to be confirmed during development and not a decision: zotero-mcp-server is the server and Laser Craft is the caller. Neither is finished, so they should be tested and accepted together. The scope and the acceptance plan are decided during development.
- **The user on the checks** (2026-11-25): the checks and their descriptions written on 2026-11-21 may be wrong or incomplete. Review them against the code again before any acceptance. In the old handoff this named the groups 1, 2 and 3 below; the lead reviews groups 4 to 6 the same way.
- **Limits.** Checks in the daily library require the user's permission and presence. `AGENTS.md`, Data safety, also protects the user's Zotero accounts and daily profile.
- **Waits for** the user and Laser Craft. Three records disagree about the order:
  - the view above: both together;
  - Laser Craft, `docs/rebuild-design.md`, section 13: its package L1 (connect to zotero-mcp) requires Z4c (`0e5663c`; there still by its id from before the history was rewritten on 2026-12-24) and its native acceptance first;
  - the handoff of agent-config (2026-12-23): the user's acceptance in the test profile with the XPI of 2026-11-21 is awaited.

  As long as L1 waits for the acceptance and the acceptance waits for the caller, neither starts. The lead settles this with the user before either begins.
- **First steps.** Settle the order and the scope. Review the checks. Export a new XPI if the code changed; it must hold the decision 26 changes. Settle in which profile and library the checks run: the data folder of the test profile no longer existed on 2026-12-23. Notes of 2026-11-25 on preparing the profile, a test account and a test collection are in the messages and diffs of `53b6511` and `ec8f3e5`; the user withdrew them as a plan the same day.
- **Ends when** the reviewed checks passed, or each failure has its own item.
- **Function:** core.

Checks to review, as written on 2026-11-21:

1. **Refresh and restart (test profile).** Recheck **Refresh review state** (the fix uses `Date.now()` in the rebuild and preserves the index if a refresh fails), restart, upgrade, and `clientDateModified` for notes synced while the add-on was disabled.
2. **Decision 26 (test profile).**
   - The status line under **Key Parameters**, column updates, status reset after Key Parameters changes, retained status after text writes, refusal to replace reviewed results, and confirmation for replacements of user-edited bullets.
   - **Mark all reviewed** with undo, legacy migration, the rules-4 rebuild on restart and **Reset review protection**.
   - Per-item confirmation with automation enabled, before and after previews, and undo for separately requested My notes edits.
3. **Dictionary (decision 24, test profile).** Generate the page with `npm.cmd run dictionary:html` and paste it into the dictionary note ([install.md](install.md), AI Notebook).
4. **AI Notebook (generated profile).** Editor round trips, reviewed bytes and My notes, guarded review undo, recursive pages, Notifier debounce, column sorting and tooltip, cold and warm restarts with offline edits and deletions, and rebuild time at representative library size.
5. **Z3.** Real DOI and ISBN lookup, duplicate refusal, metadata-only creation and undo, `fromJSON` and normalization, citation refresh, note editing, membership and rollback cache recovery. Longer lists are in the handoffs of `390afc0` and `3b718e1`.
6. **Z5a (generated profile).** Trash and restore items and a collection tree with memberships and an already trashed descendant. Verify the `Items.merge` transaction and note-only undo with tags, collections and relations. Check consolidated attachments, moved annotations and embedded attachment notes against the no-undo review. Check Trash auto-empty, missing targets, review, history and outside changes.

What was never accepted beyond these is listed in the [README](../README.md#limits-and-open-acceptance-items).

### `z5b-extraction`

- **Purpose.** On-demand extraction of Key Parameters from papers the user selects.
- **Decided.** Decisions 25 and 26: collection trees or individual papers, each paper once, no timed recheck of markers, Key Parameters only.
- **Remaining.** The extraction itself is Laser Craft's package L2, which must follow decision 26. No open work on this side is recorded.
- **Waits for** Laser Craft's L1, then L2 (`docs/rebuild-design.md`, section 13, there).
- **Ends when** L2 extracts through this server, or names what is missing here.
- **Function:** core.

### `public-release`

- **Purpose.** The add-on updates itself on every computer of the user. Zotero can only fetch an update from an address that needs no sign-in.
- **Decided by the user** (2026-12-24): this repository is prepared and made public, as zotero-citation-tracker is. For that one the user decided the same day: the existing repository itself with its history, no new repository and no new name, after what must not be public has been dealt with; for the user's own use, nobody else takes part.
- **Search before publication** (2026-12-24): every file of every commit, the commit messages and names, and what lies on GitHub (no issues, pull requests, releases, runs or artifacts). No secret, no private address and nothing from a library or an account; an independent look found the same.
- **First step, done on 2026-12-24:** the repository is public; issues and projects are off.
- **Remaining: releases.** A version number (now 0.0.0), an update address in the manifest, a release procedure, installation text for a second computer, and `CHANGELOG.md` from that version on.
- **Waits for** `native-acceptance`. zotero-citation-tracker has versions, a release workflow and an update address already; they serve as the example.
- **Ends when** a new version arrives on a second computer by Zotero's own update.
- **Function:** support.

## Not scheduled

Directions that [decisions.md](decisions.md) leaves for later. They are not work until the user asks for them.

- Adding items by URL (decision 20, Z3c note).
- A separate tool for managing tags (decision 21).
