# Architecture

## Components and processes

| Component | Runs in | Responsibility |
| --- | --- | --- |
| Node bridge (`src/live-cli.ts`) | A stdio child process started by the MCP client | CLI `pair`, `recover`, `doctor`, `config`, `serve`, `forget`; MCP tool registration based on the client's note write grant; strict input and output schemas; credential file access; fixed error codes |
| Zotero add-on (`plugin/live-bootstrap.js` plus `shared/`) | Zotero (Gecko), no Node and no MCP SDK | Loopback socket, settings UI, pairing, per-client grants, read gateway, Library source, Tracker connector, note confirmation and execution |
| Library source (`shared/library-read-native.sys.mts`) | Zotero | Reads through supported Zotero JS APIs and exact local file reads; never opens `zotero.sqlite` |
| Citation Tracker | Its own add-on | Publishes `addon.api.trackerRead` (`tracker.read.api.v1`) and interprets its own state and caches |

The add-on does not start an MCP server, a system service or a login item. Model reasoning happens in the client.

## Trust boundaries

- **Model to bridge.** Tool arguments never carry identity, scope, authorization, SQL, paths or operation names. The token comes from the bridge's trusted reader closure. The bridge stores it in the leased client directory and checks the directory and file DACL through System32 `icacls` and ownership through the Windows PowerShell `Get-Acl` cmdlet. The add-on stores only token digests. Management (sources, scope, pairing approval, client note write switches, revocation, note confirmation) has no MCP tool.
- **Bridge to add-on.** A bounded loopback socket on a fixed port. Every request after `bridge.hello` is wrapped in `bridge.call` with the expected instance UUID and bridge version. The instance UUID is a binding, not cryptographic host authentication; another program under the same Windows account is not kept out.
- **Add-on to sources.** Library is built in. Tracker is associated through the fixed AddonManager record, the current `Zotero.CitationTracker` instance and its API object together. A source that disappears keeps its approvals but cannot be read.
- **User to add-on.** The native settings pane and XUL dialogs own pairing, scope, write grants and note approval. A new pending note opens a review in the main Zotero window. The dialog extracts existing note text from an inert HTML document and displays all preview content as text. Cancel or close defers the next review from that client for ten seconds. The dialog can pause the same client grant the settings pane controls.

## File map

| Path | Contents |
| --- | --- |
| `src/` | Bridge: CLI and state workspace, socket clients, MCP tool registration (`library-read-mcp`, `tracker-read-mcp`, `note-mcp`), credential file store, ZMP1 transport |
| `shared/` | Add-on modules compiled to `.sys.mjs`, some also used by the bridge: protocol identity and errors, pairing core and router, gateway, Library and Tracker contracts, gateways and hosts, note mutation, service control, settings UI, settings link |
| `plugin/` | `live-bootstrap.js`, `live-settings.sys.mjs`, `live-manifest.json`, `ui/` (preferences and dialogs), `locale/*/zotero-mcp-local.ftl`, `tsconfig.json` and `globals.d.ts` (checkJs for the two scripts) |
| `scripts/` | `local-build.mjs`, `package-local.*`, `verify-local.mjs`; product probe `probe-live-*` with `live-native-driver.js` and `vscode-driver/`; Library probe `probe-library-native.ps1`, `prepare-library-native.mjs`, `library-native-*.js` |
| `tests/` | `*.test.ts` regression suites, fixtures (`library-fixture`, `pairing-fixture`) and probe clients |
| `docs/` | This documentation set |

`scripts/package-local.mjs` defines the product: the import graph of `dist/src/live-cli.js` for the bridge, plus the add-on entries listed in `nativeEntries` (`library-read-native`, `note-native`, `note-read-host`, `native-read-socket`, `native-port-probe`, `settings-link`, `settings-ui`). `tests/workspace-boundaries.test.ts` fails if any file in `src/` or `shared/` falls outside that graph.

Generated directories: `dist/` (build output), `node_modules/`, `.scaffold/build` (installable XPI), `.artifacts/` (deliveries, generated probe profiles and evidence). All are git-ignored; `.artifacts` may hold sensitive test state and is not a cache.

## Lifecycle

Each add-on startup owns one run: its source, host, listener and settings registration. Stopping first withdraws reachable interfaces, then waits for in-flight initialization and releases late settings registrations. A replacement run waits for the old one to stop. Startup does not wait on Zotero's own initialization promise.

Revocation, pause, turning the service or a source off, changing scope and disabling a client's note writes restrict access in memory before persisting. A failed save leaves the affected access restricted until reload. Initialization pauses approvals, then reads the persistent service switch (missing means off). Turning the service off stops listening, cancels open pairing and keeps active approvals and credentials. Pause keeps listening; resume cannot override a persistent off switch or a store fault.

## Invariants

1. The service and all sources default to off. Approvals are per client and bound to source owner, contract, capabilities and, for Library, scope and stable library identities.
2. Reads use the intersection of the client's frozen approval and the current source setting. Widening a source never widens an existing client.
3. Authority, Library scope and note ledger stores save atomically using a compare-and-swap against the last known file text immediately before writing. The successful save establishes the new snapshot.
4. Unknown, older or damaged state is refused and preserved, never guessed, migrated or reset.
5. Budgets (time, bytes, concurrency, cursors) are enforced by the gateway and the source; exceeding them fails, results are never silently truncated. Cancelled work keeps its slot until the source task settles.
6. Cursors are bound to client, approval, source instance, full query and data revision; revocation, unload, data change or restart invalidates them.
7. Notes use per-note etags independently of the Library read revision. Native approval runs a single Zotero transaction that creates a child note or appends escaped paragraphs while preserving existing HTML. Each operation ID gets at most one save attempt.
8. Reads never write to Zotero or Tracker, mark items read, change monitoring, download, index, OCR or contact the network.
9. Diagnostics carry fixed codes only, never credentials, content, exception text or paths.

## Note recovery

The note coordinator serializes confirmation, grant changes and ledger writes. It keeps the preview in memory, checks permission and expiry within the native transaction, and writes a durable marker immediately before the save. In-process failures before the save settle definitively. A crash across the save boundary or a later failure leaves the marker available for status reconciliation against the authorized native note. The ledger and Zotero commit separately. Time and count pruning apply to terminal results, and unresolved markers remain available.

No reliable editor-open API has been established for this build. The transaction detects saved changes through the etag. An open editor can still hold unsaved text or save again after the append.
