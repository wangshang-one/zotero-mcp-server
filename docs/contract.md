# Contract

The bridge protocol between the Node bridge and the Zotero add-on, the source contracts and the persisted formats. It is independent of the external MCP standard. A declared capability or a registered source is never a grant.

## Versions and persisted formats

| Item | Version | Where |
| --- | --- | --- |
| Bridge / provider contract | 1 / 1 | `shared/bridge-protocol.sys.mts` |
| Required capabilities | `pairing.v1`, `source-binding.v1`, `library.read.api.v1`, `library.scope.v1`; the operation host adds `library.operations.v1` | same |
| Library contract | 1 | `shared/library-read-contract.sys.mts` |
| Tracker contract | 1, API `tracker.read.api.v1` | `shared/tracker-read-contract.sys.mts` |
| Add-on instance | `instance.json` schema 1, `zotero-mcp-instance` (2 KiB) | Zotero profile folder `zotero-mcp-server-wangshang-one/` |
| Read authority | `authority.json` schema 1, `zotero-mcp-authority` (128 KiB) | same |
| Library scope | `library-scope.json` schema 1, `zotero-mcp-library-scope` (8 KiB) | same |
| Service switch | `service.json` requires `schemaVersion: 1` (2 KiB) | same |
| Operation log and write grants | `operation-log.json` schema 2, `zotero-mcp-operation-log` (2 MiB per client) | same |
| Client connection / profile | schema 1 / 1, `protocol: zotero-mcp-v1` / `format: zotero-mcp-client` | user-chosen state root, one directory per 32-hex profile |
| Client credential | `c-<32-hex client ID>.token`, 64 lowercase hex characters | client directory under the selected state root |

These versions are independent of the package version, source runtime epochs, data revisions and grant revisions. Files with an earlier or unknown version are preserved and refused with `RE_PAIR_REQUIRED`. The Z1 version reset requires a new pairing for every client. The operation log is separate from the Z1 note ledger. Z3a refuses and preserves schema-1 operation logs without migration.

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
| `operation.prepare` | `token`, `items`, `deadline` for identifier adds | Prepare and log a batch of changes. The socket client supplies the deadline in Unix milliseconds. |
| `operation.result` | `token`, `batchId` | Read a batch result and reconcile an uncertain save |
| `operation.undo` | `token`, `selection` | Prepare a batch of inverses |
| `operation.list` | `token`, `limit` | List recent batch summaries for this client |

Execution order: authenticate the client, route statically, check current policy and the frozen approval, validate input strictly, build a trusted context, read the source, then recheck authorization, instance and revision before returning.

Error precedence inside one request: an unbound request is `INCOMPATIBLE_PROTOCOL`; then the request shape (missing or extra fields: `INVALID_INPUT`); then the token (`UNAUTHENTICATED`, `NOT_ACTIVE`, or `SERVICE_UNAVAILABLE` while paused); then the source permission (`FORBIDDEN`); only then the query itself (`INVALID_INPUT`).

## MCP tools

The bridge registers the four operation tools when `client.status` reports an enabled, currently usable write grant at MCP session startup. Turning the client switch off pauses writes immediately, clears its automatic capability list, turns `tier2Allowed` off and cancels its pending client-requested batches. Re-enabling saves the current effective identity-pinned Library scope with automatic execution and Tier 2 off. Revocation removes the grant. Source and service restrictions still apply. Restart the MCP connection to refresh the tool list.

| Tool | Query | Arguments |
| --- | --- | --- |
| `library_libraries` | `libraries` | `limit`, optional `cursor` |
| `library_items` | `items` | `libraryID`, `limit`, optional `cursor`, `search` (≤256), `collection`, `itemType` |
| `library_details` | `detail` | `item`, optional boolean `editable` |
| `library_collections` | `collections` | `libraryID`, `limit`, optional `cursor` |
| `library_children` | `children` | `item`, `content` = attachments, notes or annotations, `limit`, optional `cursor` |
| `library_text` | `text` | `item`, `mode` = indexed (optional `cursor`) or pdf-page (`pageIndex` 0 to 9999, no cursor) |
| `tracker_records` | `records` | `limit`, optional `cursor` |
| `tracker_details` | `detail` | `item` |
| `tracker_relations` | `relations` | `item`, `direction` = citations or references, `limit`, optional `cursor` |
| `library_prepare` | `operation.prepare` | `items`: 1 to 50 changes discriminated by `capability` (see Library operations). |
| `library_result` | `operation.result` | `batchId` |
| `library_undo` | `operation.undo` | Either `batchId` or 1 to 50 unique `itemIds` |
| `library_operations` | `operation.list` | Optional `limit` (1 to 50, default 20) |

