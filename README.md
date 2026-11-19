# Zotero MCP Server

让本机AI客户端通过MCP读取获准的Zotero Library和Citation Tracker数据，并在Zotero原生确认后执行有限笔记变更。当前提供Windows本地未签名开发交付，项目包与配套插件版本均为`0.0.0`，尚未公开发行。

## 安装与使用

从[本地安装与连接](LOCAL_INSTALL.md)开始。交付包含配套XPI和离线MCP程序；AI客户端通过本机stdio启动程序，Zotero配套插件负责回环接口、统一授权和原生确认。Library不依赖Tracker；使用Tracker来源时另外安装Citation Tracker。

服务和来源默认关闭。Library初始仅预选个人库，笔记/批注、附件正文须另行开启，群组逐个选择；来源范围与每个客户端原批准取交集，扩大来源不会扩大旧客户端权限。配对凭据由程序保存在Windows Credential Manager，不写入客户端JSON或模型参数。

| 来源            | 已实现能力                                                                     |
| --------------- | ------------------------------------------------------------------------------ |
| Tracker         | 已收集记录、单条详情和持久引用关系；读取不标记已读、不改监控、不联网补全       |
| Library         | 获准库、条目搜索/详情、分类、附件/笔记/批注，以及已有索引或指定物理PDF页的文本 |
| Library笔记变更 | 新增一条子笔记或替换一条现有笔记正文；须新连接写入批准和每操作原生确认         |

当前live入口静态注册12个工具；工具可见不代表已获准调用。元数据修改、批量、合并、删除、附件替换和Tracker写入未开放。写入结果为`unknown`时必须人工核对，禁止自动重试或另建操作代替。

## 开发入口

