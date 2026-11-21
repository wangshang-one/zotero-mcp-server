# Contract

The bridge protocol between the Node bridge and the Zotero add-on, the source contracts and the persisted formats. It is independent of the external MCP standard. A declared capability or a registered source is never a grant.

## Versions and persisted formats

| Item | Version | Where |
| --- | --- | --- |
| Bridge / provider contract | 1 / 1 | `shared/bridge-protocol.sys.mts` |
| Required capabilities | `pairing.v1`, `source-binding.v1`, `library.read.api.v1`, `library.scope.v1`; the note host adds `library.notes.mutate.v1` | same |
| Library contract | 1 | `shared/library-read-contract.sys.mts` |
| Tracker contract | 1, API `tracker.read.api.v1` | `shared/tracker-read-contract.sys.mts` |
| Add-on instance | `instance.json` schema 1, `zotero-mcp-instance` (2 KiB) | Zotero profile folder `zotero-mcp-server-wangshang-one/` |
| Read authority | `authority.json` schema 1, `zotero-mcp-authority` (128 KiB) | same |
| Library scope | `library-scope.json` schema 1, `zotero-mcp-library-scope` (8 KiB) | same |
| Service switch | `service.json` requires `schemaVersion: 1` (2 KiB) | same |
| Note ledger | `note-ledger.json` schema 1, `zotero-mcp-note-ledger` (1 MiB) | same |
| Client connection / profile | schema 1 / 1, `protocol: zotero-mcp-v1` / `format: zotero-mcp-client` | user-chosen state root, one directory per 32-hex profile |
| Client credential | `c-<32-hex client ID>.token`, 64 lowercase hex characters | client directory under the selected state root |

These versions are independent of the package version, source runtime epochs, data revisions and grant revisions. Files with an earlier or unknown version are preserved and refused with `RE_PAIR_REQUIRED`. This reset requires a new pairing for every client.

Client state root (`src/live-workspace.ts`): the user passes it explicitly. It must be an absolute, normalized path that is not a drive root and not inside the bridge's installation directory. Every existing path segment is checked, and a symbolic link or junction anywhere in it is refused. Each profile has its own `client-<profile>` directory, held by an exclusive named-pipe lease for the life of the process (a second process gets `STATE_STORE_BUSY`). Its files (`connection.json`, `profile.json`) are at most 8 KiB, written to a temporary file, renamed and read back; an unknown or damaged file is preserved and refused.

The directory and token file DACL may grant effective access only to the current Windows user, SYSTEM and built-in Administrators. System32 `icacls /save` supplies the DACL in SDDL. The bridge verifies ownership separately with the built-in Windows PowerShell `Get-Acl` cmdlet. Only the current user, SYSTEM and built-in Administrators may own the directory or token. An unsafe or unrecognized DACL returns `CREDENTIAL_ACL_UNSAFE`. Inspection failures return `CREDENTIAL_STORE_UNAVAILABLE`. The empty temporary token file is checked before writing the token, flushed and atomically renamed in the same directory. Reads check the DACL again before opening the file.

## Wire protocol

ZMP1 frame: the 4-byte magic `ZMP1`, a 4-byte big-endian length, then a UTF-8 JSON body. Loopback only.

`bridge.hello` takes exactly `operation`, `instanceId` and `bridgeVersion`. The reply is `{ instanceId, bridgeVersion, providerContractVersion, capabilities }`. The bridge checks structure, then instance, exact versions, then required capabilities, before it reads the credential file or sends a token. Unknown optional capabilities are ignored and grant nothing. While paused, `hello` returns `SERVICE_UNAVAILABLE`.

Every other request is `{ operation: 'bridge.call', instanceId, bridgeVersion: 1, request }`. Unbound requests return `INCOMPATIBLE_PROTOCOL`.

| Request operation | Fields | Purpose |
| --- | --- | --- |
| `pair.request` | `name` | Start a session inside an open pairing window |
| `pair.status`, `pair.claim`, `pair.cancel` | `sessionId`, `sessionSecret` | Poll, claim the token once, or cancel |
| `client.status`, `client.activate` | `token` | Own status and effective `noteWrite` flag; activate after the credential is stored |
| `library.read` | `token`, `query` | Library read (see below) |
| `tracker.read` | `token`, `query` | Tracker read (see below) |
| `note.prepare` | `token`, `change` | Freeze a note change for native confirmation |
| `note.execute`, `note.status` | `token`, `operationId` | Execute a confirmed change; read its durable result |

Execution order: authenticate the client, route statically, check current policy and the frozen approval, validate input strictly, build a trusted context, read the source, then recheck authorization, instance and revision before returning.

Error precedence inside one request: an unbound request is `INCOMPATIBLE_PROTOCOL`; then the request shape (missing or extra fields: `INVALID_INPUT`); then the token (`UNAUTHENTICATED`, `NOT_ACTIVE`, or `SERVICE_UNAVAILABLE` while paused); then the source permission (`FORBIDDEN`); only then the query itself (`INVALID_INPUT`).

## MCP tools

The bridge registers note tools when `client.status` reports an enabled, currently usable write grant at MCP session startup. Turning the client switch off pauses the saved grant immediately and cancels that client's prepared and approved operations. Re-enabling it saves the current effective identity-pinned Library scope. Revocation removes the grant. Source and service restrictions still apply. Restart the MCP connection to refresh the tool list.

