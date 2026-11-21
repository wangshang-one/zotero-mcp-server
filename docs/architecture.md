# Architecture

## Components and processes

| Component | Runs in | Responsibility |
| --- | --- | --- |
| Node bridge (`src/live-cli.ts`) | A stdio child process started by the MCP client | CLI `pair`, `recover`, `doctor`, `config`, `serve`, `forget`; static MCP tools; strict input and output schemas; credential access; fixed error codes |
| Zotero add-on (`plugin/live-bootstrap.js` plus `shared/`) | Zotero (Gecko), no Node and no MCP SDK | Loopback socket, settings UI, pairing, per-client grants, read gateway, Library source, Tracker connector, note confirmation and execution |
| Library source (`shared/library-read-native.sys.mts`) | Zotero | Reads through supported Zotero JS APIs and exact local file reads; never opens `zotero.sqlite` |
| Citation Tracker | Its own add-on | Publishes `addon.api.trackerRead` (`tracker.read.api.v1`) and interprets its own state and caches |
| Credential helper (`native/windows-credential-helper.cs`) | Short-lived Windows process | Reads and writes the bridge's own Windows Credential Manager entries |

The add-on does not start an MCP server, a system service or a login item. Model reasoning happens in the client.

## Trust boundaries

- **Model to bridge.** Tool arguments never carry identity, scope, authorization, SQL, paths or operation names. The token comes from the bridge's trusted reader closure. Management (sources, scope, pairing approval, revocation, note confirmation) has no MCP tool.
- **Bridge to add-on.** A bounded loopback socket on a fixed port. Every request after `bridge.hello` is wrapped in `bridge.call` with the expected instance UUID and bridge version. The instance UUID is a binding, not cryptographic host authentication; another program under the same Windows account is not kept out.
- **Add-on to sources.** Library is built in. Tracker is associated through the fixed AddonManager record, the current `Zotero.CitationTracker` instance and its API object together. A source that disappears keeps its approvals but cannot be read.
- **User to add-on.** Only the native settings pane and XUL dialogs can approve pairing, change scope or confirm a note. Client names and previews are shown as plain text.

## File map

| Path | Contents |
| --- | --- |
| `src/` | Bridge: CLI and state workspace, socket clients, MCP tool registration (`library-read-mcp`, `tracker-read-mcp`, `note-mcp`), credential helper and store, ZMP1 transport |
| `shared/` | Add-on modules compiled to `.sys.mjs`, some also used by the bridge: protocol identity and errors, pairing core and router, gateway, Library and Tracker contracts, gateways and hosts, note mutation, service control, settings UI, settings link |
| `plugin/` | `live-bootstrap.js`, `live-settings.sys.mjs`, `live-manifest.json`, `ui/` (preferences and dialogs), `locale/*/zotero-mcp-local.ftl`, `tsconfig.json` and `globals.d.ts` (checkJs for the two scripts) |
| `native/` | C# credential helper source |
| `scripts/` | `local-build.mjs`, `package-local.*`, `verify-local.mjs`, `build-*.ps1`; product probe `probe-live-*` with `live-native-driver.js` and `vscode-driver/`; Library probe `probe-library-native.ps1`, `prepare-library-native.mjs`, `library-native-*.js` |
| `tests/` | `*.test.ts` regression suites, fixtures (`library-fixture`, `pairing-fixture`), credential children, probe clients |
| `docs/` | This documentation set |

`scripts/package-local.mjs` defines the product: the import graph of `dist/src/live-cli.js` for the bridge, plus the add-on entries listed in `nativeEntries` (`library-read-native`, `note-native`, `note-read-host`, `native-read-socket`, `native-port-probe`, `settings-link`, `settings-ui`). `tests/workspace-boundaries.test.ts` fails if any file in `src/` or `shared/` falls outside that graph.

Generated directories: `dist/` (build output), `node_modules/`, `.scaffold/build` (installable XPI), `.artifacts/` (deliveries, generated probe profiles and evidence). All are git-ignored; `.artifacts` may hold sensitive test state and is not a cache.

## Lifecycle

Each add-on startup owns one run: its source, host, listener and settings registration. Stopping first withdraws reachable interfaces, then waits for in-flight initialization and releases late settings registrations. A replacement run waits for the old one to stop. Startup does not wait on Zotero's own initialization promise.

Revocation, pause, turning the service or a source off and scope changes restrict access in memory first and only then persist; a failed save leaves access restricted and the store faulted until reload. Initialization pauses approvals, then reads the persistent service switch (missing means off). Turning the service off stops listening, cancels open pairing and keeps active approvals and credentials. Pause keeps listening; resume cannot override a persistent off switch or a store fault.

## Invariants

1. The service and all sources default to off. Approvals are per client and bound to source owner, contract, capabilities and, for Library, scope and stable library identities.
2. Reads use the intersection of the client's frozen approval and the current source setting. Widening a source never widens an existing client.
3. Every persistent change to grants is saved, read back, validated and compared before it takes effect. Any save or readback failure stops access until reload.
4. Unknown, older or damaged state is refused and preserved, never guessed, migrated or reset.
5. Budgets (time, bytes, concurrency, cursors) are enforced by the gateway and the source; exceeding them fails, results are never silently truncated. Cancelled work keeps its slot until the source task settles.
6. Cursors are bound to client, approval, source instance, full query and data revision; revocation, unload, data change or restart invalidates them.
7. Notes: plain text only, one native confirmation per operation, at most one execution attempt per operation ID, `unknown` is never retried.
8. Reads never write to Zotero or Tracker, mark items read, change monitoring, download, index, OCR or contact the network.
9. Diagnostics carry fixed codes only, never credentials, content, exception text or paths.