An item or collection identity is `{ libraryID, key }` with a positive safe integer and an 8-character uppercase alphanumeric key. `limit` is 1 to 50. Cursors are opaque and issued by the gateway as UUIDs: Library tools accept only a UUID cursor, Tracker tools any string of 1 to 100 characters. Read tools are annotated read-only, non-destructive and closed-world. The four operation tools are not read-only: `library_operations` and `library_result` may persist the documented expiry and retention prune.

## Library contract 1

The binding is `providerId: zotero-library`, `owner: zotero-mcp-server@wangshang-one`, `contractVersion: 1`, `api: library.read.api.v1`, capabilities `library.metadata.read`, `library.notes.read`, `library.text.read`, plus `scope` and `identities`. `scope` is `{ libraries, notes, text }` with at most 64 sorted unique library IDs. `identities` pins each library as `{ libraryID, type: user|group, groupID }` so that a reused local ID never inherits old consent.

Metadata covers fields, abstract, tags, collections and attachment lists; notes covers notes and annotations; text covers the full-text index and PDF pages. Out-of-scope, trashed and missing items all return the same `not-found`. Indexed text comes in chunks of 8192 UTF-16 code units from the existing cache only. PDF page mode uses Zotero 10.0.7's worker; other versions return `unsupported`; `pageLabel` is always null. Missing file, not indexed, unsupported, encrypted, corrupt, empty text and page out of range are distinct results; there is no OCR, password prompt or download.

Note rows in details and children carry a lowercase SHA-256 `etag` of the UTF-8 JSON array `[libraryID, key, dateModified, noteHTML]`. A sync upload that only increments Zotero's item version leaves the etag valid. When the body exceeds 65,536 UTF-16 code units or its JSON string exceeds 240 KiB, the row carries `note: null` with the etag of the full HTML.

Result envelope: `schema: library.read.result.v1`, `requestId`, `instanceId`, `providerId`, `revision`, `coverage: { basis: authorized-local-library, network: false }`, `data` (page, present, not-found, text or unavailable) and optional `nextCursor`.

## Tracker contract 1

The binding is `providerId: citation-tracker`, `owner: zotero-citation-tracker@wangshang-one`, `contractVersion: 1`, `api: tracker.read.api.v1`, capabilities `tracker.records.read`, `tracker.details.read`, `tracker.relations.read`, approved as one unit. The source API offers metadata, `stamp()`, `onDispose()` and `read(query, revision, signal, maxBytes, assertAuthorized)`. The revision has four parts: runtime epoch, state, monitoring and cache.

Result envelope: `schema: tracker.read.result.v1`, `requestId`, `providerId`, `capabilityId`, `revision`, `coverage: { basis: tracker-collected-records, completeNetwork: false, monitoring: current|unavailable }`, `data` and optional `nextCursor`. Records never open caches (`metadata.availability: not-requested`). Details return bounded title and DOI only when target, seed and check time match; otherwise availability is missing, corrupt, unavailable, stale or mismatch. Relations come from persisted citation history (citing work to tracked seed, `discoveredAt: null`); references return `unavailable/not-persisted`.

## Library operations

The shared catalog records each capability's ID, base tier, input schema, affected objects, inverse strategy and `autoAllowed`. The `metadata.` namespace always requires native review. Tier 0 is read. Reserved capabilities are rejected.

Each grant binds the client to the current effective Library scope and stores `enabled`, `automaticCapabilities` (a list of capability IDs) and `tier2Allowed`. The switches start off and the list starts empty. An accepted batch is queued automatically after its pending record is saved only when every item has effective tier 1, its capability allows automation and is on the client's list, and its inverse data fits. A batch with any other item requires native review. A client-requested batch containing effective tier 2 requires `tier2Allowed` at preparation and execution, even for MCP undo. Native review requires a separate affirmative tick for each tier 2 item.

