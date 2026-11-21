# Zotero MCP Server

A local bridge that lets an MCP client on the same Windows computer read approved Zotero Library and Citation Tracker data, and make limited note changes after a native confirmation in Zotero. It is an unsigned private development build (project and add-on version `0.0.0`), not a public release.

## How it works

```text
MCP client ⇄ stdio ⇄ Node bridge (live-cli serve) ⇄ 127.0.0.1 socket (ZMP1) ⇄ Zotero add-on
                                                                              ├─ settings, pairing, grants
                                                                              ├─ Library source (Zotero JS API)
                                                                              └─ Citation Tracker read API (optional)
```

The service and every source start disabled. The user enables them, pairs each client, and can enable note writes per client in Zotero. Each note change requires native confirmation. Details: [architecture](docs/architecture.md), [contract](docs/contract.md), [decisions](docs/decisions.md), [installation](docs/install.md).

## Capabilities

| Source | What a paired client can do |
| --- | --- |
| Library | List approved libraries; search items; read details, collections, attachments, notes and annotations; read existing full-text index chunks or one physical PDF page (Zotero 10.0.7). |
| Library notes | Create a child note or append plain-text paragraphs to an existing note. Each operation accepts up to 64 KiB of UTF-8 text and runs on approval in Zotero. |
| Citation Tracker | Read collected records, one record's details and its persisted citation edges. Reads never mark items read, change monitoring or go online. |

The bridge registers nine read tools and adds two note tools for clients that start with an enabled write grant. Zotero checks the grant at prepare and before saving. If a note result remains `unknown` after a status check, inspect it in Zotero. The add-on never retries a note operation.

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
node scripts/verify-local.mjs <delivery directory> <trusted manifest SHA-256>
```

`export:local` writes the installable add-on to `.scaffold/build/zotero-mcp-server_MMDDHHmm.xpi` and the full delivery (bridge, add-on, audit source, licenses, manifest) to `.artifacts/local-delivery-*`. Add `-- --include-zip` for an offline ZIP. Both directories are git-ignored.

Native probes (`scripts/probe-live-native.ps1` for the product, `scripts/probe-library-native.ps1` for Library/PDF details) start Zotero on a freshly generated profile and library only. Never point them at a daily profile.

## Limits and open acceptance items

- Verified only on generated Windows profiles and libraries. Not yet accepted: the daily library and real accounts, Tracker with populated caches, history migration and live monitoring, two-device sync, other platforms or users, real screen-reader use, the full Copilot consent flow, long-term capacity, OS restart and power loss.
- PDF page mode is enabled only for Zotero 10.0.7. The 10000-item directory cap and page/byte budgets are protection thresholds, not memory guarantees for any library size.
- Each client can have eight pending note reviews. The 2 MiB ledger preserves unresolved results and keeps up to 50 terminal results per client and 200 overall for up to 30 days.
- Public release would still need a supply-chain review, a fixed release identity, signing, clean-machine installs and an upgrade policy.

## License

Original source and documentation: [AGPL-3.0-or-later](LICENSE), see [NOTICE](NOTICE). Dependencies and design references: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and `licenses/`.
