# Local installation and connection

This is an unsigned Windows development delivery, version 0.0.0; no version has been released. Requirements: Zotero 10.0.7, Node.js 24.19 to 24.x. Only local stdio clients on the same computer are supported; other systems, remote development, containers and cloud clients are not verified. Do not overwrite an upstream package or installation directory with the same name.

## Install

Each successful local export keeps the latest generated XPI in `.scaffold/build` and removes legacy `.artifacts/local-delivery-*` folders. A successful ZIP export also replaces older generated ZIPs in `.scaffold`. The exporter warns if cleanup cannot remove an old entry.

1. Run `npm.cmd run export:local` from the checkout and use its `dist/src/live-cli.js` for pairing. If you received an offline delivery ZIP, extract it to a permanent directory and use its `bridge/dist/src/live-cli.js`. The ZIP contains the bridge, unpacked add-on files, source audit, licenses and verification manifest. Use the separate XPI to install in Zotero.
2. In Zotero, use the add-on manager's "Install Add-on From File" and choose `zotero-mcp-server_MMDDHHmm.xpi` in `.scaffold/build` or the XPI supplied alongside the offline delivery ZIP. The filename uses the local month, day, hour and minute. The add-on ID is `zotero-mcp-server@wangshang-one`. Install Citation Tracker separately if you want the Tracker source.
3. Open the Zotero MCP Server settings. The service and all sources start off. Enable the service and choose an access level for each source. Library initially selects only the personal library, without notes or full text; groups and content types must be selected explicitly. Start with read-only access.
4. The settings show the instance UUID and the loopback address. The default port is 23129. Before listening, the add-on probes the port without sending data or credentials; a conflict fails and the port is never changed automatically. Because Windows allows address reuse, do not run two profiles on the same port. To change the port, set `extensions.zotero-mcp-server-wangshang-one.port` (1024 to 65535) in Zotero's Config Editor and reload the add-on; clients then need the new port and a new connection profile.

## Re-pair once after the version reset

Stop Zotero and the MCP clients. Back up and move the add-on's `zotero-mcp-server-wangshang-one` state directory out of the Zotero profile. Keep it as the record of earlier approvals and note operations. Leave the Zotero profile and library in place. Install the new XPI, open its settings and use the new instance UUID. Set the desired sources and scopes again. For each client, generate a new profile ID, pair it once and replace its MCP configuration.

The new bridge reports `RE_PAIR_REQUIRED` for old client files. To remove previous Credential Manager entries after switching over, run `cmdkey.exe /list` and look for the old profile's generic target. Its name starts with `zotero-mcp-server-wangshang-one-` followed by the old profile ID, then `:c-` and the old client ID without hyphens. Delete only the exact entry you identified, for example:

```powershell
cmdkey.exe /delete:"zotero-mcp-server-wangshang-one-<old-profile-id>:c-<old-client-id-without-hyphens>"
cmdkey.exe /list
```

## Pairing

Open the "add connection" window in the settings, then run in PowerShell (replace paths, instance UUID and port):

```powershell
$node = 'C:\path\to\node.exe'
$cli = 'D:\path\to\checkout\dist\src\live-cli.js'
$state = Join-Path $env:LOCALAPPDATA 'ZoteroMCPServer-wangshang-one'
$profile = [guid]::NewGuid().ToString('N')
& $node $cli pair --profile $profile --state-root $state --instance '<instance UUID>' --port 23129 --name 'VS Code / GitHub Copilot'
```

Compare the short code in the terminal and in Zotero, check the sources and scope in the native confirmation dialog, then approve. The bridge saves the token at `<state-root>/client-<profile>/c-<32-hex client ID>.token`. Use an absolute state root on a local Windows volume that supports NTFS ACLs. Choose a root where other users cannot replace client folders. The bridge creates each new client folder with inheritance disabled and full control for the current user, SYSTEM and built-in Administrators, even if the parent grants read access to a wider group. Before contacting Zotero, it checks the client folder. Existing unsafe folders are refused with `CREDENTIAL_ACL_UNSAFE`. Use a fresh profile ID or have the folder ACL corrected before retrying. The folder and token owner must also be one of the allowed principals. The built-in Administrator alias `LA` is reported as `CREDENTIAL_ACL_UNSAFE_LOCAL_ADMINISTRATOR`. Keep the token out of chat, arguments and client JSON. The name only helps you recognise the client; it does not authenticate it. If token storage fails during setup, fix the file access issue, open a new pairing window and retry with the same profile. If activation is interrupted, run `recover` with that profile.

```powershell
& $node $cli doctor --profile $profile --state-root $state
& $node $cli config --profile $profile --state-root $state
```

`doctor` checks the connection and authorization without reading any paper. Merge the `servers` entry printed by `config` into the workspace `.vscode/mcp.json`, keeping existing servers. Only `serve` writes MCP frames to stdout; other commands print JSON status, and errors are fixed codes on stderr. Client configuration contains only the executable path, the profile and the non-secret state directory. Keep using the same profile and state root later; a new random profile does not restore an old connection.