要求Node.js **24.19或以上的24.x**，`.node-version`固定已验证基线；本地产品要求Windows、Zotero10.0.7及Windows .NET Framework 4.x。旧Node24.15曾在本机回环测试中原生崩溃，不修改系统Node或持久PATH来切换版本。具体已验版本和范围见[验证记录](doc/VALIDATION_RECORDS.md#阶段5与6-本地交付及有限笔记写入)。

在所选Node环境中运行：

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run typecheck
npm.cmd test
```

`typecheck`覆盖源码、测试和两个插件编译配置；`test`先构建三套TypeScript项目，再运行普通Node回归。普通回归不编译原生凭据助手、不读取系统凭据、不启动Zotero或日常库。原生探针和打包前另运行`npm.cmd run build:credentials`；安装依赖不执行生命周期脚本。

换电脑继续开发时，克隆或拉取本仓库main，先读[交接](CODEX_HANDOFF.md)，再按上述版本要求安装依赖并检查。`node_modules`、`dist`、`.artifacts`和`.scaffold`不随Git提供；需要安装XPI时，在支持的Node环境中运行 `npm.cmd run export:local`。旧电脑的凭据和客户端连接状态不能作为新电脑授权，使用时在新电脑重新配对；`.env`及本机Zotero配置分别准备。本文步骤不表示干净机器安装或新电脑环境已通过验收。

| 位置                                                                                          | 职责                                                  |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `src/live-cli.ts`                                                                             | 产品CLI：pair、recover、doctor、config、serve、forget |
| `plugin/live-bootstrap.js`、`plugin/live-settings.sys.mjs`                                    | 产品插件生命周期、固定回环端口、原生设置与确认        |
| `shared/library-read-*`、`shared/tracker-read-*`                                              | 两个来源的契约、读取、授权、网关和生命周期            |
| `shared/note-mutation.sys.mts`、`shared/note-native.sys.mts`、`shared/note-read-host.sys.mts` | 持久笔记操作、Zotero原生保存及写入授权组合            |
| `src/*-mcp.ts`、`src/*-socket-client.ts`                                                      | 静态MCP工具与可信Socket reader适配                    |
| `tests/`、`scripts/`、`native/`                                                               | 普通回归、隔离原生探针、打包和Windows凭据助手         |

当前产品路径为构建后的`dist/src/live-cli.js`与真实配套XPI，使用bridge/provider **4/5**、schema5读取授权和独立schema1笔记ledger。`src/main.ts --synthetic`、`src/cli.ts`及`plugin/socket-bootstrap.ts`属于保留的旧测试路径；不要将旧合成CLI或冻结候选作为产品安装入口。完整版本对应见[契约](PROVIDER_CONTRACT.md#协议与持久格式)。

完整目录、文件系列归属、构建产物和迁移规则见[工作区说明](doc/WORKSPACE_LAYOUT.md)。`src`并非全部都是当前产品，`shared`也并非全部为环境无关代码；以产品导入图与打包白名单确定范围。通用Node帧传输在`src/socket-transport.ts`，共用配对错误在`shared/pairing-error.sys.mts`，产品客户端不经合成宿主/探针取得这些基础能力。

## 打包与验证

使用支持的Node环境运行统一入口；它先检查Node版本、Windows PowerShell和.NET编译器，再执行三套类型检查/编译、原生助手构建和打包：

```powershell
npm.cmd run export:local
node scripts/verify-local.mjs <交付目录> <可信manifestSHA256>
```

安装文件统一导出到`.scaffold/build/zotero-mcp-server_MMDDHHmm.xpi`，使用本地月日时分，24小时制补零且不含版本号；同一分钟重复导出替换同名安装文件。独立内部交付目录及全文件摘要仍保留在`.artifacts/`，不作为用户安装路径。默认不生成ZIP；需要完整离线压缩包时运行 `npm.cmd run export:local -- --include-zip`。安装Zotero端只需XPI；AI客户端连接还需内部交付目录中的`bridge`程序，首次配置见[安装指南](LOCAL_INSTALL.md)。

包根、bridge和XPI各保留项目LICENSE/NOTICE、第三方声明及许可原文；audit/source保存本次源码、测试、构建脚本、锁文件和文档，不复制本机状态或构建输出。源码中的第三方借鉴与宿主集成说明随包保留。可信摘要应来自交付记录；核验脚本校验manifest列出的文件及bridge/addon/audit/licenses树，不从未信任的ZIP旁自证摘要。新打包会得到新文件和摘要，不覆盖已验旧包或继承其验收结论。

入口沿用当前Node可执行文件，不安装或切换系统运行时。PowerShell使用系统绝对路径，
按 `$PSHOME` 显式导入标准模块，不覆盖 `PSModulePath`，也不修改持久PATH或执行策略。
测试使用 `realpath(tmpdir())` 规范临时父目录，创建和清理使用同一父目录；不需要手工
设置TEMP/TMP。运行时的路径、目录隔离和链接拒绝规则保持不变。
低层 `scripts/package-local.ps1 -NodeExe <绝对路径>` 仍供已完成构建的明确调用使用；
普通导出优先使用上述npm入口。缺少环境时入口报错，不自动下载或启动Zotero。

真实产品组合使用`scripts/probe-live-native.ps1`，Library/PDF与Tracker独立探针分别使用`probe-library-native.ps1`和`probe-tracker-read-native.ps1`。具体参数、准备、失败记录和资源清理见[验证记录](doc/VALIDATION_RECORDS.md)，仅在明确安排的隔离生成profile运行；不自动连接日常库或账号。需要Tracker XPI时遵守相邻Tracker仓库的记录/导出规则。

## 许可与借鉴

原创源码与文档采用[AGPL-3.0-or-later](LICENSE)，版权与适用范围见[NOTICE](NOTICE)。[第三方许可与来源声明](THIRD_PARTY_NOTICES.md)逐项列出实际依赖、完整许可原文及借鉴功能；包括MCP SDK的Apache/MIT过渡说明、Zod的MIT、开发依赖的Apache/MIT/ISC，以及对54yyyu/zotero-mcp的定向设计与测试借鉴。各第三方保留原许可，不能将它们统一重新标为本项目许可。

当前GitHub仓库仅作私有源码版本管理，没有npm发布、签名安装器、XPI资产或GitHub Release。系统审查后的打包流程已纳入项目许可、第三方声明与对应源码；旧包仍由原摘要固定，新包保持未签名本地开发用途。

Tracker集成要求配套构建提供`tracker.read.api.v1`，已发布的0.20.1并不因本仓库新增代码而自动获得该API。相关Tracker改动仍在相邻工作树单独维护，不包含在本次MCP源码推送中；Library来源可以独立运行。

## 文档与验证边界

已有仪器应用接入Zotero及扩展专业数据处理的讨论见[科研应用集成方向](doc/SCIENTIFIC_APP_INTEGRATION_PLAN.md)。这是客户端侧待评估方案，现有应用源码尚未审查，未改变本项目的本机通信与权限边界。

[文档索引](doc/README.md)说明每份文档的职责及维护规则。恢复开发先读[交接](CODEX_HANDOFF.md)，行为设计见[设计方案](DESIGN_PLAN.md)，API见[接口契约](PROVIDER_CONTRACT.md)，阶段规格与未完成验收见[实施计划](IMPLEMENTATION_PLAN.md)。安装、配对、暂停、撤销及卸载由[安装指南](LOCAL_INSTALL.md)维护。

已记录的业务验收使用Windows独立profile和生成库；实际Tracker产品组合仅覆盖新存储与空快照。日常库/真实账号、填充生产缓存和历史迁移、跨平台、真实断电及公开发行仍未验。PDF按页模式仅对已核验的Zotero10.0.7启用。分页、10000项目录保护与RSS样本均不证明任意规模库的完整分析或硬内存上界。准确计数、性能、最终交付摘要与失败历程集中在[验证记录](doc/VALIDATION_RECORDS.md)，本页不另维护测试总数。
