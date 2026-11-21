# Local installation and connection

This is an unsigned Windows development delivery, version 0.0.0, not a public release. Requirements: Zotero 10.0.7, Node.js 24.19 to 24.x. Only local stdio clients on the same computer are supported; other systems, remote development, containers and cloud clients are not verified. Do not overwrite an upstream package or installation directory with the same name.

## Install

1. Keep the delivery directory (it contains `bridge`) in a permanent location. If you received the optional ZIP, extract it into its own directory first. Nothing is downloaded or compiled at run time; no global npm install is needed.
2. In Zotero, use the add-on manager's "Install Add-on From File" and choose `zotero-mcp-server_MMDDHHmm.xpi` (local month, day, hour and minute). The add-on ID is `zotero-mcp-server@wangshang-one`; it does not replace Citation Tracker. Install Citation Tracker separately if you want the Tracker source.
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
$cli = 'D:\path\to\delivery\bridge\dist\src\live-cli.js'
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

## Note changes

Notes support only creating one child note or replacing one existing note body, from plain text of at most 2500 UTF-8 bytes. Enable Library and note reading, then turn on **Allow note writes** beside an active client's name. The client must already have note access within its approved Library scope. Switching it off pauses the saved grant and cancels that client's prepared and approved changes. Switching it on uses the current approved Library scope. If a scope change blocks the grant, Zotero shows the mismatch on the client row. Turn the switch off and back on to use the current scope. Restart the MCP connection to refresh its tools. Each row shows the time of that client's latest successful operation in the current Zotero session.

The model calls `library_prepare_note`. In the Zotero settings, under pending note changes, open the request, check the full text, target, client and version, and confirm in the native dialog (Cancel is the default). Only then can `library_execute_note` run, within two minutes. Any change of arguments or target needs a new preview; a model saying "approved" has no effect.

`library_note_result` reports the durable result. `committed` means the save returned. `unknown` means the note may have been written: check it by hand and never retry that operation or create a replacement automatically. A restart expires unexecuted confirmations and turns an interrupted execution into `unknown`. There is no undo or rollback. The ledger lives in the add-on's profile directory and keeps the full before and after text of every previewed note, so treat it as sensitive. It holds up to 256 operations and 1 MiB, is never pruned automatically, and refuses new writes when full; keep it as evidence rather than deleting it to clear an `unknown` result.

## Pause, revoke and uninstall

- Pausing stops reads for the session; turning the service off stops listening. Both keep existing approvals, and re-enabling never widens them.
- Revoking a connection in Zotero blocks further requests. Removing the client JSON alone does not revoke it.
- After revoking, run `forget --profile ... --state-root ...` to delete that profile's exact token file and archive its local record. Opening the client workspace also removes its stale token temporary files and ACL scratch files. It works with Zotero offline but does not replace revocation in Zotero.
- Full uninstall: revoke each connection, stop the clients and remove their configuration, `forget` each profile, then uninstall the add-on. Add-on state (approvals and note previews) stays in the Zotero profile folder `zotero-mcp-server-wangshang-one` until you delete it after a backup. Never delete the Zotero library or `zotero.sqlite`.

Unknown, older or damaged state files are refused and preserved for manual review; authorization is never reset automatically. Credentials, full notes, library content and exception text never appear in diagnostics.