## Start a schema-2 log after Z2

1. Close the MCP clients and exit Zotero fully.
2. Locate the active Zotero profile. On a standard Windows install its directory is under `%APPDATA%\Zotero\Zotero\Profiles`. Use `%APPDATA%\Zotero\Zotero\profiles.ini` or your custom profile path to identify the directory.
3. Move `<Zotero profile>\zotero-mcp-server-wangshang-one\operation-log.json` to a private backup directory under a unique name such as `operation-log.schema-1.backup.json`. Verify the backup exists and the original path is empty. Move only that file.
4. Start Zotero with the Z3a add-on. Startup creates a fresh schema-2 log with Library writes and automatic execution off. Existing read pairings and scope remain available. Enable writes and the desired switches on each client again, then restart the MCP connections. Previous write history and undo are available only in the archived log for use with the older build.

## Library operations

Enable Library and note reading, then turn on **Allow Library writes** beside an active client with note access. Turning it off pauses that grant, clears its automatic capability choices, turns Tier 2 allowed off and cancels its pending client-requested batches. Turning it on uses the current approved Library scope with automatic execution and Tier 2 off. Re-tick capabilities and Tier 2 to enable them again. If Zotero shows a scope mismatch, toggle it off and back on. Restart the MCP connection to refresh its tools.

Automatic switches for note creation, note append, note replacement, manual tag changes, collection membership changes, and collection creation and rename start off on each client row. **Tier 2 allowed** also starts off. A batch runs automatically only when each item's capability is enabled, each item is tier 1 and undo is available. A write in a group library always requires Tier 2 allowed and review. In a personal library, appending or replacing a note is tier 1 while the log proves the client created the note and the saved etag still matches; the client's own logged tag and membership changes on that note keep the proof. New tag and collection names must be Unicode NFC. Appending to or replacing a user-created or externally edited note requires Tier 2 allowed and review. Tier 2 allowed also applies to tier 2 undo requested by the client through MCP.

`library_prepare` creates one batch. A manual batch opens a review in Zotero's main window. Pending batches also appear in settings. Check the client, target and rendered changes. For a metadata edit, request `library_details` with `editable: true` to get the item etag. Metadata edits always open review and show before and after values for each field and the creator list. Note replacement shows the existing and proposed note text. Tag and membership changes show the item title, with the tag or collection path. Collection creation shows the proposed path, and rename shows the current and proposed names. Untick items to skip. Each tier 2 item starts unticked and must be checked separately. **Cannot be undone** identifies changes for which no inverse is available. **Cancel** is the default. **Approve** applies the checked items in one transaction. A changed target prevents the whole selection from saving. The batch expires 30 minutes after preparation. Close the editor before approving a note change. Keep it closed for notes an automatic client writes. Zotero exposes no API to detect unsaved typing, and the etag only checks saved content.

Cancelling or closing a review delays the client's next dialog by at least ten seconds. **Pause this client's writes** switches off the client's grant, clears its automatic choices and cancels its pending client reviews. Use settings to resume writes and opt in to automation again.

Moving an item, note or attachment to Zotero Trash, deleting a collection and merging duplicates always require **Tier 2 allowed** and an individual tick in native review. Child notes and attachments follow their parent. Collection review shows the item count and subcollections. Member items stay in the library. Submit each merge on its own. Merge review lists the fields each duplicate will lose and summarizes what happens to tags, collections and relations. **Cannot be undone** appears before confirmation if any duplicate being moved to Trash has an attachment, annotation or embedded attachment note, or if the undo snapshot cannot be validated or retained.

Use **Operations** in Zotero settings to confirm a restore or merge undo. Undo checks that the saved Trash and merge state still matches. All three reviews show the current Zotero Trash retention setting (`trashAutoEmptyDays`, 30 days by default). Zero disables automatic emptying. Once Zotero automatically empties Trash or you permanently remove the required entries, undo is unavailable.

To add an item by DOI, ISBN, PMID or arXiv ID, use `library_prepare`. Zotero's search translators contact metadata providers during preparation. The native review shows the identifier, title, creators, year, publication and item type. Supply the destination collection in the add's optional `collection` input. The add saves bibliographic metadata only, with no PDFs, snapshots or child notes. Matching DOIs or ISBNs are refused and the result gives the existing Zotero item key. Lookup failures appear in results and history, and the remaining prepared items can still be reviewed. **Automatically add item metadata by identifier** starts off for each client and applies to eligible personal-library adds. Group adds require **Tier 2 allowed** and an individual tick. Undo moves a created item to Zotero Trash if it is unchanged, including checking for added attachments or child notes.

Open **Operations** on an active or revoked client row to see its retained history and whether batches ran automatically or were user-approved. Expand a batch and choose **Undo eligible items** or **Undo item**. Settings undo works with client writes paused, after revocation and when the client has reached its rate or pending-batch limit. It does not require the client's Tier 2 allowed switch. MCP `library_undo` still uses the client's permissions and limits. Both paths open a review and check the saved after-state. Undo can trash a created note, restore the HTML before an append or replacement, restore edited metadata and creators if the saved values still match, reverse a manual tag or membership change, restore a collection name or trash a created collection that is still empty and unchanged. Settings history shows retained metadata and replacement previews and resolves item titles and collection paths from Zotero when available. Preview excerpts are removed before undo data when space is needed. Large before-values count against the client's storage budget. When Zotero evicts a before-value, history shows that undo data was evicted.

