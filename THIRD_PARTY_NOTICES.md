# 第三方许可与来源声明

Zotero MCP Server原创源码和文档采用[AGPL-3.0-or-later](LICENSE)，版权声明见[NOTICE](NOTICE)。第三方组件继续适用其原许可；本项目许可不替代、缩减或重新授权第三方材料。以下区分实际依赖、宿主API及设计/测试借鉴，不能把它们写成同一种代码复用。

## 锁定依赖与原文

版本以package-lock.json为准，[依赖清单](licenses/DEPENDENCIES.json)记录每个锁定npm包的范围、声明许可、下载完整性和原始许可文件SHA256。[licenses目录](licenses/)逐字保留安装包内发现的LICENSE、NOTICE及ThirdPartyNoticeText文件，未改版权人和许可文本。更新依赖时须同步更新清单和原文。

运行时只有以下三个npm包；开发依赖不随当前离线MCP运行包交付。源码仓库不提交node_modules，由npm按锁文件安装。

| 包                           | 版本  | 包元数据声明 | 使用方式及原文                                                                                 |
| ---------------------------- | ----- | ------------ | ---------------------------------------------------------------------------------------------- |
| @modelcontextprotocol/server | 2.4.0 | Apache-2.0   | 标准MCP服务器/stdio与工具注册；[原始许可](licenses/modelcontextprotocol__server/2.4.0/LICENSE) |
| @modelcontextprotocol/core   | 2.4.0 | Apache-2.0   | SDK运行时共享协议代码，传递依赖；[原始许可](licenses/modelcontextprotocol__core/2.4.0/LICENSE) |
| zod                          | 4.2.0 | MIT          | 严格输入/结果Schema校验；[原始许可](licenses/zod/4.2.0/LICENSE)                                |

**MCP SDK许可过渡说明：**三个SDK包的LICENSE原文说明项目正从MIT转向Apache-2.0；未取得重新许可同意的原MIT贡献仍保留MIT，非规范文档贡献另为CC-BY-4.0。包元数据的Apache-2.0不能概括或替代这些条款。本仓库保留整份过渡说明及随附文本，没有把整个SDK重新标为MIT或本项目AGPL。

开发/测试依赖包括直接工具和其锁定传递依赖：

| 包                           | 版本    | 包元数据声明                | 原文                                                                                                                   |
| ---------------------------- | ------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| @modelcontextprotocol/client | 2.4.0   | Apache-2.0，另见SDK过渡说明 | [LICENSE](licenses/modelcontextprotocol__client/2.4.0/LICENSE)                                                         |
| @types/node                  | 24.10.0 | MIT                         | [LICENSE](licenses/types__node/24.10.0/LICENSE)                                                                        |
| cross-spawn                  | 7.0.6   | MIT                         | [LICENSE](licenses/cross-spawn/7.0.6/LICENSE)                                                                          |
| eventsource                  | 3.0.7   | MIT                         | [LICENSE](licenses/eventsource/3.0.7/LICENSE)                                                                          |
| eventsource-parser           | 3.1.1   | MIT                         | [LICENSE](licenses/eventsource-parser/3.1.1/LICENSE)                                                                   |
| isexe                        | 2.0.0   | ISC                         | [LICENSE](licenses/isexe/2.0.0/LICENSE)                                                                                |
| jose                         | 6.2.13  | MIT                         | [LICENSE](licenses/jose/6.2.13/LICENSE.md)                                                                             |
| path-key                     | 3.1.1   | MIT                         | [license](licenses/path-key/3.1.1/license)                                                                             |
| pkce-challenge               | 5.0.1   | MIT                         | [LICENSE](licenses/pkce-challenge/5.0.1/LICENSE)                                                                       |
| shebang-command              | 2.0.0   | MIT                         | [license](licenses/shebang-command/2.0.0/license)                                                                      |
| shebang-regex                | 3.0.0   | MIT                         | [license](licenses/shebang-regex/3.0.0/license)                                                                        |
| typescript                   | 5.9.3   | Apache-2.0                  | [LICENSE](licenses/typescript/5.9.3/LICENSE.txt)、[完整第三方声明](licenses/typescript/5.9.3/ThirdPartyNoticeText.txt) |
| undici-types                 | 7.16.0  | MIT                         | [LICENSE](licenses/undici-types/7.16.0/LICENSE)                                                                        |
| which                        | 2.0.2   | ISC                         | [LICENSE](licenses/which/2.0.2/LICENSE)                                                                                |

## 开源项目借鉴与集成

