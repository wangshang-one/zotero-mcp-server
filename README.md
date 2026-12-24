# Zotero MCP Server

A local bridge that lets an MCP client on the same Windows computer read approved Zotero Library and Citation Tracker data, and make or undo supported Library changes through Zotero. It is an unsigned development build (project and add-on version `0.0.0`); no version has been released yet.

This is a personal project. Its source is public so that its author can use it on several computers. You may use it under its licence, but there is no support, and issues and pull requests are not taken.

## How it works

```text
MCP client ⇄ stdio ⇄ Node bridge (live-cli serve) ⇄ 127.0.0.1 socket (ZMP1) ⇄ Zotero add-on
                                                                              ├─ settings, pairing, grants
                                                                              ├─ Library source (Zotero JS API)
                                                                              └─ Citation Tracker read API (optional)
```

The service and every source start disabled. The user enables them, pairs each client, and can enable Library writes per client in Zotero. Zotero reviews write batches by default. The user can opt in to automatic execution per client and capability for eligible personal-library changes. Details: [architecture](docs/architecture.md), [contract](docs/contract.md), [decisions](docs/decisions.md), [installation](docs/install.md).

## Capabilities

| Source | What a paired client can do |
| --- | --- |
| Library | List approved libraries; search items; read details, collections, attachments, notes and annotations; read existing full-text index chunks or one physical PDF page (Zotero 10.0.7). |
| Library notes | Create a child note, append plain-text paragraphs or replace a note's body. Each change accepts up to 64 KiB of UTF-8 text. Clients can batch changes and request an undo. |
| AI Notebook | Read library dictionaries, typed results and on-demand queues for selected collections or papers. Write one notebook per paper with guarded undo and review by editing in Zotero. |
| Library metadata | Edit fields and creators on regular items with before-and-after review and guarded undo. Add or remove manual tags and collection memberships, and create or rename collections. Clients can batch these changes with note changes and request an undo. |
| Citation Tracker | Read collected records, one record's details and its persisted citation edges. Reads never mark items read, change monitoring or go online. |

The bridge registers twelve read tools and adds four operation tools for clients that start with an effective write grant. Zotero checks the grant at prepare and before saving. If a batch remains `unknown` after a status check, inspect it in Zotero.

## Requirements

- Windows and Zotero 10.0.7. Windows PowerShell 5.1 checks token file ownership at runtime and creates the XPI and optional ZIP during local export.
- Node.js 24.19 or a later 24.x (`.node-version` pins 24.19.0). On the development machine this is installed at `%LOCALAPPDATA%\Programs\nodejs-24.19.0`; prepend it to `PATH` for the current process only. Do not change the persistent `PATH` or the system Node (24.15 crashes in loopback tests).
- Citation Tracker with the `tracker.read.api.v1` interface, only if the Tracker source is wanted.

## Development

Run the formatting, type and regression checks below before committing.

```powershell
$env:PATH = "$env:LOCALAPPDATA\Programs\nodejs-24.19.0;$env:PATH"
npm.cmd ci --ignore-scripts
npm.cmd run format:check  # checks Prettier formatting
npm.cmd run typecheck     # TypeScript sources and tests, plus checkJs over the shipped plugin JavaScript
npm.cmd test              # builds dist/ and runs the Node regression suite (no Zotero, no system credentials)
npm.cmd run export:local  # builds the bridge and packages the local delivery
node scripts/verify-local.mjs <xpiPath> <xpiSha256>
```

`export:local` keeps one verified XPI in `.scaffold/build` and compiles the local bridge to `dist`. Pass the printed `xpiPath` and `xpiSha256` to the verifier. Add `-- --include-zip` to keep the latest offline delivery ZIP in `.scaffold`. The ZIP contains the bridge, unpacked add-on files, source audit, licenses and verification manifest. Verify the extracted bundle with the printed `manifestSha256` and install the separate XPI from `.scaffold/build`.

Native probes (`scripts/probe-live-native.ps1` for the product, `scripts/probe-library-native.ps1` for Library/PDF details) start Zotero on a freshly generated profile and library only. For a new export, pass the extracted offline bundle as `-Delivery` and the printed `xpiPath` as `-McpXpi`. Never point them at a daily profile.

## Limits and open acceptance items

- Verified only on generated Windows profiles and libraries. Not yet accepted: the daily library and real accounts, Tracker with populated caches, history migration and live monitoring, two-device sync, other platforms or users, real screen-reader use, the full Copilot consent flow, long-term capacity, OS restart and power loss.
- PDF page mode is enabled only for Zotero 10.0.7. The 10000-item directory cap and page/byte budgets are protection thresholds, not memory guarantees for any library size.
- Each client has a 2 MiB operation log budget, eight pending batches and up to 50 terminal batches for 30 days. Each batch holds up to 50 items, with a rolling limit of 200 items per client per hour.
- A released version would still need a supply-chain review, a fixed release identity, signing, clean-machine installs and an upgrade policy.

## License

Original source and documentation: [AGPL-3.0-or-later](LICENSE), see [NOTICE](NOTICE). Dependencies and design references: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and `licenses/`.