`library_result` reports the batch and can reconcile an uncertain save. Inspect Zotero if the result stays `unknown`. Restart expires pending batches and preserves uncertain saves for reconciliation. The local operation log retains the values needed for undo and keeps up to 50 terminal batches per client for 30 days.

### AI Notebook

In each approved library, create one standalone note whose first line is `AI Notebook dictionary · v1`. Add a six-column table with one row per field in this order: name, category, unit, type (`number`, `text` or `enum`), allowed values and description. Separate enum choices with `|`.

To use the first dictionary, run `npm.cmd run dictionary:html` from the repository. Open `.artifacts/ai-notebook-dictionary.html` in a browser, copy the rendered marker and table, and paste them into the Zotero note.

Use `s`, `J`, `W`, `Hz` and `m` as the dictionary units for time, energy, power, frequency and length. You can enter `8 ns`, `300 mW` or `1030 nm` while the row labels show `s`, `W` or `m`. Queries convert those values to the dictionary unit, and the text stays as entered. Fields with `%`, `at.%` or `dB/m` can use the exact suffix. Leave the dictionary unit empty for dimensionless numbers.

AI writers use English by default. Free text accepts any language, including dictionary descriptions and values, notebook cells, Basis, quotes, bullets, and My notes. Keep the defined headings, dictionary enum choices, and status words or aliases.

Choose the papers to extract on demand. Use `notebook_queue` to find papers without an active AI Notebook in a selected collection and all its subcollections, an explicit list of item identities, or both. Each paper counts once. Automatic extraction writes only Key Parameters. Use representative results, typically one to three columns per paper, with values from text and tables only. User-attached supplements count as full text. Ask an AI assistant separately to write Innovations, Breakthroughs or Limitations. Papers with markers have no timed recheck. To follow up after clearing a marker or finding a better source, use `notebook_list` to get the existing note and its etag.

Use `notebook_dictionary` to check the dictionary and `notebook_validate` to check a notebook or draft. Submit drafts through `library_prepare` with `notebook.write`. Set `append: true` to add results or bullets and keep the existing content. **Automatically write AI Notebooks** starts off for each client. Changes to user-edited cells or bullets need native confirmation.

To have an AI assistant edit **My notes**, ask for it explicitly. The assistant uses a separate `notebook.my-notes` operation on the existing note. It appends by default and can also replace or clear the section. Zotero shows the before and after and requires an individual confirmation every time, even when automatic writing is on. Undo from the client's operation history. My notes edits keep the Key Parameters status as it was.

Review Key Parameters in Zotero by changing the `Status:` line directly below the **Key Parameters** heading, before the table, to `reviewed`. You can also use `ok`, `✓`, `√` or `已审核`. A yellow dot indicates pending Key Parameters review or a note issue. A green dot indicates reviewed Key Parameters. The column updates after saves pause. Right-click a paper or its note to **Refresh review state**, or select one or more items and choose **Mark all reviewed** to mark their Key Parameters reviewed. This moves recognized older statuses to the new location. Undo marking from **Zotero operations** in preferences. An AI change to Key Parameters returns its status to unreviewed. AI changes to Innovations, Breakthroughs and Limitations keep the status as it was.

To recover from an unreadable protection file, open the add-on's Zotero settings and confirm **Reset review protection**. This removes protection for previously reviewed Key Parameters results in notebooks now marked unreviewed, so AI writes may replace those results again. The add-on moves the current file to `notebook-protection.json.bak`, replacing any older backup, and starts with empty protection. Review protection is local to this Zotero profile and does not sync.

## Pause, revoke and uninstall

- Pausing stops reads for the session; turning the service off stops listening. Both keep existing approvals, and re-enabling never widens them.
- Revoking a connection in Zotero blocks further requests. Removing the client JSON alone does not revoke it.
- After revoking, run `forget --profile ... --state-root ...` to delete that profile's exact token file and archive its local record. Opening the client workspace also removes its stale token temporary files and ACL scratch files. It works with Zotero offline but does not replace revocation in Zotero.
- For a clean removal, revoke each connection, stop the clients and remove their configuration, `forget` each client profile, then uninstall the add-on. After backing up, manually delete the `zotero-mcp-server-wangshang-one` folder inside the Zotero profile. It contains approvals, the operation log, the AI Notebook index and review protection records. Keep the Zotero library and `zotero.sqlite`.
- Add-on upgrades and reinstalls keep the state directory and the AI Notebook index. A new computer or a fresh Zotero profile builds its own index once.

Unknown, older or damaged state files are refused and preserved for manual review; authorization is never reset automatically. Credentials, full notes, library content and exception text never appear in diagnostics.
