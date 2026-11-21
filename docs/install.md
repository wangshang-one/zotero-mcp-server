# Local installation and connection

This is an unsigned Windows development delivery, version 0.0.0, not a public release. Requirements: Zotero 10.0.7, Node.js 24.19 to 24.x, Windows .NET Framework 4.x. Only local stdio clients on the same computer are supported; other systems, remote development, containers and cloud clients are not verified. Do not overwrite an upstream package or installation directory with the same name.

## Install

1. Keep the delivery directory (it contains `bridge`) in a permanent location. If you received the optional ZIP, extract it into its own directory first. Nothing is downloaded or compiled at run time; no global npm install is needed.
2. In Zotero, use the add-on manager's "Install Add-on From File" and choose `zotero-mcp-server_MMDDHHmm.xpi` (local month, day, hour and minute). The add-on ID is `zotero-mcp-server@wangshang-one`; it does not replace Citation Tracker. Install Citation Tracker separately if you want the Tracker source.
3. Open the Zotero MCP Server settings. The service and all sources start off. Enable the service and choose an access level for each source. Library initially selects only the personal library, without notes or full text; groups and content types must be selected explicitly. Start with read-only access.
4. The settings show the instance UUID and the loopback address. The default port is 23129. Before listening, the add-on probes the port without sending data or credentials; a conflict fails and the port is never changed automatically. Because Windows allows address reuse, do not run two profiles on the same port. To change the port, set `extensions.zotero-mcp-server-wangshang-one.port` (1024 to 65535) in Zotero's Config Editor and reload the add-on; clients then need the new port and a new connection profile.

## Pairing

Open the "add connection" window in the settings, then run in PowerShell (replace paths, instance UUID and port):

```powershell
$node = 'C:\path\to\node.exe'
$cli = 'D:\path\to\delivery\bridge\dist\src\live-cli.js'
$state = Join-Path $env:LOCALAPPDATA 'ZoteroMCPServer-wangshang-one'
$profile = [guid]::NewGuid().ToString('N')
& $node $cli pair --profile $profile --state-root $state --instance '<instance UUID>' --port 23129 --name 'VS Code / GitHub Copilot'
```

Compare the short code in the terminal and in Zotero, check the sources and scope in the native confirmation dialog, then approve. The bridge stores the credential in Windows Credential Manager; never copy it into chat, arguments or client JSON. The name only helps you recognise the client; it does not authenticate it. If saving or activation is interrupted, run `recover` with the same profile instead of pairing again.

```powershell
& $node $cli doctor --profile $profile --state-root $state
& $node $cli config --profile $profile --state-root $state
```

`doctor` checks the connection and authorization without reading any paper. Merge the `servers` entry printed by `config` into the workspace `.vscode/mcp.json`, keeping existing servers. Only `serve` writes MCP frames to stdout; other commands print JSON status, and errors are fixed codes on stderr. Client configuration contains only the executable path, the profile and the non-secret state directory. Keep using the same profile and state root later; a new random profile does not restore an old connection.

## Note changes

Notes support only creating one child note or replacing one existing note body, from plain text of at most 2500 UTF-8 bytes. Enable note reading, set Library to read-write, then create and approve a new connection; existing read-only connections are never upgraded. Turning write access off clears all write grants; turning it on again requires another newly approved connection.

The model calls `library_prepare_note`. In the Zotero settings, under pending note changes, open the request, check the full text, target, client and version, and confirm in the native dialog (Cancel is the default). Only then can `library_execute_note` run, within two minutes. Any change of arguments or target needs a new preview; a model saying "approved" has no effect.

`library_note_result` reports the durable result. `committed` means the save returned. `unknown` means the note may have been written: check it by hand and never retry that operation or create a replacement automatically. A restart expires unexecuted confirmations and turns an interrupted execution into `unknown`. There is no undo or rollback. The ledger lives in the add-on's profile directory and keeps the full before and after text of every previewed note, so treat it as sensitive. It holds up to 256 operations and 1 MiB, is never pruned automatically, and refuses new writes when full; keep it as evidence rather than deleting it to clear an `unknown` result.

## Pause, revoke and uninstall

- Pausing stops reads for the session; turning the service off stops listening. Both keep existing approvals, and re-enabling never widens them.
- Revoking a connection in Zotero blocks further requests. Removing the client JSON alone does not revoke it.
- After revoking, run `forget --profile ... --state-root ...` to delete that profile's exact credential and archive its local record. It works with Zotero offline but does not replace revocation in Zotero. Never clear the whole Windows credential store.
- Full uninstall: revoke each connection, stop the clients and remove their configuration, `forget` each profile, then uninstall the add-on. Add-on state (approvals and note previews) stays in the Zotero profile folder `zotero-mcp-server-wangshang-one` until you delete it after a backup. Never delete the Zotero library or `zotero.sqlite`.

Unknown, older or damaged state files are refused and preserved for manual review; authorization is never reset automatically. Credentials, full notes, library content and exception text never appear in diagnostics.
