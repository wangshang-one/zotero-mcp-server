# Changelog

- 2026-11-02: Added the local Zotero MCP bridge and license notices (first private commit).
- 2026-11-02: Hardened the live lifecycle, durable grants and local packaging.
- 2026-11-03: Separated the common socket transport and reorganised regression coverage.
- 2026-11-10: Standardised local XPI exports as `.scaffold/build/zotero-mcp-server_MMDDHHmm.xpi`.
- 2026-11-19: Stabilised the Windows build environment and added `npm run export:local`.
- 2026-11-21: Z0 cleanup: removed the legacy and synthetic stack, scripts and tests; narrowed shared modules to the live path; renamed the locale sources to `zotero-mcp-local.ftl`; type-checked the plugin JavaScript; replaced the Chinese documents with a minimal English set and AGENTS.md. No product behaviour, protocol or format change.
- 2026-11-21: Z1a replaced the credential helper with private token files, reset the protocol and state formats to version 1, added per-client note write switches and simplified atomic state saves.