| Tool | Query | Arguments |
| --- | --- | --- |
| `library_libraries` | `libraries` | `limit`, optional `cursor` |
| `library_items` | `items` | `libraryID`, `limit`, optional `cursor`, `search` (≤256), `collection`, `itemType` |
| `library_details` | `detail` | `item` |
| `library_collections` | `collections` | `libraryID`, `limit`, optional `cursor` |
| `library_children` | `children` | `item`, `content` = attachments, notes or annotations, `limit`, optional `cursor` |
| `library_text` | `text` | `item`, `mode` = indexed (optional `cursor`) or pdf-page (`pageIndex` 0 to 9999, no cursor) |
| `tracker_records` | `records` | `limit`, optional `cursor` |
| `tracker_details` | `detail` | `item` |
| `tracker_relations` | `relations` | `item`, `direction` = citations or references, `limit`, optional `cursor` |
| `library_prepare_note` | `note.prepare` | `kind` = create (`parent`, `text`) or edit (`item`, `text`) |
| `library_execute_note` | `note.execute` | `operationId` |
| `library_note_result` | `note.status` | `operationId` |

An item is `{ libraryID, key }` with a positive safe integer and an 8-character uppercase alphanumeric key. `limit` is 1 to 50. Cursors are opaque and issued by the gateway as UUIDs: Library tools accept only a UUID cursor, Tracker tools any string of 1 to 100 characters. Read tools are annotated read-only, non-destructive and closed-world.

## Library contract 1

The binding is `providerId: zotero-library`, `owner: zotero-mcp-server@wangshang-one`, `contractVersion: 1`, `api: library.read.api.v1`, capabilities `library.metadata.read`, `library.notes.read`, `library.text.read`, plus `scope` and `identities`. `scope` is `{ libraries, notes, text }` with at most 64 sorted unique library IDs. `identities` pins each library as `{ libraryID, type: user|group, groupID }` so that a reused local ID never inherits old consent.

Metadata covers fields, abstract, tags, collections and attachment lists; notes covers notes and annotations; text covers the full-text index and PDF pages. Out-of-scope, trashed and missing items all return the same `not-found`. Indexed text comes in chunks of 8192 UTF-16 code units from the existing cache only. PDF page mode uses Zotero 10.0.7's worker; other versions return `unsupported`; `pageLabel` is always null. Missing file, not indexed, unsupported, encrypted, corrupt, empty text and page out of range are distinct results; there is no OCR, password prompt or download.

Result envelope: `schema: library.read.result.v1`, `requestId`, `instanceId`, `providerId`, `revision`, `coverage: { basis: authorized-local-library, network: false }`, `data` (page, present, not-found, text or unavailable) and optional `nextCursor`.

## Tracker contract 1

The binding is `providerId: citation-tracker`, `owner: zotero-citation-tracker@wangshang-one`, `contractVersion: 1`, `api: tracker.read.api.v1`, capabilities `tracker.records.read`, `tracker.details.read`, `tracker.relations.read`, approved as one unit. The source API offers metadata, `stamp()`, `onDispose()` and `read(query, revision, signal, maxBytes, assertAuthorized)`. The revision has four parts: runtime epoch, state, monitoring and cache.

Result envelope: `schema: tracker.read.result.v1`, `requestId`, `providerId`, `capabilityId`, `revision`, `coverage: { basis: tracker-collected-records, completeNetwork: false, monitoring: current|unavailable }`, `data` and optional `nextCursor`. Records never open caches (`metadata.availability: not-requested`). Details return bounded title and DOI only when target, seed and check time match; otherwise availability is missing, corrupt, unavailable, stale or mismatch. Relations come from persisted citation history (citing work to tracked seed, `discoveredAt: null`); references return `unavailable/not-persisted`.

## Note changes

`library.note.operation.v1` carries `operationId`, `state` (prepared, approved, executing, committed, cancelled, expired, unknown), `target`, `expiresAt`, `retryAllowed: false`, and optionally `failureCode` (STATE_CHANGED, FORBIDDEN, CANCELLED, NATIVE_FAILED), `kind` and `preview` (`target`, `parent`, `before`, `after`, `version`). Text is plain, non-blank, without NUL and at most 2500 UTF-8 bytes; the native adapter escapes it into note HTML. The preview expires after two minutes. Execution atomically persists `executing`, then runs one Zotero transaction that checks sync version, local client version, `dateModified`, the current body and the source revision.

## Budgets

| Boundary | Limit |
| --- | --- |
| Page size | 1 to 50 rows |
| Gateway read timeout (product host) | 10 s |
| In-flight reads: global / per client / per source | 8 / 4 / 4 |
| Cursor pool: global / per client, lifetime | 128 / 32, 5 min |
| Directory per library or parent | 10000 IDs |
| Index file / PDF file | 1 MiB / 32 MiB |
| Index chunk or page text | 8192 UTF-16 code units |
| Socket request / response | 4 KiB / 256 KiB |
| Socket connections / absolute deadline | 8 / 11 s |
| Note queue | 16 queued or executing, executed serially |
| Note ledger | 256 operations, 128 write grants, 1 MiB |
| Tracker titles / DOIs | 512 / 256 characters |

The whole envelope and cursor count toward the response budget. JSON escaping counts toward the 4 KiB request.

## Errors

The error envelope is exactly `{ error: CODE }` from the fixed list in `shared/bridge-protocol.sys.mts`; the Tracker path also allows `SOURCE_CORRUPT` and `SOURCE_RECOVERY_REQUIRED`. Unknown internal errors become `INTERNAL_ERROR`, unknown but well-formed peer codes `REMOTE_ERROR`, malformed replies `INVALID_RESPONSE`. Instance mismatch is `INSTANCE_MISMATCH`, version mismatch `INCOMPATIBLE_PROTOCOL`, missing capability `UNSUPPORTED_CAPABILITY`. MCP failures set `isError: true` with only the code as text. Timeouts and cancellations are never a reason to retry pairing, activation or a note write.
