# Changelog

- 2026-11-02: Added the local Zotero MCP bridge and license notices (first private commit).
- 2026-11-02: Hardened the live lifecycle, durable grants and local packaging.
- 2026-11-03: Separated the common socket transport and reorganised regression coverage.
- 2026-11-10: Standardised local XPI exports as `.scaffold/build/zotero-mcp-server_MMDDHHmm.xpi`.
- 2026-11-19: Stabilised the Windows build environment and added `npm run export:local`.
- 2026-11-21: Z0 cleanup: removed the legacy and synthetic stack, scripts and tests; narrowed shared modules to the live path; renamed the locale sources to `zotero-mcp-local.ftl`; type-checked the plugin JavaScript; replaced the Chinese documents with a minimal English set and AGENTS.md. No product behaviour, protocol or format change.
- 2026-11-21: Z1a replaced the credential helper with private token files, reset the protocol and state formats to version 1, added per-client note write switches and simplified atomic state saves.
- 2026-11-21: Z1b made note writes append-only for existing notes, ran saves on native approval, added per-note etags and reconciliation, bounded terminal history and increased note and request limits.
- 2026-11-21: Z1b review fixes added HTML-safe text previews, sync-stable etags, per-client ledger quotas, a 2 MiB ledger cap, and client pause and cooldown in note reviews.
- 2026-11-21: Z2 added durable note batches and etag-guarded undo, per-capability automatic opt-ins, mandatory group and user-note confirmation, and manual review when undo data cannot fit. Settings can undo paused or revoked clients’ changes, pausing clears automatic opt-ins, and batch history records the approval mode.
- 2026-11-21: Z3a added reversible manual tag, collection membership, and collection create and rename operations, with scoped guards and automatic switches in a schema-2 operation log, continuous own-note provenance, and native cache recovery after rollback.
- 2026-11-21: Z3b added reviewed metadata and creator edits, note replacement with provenance-based approval, and guarded undo and history previews for both.
- 2026-11-21: Z3c added metadata-only DOI, ISBN, PMID and arXiv imports with DOI and ISBN duplicate refusal and guarded trash undo.
- 2026-11-21: Z4 added scoped literature parameter reads, topic definitions, structured table writes with user-controlled review, atomic tag updates and guarded undo.
- 2026-11-21: Z4b replaced topic-based extraction with library dictionaries, one five-section note per paper, recursive collection reads and queues, and a single review tag.
- 2026-11-21: Z5a added individually confirmed item trash, collection trash and duplicate merge with guarded restoration and bounded undo history.
- 2026-11-21: Z4c renamed the AI Notebook tools, removed system tags, and added a persistent review index, native review column and guarded writes that preserve edited content.
- 2026-11-21: Z4c review fixes preserve user content across editor round trips, display native review outcomes, and recover the review index from metadata query and save failures.