The pinned library identity makes all group-library items tier 2. In a personal library, a note edit stays tier 1 only with a retained creation by this client and an uninterrupted chain of the client's committed note, tag and membership changes. Each recorded before-etag must match the previous after-etag, and the current note must match the end of the chain. An unresolved write, a subsequent tier 2 edit by the client or a trash inverse removes that proof. Missing or expired history gives tier 2. The item's returned `tier` is its effective tier. Etags reflect saved state. Zotero exposes no API to detect unsaved typing in an open note editor, so keep the editor closed for notes an automatic client appends to or replaces.

Preparation validates every input and target before admitting one batch. The current effective scope grants whole libraries by pinned identity. Every reference, including the optional parent, must be in the target's approved library. Cross-library references and access beyond the grant return `FORBIDDEN`. A missing, trashed or inactive target within scope returns `STATE_CHANGED` at preparation. `library_collections` returns collection identities, names and parent keys within that scope.

| Capability | Fields beside `capability` | Preconditions and inverse |
| --- | --- | --- |
| `note.create` | `parent`, `text` | Reserve an absent note key under a live regular item. Undo trashes the note at its guarded after-etag. |
| `note.append` | `item`, `baseEtag`, `text` | Match the note-read etag. Undo restores exact before-HTML at the guarded after-etag. |
| `note.replace` | `item`, `baseEtag`, `text` | Match the note-read etag and replace the entire body using the note-create text pipeline. Undo restores exact before-HTML at the guarded after-etag. |
| `metadata.edit` | `item`, `baseEtag`, `fields`, optional `creators` | Match the regular-item metadata etag. The native review shows each change. Undo restores changed fields and creators only while those values still match their saved after-values. |
| `item.add_by_identifier` | `library` (positive Library ID), optional `collection`, `identifier: { type, value }` | Fetch bibliographic metadata through Zotero's search translators and refuse DOI or ISBN duplicates. Undo moves the created item to Zotero Trash if its saved after-etag still matches. |
| `item.tag.add` | `item`, `tag` | Require absence of the tag or an NFC-equivalent spelling (`TAG_ALREADY_PRESENT` otherwise). Undo removes the tag if it is still manual. |
| `item.tag.remove` | `item`, `tag` | Require presence (`TAG_ABSENT`) and manual type 0 (`TAG_NOT_MANUAL`). Undo reapplies the original type 0 if no NFC-equivalent tag is present. |
| `collection.item.add` | `collection`, `item` | Require absence from that collection (`COLLECTION_ITEM_ALREADY_PRESENT` otherwise). Undo removes the item if still a member. |
| `collection.item.remove` | `collection`, `item` | Require membership (`COLLECTION_ITEM_ABSENT` otherwise). Undo restores it if still absent. |
| `collection.create` | `library` (positive Library ID), optional `parent`, `name` | Reserve an absent collection key. Omit the parent for a root collection. Undo moves it to Zotero Trash if it is still under the original parent, has the original name and has no items or subcollections, including trashed children. |
| `collection.rename` | `collection`, `name` | Capture the current name (`COLLECTION_NAME_UNCHANGED` for an identical requested name). Apply only if the name matches the captured value. Undo restores the original name if it fits 4 KiB UTF-8 and the new name still matches. |

The six tag and collection capabilities are tier 1 in a personal library and eligible for per-capability automatic execution. Tags and collection names are trimmed and limited to 1 to 255 UTF-16 code units. Soft hyphen (U+00AD), ZWNJ, ZWJ and emoji tag characters (U+E0020 to U+E007F) are allowed. Other Unicode control and format characters, including bidi controls, are refused. Stored values are matched exactly, with case preserved. NFC equivalence is checked only to prevent additions that would create duplicate spellings. Tags support regular items, notes and attachments through Zotero's item tag API. Collection membership is for top-level regular items, notes and attachments. Annotation items are excluded. A collection must be active, including its ancestors. Tag and membership guards track the specific relation, so unrelated tags, memberships and metadata do not invalidate them. Note etags include Zotero's `dateModified`. Tag and collection membership changes bump the item's Date Modified. Successful tag and membership changes to notes record the before- and after-etags for provenance. Lines in note text become escaped paragraphs. Append inserts before the closing tag of an existing schema wrapper or at the end of an unwrapped note, preserving existing bytes.