| 来源                                                                                                    | 具体用途                                                                                                   | 与本仓库代码/交付的关系                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [54yyyu/zotero-mcp](https://github.com/54yyyu/zotero-mcp/tree/eb016b1b746d183d19ba746249262cd0395f926c) | 借鉴工具按职责拆分、stdout/stderr分离、依赖注入/进程失败收敛，以及密钥脱敏、多页子项和有界锁等待的测试场景 | 固定参考提交eb016b1b746d183d19ba746249262cd0395f926c；本项目自行实现TypeScript、多来源授权和测试，不移植其Python服务器、插件聊天/agent、SQLite或语义索引代码。定向审查结论见下文 |
| [Citation Tracker](https://github.com/wangshang-one/zotero-citation-tracker)                            | 可选source-owned只读来源；沿用其原生设置层级和UI原则                                                       | 独立插件，使用受限运行期API，不把Tracker源码/XPI并入MCP仓库。生成探针可从单独工作树复制明确助手到隔离测试目录；当前实际Tracker接口改动仍在相邻仓库单独维护。该项目声明AGPL-3.0-or-later                            |
| [Zotero](https://github.com/zotero/zotero)                                                              | 文献库、原生设置/对话框、Item事务与宿主PDF worker                                                          | 调用宿主已有API，不复制数据库或PDF实现；没有把Zotero、PDF.js或宿主二进制随本仓库分发。JS接口参考[官方开发文档](https://www.zotero.org/support/dev/client_coding/javascript_api)                                    |
| [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)         | 外部标准MCP传输、工具Schema和真实SDK回归                                                                   | 实际npm依赖，版本/原文见上表；SDK不加载进Zotero宿主，不自制外部MCP协议                                                                                                                                             |
| [Zod](https://github.com/colinhacks/zod)                                                                | 严格输入、输出和配置验证                                                                                   | 实际MIT依赖，保留其版权和许可                                                                                                                                                                                      |

54yyyu/zotero-mcp固定基线的[根LICENSE](https://github.com/54yyyu/zotero-mcp/blob/eb016b1b746d183d19ba746249262cd0395f926c/LICENSE)为MIT，[plugin/LICENSE](https://github.com/54yyyu/zotero-mcp/blob/eb016b1b746d183d19ba746249262cd0395f926c/plugin/LICENSE)为AGPLv3文本，pyproject声明MIT AND AGPL-3.0-or-later。这里的借鉴致谢不表示复制了这些目录，也不能把上游整仓说成单一MIT项目。以后若移入具体代码，须按文件来源保留适用版权、许可及修改说明，不能仅靠本表取代。

### Scoped upstream review (2026-10-26)

A static reading of selected files at commit eb016b1b746d183d19ba746249262cd0395f926c, not a full security audit; no upstream code was run or copied. Adopted as ideas only: tools split by responsibility, MCP output on stdout with logs on stderr, dependency injection with failure propagation when a child process dies, and test scenarios for secret masking, paging past the second page of child items and bounded lock waits. Not adopted: direct SQLite access, environment-driven fallbacks across sources, the Python server and dependency set, the chat/agent plugin, semantic indexing, and toolset switches as a substitute for user authorization. The upstream root is MIT while `plugin/` is AGPL-3.0, so code copied in future must be checked file by file; future package names, CLI names, add-on IDs, credential targets and configuration directories must not collide with the upstream `zotero-mcp-server` distribution.

## 宿主、平台与分发边界

Node.js、Zotero/Gecko、Windows/.NET与Visual Studio Code由用户另行安装；本仓库不提交其运行时、安装包、商标或图标素材。Windows助手调用受支持Win32 Credential API，PDF按页调用Zotero10.0.7已有worker；这些API调用不等于引入新的凭据/PDF依赖。对宿主开源代码的参考不构成将其源码许可重写为本项目许可。

GitHub仓库仅包含源代码、锁文件、文档与许可原文，保持私有；不是发布XPI、npm包、安装器或GitHub Release。系统审查更新后的package-local在包根、bridge和XPI中保留项目LICENSE/NOTICE、本声明和licenses原文，ZIP另以audit/source保存打包时的项目源码、测试、构建脚本、锁文件及文档；依赖运行代码仍按锁定包原样附带，开发依赖只保留声明和许可，不冒称已随运行时捆绑。源目录不含node_modules、dist、.artifacts、Tracker或宿主代码。旧包仍由原摘要固定，不因脚本或声明变化改写；每个新包须独立核对摘要与适用验证，保持未签名本地开发用途。

精确许可条款以各自原文为准；借鉴表描述当前已记录的来源范围，不宣称对所有代码完成法律权属或供应链审计。