Pass `editable: true` to `library_details` to include an `editable` object for a regular item. Its `etag` covers the item type, all raw editable values and the ordered creator list. Its `creatorTypes` lists allowed roles. Its `fields` maps additional field names to formatted values or null for unset fields. Read names in `reusedFields` from the row's existing `fields` or `title`. Names in `omittedFields` still contribute to the etag and their values were omitted to fit the read budget. The default response keeps the original projection.

`metadata.edit` takes a map from type-specific Zotero field names to strings or null to clear. The item must be regular. The names `itemType`, `dateAdded`, `dateModified`, `key` and `version` are refused. Each string is limited to 64 KiB UTF-8. Soft hyphen, ZWNJ, ZWJ and emoji tag characters are allowed, as are CR and LF in `abstractNote` and `extra`. Other control and format characters, including bidi controls, are refused. Optional `creators` replaces the ordered list and takes up to 100 strict objects with a type-valid `creatorType` and either `firstName` and `lastName` or `name`. Each name part has a 4096 UTF-16 code unit limit and follows the single-line character rules. Send an empty creator array to clear the list. At least one field or creator list change is required. An invalid field, creator role, multipart date input, invalid value or unchanged requested value after Zotero normalization returns `INVALID_INPUT`. Supply `accessDate` as a calendar date in `YYYY-MM-DD` or a SQL timestamp in `YYYY-MM-DD HH:MM:SS` accepted by Zotero. Substitution tokens such as `CURRENT_TIMESTAMP` return `INVALID_INPUT`. Metadata is tier 1 in a personal library and tier 2 in a group library.

Metadata review shows formatted before and after values and includes their raw values when formatting changes either one. Guards use the raw values. Creator summaries show the last and first names separately, or identify the single-field name mode.

An identifier add accepts `doi`, `isbn`, `pmid` or `arxiv` and remains subject to the existing Library-write grant. Personal adds are tier 1 with per-capability automatic execution off by default. Group adds are tier 2. Supply at most 10 adds per batch. Identifier inverses use the general undo batch limit. Identifiers are trimmed and limited to 1024 UTF-16 code units. A DOI is lowercased and stripped of trailing periods, commas and semicolons and any `doi:`, `info:doi/`, `urn:doi:` or DOI resolver prefix. Resolver forms include `doi.org/`, `dx.doi.org/` and `www.doi.org/`, with or without an HTTP(S) scheme. The full suffix is decoded, including any query or fragment. Hyphens and spaces are accepted in ISBN input. ISBN-10 and ISBN-13 must pass their checksums, and valid ISBNs are saved as ISBN-13. A PMID contains digits only. Old and new arXiv IDs accept an optional version suffix. URL adds are deferred because Zotero's web translators need a loaded document in a hidden browser.

Preparation validates local targets, authorization and repeated normalized identifiers in the serial operation queue. The destination collection must be active, editable and in the requested library, or preparation returns `FORBIDDEN`. Each client can run two identifier prepares concurrently. Each outstanding lookup batch reserves one of the client's eight pending-batch slots. Exceeding either limit returns `BUSY` before any lookup charge. Each lookup takes one unit from the client's existing 200-item rolling hourly budget. The log records the charge before the lookup can start and retains it if preparation later fails or is cancelled. Admission charges any remaining items. Concurrent translator lookups run outside the queue with saving disabled and a 30 s deadline per lookup. The queue rechecks grants, scope and local targets before admission. Pausing or revoking the client stops waiting for its outstanding lookups and discards their results. Zotero may finish translator requests already in flight.

The review shows bounded excerpts of the title, creators, year, publication and item type, along with the identifier and any supplied collection path. The importer maps base fields to the item's Zotero fields and defaults a missing creator role to the item's primary creator type. Invalid Zotero fields and creators are omitted and flagged in the review. The importer checks metadata text limits, drops the `CURRENT_TIMESTAMP` access-date placeholder and keeps up to 100 valid creators. `NOT_FOUND`, `LOOKUP_FAILED` and lookup `TIMEOUT` settle individual items without blocking successful ones. A batch with only prepare refusals finishes with `approval: null`. Only admitted items affect the later batch state and automatic eligibility.

An add checks the requested and fetched DOI or ISBN against active items in the target library. Matching checks native fields and `DOI:` and `ISBN:` lines in Extra for every item type. The importer uses those lines to retain identifiers when the item type lacks the corresponding field. Trashed items are excluded. Duplicate detection scans the library's DOI, ISBN and Extra values several times per add, including once inside the write transaction. These scans are acceptable for typical libraries and a candidate for a future index. An existing match returns `DUPLICATE` and its key. A match first discovered after review conflicts the selected transaction and cancels other selected items. Two proposed adds in the same batch with a shared DOI or ISBN in the same library return `INVALID_INPUT` before review. Execution uses the previously fetched metadata and creates one regular item with optional collection membership. It creates no attachments, snapshots, PDFs, child notes, tags or relations. Undo checks an after-etag covering the saved item and its tags, relations, memberships and child notes and attachments, including trashed children.

Identifier results use `details: { identifier, duplicateKey }` with the normalized identifier and a null duplicate key unless a match was found. An add that failed, conflicted, expired or was cancelled has `target: null`. Successful adds and their inverses identify the created item with `target`. Schema 2 records the normalized identifier, reserved or created key, guards, duplicate key when applicable and an evictable preview. Full fetched metadata stays in memory until the pending batch settles.

Each batch may change a given note body, regular item's metadata, (item, tag), (collection, item) or collection identity only once. Inverses that trash a created object cannot be combined with tag or membership changes involving that object. Invalid shapes, duplicate targets or NFC-equivalent additions to the same item return `INVALID_INPUT` and create no batch. A stale note or metadata etag or occupied reserved create key at preparation returns `STATE_CHANGED`.

`library.operation.batch.v1` returns `batchId`, `capabilities`, `approval`, `state`, `createdAt`, `expiresAt`, `finishedAt`, `retryAllowed: false` and `items`. Timestamps are Unix milliseconds. Each item has `itemId`, `capability`, `tier`, `target`, `state`, `failureCode`, `undoState` and `reverses` (original item ID for an inverse). Tag items add `details: { tag }`, membership items `details: { collection }`, creation `details: { name, parent }` (null parent at the root), and rename `details: { name }` (the original requested name). Metadata items add `details: { fields, creators }` with the edited field names and a boolean indicating creator replacement. A metadata or membership item's `target` is its item identity. A collection create or rename targets the collection identity. `library.operation.list.v1` returns recent summaries with batch ID, state, capabilities, approval, creation and finish times, item count and undoable item count. `approval` is `automatic` or `user` once execution is attempted, and `null` before any execution attempt. Status and list check current Library authorization and return only the authenticated client's batches. A missing, pruned or out-of-scope batch is `FORBIDDEN`.

- `pending` awaits native approval or automatic execution. Declining or unticking yields `cancelled`. An expired review or a restart with a still-pending batch yields `expired`.
- Approval reloads the touched Zotero data and checks all selected preconditions in one transaction. After rollback, affected objects are reloaded and newly created objects are unloaded from Zotero's registry. Any mismatch rolls back all selected items. Mismatched items are `conflict` with `STATE_CHANGED`. Other selected items are `failed` with `CANCELLED`. Unticked items remain `cancelled`.
- A durable `unknown` marker precedes the first save. Before the transaction commits, the marker records the actual saved guards and hashes. A completed transaction is `committed`. A definite pre-save failure is `failed`, with `FORBIDDEN`, `CANCELLED` or `NATIVE_FAILED` when known.
- Result reconciles an unknown batch using one native read transaction. All selected items matching the saved after-state establishes `committed`. All matching their original guards or absent create keys establishes `failed`. Mixed, unavailable or ambiguous evidence stays `unknown`. No path retries the save.

Undo prepares an inverse batch from all undoable items in a batch or from the explicit items supplied. An inverse inherits the original tier as a minimum. MCP undo uses the client's write grant, scope, tier permission, rate and pending-batch limits. Undo requested through Zotero settings uses the retained log and current native library identity, including for paused and revoked clients. It bypasses the client grant, `tier2Allowed`, hourly rate and pending-batch limits, and still requires confirmation and native editability. Each inverse uses the saved after-state guard and conflicts if it fails. Note create, append and replacement inverses can advance the guard at preparation through a continuous chain of the same client's recorded writes. Create undo trashes the note as it stands at that guard. Append and replacement undo restore the original before-HTML, including when later writes in the client's continuous chain were recorded. A metadata inverse guards the item type and the raw after-values of the fields and creator list that it restores. Undo reapplies the original raw values through Zotero's setters and verifies the normalized result. Legacy values can be trimmed or normalized to NFC by those setters. When the saved guard still matches and restoring the metadata would leave every selected value unchanged, preparation returns `NOTHING_TO_UNDO`, marks that item's undo unavailable and creates no inverse batch. A gap in the chain prevents advancing the guard. Undo states are `unavailable`, `available`, `pending` while an inverse is unresolved, `undone` after a successful inverse and `evicted` when the before-value was evicted. Inverse batches require review because they have no further inverse.

The schema-2 log is partitioned by client. Each partition holds the write grant, rolling rate records and batches with client ID, capability list, state and timestamps. Each item stores target and subject identities, the pinned library identity, base guard (null means the create key must be absent), retained before-HTML or metadata values, expected hash and saved after-guard, states and inverse reference. Tag and collection items also store their required identity, tag or names. A committed tag or membership save on a note carries its before- and after-etags from the batch. The retained tag name and operation imply the original manual type. Item titles and collection paths are resolved for the native UI. Full proposed text and metadata live in memory. Metadata and replacement rows can retain before and proposed-after excerpts for settings history. Each metadata value or creator summary is limited to 160 UTF-16 code units and each replacement HTML excerpt to 2048. A batch can store up to 64 KiB of preview data. Inverse batches keep only the history marker and required change identifiers. On byte pressure the log removes the oldest terminal previews first, then any further previews needed before evicting undo values. History shows **Preview no longer stored** for omitted excerpts. The full active review stays in memory. Pending and unknown batch records stay in the log. When an append, replacement or metadata before-value exceeds either storage cap or a rename's previous name exceeds 4 KiB UTF-8, the dialog marks the item **Cannot be undone**, the batch requires manual review, and a committed item has `undoState: unavailable`. If space is still needed, admission drops the oldest terminal batches with no remaining available undo, including batches whose undo values were evicted. The byte bound is measured using actual UTF-8 JSON sizes, including room to settle open batches. The 50 terminal and 8 client-requested pending counts are ceilings under that byte bound. Settings undo returns `BUSY` for space only if its inverse plus the remaining pending, unknown and undoable records and log bookkeeping still exceed 2 MiB. Client requests can also return `BUSY` at the pending count limit. Exhausted item rate returns `RATE_LIMIT`. Admission charges client-requested items including unticked items and MCP undo requests, excluding any identifier lookup charges already recorded. Terminal retention is measured from settlement. When more than 50 terminal batches remain, batches with an `available` undo item are kept ahead of cancelled, failed, expired or fully undone ones, so pausing a client or a burst of such batches cannot evict undo records. No Z1 ledger migration is performed.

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
| Socket request / response | 1 MiB / 256 KiB |
| Socket connections / absolute deadline | 8 / 11 s |
| Identifier prepare deadline | 40 s from request start on the client and from authenticated prepare execution on the server. The server requires at least 2 s on the client deadline at admission and after saving the pending record. |
| Operation work | 16 queued or executing local operations, processed serially. Translator lookups run outside that queue. |
| Write input | 1 to 50 distinct mutation targets per batch, 200 items or lookups per client in a rolling hour, 64 KiB UTF-8 note text per item |
| Undo and log storage | 1 MiB per before-value as a UTF-8 JSON string; 2 MiB per client including its grant, rate windows, batches and space to settle unresolved results |
| Settings history previews | 64 KiB of additional UTF-8 JSON per batch, evictable before undo values |
| Operation retention | 8 pending client-requested batches per client, a 30 min review window, up to 50 terminal per client for up to 30 days, subject to the byte budget, 128 client logs, 268,439,680-byte aggregate file ceiling |
| Tracker titles / DOIs | 512 / 256 characters |

The whole envelope and cursor count toward the response budget. JSON escaping counts toward the 1 MiB request.

## Errors

The error envelope is exactly `{ error: CODE }` from the fixed list in `shared/bridge-protocol.sys.mts`; the Tracker path also allows `SOURCE_CORRUPT` and `SOURCE_RECOVERY_REQUIRED`. Unknown internal errors become `INTERNAL_ERROR`, unknown but well-formed peer codes `REMOTE_ERROR`, malformed replies `INVALID_RESPONSE`. Instance mismatch is `INSTANCE_MISMATCH`, version mismatch `INCOMPATIBLE_PROTOCOL`, missing capability `UNSUPPORTED_CAPABILITY`. MCP failures set `isError: true` with only the code as text. A timeout or cancellation never authorizes retrying a pairing, activation or Library operation.
