# Zotero MCP 验证记录

本文件集中保存已记录的运行证据、失败历程与未测范围。各阶段章节按该次输入和环境解释，早期的“当前”“下一步”“尚未完成”仅指当时检查点，不作为开发待办。当前入口与状态由[README](../README.md)、[交接](../CODEX_HANDOFF.md)和[实施计划](../IMPLEMENTATION_PLAN.md)维护；协议由[现行契约](../PROVIDER_CONTRACT.md)及[旧协议参考](LEGACY_PROTOCOLS.md)维护。

本文件于2026-11-02从原README搬迁阶段记录并修正相对链接，之后的检查在独立章节追加。每节“最终交付”“当前实现”仅指该次输入，不表示它覆盖后续源码。源码/测试通过、打包文件核验和实际安装验收分别记录；文档更新不改变既有包、哈希或结论。本地 `.artifacts/` 被Git忽略，引用的证据须在该开发机器查看，不能假定克隆仓库自带。

## 记录导航

- 后续维护：[导出源码同步与换机说明](#导出源码同步与换机说明2026-11-10)、[文档与集成方向记录](#文档与集成方向记录2026-11-10)、[本地插件导出](#本地插件导出2026-11-10)、[审查修改私有交付](#审查修改私有交付2026-11-03)、[文档模块与架构审查](#文档模块与架构审查2026-11-02)、[测试模块审查](#测试模块审查2026-11-02)、[工作区结构梳理与已验包](#工作区结构与归属梳理2026-11-02)、[系统审查与私有修复交付](#系统审查执行2026-11-02)。
- 产品验收：[阶段5/6双语组合](#阶段5与6-本地交付及有限笔记写入)、[Library/PDF专项](#阶段4-library只读接入)、[Tracker接入](#阶段3-tracker只读接入)。各自适用输入及未测范围留在原章节。
- 早期合成/独立试验：[合成分发候选](#合成分发候选与离线核验)、[合成凭据](#windows-合成凭据探针)、[独立人工入口](#独立人工验收入口)、[有界Socket候选](#有界-socket-候选实测)。旧命令和结果不作为live产品安装指令。
- 文档与Git历史：[首次文档整理](#文档整理验证2026-11-02)、[GitHub初始交付](#github初始源码提交准备2026-11-02)、[系统审查计划编制](#系统审查计划编制2026-11-02)。当前任务与未提交状态见[交接](../CODEX_HANDOFF.md)。

## 阶段5与6 本地交付及有限笔记写入

阶段5完成独立安装入口和本地离线包，阶段6完成单条子笔记创建、现有笔记编辑、冻结预览、原生确认、版本复核及持久结果。批量、合并、删除、附件替换、元数据和Tracker写入逐项评估后保持未开放；并非所有写操作都已实现。公开发行、许可证选择、签名、跨平台和日常库验收独立于本地开发交付，不自动发布。

运行环境：Windows、Node24.19.0、Zotero10.0.7 BuildID20261029202124、真实Tracker0.20.1生产XPI、真实配套XPI及隔离VS Code1.143.1。两个实际产品安装到全新生成profile，默认服务/来源关闭；Library手动选库和内容，Tracker独立授权。打包后的CLI经Windows Generic/Local凭据保存、读回及激活，配置只含路径/profile/非秘密状态目录；外部依赖随包离线提供。包ID `zotero-mcp-bridge-local` 为私有本地包，不安装/覆盖上游命令；插件owner沿用独立固定ID。

英文和中文分别运行两次宿主进程，覆盖CLI doctor/config、真实stdio的12个静态工具、独立只读连接不扩权、新读写配对、实际笔记创建/编辑、同ID重复执行、默认取消、冲突不覆盖、暂停/恢复、客户端撤销、宿主与MCP重启、旧确认失效、持久结果、Tracker实际停用/重载及Library独立可用。VS Code通过自身CodeLens和公开工具API验证12工具发现、两页库游标、Tracker真实产品快照、stdio服务器重启；不登录账号、不发送模型请求，也未将关闭工作区信任提示的测试记作信任UI验收。准确计数、输入哈希、失败历程、包和导出文件及资源清理由 最终证据索引（本机证据：`../.artifacts/phase56-20261101/final-evidence.json`）维护。

最终验证：普通回归 **288/288**、三套TS类型检查及构建通过。英文和中文各 **18+11项客户端、17+3项真实宿主、9项外层/清理**；每种语言的真实VS Code再分别通过5项，敏感诊断扫描各核对两份原始测试凭据未进入记录。完整Library/PDF兼容回归为 **32项宿主、12项客户端、6项外层/清理**。Tracker另通过其43项源端离线回归、生产build与lint/check:docs。范围和最终文件哈希由证据索引核对，不从旧成功推断新输入。

容量样本：原生生成1200条普通文献，50条/页，完整读取24页并核对总数、重复身份与范围。英文耗时3.57秒、p95页147毫秒、最大页479毫秒；中文3.71秒、p95页202毫秒、最大页470毫秒；两者最大响应10008字节。Node/宿主RSS前后采样不代表峰值或硬上限。单元回归验证10000个ID放行、10001拒绝；原生getAllIDs仍先分配目录，不能声称任意规模支持或每次全库分析完整。

端口预检只尝试配置的回环端口，不发送应用数据或凭据。原生验证同时覆盖已有Gecko监听拒绝和空闲端口放行；还验证bridge版本不符时在凭据前拒绝。Gecko在Windows使用SO_REUSEADDR，故不能把bind未抛错当作独占：预检与绑定间仍非原子OS租约，不承诺抵御同时启动或恶意同账户绑定者。异常onStopListening清除监听状态及连接，并暂停授权；不自动换端口或扩展到公网。实现依据见 [Mozilla原生Socket源码](https://raw.githubusercontent.com/mozilla/gecko-dev/master/netwerk/base/nsServerSocket.cpp)。

笔记请求最多2500 UTF-8字节，完整4KiB请求预算另计转义开销。来源读写和笔记读取许可交集生效，旧读许可不会升级；只有原生新配对明确批准的新客户端才保存写入binding。每次prepare冻结完整目标/参数/前后正文、来源修订、dateModified、同步version、本地clientVersion及两分钟截止。原生XUL窗口按文本显示，无远程确认路由；execute前持久executing并读回，然后调用受支持的Zotero事务/Item API。没有SQL、业务字段中的隐藏标记或联网补写。原生API依据 [Zotero JavaScript文档](https://www.zotero.org/support/dev/client_coding/javascript_api)及本机安装源码核对。

结果为每ID最多一次尝试：原生成功后committed，执行/结果不明为unknown，重启将executing变unknown、未执行确认变expired；unknown和终态不重试，已提交后取消不表示回滚。持久结果存储失败、撤销、跨客户端复用、内容/版本冲突和无权限等由普通回归覆盖；真实原生保存、取消、冲突及重启由实际产品组合验证。强杀恰好发生在笔记提交停点、真实断电、任意外部文件改写和跨系统原子事务未验，不能把注入测试写成断电保证。保存预览的独立文件有敏感正文，预算/保留限制见 [契约](../PROVIDER_CONTRACT.md#有限笔记变更契约)。

真实Tracker安装暴露源API直接构造AbortController的沙箱问题，已改用该项目现有构造器适配器；源与测试类型检查、生产build、bundle guard、lint/check:docs及43项离线回归由其Unreleased记录。实际产品组合仅验证新建本地存储和空Tracker快照，已有多页记录/缓存/关系仍由阶段3夹具证据覆盖；不声称已验收真实历史迁移、填充生产缓存、网络监控或双设备同步。

本轮失败均保留，没有把部分成功当完整通过：包括首次Tracker沙箱错误、缺少Zotero必需清单字段、Windows ZIP反斜杠导致资源缺失、配对轮询触发限流、Fluent窗口标题误替换内容、预分配key后的原生数据加载、取消窗口关闭和驱动误选旧待办、停用异步等待、Gecko地址复用，以及预检输入流零字节/关闭等待不能可靠启动连接。最终改为无缓冲输出流的零字节状态检查，所有原生分支和实际产品启用/重启重新通过。分别修正实现或测试驱动后重跑；最终证据索引区分修正前和最终输入。

可复现入口：先在受支持Node下运行 `npm run build`、`npm run build:credentials`；再执行 `scripts/package-local.ps1 -NodeExe <node.exe绝对路径>`。`scripts/verify-local.mjs <交付目录> <可信manifestSHA256>`核对完整allowlist与文件摘要；`probe-live-native.ps1`接该目录及正式export:local产生的Tracker XPI，分别使用en-US/zh-CN。脚本始终创建独立生成profile并清理本次精确进程与凭据，不提供测试驱动给普通插件。

## 阶段4 Library只读接入

库范围同时冻结本地libraryID、个人/群组类型和稳定groupID；来源选择与每客户端批准分别保存。群组删除/重建、重启后本地编号复用均不会继承旧范围，显式选择新群组也不会给旧客户端扩权。无稳定身份的早期阶段4试验快照拒绝，不自动猜填。普通回归覆盖编号复用/重启与重新选择，原生验证宿主groupID查询和精确持久保存。

阶段4五步的代码和当前Windows隔离生成库验收已完成。Library使用真正的Zotero JavaScript读取API，测试数据仍全由夹具生成；没有安装/连接日常库、账号或同步。当前停在阶段4边界，下一阶段为只读整体验收与本地交付，不把开发宿主当作正式安装包。

| 步骤             | 实现与验证范围                                                                                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 内置来源       | `NativeLibraryReader` 由MCP宿主拥有，默认服务/来源关闭；注册不读业务内容，关闭请求不调用来源。完全不安装Tracker也能运行                                                           |
| 2 元数据/分类    | 获准库列表、稳定key排序的搜索/详情和分类分页，保留libraryID/key及父项。默认检索文献信息；显式itemType还可发现独立附件、笔记和批注。过滤、排序、总数同范围，排除回收站及已删除父项 |
| 3 附件/笔记/批注 | 附件列表不读正文/本地路径；笔记与批注须单独批准。子项跨页，批注的物理页序号与已有印刷页标签分开，未知不推测                                                                       |
| 4 文本           | 已有UTF-8索引每8192字符分块，报告complete/partial；Zotero 10.0.7内置PDF worker提取指定物理页。纯图像/空、加密、损坏、无索引、缺文件及越界明确返回，不索引、下载、OCR或上传        |
| 5 独立与隔离     | 原生生成个人/群组库、无Tracker、真正Socket与SDK MCP组合通过；范围缩减/暂停/撤销有效。原生中英文设置、真实XUL配对范围及默认取消已检查                                              |

显式宿主 `shared/library-read-host.sys.mts` 组合Gateway、独立配对授权、持久服务意愿和范围保存；Library API入口由 `library-read-native.sys.mts` 实现。新的桥接/提供者聚合版本为 **4/5**、授权快照为 **schema5**；Library自身绑定为 `zotero-library` / `library.read.api.v1` / contract1，Tracker仍为其独立contract4绑定。旧schema2/3/4和旧客户端均不继承，不自动迁移或降级。正常CLI、冻结候选及旧三种模式均未切换。

Library默认范围仅预选个人库，笔记/批注与附件文本关闭；群组逐个选择，未来群组不加入已有范围。每客户端批准保存精确库/内容范围，当前来源上限与原批准取交集，扩大来源不能扩大旧客户端。设置显示原批准和当前限制；范围持久化失败后停止监听/授权，普通恢复不能重新开启，需重新加载核对保存状态。设置中可用的最小库目录只用于可信本地选择，远程只能列获准库。来源/配对/库范围管理不开放成模型工具。

六个静态只读工具为 `library_libraries`、`library_items`、`library_details`、`library_collections`、`library_children`、`library_text`。`createLibraryReadServer` 只接收可信reader闭包；若另外显式提供Tracker reader，才加入原有三个Tracker工具。令牌、客户端身份和授权范围不接受模型参数。跨来源补充仍须独立调用/批准，不从Library失败自动补读Tracker。

PDF按页模式只启用已核验的 **Zotero 10.0.7** worker数组页选择语义，其他宿主版本明确 `unsupported`，不把旧API可能将 `[1]` 强制转为整数1的行为误标为第二页。页序号从0开始，输出印刷页标签为null。直接使用宿主已有worker，不新增PDF依赖或复制其实现；这不是对其他版本/平台的许可、供应链或兼容验收。已有索引模式只读精确 `.zotero-ft-cache`，不调用会隐式提取的 `attachmentText`。本轮原生文本验收针对PDF，其他格式的缓存覆盖未记通过。

工程预算：每页1—50条、单次10秒、共享8/4/4全局/客户端/来源读槽位和128/32游标池，游标5分钟；每库/子项目录最多10000个ID、索引1MiB、PDF32MiB、完整响应256KiB。新的原生回环传输输入仍限4KiB、输出256KiB、8连接、11秒绝对截止；旧合成传输保持4KiB。取消/超时先结束调用，实际源任务settle前仍占读槽。超限明确失败，不静默裁剪成完整成功。

预算边界：Zotero的 `getAllIDs` 会先分配ID目录，随后才执行10000项保护；本实现不先复制整库正文再截断，但不声称对宿主ID分配有读入前内存上界。PDFWorker也会在其队列内重新读文件；外层先stat并在读取后复核，不能阻止任意同账户进程在两者间改写/扩展文件。缓存文件前后核对、跨页已见文件指纹和Notifier修订可拒绝已检测变化，不是任意外部改写下的原子快照。大库/大文件持续内存、原生长期取消/容量测量留在阶段5。

验证（Node24.19.0、Windows、Zotero10.0.7 BuildID20261029202124）：三套TS类型检查、完整build及普通回归 **269/269**，其中Library新增 **18项**：类型检查（本机证据：`../.artifacts/phase4-20261101/typecheck.log`）、完整回归（本机证据：`../.artifacts/phase4-20261101/regression.log`）。原生英文、中文各 **30/30宿主、11/11客户端、6/6外层/清理**：英文宿主（本机证据：`../.artifacts/library-native-a7454198023c49a789b349da819a38f3/profile/library-host-result.json`）、英文客户端（本机证据：`../.artifacts/library-native-a7454198023c49a789b349da819a38f3/client-result.json`）、英文清理（本机证据：`../.artifacts/library-native-a7454198023c49a789b349da819a38f3/probe-result.json`）、中文宿主（本机证据：`../.artifacts/library-native-437c4aca7d52412bafb1ac240f442e13/profile/library-host-result.json`）、中文客户端（本机证据：`../.artifacts/library-native-437c4aca7d52412bafb1ac240f442e13/client-result.json`）、中文清理（本机证据：`../.artifacts/library-native-437c4aca7d52412bafb1ac240f442e13/probe-result.json`）。各run的context.json保存输入哈希；截图含原生明/暗、窄窗和实际配对确认，已查看两种语言的范围文字和默认取消。

共享代码变动后的原阶段3英文原生组合也通过 **11/11客户端、15/15宿主、6/6外层/清理**：客户端（本机证据：`../.artifacts/tracker-read-native-cff98bae82c44929818a5d721629a9be/client-result.json`）、宿主（本机证据：`../.artifacts/tracker-read-native-cff98bae82c44929818a5d721629a9be/profile/read-host-result.json`）、清理（本机证据：`../.artifacts/tracker-read-native-cff98bae82c44929818a5d721629a9be/probe-result.json`）。这是既有Tracker生成夹具回归，不是本轮Tracker产品安装、后台监控或真实库验收。

探针失败与修正保留在 运行清单（本机证据：`../.artifacts/phase4-20261101/probe-runs.json`）：初次夹具写入与宿主初始水合竞争，改为等待原生加载；第二次补齐生成群组必需的description/version；第三次使用ESM取消控制器以适应bootstrap环境。较早中文业务通过但退出检查遇进程枚举延迟，按已有模式增加退出后核对等待后重验。普通回归首次受沙箱spawn EPERM影响，使用同进程测试及允许的测试子进程复验。新增回归与审查修正了关闭同步异常、范围保存失败后的恢复漏洞和查询字段顺序依赖；最后审查还补齐稳定群组身份、无通知编号复用及空名称未知字段的拒绝。未把这些失败或中间通过当作最终范围。

```powershell
# 先使用已验证的Node24.19+ 24.x构建；不改系统PATH。
npm.cmd run typecheck
npm.cmd test
powershell -NoProfile -File scripts/probe-library-native.ps1 -NodeExe <Node24绝对路径> -UILocale en-US
powershell -NoProfile -File scripts/probe-library-native.ps1 -NodeExe <Node24绝对路径> -UILocale zh-CN
```

探针每次新建profile/data与生成插件，创建本次拥有的个人库条目、无账号生成群组、笔记/批注和自制PDF；夹具写入/索引仅用于准备和变化控制，读取API没有这些端口。来源查询不发网络请求，不能据此宣称Zotero自身启动从不联网。所有自有进程、监听器、连接与观察者已释放，没有系统凭据条目、在线服务、真实文献/账号访问、版本变更、候选重建、提交/发布或XPI导出。日常CLI/客户端/正式包集成、真实产品/真实库、其他平台、完整键盘/缩放/读屏、任意Gecko I/O故障、OS重启/断电和大库容量仍未验。

## 阶段3 Tracker只读接入

阶段3五步的代码和Windows生成数据验收已完成；真实产品/真实库验收仍按第5步在后续明确安排，不因用户同意开发阶段而自动读取。后续Library开发已完成上方阶段4范围；本节保留Tracker里程碑的独立证据。

| 步骤           | 当前实现与范围                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 无副作用门面 | Tracker复用现有内存状态副本，被动复制业务已构建的监控成员；只读精确缓存名、读前预算和读后代次核对；冷监控覆盖明确不可用                                             |
| 2 生命周期     | 实际产品源码接好发布/卸载钩子；固定owner的AddonManager与当前实例/API双重核对，先订阅再发现，不读取stamp或业务数据；两种加载顺序、来源启停和中心独立性在生成插件验证 |
| 3 MCP映射      | 三个只读工具：记录列表、单条详情、已有引用关系；独立契约/授权，查询参数不携带客户端身份或自授权限，跨四页与撤销/修订有效                                            |
| 4 Tracker设置  | 原生同级只读状态和跳转；不复制授权或开启服务，来源/中心失效后禁用跳转；中英文、主题、窄窗与内置General/Account参照已检查                                            |
| 5 验证边界     | 使用确切源端API/缓存/UI模块、生成内存状态和当前测试ProfD内文件；未启动Tracker产品存储/后台服务，未接日常库                                                          |

新入口为bridge/provider **3/4**、授权快照 **schema4**，API为 `tracker.read.api.v1`，固定能力为 records/details/relations 三项只读能力。旧schema2/3、Alpha批准、v3仅列表批准均不继承，不提供自动升级/降级。服务与来源默认关闭，授权恢复先等持久服务同意。列表不打开缓存，详情只返回匹配当前目标/seed/检查时间的缓存元数据；引用边为 citing work → tracked seed，携带独立条目标识和未读状态，不补造发现时间。参考文献/临时图谱返回 unavailable。coverage只描述已收集历史，完整网络为false，监控未就绪时单独标明unavailable。

实现入口见 `shared/tracker-read-{contract,gateway,connector,pairing,host}.sys.mts`、`src/tracker-read-{mcp,socket-client}.ts`；契约和边界见 [提供者契约](../PROVIDER_CONTRACT.md#tracker只读契约4) 与 [设计](../DESIGN_PLAN.md#tracker只读运行时接入)。`createTrackerReadHost`只在显式调用后发现来源；`createTrackerReadServer`只接受可信reader闭包。现有CLI/默认宿主不启用这些入口，正式配置、打包与实际产品验收留在后续整体交付阶段，不应把当前冻结候选当作新版包。

验证：三套TS编译及普通回归 **251/251**，日志（本机证据：`../.artifacts/phase3-17e9afc762fb41c6a2dc6e96c44850d3/regression-final.log`）。Tracker离线 **42/42**（含实际运行时工厂和监控生产者的隔离内存端口验证）、禁止宿主I/O为0，其build/lint/严格记录证据由该仓库Unreleased维护。新的原生组合中英文各 **11/11客户端、15/15宿主、6/6外层及清理**：英文（本机证据：`../.artifacts/tracker-read-native-68662aa1b17b458c8a4aecfe5e6cfcbb/client-result.json`）、英文宿主（本机证据：`../.artifacts/tracker-read-native-68662aa1b17b458c8a4aecfe5e6cfcbb/profile/read-host-result.json`）、中文（本机证据：`../.artifacts/tracker-read-native-8c33956304ba43c5bfcf20dd8e07e296/client-result.json`）、中文清理（本机证据：`../.artifacts/tracker-read-native-8c33956304ba43c5bfcf20dd8e07e296/probe-result.json`）。原有契约3生成Tracker Socket回归 **7/7**：报告（本机证据：`../.artifacts/tracker-native-host-6904ea222bf54e7b9893169c5366bd24/socket-result.json`）。默认旧协议/重启/配对/服务/设置回归 **92/92**：报告（本机证据：`../.artifacts/listener-281c0f1103974c44b8309a7c32ae8531/result.json`）。

```powershell
npm.cmd test
powershell -NoProfile -File scripts/probe-tracker-read-native.ps1 -NodeExe <Node24路径> -UILocale en-US
powershell -NoProfile -File scripts/probe-tracker-read-native.ps1 -NodeExe <Node24路径> -UILocale zh-CN
```

原生脚本每次新建profile/data与三个测试插件，只安装源端API/缓存/UI助手，不加载实际Tracker业务钩子、迁移、凭据或同步；原生AddonManager启停不能冒充实际产品启动验收。只读API在业务调用期间没有写端口/关系服务；测试bootstrap的缓存准备/变化写入属于生成夹具控制。新契约4测试的配对令牌只留进程内，不创建OS凭据；旧协议回归仍按原有专属测试凭据规则创建并精确清理，不访问日常凭据。拥有进程均已精确释放。实际产品安装/原生监控生产者、真实库、容量、正式CLI/打包/签名、其他平台和跨用户/OS故障未记通过。

修复与未通过探针保留在 运行清单（本机证据：`../.artifacts/phase3-17e9afc762fb41c6a2dc6e96c44850d3/probe-runs.json`）：最初原生注册受到迟到onEnabling影响，改为重新核对当前实例，停用仍同步撤回；一次性控制文件避开Windows覆盖已打开文件的竞争。探针的撤销错误预期、设置页导航和卸载后重新导航均修正。初次UI探针误把原有窄窗溢出当作新增组的问题；同页移除/恢复新组的测量证明未增加宽度，英文原有29px、中文4px溢出仍存在，未将整页无溢出记通过。两次较早标为通过的运行随后日志发现中心关闭权限回调访问已关闭Gateway，不计最终通过；修正关闭次序/退役回调，并加入完整清理与bootstrap日志守卫后才重验。截图包含中英文浅/深色、窄窗、断开及原生参照；新组按钮与文字均可见。

## 开发与验证

要求 Node.js **24.19 或以上的 24.x**，`.node-version` 固定已验证基线 24.19.0；依赖锁定在 package-lock.json。首次安装使用 `npm.cmd ci --ignore-scripts`；不执行依赖生命周期脚本。旧 24.15.0 在本机独立子进程回归中原生崩溃，入口现在会在连接前拒绝旧版本。没有修改系统 Node 或持久 PATH；本机对比使用 `.artifacts/runtimes/` 中经官方 SHA256 校验的便携版本。

```powershell
npm.cmd run typecheck
npm.cmd test
```

测试会构建 TypeScript，并启动本地 stdio 子进程。测试和源码都包含在类型检查中。普通测试不编译原生助手，也不访问系统凭据；运行 Windows 凭据、配对或宿主配对探针前，还须显式执行 `npm.cmd run build:credentials`，见下节。

手动启动已构建的合成 MCP：

```powershell
node dist/src/main.js --synthetic
```

该命令等待 MCP 客户端通过 stdin/stdout 通信，不是交互式终端程序。没有 `--synthetic` 时拒绝启动。工具 `synthetic_read` 只查询生成的记录：synthetic.alpha 获准，synthetic.beta 默认拒绝。测试授权来自进程内测试夹具，不是生产认证或配对功能，不能接真实提供者。当前不建议添加到日常客户端配置。

## Tracker 独立契约与 Gateway/MCP 生成入口

本节保留契约3生成入口的检查点；阶段3后续代码与适配器范围见[当前阶段](#阶段3-tracker只读接入)。下文关于真实钩子、详情或关系仍待接入的描述仅指当时检查点，不是当前开发待办。

`shared/tracker-records-contract.sys.mts`新增已审查的本地Tracker提供者契约v3：固定来源citation-tracker、固定所属插件ID、独立tracker.records.read能力，内容只含条目身份、已收集引用数量/监控摘要及精确匹配的缓存title/doi。输入Schema为tracker.records.query.v1，输出为tracker.records.page.v1；不返回seen/unread基线、笔记/全文、关系推断或全网完整性承诺。输出当前严格要求synthetic=true，尚不能接真实库。

同一个Gateway增加显式tracker入口，注册不授予权限；必须通过tracker.grant提供严格的v3 owner/能力/Schema绑定。synthetic.read及旧来源字符串不能启用它，旧register也不能占用保留的Tracker来源ID。旧grant替换权限时清除同客户端的Tracker许可，Tracker单独撤销保留Alpha/Beta许可。绑定复制冻结，源端单向撤回自动注销；重新加载须可信集成显式注册新租约，不自动扩权。显式TrackerPairingAuthority可持久保存绑定，CLI新增显式新模式；默认Socket宿主/产品设置仍未切换。

两种能力共用8/4/4全局/客户端/来源并发预算、128/32全局/客户端游标池和300秒期限。Tracker页1–50条，游标为中心随机令牌，绑定客户端、许可、来源注册、四类修订和limit；源端continuation只留在中心。取消/超时立即结束调用，但忽略取消的实际源任务继续占用名额直到settle。完整信封和游标计入字节预算；源端当前4000字节预算仍限制实际组件缓存/结果，未验证大库容量。

createSyntheticServer仅在可信调用方显式提供第二个reader时注册tracker_records，工具输入只有limit/cursor，客户端身份和许可取自闭包，不能由模型参数提供。工具声明严格输入/输出Schema并复核语义；失败为固定isError代码，没有空成功或原始异常。旧CLI模式工具列表不变；显式connection2/profile2通过验证后才提供Tracker reader。默认Socket继续bridge/provider 1/2；新的显式生成模式严格使用2/3，不作为v2兼容扩展。

显式生成模式的schema3默认没有来源许可，trusted controls必须先选择策略并重新批准Tracker；新增来源不扩大旧Alpha批准。正常启动对旧schema2和新schema3互相拒绝，不自动迁移或改写原文件；显式归档流程见下节。新增tracker.records路由只接受token、limit和cursor，所有新模式请求须绑定实例/bridge版本；Node读取先核对2/3握手再发token。可信控制仍只在本地测试夹具，不是Socket/MCP管理操作。完整版本、Schema和响应丢失规则见 [提供者契约](LEGACY_PROTOCOLS.md#显式生成数据配对-v3-与-socket-23)。

2026-10-30，Node24.19.0完整回归 **216/216**，日志（本机证据：`../.artifacts/tracker-pairing-9fe1d42b535e4fe891feb428f29a1a03/regression.log`）。新增10项配对/Socket组合覆盖严格版本与绑定、旧批准不扩权、并发请求/重复领取、写盘前后失败、领取/激活响应丢失、本地凭据失败、策略/来源在写盘期间变化及幂等关闭。真实SDK经Node回环Socket读取7条/4页，严格拒绝模型身份注入；初版测试对激活恢复/游标失效的预期已按既有契约修正。强化写盘后绑定失效立即invalid后，一条旧pending断言同步更新并补重启检查；保留 首次断言失败（本机证据：`../.artifacts/tracker-pairing-9fe1d42b535e4fe891feb428f29a1a03/regression-pending-expectation.log`）。

Tracker所属纯生成门面与当前租约/Gateway/MCP的离线组合复验 **5/5**，来源禁止宿主/网络I/O计数0，报告及源码摘要（本机证据：`../.artifacts/tracker-registration-cross-4ad66ab7cc5743ea8559352dd3c44411/result.json`）；覆盖分页、独立授权、卸载取消、迟到结果及实际任务settle前共享槽位占用。

Windows/Zotero10.0.7固定ID生成Tracker→原生AddonManager租约→schema3持久配对→原生Socket 2/3→真实SDK内存MCP，**7/7业务检查**和**6/6宿主/清理检查**通过：业务报告（本机证据：`../.artifacts/tracker-native-host-348099474cb14be8be54144932542637/socket-result.json`）、宿主结果（本机证据：`../.artifacts/tracker-native-host-348099474cb14be8be54144932542637/result.json`）、源码摘要（本机证据：`../.artifacts/tracker-native-host-348099474cb14be8be54144932542637/context.json`）。验证7条/4页、旧授权拒绝且无cache读、修订失效、暂停失败、来源禁用/启用、Tracker撤销后Alpha仍可读。来源使用Tracker所属纯生成门面，不加载实际产品；原生监听复用当前编译bootstrap的同一接收/排空函数，派生副本及输入有摘要。来源禁止I/O计数0，测试连接/观察者/句柄释放且自有进程正常退出，不访问系统凭据；Zotero自身启动联网不在此计数内。

复现：先构建，再执行以下命令（PowerShell执行策略限制时仅对子进程使用ExecutionPolicy Bypass）：

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-tracker-socket.ps1 -NodeExe <Node24绝对路径>
```

新探针最初两次业务均通过，但正常退出超时：首次（本机证据：`../.artifacts/tracker-native-host-c7dd50054a6c4a72b460921779144f99/result.json`）、第二次（本机证据：`../.artifacts/tracker-native-host-c9c1c677371842bda3d5340569327401/result.json`）。首次另有重复关闭异常，幂等保护消除此异常；随后按照既有原生夹具流程，先完成测试插件的异步禁用/观察者清理，再请求宿主退出，最终通过。不把此结果当作实际Tracker的APP_SHUTDOWN钩子验收。原有Alpha/Beta Socket生命周期及同profile两轮重启复验 **77/77**，结果（本机证据：`../.artifacts/listener-9ee22e481dd04f75a3dcda08156e3545/result.json`）；固定ID生命周期两轮 **78/78**，结果（本机证据：`../.artifacts/tracker-native-host-715bea006ffd4541baa1bcc30783a9b8/result.json`）。这些重启组不含新的Tracker Socket授权；新版同profile宿主重启仍待。

schema2→3的显式归档及重新批准验证见 [下一节](#schema2-授权归档与重新批准)，CLI/旧连接清理见 [客户端入口](#新版生成协议的-cli-与旧连接清理)，新版持久服务/同profile进程重启见 [服务验证](#新版生成协议的持久服务与宿主重启)，基础原生设置见 [设置验证](#新版生成协议的原生设置与可信确认)，原生恢复确认及设置/进程重启组合见 [恢复验证](#新版授权恢复确认与设置重启组合)，来源不可用及错误视图见 [最新验证](#新版来源状态与错误视图)。阶段2后续键盘/缩放/长列表及五步收敛见 [最新阶段检查点](#阶段2合成范围验收与阶段内自动推进)；不能改旧批准扩权。实际Tracker产品API钩子、真实snapshot/监控/cache修订、有界文件I/O、关系/详情工具及容量仍待。本轮Tracker只刷新交接/验证记录，源码、依赖及插件版本未改；默认旧宿主/冻结候选未切换，没有发布或XPI交付，不记阶段3完成。

## schema2 授权归档与重新批准

显式archive-v2会归档完整旧授权文件，生成来源全关、客户端为空的schema3；所有旧active/pending/invalid/revoked均不继承，须重新选择来源并可信批准。它只处理自有生成测试数据，不是日常Zotero升级入口。新的纯计划器与TrackerAuthorityUpgrade恢复控制器见 [契约](LEGACY_PROTOCOLS.md#schema2-到-schema3-的显式授权归档)；默认宿主仍为旧协议，CLI只有显式选择才进入新模式。后续原生恢复专用设置和独立进程组合见 [最新验证](#新版授权恢复确认与设置重启组合)，不把下述早期文件控制/同进程重建证据混为新UI验收。

离线方式复用下文 [维护工具](#合成授权离线维护) 的目录、系统租约及精确归档事务。停止测试authority，审阅preview的条数、关闭来源/重新批准提示及源/目标哈希后，明确传入同一planId：

```powershell
node dist/src/authority-maintenance-cli.js preview archive-v2 --synthetic-profile <32hex> --instance <UUID>
node dist/src/authority-maintenance-cli.js apply archive-v2 --synthetic-profile <32hex> --instance <UUID> --expect <planId>
```

不接受clients选择，不创建缺失目录，不改客户端profile/connection或OS凭据。完整原始字节保存为authority.archive-<planId>.json；计划变化或归档冲突拒绝且保留证据。相同计划可在归档后继续，目标已提交只识别alreadyApplied，不还原旧授权。迁移后旧runtime不能读schema3，需显式新模式；新默认来源仍关闭，不能沿用旧connection/凭据来跳过批准。客户端另走下节明确预览/确认的连接迁移流程。

2026-10-30，Node24.19.0完整回归 **227/227**，日志（本机证据：`../.artifacts/tracker-upgrade-d1e64d973bf045d4a1cd56509e8db67e/regression.log`）。新增11项迁移回归覆盖严格schema/绑定、预览取消无写入、所有旧状态全量归档、计划/归档冲突、写入响应丢失、并发/卸载、运行中互斥、CLI明确确认、两个I/O发布停点强杀子进程后的精确恢复，以及文件authority重建后旧令牌拒绝/新批准保持可读。归档核心抽取为唯一ArchiveRecovery，原schema1→2流程与prune-history语义不变；复制清单包含新共享模块，旧冻结候选未重建。

Windows/Zotero10.0.7原生生成恢复→显式重载→新批准→Socket/MCP **10/10业务检查**、**6/6宿主/清理检查**通过：业务（本机证据：`../.artifacts/tracker-native-host-46b94c123be84d1ea794d0d870cfe668/socket-result.json`）、宿主（本机证据：`../.artifacts/tracker-native-host-46b94c123be84d1ea794d0d870cfe668/result.json`）、输入摘要（本机证据：`../.artifacts/tracker-native-host-46b94c123be84d1ea794d0d870cfe668/context.json`）。在新profile预置四种状态的schema2；验证预览/取消不写，确认前及提交后重载前均无监听，精确归档、schema3为空，显式重建后重新批准再完成7条/4页读取、暂停、修订、来源禁用/启用和撤销检查。可信确认由生成控制文件驱动，未新增设置确认窗口。测试连接、观察者及插件句柄清理，正常退出；来源禁止I/O计数0，不代表Zotero自身没有启动联网，不使用系统凭据。

复现前先构建：

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-tracker-socket.ps1 -UpgradeV2 -NodeExe <Node24绝对路径>
```

共用核心后的原schema1原生恢复/可信确认流程复验 **48/48**，结果（本机证据：`../.artifacts/listener-90233953fe784d72b28a097c9deb4965/result.json`），命令为原探针的Restart/Lifecycle/Pairing/PreferencesUI/LegacyRecovery、英文。此组沿用固定预编译助手，仅创建本次拥有的Windows测试目标，最终删除/读回及外层清理通过；它不代表schema3的系统凭据迁移或新UI验收。新增恢复的Gecko随机I/O中断、断电、宿主进程重启仍未验证；Node强杀和同进程authority重建不能替代这些。

## 新版生成协议的 CLI 与旧连接清理

本项对应计划**阶段2第5步：生成无密钥客户端配置、凭据更换及恢复**，同时补第2步的非秘密profile；为阶段3第3步的记录列表生成映射提供支撑。当前新宿主只由生成夹具提供；后续原生设置与持久服务分别见下节，以下仅用于自有测试profile。

首次新连接必须明确选择协议，并在可信宿主端选择来源、开启配对和批准。CLI的确认码仅供核对，不自动批准；参数、配置和MCP工具输入均不接收原始令牌：

```powershell
node dist/src/cli.js pair --synthetic-profile <32hex> --instance <UUID> --port <端口> --protocol tracker-generated-v3
node dist/src/cli.js doctor --synthetic-profile <32hex>
node dist/src/cli.js config --synthetic-profile <32hex>
```

显式新连接保存connection schema2（bridge/provider 2/3及protocol标记），新配对保存profile schema2（相同protocol标记）；宿主授权仍是schema3，编号不混用。旧连接/profile保持schema1，默认新建仍选旧协议。读取和离线config在凭据访问前拒绝协议错配；新serve只在连接、profile和权威active状态匹配后注册tracker_records。生成配置仅有程序/serve参数和profile ID，不需令牌或自动开启能力。

旧客户端先停止MCP进程，并在宿主完成授权归档/撤销，再对同一实例的新2/3端点预览/确认本地清理：

```powershell
node dist/src/cli.js upgrade-preview --synthetic-profile <32hex> --instance <UUID> --port <新端口> --protocol tracker-generated-v3
node dist/src/cli.js upgrade-apply --synthetic-profile <32hex> --instance <UUID> --port <新端口> --protocol tracker-generated-v3 --expect <planId>
node dist/src/cli.js reset --synthetic-profile <32hex>
node dist/src/cli.js pair --synthetic-profile <32hex>
```

预览先核对新端点2/3身份，再读取确切旧凭据，但不把旧令牌发送给它。apply先持久失效旧profile、删除/读回确认旧凭据缺失，最后精确归档旧connection为connection.legacy-<源SHA256>.json并替换新连接。planId绑定两份配置、原文件字节、profile、namespace及凭据；不输出原始令牌/单独令牌摘要。此操作不撤销远端或其他进程已缓存的令牌，需前述宿主归档/撤销；不扩大来源，也不自动重新配对。详细错误及恢复顺序见 [契约](LEGACY_PROTOCOLS.md#显式生成协议的客户端配置与清理)。

保存结果未知时不报成功：invalid写入失败不删凭据，删除未确认不更新连接；新连接发布未知时旧profile已invalid且凭据已清除。旧连接仍在则重新预览/确认；新连接已提交则reset旧invalid profile，再新批准。新协议版本错误不触发普通recover自动删凭据。阶段2第5步仍未整步完成，服务/重启及基础设置生成验证见下节，恢复归档设置与完整验收仍待。

2026-10-30，Node24.19.0完整回归 **237/237**，日志（本机证据：`../.artifacts/tracker-cli-08843e6fc90b4a04b75cb6cdc0562f54/regression.log`）。新增10项配置/迁移用例：严格双格式、握手前不碰凭据、不向新端点发送旧令牌、确认绑定及失效、invalid保存/删除/连接发布故障、精确字节归档、协议错配拒绝、离线配置/CLI参数检查。故障为注入，不代表客户端连接迁移的强杀/断电或OS重启。

实际CLI子进程、Windows Generic/Local=2测试凭据和真实stdio MCP经Node生成宿主验证：**5/5旧连接迁移检查 + 6/6新模式检查**，迁移报告（本机证据：`../.artifacts/pairing-d4b0484d85114580b6020e65ae22b47b/tracker-cli-migration-result.json`）、新模式报告（本机证据：`../.artifacts/pairing-d4b0484d85114580b6020e65ae22b47b/tracker-cli-result.json`）。旧修复路径两组各 **11/11** 复验：历史回收后（本机证据：`../.artifacts/pairing-da7c040744c4435fb3a67efa6b22b8ff/repair-result.json`）、旧格式归档后（本机证据：`../.artifacts/pairing-4b45dc2961604902abc8d62c66c36eeb/repair-result.json`）。所有本次拥有的确切OS目标确认缺失，无枚举或日常凭据读取；元数据和CLI输出无原始令牌。

Windows/Zotero10.0.7隔离宿主中，授权归档/显式重建/原生Socket主流程 **11/11**，包含一项CLI综合检查；内含实际CLI/Windows凭据/stdio MCP的 **6/6** 细项：主流程（本机证据：`../.artifacts/tracker-native-host-5f6b0872c2804b809a849a8862e2c5aa/socket-result.json`）、CLI指向报告（本机证据：`../.artifacts/tracker-native-host-5f6b0872c2804b809a849a8862e2c5aa/native-cli-result.json`）、输入摘要（本机证据：`../.artifacts/tracker-native-host-5f6b0872c2804b809a849a8862e2c5aa/context.json`）。另 **6/6宿主/清理检查**，结果（本机证据：`../.artifacts/tracker-native-host-5f6b0872c2804b809a849a8862e2c5aa/result.json`）。新CLI保存协议绑定profile，doctor/recover/config正确，真实stdio发现工具并读取7条/4页，撤销后清理并reset；专属凭据、连接、观察者和所属宿主均清理，来源禁止I/O计数0。可信确认仍由本地生成控制文件驱动，不是新设置UI或Copilot人工验收。

先构建TS；原生凭据助手必须已按既有build:credentials流程构建/核对，运行时不临时编译。复现：

```powershell
node dist/tests/probe-tracker-cli.js --synthetic-tracker-cli
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-tracker-socket.ps1 -UpgradeV2 -ClientCLI -NodeExe <Node24绝对路径>
```

## 新版生成协议的持久服务与宿主重启

本轮执行**阶段2「原生设置、持久授权与配对」第5步**的服务/重启子项。显式2/3生成宿主现复用ServiceControl，先initialize(true)暂停schema3授权，再读取本次Zotero测试profile的tracker-socket-service.json。此文件与旧synthetic-service.json分离，仍为严格实例绑定schema1；缺文件生成关闭值，不从active批准推断启用。service-config-store限制2048字节、严格UTF-8/结构，保存前比较原文，宿主用独有临时名flush+原子替换，再精确读回。损坏/未来/外来/未知写入结果保持拒绝，不能从旧内存继续监听；profile锁及合作写者检查不是同账户攻击防护。

关闭先停止监听/现有连接、暂停读取及作废未完成批准，再确认保存；active、原来源绑定和OS凭据保留。会话暂停仍可保持监听，resume不越过关闭的持久服务。卸载/退出保留启用意愿；新进程必须重新检查磁盘配置和授权，不能沿用旧Gateway或游标。此三进程检查点的可信控制是profile测试文件，没有新增远程管理操作或设置窗口；后续原生设置见下节，默认旧宿主/冻结候选未切换。

2026-10-30，Node24.19.0完整回归 **240/240**，日志（本机证据：`../.artifacts/tracker-service-3ed7cb0c56a2406194186dca6c61b82d/regression.log`）。新增3项覆盖有界/损坏配置、来源变化及写入读回拒绝、提交后抛错必须重载，以及schema3配对、pending作废、关闭/启用重建、active绑定保持和撤销不复活；既有服务保存/绑定故障和取消竞态回归继续通过。I/O异常为注入，不声称原生断电或随机故障通过。

Windows/Zotero10.0.7最终三进程验证 **11/11业务检查（3+4+4）**：首次（本机证据：`../.artifacts/tracker-native-host-c2293bc7fcae46e4bbe6a90b6cd12f13/service-first-result.json`）、关闭重启（本机证据：`../.artifacts/tracker-native-host-c2293bc7fcae46e4bbe6a90b6cd12f13/service-disabled-result.json`）、启用重启（本机证据：`../.artifacts/tracker-native-host-c2293bc7fcae46e4bbe6a90b6cd12f13/service-enabled-result.json`）。同profile/端口，首次新配置关闭→显式启用并用实际CLI配对→关闭并使pending作废→退出；第二进程验证关闭值及原授权/profile/connection逐字节不变，recover失败不删原凭据，显式启用后原客户端经真实stdio MCP读7条/4页；第三进程验证启用值及原始凭据匹配，旧游标拒绝、暂停/恢复和撤销/清理/reset通过。两个重启边界均核对授权及配置摘要，没有重新配对来掩盖恢复失败。

三组来源epoch和PID/创建时间各不相同，进程证据（本机证据：`../.artifacts/tracker-native-host-c2293bc7fcae46e4bbe6a90b6cd12f13/service-processes.json`）；**21/21宿主/外层检查**含三次正常退出、夹具/观察者/连接清理及确切OS凭据最终缺失，结果（本机证据：`../.artifacts/tracker-native-host-c2293bc7fcae46e4bbe6a90b6cd12f13/result.json`）、输入摘要（本机证据：`../.artifacts/tracker-native-host-c2293bc7fcae46e4bbe6a90b6cd12f13/context.json`）。驱动每轮只重新启用经路径核验的两个生成插件，清理走原生disable并等待异步结束；没有安装实际Tracker产品。来源禁止I/O计数均0，不代表Zotero自身完全不联网。上一最终输入前同范围三进程验证亦通过，保留结果（本机证据：`../.artifacts/tracker-native-host-6e33f2fb38cf486a82e5e7b3ea254b3e/result.json`）。

新版默认关闭后，既有归档→重建→显式启用→新批准→CLI链路复验 **11/11主流程、6/6宿主检查**，业务（本机证据：`../.artifacts/tracker-native-host-2943faa481f146cb8a3a5f8abdf4b8c0/socket-result.json`）、宿主（本机证据：`../.artifacts/tracker-native-host-2943faa481f146cb8a3a5f8abdf4b8c0/result.json`），其中一项包含 **6/6 CLI细项**，报告（本机证据：`../.artifacts/pairing-2ffcf8883bd84ffe98ced6db8fbb2bfd/tracker-cli-result.json`）。

本轮失败保留：初版驱动在暂停时误用clients()、启用前设置策略，分别见第一次（本机证据：`../.artifacts/tracker-native-host-8d2f4fe3a4bc40a9865681d68f515a21/result.json`）与第二次（本机证据：`../.artifacts/tracker-native-host-e3637d6efc2746cb9927d3fb99a07221/result.json`）；改为可信settings视图及先启用。随后退出观察失败（本机证据：`../.artifacts/tracker-native-host-bb19a2ab87ff4b549c096d5de2964363/result.json`）和第二进程失败（本机证据：`../.artifacts/tracker-native-host-2bef5b20be254c1193396c438152e46c/result.json`）不计通过：现保留宿主句柄等退出，夹具恢复为既有原生disable/路径核验enable流程，不能反推旧失败唯一根因。归档探针首次复验失败（本机证据：`../.artifacts/tracker-native-host-9f0400dc50c74b4aa79eaf5864f5ee5b/socket-result.json`）源于仍预期重建立即监听，已改为先验证关闭再显式启用。各失败运行的所属宿主均已清理；创建过凭据的运行外层清理确认缺失，没有跳过失败检查。

先构建TS并按既有流程准备固定凭据助手，再执行：

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-tracker-socket.ps1 -ServiceRestart -NodeExe <Node24绝对路径>
```

后续**阶段2第1步**的基础设置/配对及撤销确认见下节，归档恢复确认和整体剩余验收仍待；第5步不因生成数据三进程通过而整体完成。此次不是OS重启/断电、同一编辑器/MCP进程跨重启、候选包或Copilot人工验收；不读真实Tracker/Library，不改依赖/版本，不提交/发布。

## 新版生成协议的原生设置与可信确认

本轮执行**阶段2「原生设置、持久授权与配对」第1步**的基础设置、配对及撤销确认子项。显式PreferencesUI生成宿主注册独立原生面板，复用settings-ui及现有XUL片段/确认文档、CSS和双语Fluent；打包只改自有资源名及attacher，不重复绘制宿主标题。服务、数据来源、客户端三组保留Zotero原生checkbox/menulist/button、groupbox/h2和indented-pref层级。来源明确为Citation Tracker生成记录摘要及Alpha生成示例，均默认关闭；未实现写入禁用，不把Alpha映射为真实Tracker或Library。旧默认UI的Alpha/Beta映射保持。

可信宿主显式选择新版映射，不从hello能力或MCP输入决定。配对窗口冻结当前来源，真实XUL确认默认取消；核对码/名称/范围使用本地化及纯文本，取消不产生授权，来源变化使旧确认无法批准下一会话。客户端撤销需确认且服务关闭时仍可用；最近访问仅由成功读取更新，拒绝不记成功。历史记录仍可见，但本模式尚无历史归档适配器，回收按钮禁用并明确说明；schema2归档恢复确认也未接入此页。没有新增远程管理路由，默认旧宿主/冻结候选未切换。

2026-10-30，三套编译及普通回归 **240/240**，日志（本机证据：`../.artifacts/tracker-settings-a550837db0764370a49521875cff72d9/regression.log`）。Windows/Zotero10.0.7最终英文、中文各 **9/9原生UI业务检查**：英文（本机证据：`../.artifacts/tracker-native-host-4820fdfd8a6341e1b963d8c47e04e56a/settings-result.json`）、中文（本机证据：`../.artifacts/tracker-native-host-6eea0fa6137546dab1e2d089309ed2ae/settings-result.json`）。覆盖三个分组/一个宿主标题、默认关闭/禁用写入、恶意样式名称纯文本、旧Alpha批准不继承Tracker权限且拒绝不读缓存/更新成功时间、取消无授权、来源变化旧确认显示错误且不授予、原生撤销、缺历史适配器时禁用回收，以及会话暂停保留服务意愿。

两组各含一项真实CLI子进程/Windows Generic Local=2测试凭据/stdio MCP综合检查，细项各 **6/6**：英文CLI（本机证据：`../.artifacts/pairing-59df5164a6da4b1da8abbbff1db75092/tracker-cli-result.json`）、中文CLI（本机证据：`../.artifacts/pairing-1d03173694b44ea497271e9807bf1e65/tracker-cli-result.json`）。配对和撤销分别操作原生设置与确认控件，服务关闭时确认撤销，再启用供recover清理并reset；不是直接调用authority.approve代替UI。两组各 **7/7宿主/外层清理检查**：英文宿主（本机证据：`../.artifacts/tracker-native-host-4820fdfd8a6341e1b963d8c47e04e56a/result.json`）、中文宿主（本机证据：`../.artifacts/tracker-native-host-6eea0fa6137546dab1e2d089309ed2ae/result.json`）。配置预记录唯一客户端测试ID，finally只按所属条目删除并读回缺失；夹具、注册面板、设置绑定、连接和宿主均清理，来源禁止I/O计数0，不代表Zotero自身无启动联网。输入摘要分别在同目录context.json。

已查看两组preferences.png、preferences-dark.png、preferences-narrow.png、preferences-clients.png和confirmation.png；英文同尺寸general.png及sync.png作宿主参照。窄窗口按宿主最小尺寸实际约800px，不宣称700px；换行、原生尺寸/层级、默认取消焦点和长客户端名显示正常，没有横向溢出。视觉检查发现Alpha确认仍用旧Tracker演示标签后，已补模式专属Fluent并重跑两语言；没有更改自定义控件高度或标题CSS。完整键盘遍历、UI缩放、屏幕阅读器、64客户端长列表、与实际Tracker页并排及来源不可用/所有错误视图仍未验收。

共享控制器后的旧默认Alpha/Beta原生设置、持久服务关闭/恢复、配对、撤销、回收及宿主重启英文复验 **92/92**，结果（本机证据：`../.artifacts/listener-45cc5721a4834999922d304c3e492493/result.json`），命令为原probe-zotero的Restart/Lifecycle/Pairing/PreferencesUI/ServiceControl/ConnectorPort24120。原凭据及所属进程清理通过，不借用它宣称新版设置跨宿主重启组合已验收。

首次编译因探针误把来源当作ownStatus字段失败，已改为只核对可信快照；没有给远程状态接口扩字段。原生失败保留：首次（本机证据：`../.artifacts/tracker-native-host-3ed5937a0304494895709396ffb53f86/result.json`）与带观察值复验（本机证据：`../.artifacts/tracker-native-host-00edf307579e41d482e86b2ffcc7f0db/settings-result.json`）源于错误期待没有宿主自动标题；缺诊断失败（本机证据：`../.artifacts/tracker-native-host-78b82616a7504985a7d868a40c2122d0/result.json`）及定位到禁用控件（本机证据：`../.artifacts/tracker-native-host-db140b98780c49e9b162f437c8fa3b62/profile/socket-host-result.json`）保留原范围，后者为来源变化已自动关闭配对后仍点击关闭，已改为断言按钮禁用。驱动同时改为消费后处理控制文件，记录无载荷错误阶段/栈位置，不反推无诊断失败唯一根因。视觉阶段失败（本机证据：`../.artifacts/tracker-native-host-2fd61b8d73a14141ba967ec1d662913e/settings-result.json`）为等待不存在的旧同步面板ID；只读核对本机安装包的内置面板注册表后，改为实际Account同步页并给导航加有界等待。上述失败不计通过，创建过确切OS条目的运行已确认清理；最终文案前两组通过记录仅保留为先前范围，不替代最终截图。

先构建TS并准备已核验固定凭据助手，复现（两种语言分别执行）：

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-tracker-socket.ps1 -PreferencesUI -UILocale en-US -NodeExe <Node24绝对路径>
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-tracker-socket.ps1 -PreferencesUI -UILocale zh-CN -NodeExe <Node24绝对路径>
```

后续schema2归档恢复原生预览/确认及新模式设置/持久服务进程组合见下一节。下一步仍为**阶段2第1步**的其他UI验收，再收敛阶段2整体。当前仅生成数据，不启用真实Tracker/Library、候选发行或Copilot模型；版本/依赖未变，无提交/推送/发布或XPI交付。

## 新版授权恢复确认与设置重启组合

2026-10-31，本轮执行**阶段2「原生设置、持久授权与配对」第1步**中的schema2归档恢复原生确认及新设置/重启组合子项。RecoveryUI路径在创建authority/listener前有界读取并完整验证实例绑定快照：仅schema2进入恢复页，合法schema3进入正常设置，损坏/外来/未知格式拒绝并保留文件，不提供任意重置。恢复页复用原生groupbox、Fluent及实际XUL确认；默认取消，显示实例、旧连接条数、源/目标SHA256与完整归档文件名。它不能批准客户端、启用服务或读取内容。

确认仍调用原TrackerAuthorityUpgrade/ArchiveRecovery事务：重算精确planId，完整归档后发布/读回来源全关、客户端为空的schema3，不继承任何旧批准。取消不写，源文件变化令旧确认失效且要求重载；失败不显示成功、不会继续监听，恢复确认按钮禁用。确认框在本地化错误出现后重新sizeToContent，避免错误挤出底部按钮。成功后本次进程仍只有恢复页；须显式重载，再单独启用服务、选择来源和重新批准。归档操作不读写OS凭据或客户端配置；新的tracker-socket-service.json不继承旧synthetic-service.json的开启值。确切语义见 [契约](LEGACY_PROTOCOLS.md#新版恢复确认与设置重启组合)。

三套编译及完整普通回归 **240/240**，日志（本机证据：`../.artifacts/tracker-recovery-ui-ebd980c1857f4f5e91db8b7a6484ef6b/regression.log`）。Windows/Zotero10.0.7最终英文、中文各五个独立宿主进程，共各 **18/18业务检查、33/33宿主/清理检查**：英文总结果（本机证据：`../.artifacts/tracker-native-host-6b67fae6e6ae4df69a513cecbac52a3c/result.json`）、中文总结果（本机证据：`../.artifacts/tracker-native-host-85331f72341d4141a0e71acca4a931f8/result.json`）。每组按同一profile/实例/端口执行：

1. 仅恢复页、无读取控件/监听器。预览后只给自有schema2夹具增加空白，原生确认失败，窗口显示错误、按钮禁用，不发布归档/新状态；修改后的源字节保留，要求新进程。英文失效确认（本机证据：`../.artifacts/tracker-native-host-6b67fae6e6ae4df69a513cecbac52a3c/recovery-stale-result.json`）、中文失效确认（本机证据：`../.artifacts/tracker-native-host-85331f72341d4141a0e71acca4a931f8/recovery-stale-result.json`）。这是受控文件变化注入，不是断电/随机I/O测试。
2. 新进程重新读完整旧文件，预览/取消字节不变；新预览准确显示4条旧状态记录及摘要，确认后完整归档精确字节、发布空schema3，恢复页成功且禁用。没有新服务配置/监听器，旧服务开启文件未改。英文归档（本机证据：`../.artifacts/tracker-native-host-6b67fae6e6ae4df69a513cecbac52a3c/recovery-result.json`）、中文归档（本机证据：`../.artifacts/tracker-native-host-85331f72341d4141a0e71acca4a931f8/recovery-result.json`）。对应recovery-publication.json记录源/目标摘要和归档名，原始夹具仍单独保留。
3. 显式再启动，正常三组设置默认服务关闭。用原生服务/来源/配对/确认控件完成实际CLI新批准和Windows测试凭据保存，经真实stdio MCP读7条/4页；再通过原生控件关闭，使待激活批准invalid，保留active/绑定/凭据。英文首次正常运行（本机证据：`../.artifacts/tracker-native-host-6b67fae6e6ae4df69a513cecbac52a3c/service-first-result.json`）、中文首次正常运行（本机证据：`../.artifacts/tracker-native-host-85331f72341d4141a0e71acca4a931f8/service-first-result.json`）。
4. 关闭状态重启仍不监听，原授权/profile/connection/服务文件逐字节不变，recover失败不清凭据；用原生开关重新启用，原客户端可读取，旧游标拒绝，暂停不改持久意愿。英文关闭重启（本机证据：`../.artifacts/tracker-native-host-6b67fae6e6ae4df69a513cecbac52a3c/service-disabled-result.json`）、中文关闭重启（本机证据：`../.artifacts/tracker-native-host-85331f72341d4141a0e71acca4a931f8/service-disabled-result.json`）。
5. 启用状态重启后原客户端/原凭据仍可读，未重新配对；原生撤销确认后CLI清理确切凭据并reset。英文启用重启（本机证据：`../.artifacts/tracker-native-host-6b67fae6e6ae4df69a513cecbac52a3c/service-enabled-result.json`）、中文启用重启（本机证据：`../.artifacts/tracker-native-host-85331f72341d4141a0e71acca4a931f8/service-enabled-result.json`）。

每组service-processes.json核对五个不同PID/创建时间、不同来源epoch及同profile；context.json绑定当前编译模块、UI/翻译、驱动、固定凭据助手和Tracker纯生成门面摘要。每进程正常退出，连接、注册资源/设置绑定、夹具观察者清理，来源禁止I/O计数0；finally只按预记录测试ID清理确切OS条目并读回缺失。不是OS重启、同一MCP/编辑器进程跨重启、Copilot调用、真实来源或候选包验证。

已查看两种语言的recovery-preferences.png、recovery-confirmation.png、recovery-stale-preferences.png和recovery-stale-confirmation.png，实例/摘要/归档长文本换行、默认取消及错误后禁用/按钮完整可见。首次原生两语言检查均通过，但截图发现错误提示新增后窗口高度不足：早期英文（本机证据：`../.artifacts/tracker-native-host-862cb065f1d94283bf61f01adf873919/recovery-stale-confirmation.png`）、早期中文（本机证据：`../.artifacts/tracker-native-host-c1674574695242dfb473dd148680328a/recovery-stale-confirmation.png`）；修正原生尺寸更新/终态禁用后重跑上述最终矩阵。没有将早期截图记为视觉通过。默认schema1恢复原生确认/取消/归档/重载英文复验 **48/48**，结果（本机证据：`../.artifacts/listener-ed658d45894b46aa9d6235979c0a7f9b/result.json`）；没有改其迁移目标或恢复原授权。

先构建TS并准备已核验固定凭据助手，复现（两种语言分别运行）：

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-tracker-socket.ps1 -RecoveryUI -UILocale en-US -NodeExe <Node24绝对路径>
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-tracker-socket.ps1 -RecoveryUI -UILocale zh-CN -NodeExe <Node24绝对路径>
```

此检查点之后补来源状态与错误视图，见下节。下一步仍为**阶段2第1步**的完整键盘/缩放/辅助功能与长列表等UI验收，再收敛阶段2整体；新模式历史记录回收尚无适配器，按钮继续禁用。随机Gecko I/O故障、断电、原位轮换、正式分发/候选与实际Tracker/Library仍未验收。当前本地未提交/推送/发布，没有版本/依赖变更或XPI交付。

## 新版来源状态与错误视图

2026-10-31，继续**阶段2「原生设置、持久授权与配对」第1步**。新版生成设置在来源控件旁显示可用、不可用、损坏、待恢复及未知状态；服务关闭、来源关闭、会话暂停另有说明。健康信息来自可信注册和同步修订检查，不调用记录/缓存读取，也不修改策略或批准；客户端“已授权”仍不能替代当前可读性检查。来源停用时保持只读选择和批准，可在本地关闭该来源；相同绑定重新启用后新请求可读，旧游标失效。设置状态获取失败时锁定全部操作，隐藏上次接口/成功访问/客户端列表并显示未知及固定错误；恢复可信状态后还原界面并清除该错误。语义由 [设计](../DESIGN_PLAN.md#设置ui规则)及 [契约](LEGACY_PROTOCOLS.md#新版生成模式的原生设置与确认)维护，没有新增远程管理或授权格式。

三套编译与普通回归 **242/242**，日志（本机证据：`../.artifacts/tracker-source-status-eaea7bdc8ae240d0a39a3002dc587b29/regression.log`）。实际Zotero10.0.7中英文各 **12/12业务检查**：英文（本机证据：`../.artifacts/tracker-native-host-621fd3ac4b1c41de9e322a0563b53dbc/settings-result.json`）、中文（本机证据：`../.artifacts/tracker-native-host-174d92a18cd44f12ae56f895daa3b05e/settings-result.json`）。新增覆盖损坏/待恢复拒读且缓存调用、成功时间和授权文件不变；真实AddonManager停用/启用时显示不可用/恢复，Alpha仍可读，原授权文件不变、旧游标CURSOR_EXPIRED、新请求可读；仅注入设置视图失败时界面锁定且监听/授权保持，恢复后重建列表且无假成功。普通回归另覆盖active不能覆盖服务/策略/暂停及缺诊断不能当ready。

两语言各 **6/6实际CLI/Windows测试凭据/stdio MCP细项**：英文CLI（本机证据：`../.artifacts/tracker-native-host-621fd3ac4b1c41de9e322a0563b53dbc/native-cli-result.json`）、中文CLI（本机证据：`../.artifacts/tracker-native-host-174d92a18cd44f12ae56f895daa3b05e/native-cli-result.json`）；各 **7/7宿主/外层检查**：英文外层（本机证据：`../.artifacts/tracker-native-host-621fd3ac4b1c41de9e322a0563b53dbc/result.json`）、中文外层（本机证据：`../.artifacts/tracker-native-host-174d92a18cd44f12ae56f895daa3b05e/result.json`）。settingsProfileId预记录唯一命名空间，finally只清理所属条目并读回缺失；宿主正常退出，面板/轮询/夹具清理、连接及禁止来源I/O计数为0，输入摘要在各context.json。不代表Zotero自身没有启动联网。

已逐张查看两语言error-capture.png、unavailable-capture.png、view-error-capture.png、view-error-feedback.png及正常preferences-dark.png、preferences-narrow.png：原生控件/层级保持，状态/错误换行正常，没有横向溢出，未知时不会显示旧客户端或空连接断言。错误场景截图为正常浅色窗口，未将所有错误与所有主题/缩放做笛卡尔组合。复现仍使用上一节PreferencesUI两语言命令，必须先构建当前TS；Tracker仅刷新交接/验证记录，源码/依赖摘要保持此前生成门面检查点，旧build/lint只沿用其原范围。

本轮首次类型检查的测试数组非空约束已修正；沙箱Node子进程spawn EPERM后仅重跑获准的离线回归。第一轮原生失败（本机证据：`../.artifacts/tracker-native-host-7f30700d3aae47ada9450934c31941fa/settings-result.json`）为测试误期望旧游标STATE_CHANGED，已按既有CURSOR_EXPIRED契约修正并验证新请求恢复。另一轮（本机证据：`../.artifacts/tracker-native-host-6fede9e2e8d5480dbf5acae0f2e6812d/settings-result.json`）在ui-stale报原生NotAllowedError，未据此确定唯一根因；驱动增加确认按钮可用性的有界等待及调用前后阶段诊断，后续两语言通过。组合场景失败（本机证据：`../.artifacts/tracker-native-host-c0a4fce6dc764429a2ae874d4773205e/settings-result.json`）为新增状态测试客户端留存，使原CLI回调选中另一客户端；已在进入CLI前用原生确认明确撤销该测试客户端，不修改生产授权逻辑。失败不计通过，所属进程均已释放，确切测试命名空间清理证据保留。

共享设置控制器后的默认Alpha/Beta原生设置/配对/撤销/历史回收/服务开关/宿主重启复验 **92/92**，结果（本机证据：`../.artifacts/listener-0566cdbad69e412e892d676c601ee840/result.json`）。命令为probe-zotero的Restart/Lifecycle/Pairing/PreferencesUI/ServiceControl、ConnectorPort24120及UILocale en-US；当前控制器与片段摘要核对一致，不借用旧模块的通过次数。总复核、输入/依赖摘要和Tracker完整记录检查汇总在 复核（本机证据：`../.artifacts/tracker-source-status-eaea7bdc8ae240d0a39a3002dc587b29/final-review.json`）。

此处未完成的自动UI项后续已补，见 [阶段2收敛](#阶段2合成范围验收与阶段内自动推进)；任意持久化错误、真实来源/日常profile、OS断电和阶段2整体未记完成。仅生成数据，没有提交/推送/发布、版本/依赖变更、冻结候选重建或XPI交付。

## 阶段2合成范围验收与阶段内自动推进

本节记录阶段2完成时的范围；用户后续已开始阶段3，当前进度见[阶段3](#阶段3-tracker只读接入)，不再等待阶段3开发授权。

2026-10-31，按用户新约定，在同阶段内完成一个步骤后自动推进下一步，持续报告阶段/步骤，阶段完成再停下确认。本轮补齐第1步原生UI验收和焦点修复，随后逐项核对第2—4步，复验第5步与通过条件。**阶段2五步在当前Windows合成原型范围内完成**，此结论遵循原阶段“数据仍用合成提供者”，不是正式发行或真实Tracker读取验收；下一阶段须先确认接入范围。

| 原步骤               | 当前实现与核对范围                                                                                                                         | 结论                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| 1 原生设置与状态     | 原生三组/统一访问级别、未实现写入禁用，插件/接口/最近成功读取和来源健康分开；真实键盘、焦点、双语/主题/窄窗、相对DPI缩放、64记录与原生参照 | 当前生成范围完成                  |
| 2 持久授权和本地凭据 | 来源owner/契约/能力绑定、修订、摘要和非秘密profile；Windows固定助手保存/核验/删除，无明文回退，实例/协议错配在读取凭据前拒绝               | 当前生成范围完成                  |
| 3 主动短时配对       | 冻结范围/核对码、可信原生确认、名称纯文本非身份、一次性交付和待激活；旧批准不扩权                                                          | 当前生成范围完成                  |
| 4 失败恢复           | 拒绝/取消/到期、保存失败、响应丢失、并发配对/重复领取、保存后来源变化和关闭均失败关闭；本地不确定状态通过recover核对，未知凭据不显示成功   | 当前生成范围完成                  |
| 5 配置与使用恢复     | 无密钥配置、重复恢复/读取、暂停、撤销及在途/旧游标拒绝、重启；首版凭据更换按已定方案先撤销/清理/reset，再新批准配对                        | 当前生成范围完成；非原位/自动轮换 |

三套编译及普通回归 **242/242**，最终日志（本机证据：`../.artifacts/phase2-finish-3551f219ff8544938e96bf8853074d0e/regression.log`）。授权/凭据/配对/失败恢复的具体断言由pairing、pairing-client、pairing-file-store、pairing-router、credential-store/helper、profile-session、client-repair、client-connection-upgrade、service-control及tracker-pairing/service-control测试维护。步骤与当前源码摘要、各层证据的复核在 阶段复核（本机证据：`../.artifacts/phase2-finish-3551f219ff8544938e96bf8853074d0e/final-review.json`），不将单层用例扩大为所有Gecko/OS故障已测。

新增UIAudit只在新生成profile预置64个无可用原始令牌的客户端摘要（32 active/32 revoked），不得用于日常profile。中英文各 **10/10**：英文UI（本机证据：`../.artifacts/tracker-native-host-5b5f7ba3104a400793a003f3672dd764/ui-audit-result.json`）、中文UI（本机证据：`../.artifacts/tracker-native-host-75985436158d490db4d7549eb11b7d26/ui-audit-result.json`），各 **6/6宿主/清理检查**，不创建OS凭据。实际Gecko键盘事件的isTrusted核对后，验证Space开关服务、完整Tab/Shift+Tab遍历32个客户端操作、跳过禁用项、菜单Home/End不能选择写入，以及原生确认的Enter默认取消、Escape和明确接受撤销；取消授权文件字节不变，接受只移除对应活跃行并将焦点交还可用操作。原生辅助功能树验证名称、角色和客户端名称描述关联；这不等于NVDA/Narrator实际朗读通过。

焦点修复遵循本地UI边界：先让输入事件完成再刷新busy禁用状态，同步busy仍拒绝重复命令；保存后仅在焦点已丢失时恢复原控件。确认窗口加载目标文档后才跟踪卸载，避免初始about:blank提前解除跟踪；撤销删行后等待原生关闭/激活交接，再回到现有客户端操作。按钮通过aria-describedby关联所属名称。没有更改授权协议、持久格式、凭据或版本。

缩放使用仅本次profile的layout.css.devPixelsPerPx，并在finally还原；断言实际devicePixelRatio相对基准增加1.5/2倍，截图按实际像素缩放，没有用CSS transform或仅检查浏览器zoom数值。64字符中英文/符号/长串名称仍纯文本换行，最后一条可滚动到达，无横向溢出；达到64条时新请求CLIENT_LIMIT，不写授权、不读缓存或更新成功访问。新v3试验没有历史回收适配器，按钮保持禁用；默认旧模式已有经验证的回收/重新配对流程，此后续维护适配器不伪装为可用。

已查看两语言缩放来源/末行、键盘焦点和确认截图；同尺寸比较当前Tracker的源码原生页面参照、Zotero General/Account及MCP。参照只复制当前preferences.xhtml/Fluent并移除业务事件，控件禁用，不安装/运行Tracker产品或读取存储；真实动态业务页不记通过。基本双语明暗/窄窗/来源错误截图由前述记录及本轮设置复验覆盖，没有声称所有错误×主题×缩放组合全测。

最终中英文基础设置/可信确认/来源状态/实际CLI组合各 **12/12**：英文设置（本机证据：`../.artifacts/tracker-native-host-ef713020c5254fe7971ba5ee307df2d8/settings-result.json`）、中文设置（本机证据：`../.artifacts/tracker-native-host-2bde8e29d1e8484f9a9cd3136097ccad/settings-result.json`），各含 **6/6实际CLI/Windows Generic Local=2测试凭据/stdio MCP细项**，各 **7/7外层/清理**。默认Alpha/Beta原生设置、历史维护/修复/reset后新批准与服务/宿主重启 **92/92**：默认回归（本机证据：`../.artifacts/listener-ed410ee382694d55b1ae88388bda1281/result.json`）。新版schema2恢复/设置/同profile五进程组合 **18/18业务、33/33外层**：组合结果（本机证据：`../.artifacts/tracker-native-host-8464dfcde2784991b834b80d3a4d644a/result.json`），证明旧确认失效、精确归档、空schema3新批准，以及关闭/启用重启后的原授权/凭据恢复和撤销清理。所有最终进程正常退出，连接/夹具/注册资源及确切测试凭据已清理，来源禁止I/O计数0；不推断Zotero自身没有启动联网。

失败和修正保留：早期键盘发现忙碌禁用后失焦及撤销删行后失焦，已修复并补取消/接受后的焦点断言；首个“zoom值通过”运行与后续字号尝试没有证明chrome实际缩放，均不当作缩放验收，最终改为实际DPI断言/像素截图；旧contentViewer属性在本版不存在，已按安装包实现调整。窗口激活/本地化采用有界状态等待，菜单通过真实popup操作。原生终止键可在窗口关闭交接时令测试助手无法补发keyup，驱动只核对真实关闭和持久结果，不重发按键、不开窗错误不通过。诊断进度/截图侧录写入改为尽力记录，业务结果、截图PNG和授权/凭据断言仍严格；此前NotAllowedError不回推为同一唯一根因。各失败目录及所属进程清理见 探针运行清单（本机证据：`../.artifacts/phase2-finish-3551f219ff8544938e96bf8853074d0e/probe-runs.json`），失败不计通过。

复现先构建当前三套TS并准备固定凭据助手，再分别运行probe-tracker-socket的UIAudit、PreferencesUI两语言和RecoveryUI英文；默认回归为probe-zotero的Restart/Lifecycle/Pairing/PreferencesUI/ServiceControl、ConnectorPort24120英文。全部使用Node24.19+绝对路径和新隔离profile；UIAudit不能与其他模式混用。

实际读屏朗读、真实Tracker业务页、跨用户/OS注销/重启/断电、任意I/O故障、干净机器、完整许可/供应链/签名和Copilot人工补证保持未测或待定，属于人工/真实产品/发行范围，不用当前合成里程碑替代。未提交/推送/发布、重建冻结候选或导出XPI；Tracker只刷新记录，源码/依赖/版本摘要未变。现按用户要求在阶段边界等待阶段3范围确认，阶段内自动推进规则已写入计划/交接。

## Tracker 原生身份与生命周期生成验证

`shared/tracker-native-inventory.sys.mts`把生成数据注册核心连接到真实AddonManager和Services.obs：仅按固定Tracker ID查询active/版本，保留原生记录并与当前实例/API绑定；每次同步peek复核实例、API、alive/initialized和原生active/版本。先订阅再检查；onDisabling/onUninstalling/onInstalling立即撤回并暂停发现，直到对应完成/取消通知，防止shutdown等待期间重新注册。源端发布助手只发布显式生成API，卸载开始先移除句柄并dispose，再发绑定旧实例/API的通知。

原生驱动在全新profile安装三个测试插件：来源插件使用Tracker的固定ID和0.20.1版本，但只加载Tracker的纯生成数据门面；中心运行本适配器；驱动通过真实AddonManager禁用/启用两者。没有安装或启动实际Tracker产品代码。复现前先构建，再运行：

```powershell
npm.cmd run build
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-tracker-native.ps1 -NodeExe <Node24.19+的绝对路径>
```

2026-10-30，Windows/Zotero **10.0.7**、Node24.19.0：同一隔离profile两轮宿主启动共 **78/78** 检查通过，结果（本机证据：`../.artifacts/tracker-native-host-eedef45d84414520aed76b48f417281e/result.json`）、构建输入及摘要（本机证据：`../.artifacts/tracker-native-host-eedef45d84414520aed76b48f417281e/context.json`）。每轮34项业务/清理检查，另含进程退出、运行身份与宿主重启epoch检查。验证两个加载顺序、7条分页、缓存覆盖/修订、逐请求授权、真实禁用来源和中心时取消在途缓存读、异步cleanup前撤回、旧句柄/通知/续读、新epoch、来源独立及所有监听器移除；两轮正常退出，外层确认没有本轮遗留宿主。8项新增适配器离线用例包含坏身份、部分订阅失败、迟到发现及同步liveness复核；完整普通回归 **190/190**，日志（本机证据：`../.artifacts/tracker-native-172a4825f9d24af78da64d5010fef385/regression.log`）。

保留的失败证据：首轮驱动误用ChromeUtils.importGlobalProperties，超时后仅清理自有进程，结果（本机证据：`../.artifacts/tracker-native-host-58bff9cc15dd49b381579f5cdbf9394b/result.json`）；改用Components.utils后发现AddonManager.disable返回先于异步bootstrap shutdown完成，失败报告（本机证据：`../.artifacts/tracker-native-host-b83f65840ff24077ba769e8693d16aa2/profile/native-result-1.json`）；显式等待cleanup后首轮通过，但同profile重启保留了测试插件的禁用状态，重启失败（本机证据：`../.artifacts/tracker-native-host-fb00c61f0a9d4a958f0fb3255a6ae599/profile/native-result-2.json`）。驱动现在只重新启用路径已核验的测试插件，最终两轮均通过。PowerShell仅本次子进程使用ExecutionPolicy Bypass；未改系统策略。

来源纯模块的禁止宿主/网络I/O计数为0；Zotero自身启动曾请求撤稿列表，本验证不宣称整个宿主离线。没有访问日常profile、系统凭据或真实文献；该原生检查点未改Tracker源码/版本、生产Socket/MCP工具、依赖及bridge/provider契约，未制作候选或XPI交付。实际Tracker的addon.api发布/卸载钩子及真实状态/I/O仍未接入；该固定ID测试插件不证明已安装Tracker产品可用。后续本地v3 Schema/绑定与生成入口见 [Gateway/MCP检查点](#tracker-独立契约与-gatewaymcp-生成入口)。

## Tracker 生成数据注册生命周期

`shared/tracker-registration-probe.sys.mts`提供未接入宿主的固定owner注册核心。唯一插件ID为`zotero-citation-tracker@wangshang-one`；先订阅再发现，异步核验插件描述并复核同实例API、active/版本/epoch，重复通知保留一个注册。生成兼容夹具只接受插件0.20.1、tracker.fixture.api.v1及唯一tracker.fixture.records.read，不是原生兼容承诺或已发布能力。

源端API在shutdown开始单向dispose，中心立即撤回并取消在途读取，观察后丢弃迟到结果/失败。撤回事件绑定确切API，旧通知/注销句柄不能删除后继注册；中心重启后的旧订阅回调失效。发现有截止且不轮询。每次read仍须显式授权检查，注册不授予权限。本地continuation由当前注册绑定对象及内容，跨代次、复制、修改拒绝，不是网络游标。

可选组合验证复用相邻Tracker已有的esbuild依赖，仅导入生成数据夹具和纯源端代码：

```powershell
node scripts/test-tracker-registration.mjs --tracker-root ../zotero-citation-tracker
```

2026-10-30，Node24.19.0完整回归 **182/182**，含新增注册生命周期21项，日志（本机证据：`../.artifacts/tracker-registration-dc33be30ea5e4c6d84a096712691a8aa/regression.log`）；Tracker生成门面→注册→records组合 **4/4**，报告及源码摘要（本机证据：`../.artifacts/tracker-registration-cross-efe5169de9a94124bf781d0e7e9decac/result.json`）、组合日志（本机证据：`../.artifacts/tracker-registration-cross-efe5169de9a94124bf781d0e7e9decac/regression.log`）。覆盖两个加载顺序、订阅竞态/同步重入、重复通知、发现中替换/停止、卸载取消、旧通知/句柄/续读及逐请求授权；组合分页7条，检查缓存修订与读中卸载，禁止宿主/网络I/O的断言通过。初次类型检查字面量推断及取消错误码断言已修正；沙箱spawn EPERM后放行本地测试子进程。

该离线检查点未接宿主/Gateway/MCP或addon.api，也未启动Zotero、访问凭据或制作候选。其inventory由生成描述提供，不证明实际插件身份；后续原生适配器与准确验证范围由 [原生生成验证](#tracker-原生身份与生命周期生成验证)维护。真实snapshot/监控/cache修订、有界I/O、容量和正式能力/授权仍待，不继承synthetic.read许可，不记阶段3完成。

## Tracker 侧生成数据读取门面

接入准备已推进到Tracker所属源码：新增未接入运行时的`SyntheticTrackerReadFacade`，并将缓存解析和work-ID规范化拆成纯模块，保留既有公共导出及UI安全缺失行为。工厂仅接受显式生成数据端口，不读默认profile，不调用Zotero/网络/写入，也没有改addon.api或启动注册。当前来源和授权仍只有Alpha/Beta，真实读取未开放。

源端严格区分损坏/待恢复与有效空状态；初次有界验证后按内容/运行期重用基线，页只复制摘要，含未初始化的监控条目及取消监控后的历史。缓存仅读取由已知条目/seed生成的确切文件名，既有seed-file回退也核对目标；读前大小门控、读入预算和读后文件代次/大小复核已在注入端口实现。缺失、损坏、过期、目标不匹配和I/O不可用分开，不返回不匹配/过期文本。等待期间四类修订变化、取消或dispose都会丢弃结果。原生文件身份、真实状态/监控/缓存修订生产者及可信插件注册仍未连接。

默认源端组件上限沿用25 MiB safeguard，缓存上限1 MiB且进一步受调用方预算限制，页最多50条；初次严格解析/摘要索引仍处理完整的有界组件，不是增量存储或大库容量验收。本探针的4000字节预算也限制缓存文件读取，大文件会明确超限；正式接入前仍须核对实际I/O与输出预算，不以生成数据成功承诺任意缓存规模。源端只提供内部分页方法，授权、整次截止/并发及不透明游标仍属于中心。

在Tracker仓库运行可复现离线组合：

```powershell
node scripts/test-tracker-read-facade.mjs --mcp-root ../zotero-mcp-server
```

2026-10-30，Tracker侧最终组合 **27/27**，包含9项新门面检查、既有缓存/条目状态/本地状态验证及跨仓库组合，forbiddenIO=0；准确报告由`zotero-citation-tracker/CHANGELOG.md`的Unreleased维护，路径/摘要见 组合上下文（本机证据：`../.artifacts/tracker-facade-a655c5c52b564595be68cbdeb6d0e7cd/combination-context.json`）。实际7条/4页覆盖current、missing、stale、corrupt、mismatch、unavailable、not-requested，以及撤销与旧续读拒绝。Tracker生产构建（含src/test类型检查）、包守卫、完整lint/文档与严格记录检查通过，版本保持0.20.1；保留原先未提交文档改动，没有安装或导出交付。

该源端检查点的MCP完整普通回归 **161/161**，日志（本机证据：`../.artifacts/tracker-facade-a655c5c52b564595be68cbdeb6d0e7cd/regression.log`），仅扩展生成数据cache端口以接受无正文stale/mismatch。此前抽取缺少导入和lint的脚本/测试布局问题已修正；首轮esbuild受沙箱spawn EPERM限制，允许本地测试子进程后运行。后续生成注册及当前验证见 [注册生命周期](#tracker-生成数据注册生命周期)；真实原生身份/加载顺序与文献仍未验收。

## Tracker 只读接入审查与生成数据探针

本轮只读审查相邻Tracker源码并新增独立的内存生成数据探针；没有接入真实Tracker、注册新来源/工具、修改Tracker或读取文献/凭据。现有宿主、Alpha/Beta授权和契约版本不变。可用字段、当前API陷阱、拟议可信注册及后续最小改动见 [提供者契约](LEGACY_PROTOCOLS.md#tracker-只读接入审查与生成数据契约探针)，源码文件摘要见 审查输入（本机证据：`../.artifacts/tracker-read-task-6a241875391a4bd187a7618b374f629b/tracker-source.json`）。

关键发现：citationState的便捷读取会把损坏状态降为空，公开索引还会复制全部引用基线；缓存包装把缺失/损坏/时间不符合并为null，底层读取没有读入字节预算；RelationshipService在缓存未命中时会联网；有效监控snapshot含Zotero对象，且现有监控修订不能独自覆盖集合成员变化。当前addon.api为空，尚无经实际插件身份核对的只读注册入口。不能直接拿这些UI便捷API做MCP门面。

`shared/tracker-read-probe.sys.mts` 的TrackerFixtureReader只由测试导入，模拟严格的records读取边界：保留每个条目身份及历史监控状态；已知/未读/报告总数分开；未初始化不当作零条；缓存current/missing/stale/corrupt/unavailable/mismatch/not-requested分开。它只允许显式的生成数据端口，授权/epoch和状态、有效监控、缓存修订在每次等待后复核；输入scope不授予权限，来源卸载/撤销/取消/截止均拒绝迟到结果。未知字段、原始对象、逆序/重复、错误未读数量和UTF-8超限拒绝整页，不透传异常内容。

每页1–50条、整次1秒和4000字节仅为该探针参数，不是Tracker容量或文本长度承诺；真实端口尚须落实读入前预算和正确修订。测试内continuation不是模型可见游标，正式MCP仍需中心的授权/查询/代次绑定。它没有读存储、写入、联网、生命周期注册或真实插件身份核验，不将“端口没有写方法”当作真实实现无副作用的证明。搜索、详情、引用及参考文献能力仍待实现，没有通过本次records探针取消它们。

2026-10-30，`npm.cmd run typecheck`及三套编译通过，新增生成数据用例 **11/11**，完整普通回归 **161/161**（包含既有150项及600次旧IPC）：日志（本机证据：`../.artifacts/tracker-read-task-6a241875391a4bd187a7618b374f629b/regression.log`）。覆盖7条/4页、同seed多条目、不再监控的历史记录、各缓存状态、未初始化、故障与空区分、权限拒绝前不读源、等待中撤销/卸载、四类修订变化、分页失效、取消/超时后的迟到失败及结果预算。首次类型检查发现continuation字段未收窄，修正抛错helper的never控制流后重跑通过；没有失败的测试运行。普通回归使用内存凭据与自有合成夹具，没有系统凭据或真实数据访问。

该审查检查点没有改宿主或候选入口，未启动Zotero/VS Code/Copilot或重跑原生/候选联调；持久服务的原生证据保留原范围。本项目没有lint:check/check:docs/check:records脚本，未把Tracker的检查记作本项目通过；当时五份修改文档的标题/行尾空白/本地链接轻量检查（本机证据：`../.artifacts/tracker-read-task-6a241875391a4bd187a7618b374f629b/record-review.json`）通过。14份Tracker审查源码当时摘要复核（本机证据：`../.artifacts/tracker-read-task-6a241875391a4bd187a7618b374f629b/tracker-source-recheck.json`）未变，既有文档修改保留。随后源端门面的实现与验证见上节，不把这一旧检查点当作源码仍未变化或真实接入已完成的证据。

## 合成分发候选与离线核验

2026-10-30 增加工作区工具 `tests/candidate-package.ts`（构建后为dist/tests/candidate-package.js），仅生成内部合成目录候选，不安装、签名、发布或导出日常XPI。先按上节构建TypeScript及显式构建固定助手，再运行：

```powershell
node dist/tests/candidate-package.js build
node dist/tests/candidate-package.js verify <输出的32hex候选ID> <输出的manifestSha256>
node dist/tests/probe-candidate-package.js <同一候选ID> <同一manifestSha256>
```

build只创建新的 `.artifacts/package-<ID>/payload/`，不覆盖或删除旧候选；verify要求调用者保留的预期清单摘要。输出的releaseReady始终false。payload只包含：

| 目录/文件                               | 当前内容                                                                                                                   |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| bridge/dist/src、bridge/dist/shared     | 从cli/main/离线维护入口解析编译后的静态import/export闭包，不复制整个dist                                                   |
| bridge/dist/native                      | 固定ZMC1助手及哈希清单，二进制/清单校验并核对C#源码摘要                                                                    |
| bridge/node_modules                     | 锁定的三个完整运行包，保留其原始LICENSE/NOTICE文件及其他包内容；不含本项目测试SDK/client或TypeScript                       |
| addon                                   | 原合成Socket bootstrap、已审查的共享模块（含service-control）、原manifest、UI和locale；没有synthetic标记或生命周期控制驱动 |
| sources/native、audit/dependencies.json | 助手确切源码及逐包名称/版本、声明许可、锁文件integrity、依赖和许可文件摘要                                                 |
| candidate-manifest.json、CANDIDATE.txt  | 全文件大小/SHA256清单及当前未交付边界；不含真实配置、profile、凭据、Node/Zotero/VS Code或参考仓库源码                      |

构建拒绝未知运行包、安装元数据与锁文件不一致、未审查的peer/optional/安装脚本、缺失LICENSE、助手源码漂移、项目模块逃出dist范围或动态加载；目录扫描拒绝链接及本地状态文件，并限制文件数量/大小。verify逐文件核对预期清单、完整文件集合和助手，新增文件或修改清单本身也不能绕过调用者持有的摘要。这是本地完整性检查，不是发行者签名或对同账户攻击的防护；锁文件integrity被记录，未重新下载/校验npm tarball或证明安装目录的供应链来源。

本轮依赖核对来自本地锁定发布包，未沿用参考项目的MIT结论：

| 包                           | 版本  | package.json声明 | 实际文件处理                                                                        |
| ---------------------------- | ----- | ---------------- | ----------------------------------------------------------------------------------- |
| @modelcontextprotocol/server | 2.4.0 | Apache-2.0       | 原样保留完整LICENSE；其中另有MIT→Apache迁移及文档许可说明，不简写成所有内容仅Apache |
| @modelcontextprotocol/core   | 2.4.0 | Apache-2.0       | 同上                                                                                |
| zod                          | 4.2.0 | MIT              | 保留完整LICENSE及版权文字                                                           |

本项目尚无根LICENSE或package许可声明，未替用户选择许可；完整嵌入/打包内容的许可归属和再分发审查仍未完成。本机当前助手Authenticode只读检查为NotSigned，候选校验仅验证哈希/源码对应，未建立签名信任。Node 24.19+的24.x及Windows .NET Framework 4.x为外部前置条件，未打包或自动下载；干净机器、ARM64、正式升级和日常安装均未验证。

最终候选 `.artifacts/package-16358c8444b14a5f9b67f518490c1530/`：**883文件、12,838,592字节**，其中19个CLI模块、18个addon文件；清单SHA256为 `90dc19e8a62a21f69e376a59732abf6c8ef37ec2e3558a5eef62962ace4a6535`。build的result.json记录候选与摘要；普通回归 **134/134**，含三套编译、600次旧IPC及3项新打包边界回归（确定性、篡改/附加状态、缺许可/源码漂移/依赖与导入拒绝）。

离线实际执行 **6/6**，最新证据为该目录 `probe-9df79e398dbf4977a7cfd861f10a3322-result.json`：子进程以Node文件读取许可只开放payload，实测读取工作区package.json及通过模块加载器回退加载工作区专有client包均被ERR_ACCESS_DENIED拒绝；CLI导入只返回CLI_USAGE、不创建状态；助手仅校验、不执行；真实SDK stdio发现synthetic_read，按2/2/1页读取独立夹具的5条Alpha、Beta拒绝；完成后逐文件再次核验字节不变。没有访问OS凭据或运行Zotero/编辑器，这不是干净机器或包内宿主联调证据，也不把文件读取许可当作完整安全沙箱。补模块加载器负例前的同包probe-84d67503146f46508a098644829d703c-result.json也为6/6，原记录保留。

保留首轮候选 `package-e094962a9dae4fb7bfc31c8c02fa3666/probe-result.json`：4项通过、第五项失败，测试把独立main的5条夹具误当成Zotero宿主的7条；修正为5条/3页后，同候选的probe-5134ab94b90143ba9cd766aae05ef4ff-result.json为6/6。收紧依赖一致性及补充状态目录说明后生成上方最终候选，仍6/6。中间增加目录检查时一次TypeScript顶层return导致编译失败，修正后完整134项通过；不将这些失败改记成功。

上述为首轮候选检查点：当时CLI仍将profile写入程序根.artifacts，未验只读安装。后续状态分离由下节维护，不把首轮只读main验证扩大为pair/serve可用的证据。当前仍不提供日常安装入口或扩大真实数据权限。

### 合成状态目录与程序包分离

合成profile CLI和离线维护CLI现在接受 `--synthetic-state-root <绝对规范路径>`。目录必须预先存在，名称为state-<32hex>，内有严格、最多2048字节的synthetic-state.json：schemaVersion=1、syntheticOnly=true、stateId与目录名一致。相对路径、UNC、未知格式/字段、缺标记和目录/父目录链接均拒绝，不自动搜索或创建状态根，不读取AppData/HOME。每次文件存储访问重核标记，已持锁时变更标记也停止读取/保存。

工作区专用准备工具仅创建新的自有测试目录，输出root/stateId；不是任意目录初始化器：

```powershell
node dist/tests/prepare-synthetic-state.js
# 将输出的root原样用于每次客户端命令；profile ID仍为独立随机32hex。
node <候选内bridge/dist/src/cli.js> pair --synthetic-profile <ID> --synthetic-state-root <root> --instance <UUID> --port <端口>
```

新候选bridge/package.json带syntheticStateRootRequired=true。其profile和维护CLI缺根时返回SYNTHETIC_STATE_ROOT_REQUIRED，根在包内则拒绝；没有回退到bridge/.artifacts。源码工作区未设置此候选标记，原有探针的默认.artifacts/pairing-ID保留，不自动迁移或读取旧profile。新根只在root/pairing-ID内存元数据，原系统独占管道租约和原子写入保持；profile/connection仍schema1、授权快照仍schema2，Socket/MCP契约版本未变。

显式根的凭据命名空间由stateId+profileId按固定域前缀派生32hex，仍使用本项目Generic/Local的合成目标；不同stateId不复用同一profile ID的凭据，旧探针命名空间保持原样。标记是防误选的逻辑身份，不是认证或同账户安全边界；复制同一标记不等于创建独立身份，新测试应生成新的stateId，不自动复制/迁移旧状态。CLI config原样带回已核验的根，客户端显式修复也用同一派生命名空间，避免恢复时去读另一个根的条目。工作区编辑器配置校验保留此参数；候选CLI路径的后续可信校验及包内宿主联调见下节。

当前状态分离候选为 `.artifacts/package-4e33d9d85c294fec8c93d097ebc01a0a/`，**884文件、12,843,818字节**；清单SHA256 `daeb86ebb22a0a7ba87683a835759dc58361c718795504234d5caf56a5697620`。原三个依赖/助手、许可/签名待办不变，releaseReady仍false。普通回归 **137/137**，包含三套编译、600次旧IPC及3项新状态边界回归；原普通回归不访问系统凭据。

包内CLI对合成Node回环宿主的实际执行 **10/10**：`state-probe-c7a858624cf744aea0e76c6c0579ff73-result.json`。其stateId为59f56f3fe3e64daba438fd237f531093，状态仅在 `.artifacts/state-59f56f3fe3e64daba438fd237f531093/`，报告记录profileId。Node读取仅开放payload和所选状态根，写入仅开放状态根；确切预编译助手单独执行其受限合成协议。这是文件权限检查，不是对原生子进程的完整沙箱。

实际验证包括：候选两个CLI缺根拒绝；真实配对、可信测试批准、Windows凭据Generic/Local=2及激活；config保留根、新CLI进程doctor可用；包内真实stdio发现synthetic_zotero_read，Alpha返回经v2校验的2条、Beta拒绝；撤销后缓存工具拒绝、recover清理确切条目、reset在状态根归档；离线维护preview/apply也在同根完成。写入前的owned-targets意图在状态根保存，finally删除并确认测试凭据缺失，元数据/捕获输出无已知原始秘密。所有动作后候选逐文件摘要不变，没有包内profile或配置。

复现构建后使用同一候选ID/预期摘要运行：

```powershell
node dist/tests/probe-candidate-state.js <候选ID> <manifestSha256>
```

同包的原只读离线检查 **6/6**，证据 `probe-02b64e9832e24f9e9895398432cd3b27-result.json`。以上状态分离验证仅使用Node合成宿主，没有启动Zotero/VS Code、调用模型或读取真实文献；包内宿主的后续证据见下节，干净机器、OS重启和正式安装仍未验收。

### 候选包的 Zotero 与 VS Code 联调

`scripts/probe-zotero.ps1` 新增成对的 `-CandidateId <32hex> -CandidateSha256 <预期清单摘要>`。与VSCode/Pairing/Restart/PreferencesUI/Lifecycle一起使用，默认正常两轮，显式VSCodeHostRestart则保留同一窗口；不混用人工、维护停点或首轮中止。启动前完整核验候选，Zotero扩展注册文件直接指向payload/addon，不复制或覆盖源码文件；CLI命令、SDK stdio及实际编辑器均启动payload/bridge/dist/src/cli.js。测试驱动仍来自工作区，未装入候选，不注册模拟MCP工具。

`tests/candidate-context.ts` 先核验完整清单和外部标记根，再生成不可伪造的进程内测试上下文；编辑器写配置前重核包与标记，只接受该包CLI、该状态根及既有的无env合成参数，拒绝任意可执行路径、伪造上下文或核验后篡改。此机制防止测试误用源码或错误目录，不提供发行者签名认证，也不抵御同账户并发恶意替换。

每次运行仅新建一个外部state-ID根。两轮profile/connection、CLI修复/reset和写前owned-targets意图都在该根；Node测试端与包内CLI使用同一stateId+profileId命名空间。外层finally按该根的实例/确切引用清理并读回缺失，不依赖候选仍可执行，也不回退到旧源码目录。结束及失败清理后再次核验整个payload。此组合没有使用Node文件权限沙箱；只读权限限制的独立证据仍是上节Node探针，不扩大为原生进程沙箱保证。

2026-10-30，沿用上节候选4e33d9d85c294fec8c93d097ebc01a0a及预期摘要，实际组合 **92/92** 通过：总报告（本机证据：`../.artifacts/listener-4bad06e22dff40ae806e4b74d961b055/result.json`）、路径和状态归属（本机证据：`../.artifacts/listener-4bad06e22dff40ae806e4b74d961b055/candidate-context.json`）。运行时为Node24.19.0和已核验的VS Code1.143.1 ZIP副本。实际验证包含包内addon禁用/启用与Connector共存、原生设置/可信确认、已保存授权跨宿主重启、v2分页7条/Beta拒绝、初始化/降级、取消、MCP重启、来源开关、暂停、撤销、历史回收及CLI显式修复/重新批准配对。

状态仅在 `.artifacts/state-d66f822c9bfe47579e2338e14b26825c/`，profileId为6bc507f09d42448296d062cc7d73f995；未产生同ID的源码.artifacts/pairing目录。两轮编辑器各自process.json均exit0；内外清理确认3个确切测试凭据缺失，见 清理报告（本机证据：`../.artifacts/state-d66f822c9bfe47579e2338e14b26825c/pairing-6bc507f09d42448296d062cc7d73f995/cleanup-result.json`）。无所属Zotero/Code/MCP进程残留，已知秘密未出现在配置/文本报告中。884文件完整清单运行前后相符，包字节未变。本次没有失败运行；普通回归 **138/138** 通过，含三套编译、600次旧IPC及新增候选上下文回归，PowerShell语法解析通过。

复现（工作区先构建；不重建或改写此候选）：

```powershell
$node = Join-Path $PWD '.artifacts/runtimes/node-v24.19.0-win-x64/node.exe'
$code = Join-Path $PWD '.artifacts/runtimes/vscode-win32-x64-1.143.1/Code.exe'
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-zotero.ps1 -NodeExe $node -ConnectorPort 24120 -Restart -Lifecycle -Pairing -PreferencesUI -UILocale en-US -VSCode -CodeExe $code -CandidateId 4e33d9d85c294fec8c93d097ebc01a0a -CandidateSha256 daeb86ebb22a0a7ba87683a835759dc58361c718795504234d5caf56a5697620
```

上述92项的两轮测试分别新建编辑器，不覆盖同一窗口；后续候选模式的独立证据见下节。没有GitHub账号、登录或模型请求，不补记Copilot人工流程。正式升级/回滚、干净机器、签名/许可审查及日常安装均未验；releaseReady仍false，真实Tracker/Library及写入未接入。

#### 候选包同一窗口重连

候选模式现可显式加 `-VSCodeHostRestart`。重启编排沿用外层已核验的CLI路径和状态根，读取开始前核对本次MCP进程的确切路径/profile ID/root参数；参数按引号或空白边界匹配，拒绝源码路径、相同前缀的其他路径和错误根。读取实际开始后才终止确切profile宿主，重启后比较原编辑器/MCP的PID及创建时间，工具结果逐次核对同一driverPid。授权快照、客户端profile及connection文件重启前后逐字节相同，恢复读取前再次完整核验候选与状态标记。仍使用原1000ms读取预算，不将超时当作在途断连成功。

2026-10-30，同一上节候选/预期摘要、Node24.19.0与VS Code1.143.1，实际组合 **64/64** 通过：总报告（本机证据：`../.artifacts/listener-27e36c7619d447a98f2228ef708af527/result.json`）、进程与包内路径（本机证据：`../.artifacts/listener-27e36c7619d447a98f2228ef708af527/host-restart-processes.json`）、17次编辑器操作（本机证据：`../.artifacts/listener-27e36c7619d447a98f2228ef708af527/vscode-first/operations.json`）。原编辑器28648、驱动30140及MCP4824保持；在途旧读取实际返回BRIDGE_UNAVAILABLE，恢复后新读取按2/2/2/1返回7条，Beta为FORBIDDEN。随后来源上限扩大不扩张旧授权，来源关闭/恢复、暂停/恢复及撤销/宿主停止后的缓存工具拒绝均通过，还串联原生历史回收、CLI显式修复/reset和新批准。

本次状态仅在 `.artifacts/state-26c4b8d92a634c44840f06154c563513/`，profileId为6c56bcd40cfb4c56b6a498d14c9cf752，没有源码目录回退。编辑器exit0，所属Zotero/Code/MCP进程残留为0；两个确切测试凭据确认缺失，见 清理报告（本机证据：`../.artifacts/state-26c4b8d92a634c44840f06154c563513/pairing-6c56bcd40cfb4c56b6a498d14c9cf752/cleanup-result.json`）。884文件包在运行前后核验相符，未重建/改写候选；无已知原始秘密进入配置/文本证据。普通回归重新运行 **138/138**，三套编译及PowerShell语法解析通过；纯合成进程归属检查 **13/13**，不启动/终止进程或访问凭据。本次没有失败的测试运行。

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/test-vscode-restart.ps1
# $node/$code使用上节的固定本地运行时路径。
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-zotero.ps1 -NodeExe $node -ConnectorPort 24120 -Restart -Lifecycle -Pairing -PreferencesUI -UILocale en-US -VSCode -VSCodeHostRestart -CodeExe $code -CandidateId 4e33d9d85c294fec8c93d097ebc01a0a -CandidateSha256 daeb86ebb22a0a7ba87683a835759dc58361c718795504234d5caf56a5697620
```

此证据只覆盖同一包、同一宿主profile及显式状态根的一次重启；没有替换包、迁移真实配置或测试跨版本/OS重启。源码同窗口61/61、包内正常两轮92/92各自保留，不互相替代。没有登录或模型请求，未补Copilot人工证据。后续路径切换证据见下节，不等同跨版本正式升级。许可/签名、干净机器、日常安装和真实数据仍保持原边界。

#### 候选路径切换与回退

候选正常验收可增加成对的 `-CandidateSwitchId <第二候选ID> -CandidateSwitchSha256 <预期摘要>`，要求两个不同候选目录，禁止与同窗口重启模式混用。两包启动前均完整核验，每轮停止所属旧编辑器/MCP和宿主后才按A→B→A更新本次profile的扩展注册路径及包内CLI；保留宿主profile、空data、state-ID及profile ID，不复制/迁移状态，不写两个包。每轮另记candidate-path-initial/forward/rollback.json，结束或失败后重核两个完整包。

`tests/host-candidate-path-chain.ts` 只在首轮通过原生确认配对，随后只用原授权。测试专用lifecycle-driver的addon-location操作从AddonManager读取实际bootstrap资源路径，逐轮与所选包比较，避免仅凭注册文件推断加载成功。基线记录非秘密身份及授权快照/profile/connection/owned-targets文件的SHA256；后续启动和读取均比较基线。每轮同一确切OS目标Generic/Local=2经实际doctor认证，再由新建的真实VS Code分页7条Alpha、拒绝Beta，随后编辑器/MCP正常退出。所有凭据在三轮结束后的外层finally精确清理；换路径不新批准、不生成第二套凭据。

2026-10-30，A为原候选4e33d9d85c294fec8c93d097ebc01a0a，B为create-only构建的7943c36295474c1f83c6c736254088ca：B构建结果（本机证据：`../.artifacts/package-7943c36295474c1f83c6c736254088ca/result.json`）。两包各884文件/12,843,818字节，清单SHA256均为daeb86ebb22a0a7ba87683a835759dc58361c718795504234d5caf56a5697620，内容相同，仅目录不同；没有修改发布版本或覆盖旧包。

实际A→B→A组合 **98/98** 通过：总报告（本机证据：`../.artifacts/listener-47f4e0483b6448cdbaf199bc9c0dd74a/result.json`）。三轮分别10/10，包含原生实际加载路径、配置/授权/拥有记录不变、同目标认证和实际编辑器调用；总报告另含插件禁启、Connector共存、旧进程/监听器释放、两包前后核验等外围检查。状态仅在 `.artifacts/state-b5e869f123424006a7bcd47f157fa498/`，profileId为bdd6fb9613e74c9a9395de640c0faf96；三个编辑器process.json均exit0，Zotero/Code/MCP进程残留0、无源码状态回退，唯一测试凭据确认缺失：清理报告（本机证据：`../.artifacts/state-b5e869f123424006a7bcd47f157fa498/pairing-bdd6fb9613e74c9a9395de640c0faf96/cleanup-result.json`）。两包字节未变，捕获的输出、状态、宿主/编辑器文本未发现已知原始秘密。普通回归138/138；最后补充驱动日志扫描后三套编译通过，98项实测使用最终驱动。本次无失败的测试运行。

```powershell
# $node/$code使用上节固定本地运行时路径；两包预期摘要相同，因为内容相同。
$digest = 'daeb86ebb22a0a7ba87683a835759dc58361c718795504234d5caf56a5697620'
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-zotero.ps1 -NodeExe $node -ConnectorPort 24120 -Restart -Lifecycle -Pairing -PreferencesUI -UILocale en-US -VSCode -CodeExe $code -CandidateId 4e33d9d85c294fec8c93d097ebc01a0a -CandidateSha256 $digest -CandidateSwitchId 7943c36295474c1f83c6c736254088ca -CandidateSwitchSha256 $digest
```

本次只证明同内容候选的程序目录切换/切回与同根状态兼容，没有跨版本迁移、自动更新/安装、不同owner替换或正式升级回滚证据；也不覆盖人工Copilot、OS重启和干净机器。仅改测试驱动/脚本/记录，未改生产逻辑、契约、依赖/版本或Tracker，不访问真实文献/账号，releaseReady仍false。后续回到阶段2剩余项收敛：持久服务配置、凭据轮换、UI/人工补证及进入阶段3前的权限边界，避免将本次路径测试算作整阶段完成。

## 当前实现与限制

本节描述默认旧合成CLI/宿主及冻结候选；阶段3/4显式只读入口以上方当前章节为准，不将旧候选视作新版交付。

- 真实 MCP SDK stdio 接入，参数校验与结构化结果。
- 两个合成来源、独立许可、注册代次、分页、游标归属/过期，以及返回前再次检查授权。
- 提供者异常隐藏内部错误，输出字段投影，结果大小、游标数量、读取截止及并发限制。

`plugin/socket-bootstrap.ts` 使用固定测试插件 UUID，正常 profile 缺少测试标记时不启动。合成认证后，读取经宿主中的共享网关执行。`shared/gateway-core.sys.mts` 同时供 Node 回归和 Zotero 使用，`src/gateway.ts` 仅是 Node 时钟/随机数/定时器适配；Zotero 通过专属 resource 映射加载同一模块，不加载 Node 或 MCP SDK。外部 `src/probe-main.ts` 的 `synthetic_zotero_read` 工具转发来源、limit 和不透明 cursor，不维护宿主授权副本。两个合成来源各有 7 条生成记录，默认只允许 alpha；旧 HTTP 固定夹具保留用于复现历史失败。

当前合成预算：读取 1000ms；全局/每客户端/每来源在途工作上限 8/4/4，满额返回 BUSY；忽略取消的任务仍占名额直到实际结束。宿主结果上限 4000 字节，Socket 帧正文上限 4096 字节、活动连接上限 8、接受后总期限 1500ms；Node 内存测试默认结果上限 2 MiB。均是原型预算，不表示真实文献正文容量。权限修订、来源注销、网关关闭、请求取消和对端断连会发送取消信号；提供者仍需协作处理，主线程阻塞时无法保证实时截止。

尚未完成：生产授权/配对、完整契约及完整 Copilot 人工验收。VS Code 的真实 MCP 客户端及部分 Copilot 对话已有合成实测，范围见下节；原生设置和可信确认仍仅在隔离合成插件中提供，尚无日常安装包。共享契约仍是原型子集；所有业务结果明确为 synthetic。合成 CLI 按 profile ID 自行读取 Windows 凭据并启动 MCP，无需 IPC 注入令牌；旧 IPC 入口仅保留为回归探针。

## 运行时问题与固定基线

`tests/probe-process.test.ts` 不启动 Zotero，使用 Node 回环夹具验证 IPC 启动、每个子进程 200 次读取、三次独立进程、stdin EOF 正常退出。旧 Node 24.15.0/libuv 1.51.0 在两次回归中失败，其中一次捕获原生退出码 3221226505（0xC0000409），没有 JS 退出诊断。相同测试在 24.19.0/libuv 1.52.1 通过。上游有相同旧版本的[回环连接崩溃及维护者结论](https://github.com/libuv/libuv/issues/5274)，[修正](https://github.com/libuv/libuv/pull/5107)对应初始化 Windows 版本结构体；本机未取原生转储，不声称精确原生栈已确认。

选定 Node 24.19.0 后，完整宿主命令增加 `-NodeExe <node.exe绝对路径>`；固定运行时阶段的证据 `.artifacts/listener-94de465999c847ddaca26eb871fb92cd/result.json` 共 479 项通过，runtime.json 记录实际版本。进程诊断独立写到 fd 4，`chain-result[-restart]-process.jsonl` 只含固定生命周期状态和资源类型，不混入 MCP stdout/stderr。加入 profile 启动、身份/版本核对及取消时，自动回归为 63 项；当前计数见[独立人工验收入口](#独立人工验收入口)。旧失败保留，按已验证运行时约束处理，未修改系统安全设置或自动重试失败请求。

重启检查新增最多 5 秒等待 TCP 监听释放：本次 listener-8d820db80011415c9596ba4e71c29e09 在首轮所有读取通过后，立即查询旧端口释放失败，稍后已消失。仍在截止内不释放就失败，不跳过检查、不换端口。

## 合成契约兼容与错误处理

合成握手现在按集合匹配能力，兼容顺序变化和未知可选能力；这些变化不启用额外工具或扩大授权。实例、桥接版本、提供者契约版本、必需能力分别校验，失败在读取Windows凭据前明确报告；格式错误与不兼容版本不混为一类。Socket路由和MCP回复使用固定错误白名单，未知远端码转REMOTE_ERROR，未知内部异常转INTERNAL_ERROR，均保持失败结果。协议结构、错误表和尚未实现的完整提供者部分由 [契约文档](LEGACY_PROTOCOLS.md#已实现的合成桥接协议)维护。

2026-10-29 本轮 `npm.cmd test` **80/80**，含三套编译、600次旧IPC读取，新增能力集合、两个版本拒绝、凭据访问顺序、未知/畸形错误、路由异常及实际MCP SDK内存传输的错误映射；凭据使用模拟后端。`tests/bridge-protocol.test.ts`、`tests/profile-session.test.ts`、`tests/pairing-router.test.ts`、`tests/mcp-errors.test.ts` 是对应回归入口。宿主命令沿用 `scripts/probe-zotero.ps1 -NodeExe <24.19+ Node绝对路径> -ConnectorPort 24120 -Restart -Lifecycle -Pairing`，**63/63**：`.artifacts/listener-e9a713c88f2b4de7bed23835095c2f8c/result.json`。确认新共享模块已随合成插件加载，CLI配对/真实stdio分页、实例/版本拒绝、宿主重启、撤销和外层凭据清理通过；本轮未重新运行原生UI、实际VS Code或Copilot人工对话，不将Node伪造响应测试记为宿主原生版本切换测试。

以上80项和63项为握手收敛时的历史验证范围；当时未改变业务成功信封。后续提供者v2及新信封见下节。构建/复制宿主配对夹具时仍须包含 `dist/shared/bridge-protocol.sys.mjs`；暂停时hello仍受控拒绝，不将局部验收标为阶段2整体完成。

## 合成提供者注册与返回格式 v2

提供者现在登记描述、可信owner和已审查只读能力；注册不授予权限，同ID不能被另一个owner在本次运行中接管。读取前后检查描述、状态与修订；初始化/不可用状态不执行业务read，降级状态带固定警告。统一成功结果增加requestId、capabilityId、coverage、warnings，覆盖说明只针对本页合成数据。具体字段、方法及局限由 [提供者契约](LEGACY_PROTOCOLS.md#已实现的合成提供者契约-v2)维护。

返回格式已不兼容旧版，因此providerContractVersion升至2，bridgeVersion与配置schema保持1，包/插件版本未变。所有程序部分需一起构建；新客户端在取凭据前拒绝旧合成契约。`scripts/probe-zotero.ps1` 现同时复制 `dist/shared/provider-contract.sys.mjs`，非配对模式也需要它；不再能只复制gateway-core文件。原生凭据助手无需因本次TypeScript变更重编译。

2026-10-29 本轮 `npm.cmd test` **91/91**（三套编译、600次旧IPC读取及11项提供者新增回归）；覆盖注册拒绝/冲突、运行期owner预留、来源授权、描述变动、受控上下文、就绪/降级、输出投影/完整信封预算、客户端v2校验，普通测试不访问系统凭据。实际stdio回归也改为严格校验新信封。宿主命令沿用上一节的 `-Restart -Lifecycle -Pairing`，最终 **65/65**：`.artifacts/listener-4738575704c544669766b91427d7eebf/result.json`。Node与实际Zotero共用模块，验证v2握手、真实stdio分页中请求ID唯一及coverage、初始化时未执行read、降级warning、重启/撤销及专属凭据清理。

保留首次失败 `.artifacts/listener-f96726f4047a4d8aa108006df6652fa5/result.json`：29项中4项失败（状态用例及其外层汇总），不能计为通过；旧测试驱动白名单缺少initializing-alpha/degraded-alpha，等待无响应。补齐仅限synthetic/lifecycle标记的固定驱动操作后，完整重跑通过；失败运行也确认外层凭据清理。未重跑UI布局、实际VS Code/Copilot或跨用户/OS重启，旧证据不冒充v2验收。

上述91项和65项为提供者v2首轮验证；当时owner只在Gateway生命周期预留。后续跨重启绑定见下节。第三方插件身份核验、真实库/字段范围与正式分发仍未完成，当前只有两个固定合成来源。

## 授权与来源恢复绑定

已保存的授权现在绑定获准来源的owner、契约和已审查能力。重启恢复不根据当前插件补写；换owner的来源在业务read前拒绝，其他兼容来源继续按原范围读取。来源暂未加载时保留授权，只有匹配来源回来才恢复读取；兼容插件补丁更新不扩大原范围。新配对在请求/确认/领取/激活及落盘等待后复核绑定，具体语义由 [契约文档](LEGACY_PROTOCOLS.md#已实现的授权与来源恢复绑定)维护。

宿主授权快照schemaVersion升至2，客户端profile/connection仍为1，提供者信封仍为v2。握手新增必需能力source-binding.v1，缺少它的旧宿主在读取OS凭据前拒绝。旧schema1授权文件因缺少被批准身份，正常启动不自动补全、覆盖或迁移；测试目录的显式归档与重新批准方案见下节。不要直接删除旧文件来绕过验证。active状态仅证明连接授权有效，doctor不保证所有来源可读，绑定不符仍会按查询拒绝。

2026-10-29 本轮 `npm.cmd test` **100/100**（三套编译、600次旧IPC读取；新增8项绑定回归及1项旧文件保留回归）。包括同实例新Gateway恢复、owner变化下的逐来源拒绝、延迟加载、兼容名称/版本更新、12组配对阶段变化、领取落盘期间身份变化、完整/旧/畸形绑定拒绝，以及禁止降为无绑定grant。普通测试使用模拟凭据；未把来源绑定当作第三方插件身份核验。

原生合成配对探针 `node dist/tests/probe-pairing.js --synthetic-pairing` **11/11**：`.artifacts/pairing-a37e52fe00a94b79a4d05792a3412614/result.json`，新增独立Windows Node进程在同一已保存授权下注册错误owner，确认拒绝且未执行read；随后兼容恢复/撤销及精确凭据清理通过。宿主沿用 `-Restart -Lifecycle -Pairing`，**65/65**：`.artifacts/listener-4644790fd4d74e67beb00eca77073fae/result.json`，验证Zotero加载schema2绑定、相同来源重启、真实MCP分页/状态门控与撤销，最终外层凭据清理通过。Gecko中切换owner、实际VS Code/Copilot/UI、OS重启及不同用户未重跑，不将Node变体记为Gecko换owner实测。

上述100项/11项/65项为来源绑定检查点。后续离线维护及本次回归见下节；当前仍仅合成数据，不修改日常配置或访问真实来源。

## 合成授权离线维护

2026-10-30 新增离线预览/执行入口，只处理已存在的 `.artifacts/pairing-<32hex>/authority.json`。先停止持有该文件的测试authority；运行中会被系统租约拒绝。**不是日常Zotero升级工具**，不接受任意路径，也不处理 `.artifacts/listener-ID/profile/synthetic-pairing.json`；宿主分别使用[历史回收](#宿主设置中的历史记录回收)和[旧授权恢复页](#旧授权恢复专用设置)，不通过此Node工具改profile。离线状态转换和中断边界由 [契约文档](LEGACY_PROTOCOLS.md#已实现的合成授权离线维护)维护。

旧schema1没有获准来源身份。`archive-legacy` 保留其原始字节，再生成所有来源关闭、无客户端授权的schema2；之后必须重新开启来源并可信配对。它不会让旧active记录直接可用。`prune-history` 只移除明确选择的invalid/revoked记录，保留active/pending及其绑定；不会按时间自动清理。新增schema2→3使用 [archive-v2](#schema2-授权归档与重新批准)，同样不继承旧授权。

构建后，用已验证Node运行以下命令。替换ID/实例/客户端UUID为自有测试夹具值；预览中的planId不是凭据。审阅条数、重新批准提示和源/目标哈希后，将该planId原样用于apply，不复用其他预览的值。

```powershell
node dist/src/authority-maintenance-cli.js preview archive-legacy --synthetic-profile <32hex> --instance <UUID>
node dist/src/authority-maintenance-cli.js apply archive-legacy --synthetic-profile <32hex> --instance <UUID> --expect <planId>

node dist/src/authority-maintenance-cli.js preview prune-history --synthetic-profile <32hex> --instance <UUID> --clients <UUID,UUID>
node dist/src/authority-maintenance-cli.js apply prune-history --synthetic-profile <32hex> --instance <UUID> --clients <UUID,UUID> --expect <planId>
```

预览不写文件，摘要不含名称或令牌摘要；apply先完整归档为 `authority.archive-<planId>.json`，不覆盖已有归档，然后替换活动文件。文件变化返回MAINTENANCE_STALE，应重新预览；已有归档冲突应停止检查，不删除它重试。相同计划在归档后中断可继续，目标已发布可识别alreadyApplied=true，不自动恢复旧授权。需要文件系统支持硬链接；未测试文件系统会明确失败，无静默后备。

授权文件维护不访问系统凭据、不修改客户端profile/connection。同协议内移除记录后，旧客户端令牌变为UNAUTHENTICATED；recover保留凭据并报ACTIVATION_UNCERTAIN。自有测试客户端可另走下述显式修复入口；archive-v2还涉及协议变更，旧连接会先拒绝版本，客户端须另经上面的显式upgrade-preview/upgrade-apply，不自动采用新协议。这仍不是日常Zotero迁移流程，归档保留且未实现自动过期删除。

本次 `npm.cmd test` **109/109**，包含三套编译、600次旧IPC读取及新增9项维护回归；入口为 `tests/authority-maintenance.test.ts`。验证精确字节归档、无身份推断/默认关闭、只选终态、预览无写入、缺失目录不创建、租约互斥、过期预览/归档冲突/源文件再次变化拒绝、损坏/未来/外来格式保留、CLI显式planId和强杀子进程后的两阶段重试。全部维护夹具只有生成的元数据，未创建OS凭据；进程强杀不等于断电/OS崩溃测试。

共享快照校验调整后的隔离Zotero回归 **65/65**：`.artifacts/listener-957c95041db1454395d65e41bf36b2f0/result.json`，Node24.19.0，命令仍为 `scripts/probe-zotero.ps1 -NodeExe <Node绝对路径> -ConnectorPort 24120 -Restart -Lifecycle -Pairing`。验证正常schema2配对、同profile重启、实际SDK stdio分页和撤销，所属进程及外层专属凭据已清理。此次未在Gecko执行迁移/回收，也未重跑VS Code/Copilot/UI或跨用户/OS重启；不能把宿主正常兼容回归记为宿主迁移验收。

### 被拒绝客户端的显式修复

repair-preview/repair-apply只用于已存在的自有合成测试profile。它们先校验已绑定宿主的身份/版本，再使用该profile的确切测试凭据查询自身状态；只有明确的UNAUTHENTICATED才允许生成计划。普通recover行为保持不变：遇到不确定状态不自动删除凭据。已知invalid/revoked走recover，缺失凭据也走recover；宿主仍识别为active/pending时拒绝修复。

```powershell
node dist/src/cli.js repair-preview --synthetic-profile <ID>
node dist/src/cli.js repair-apply --synthetic-profile <ID> --expect <planId>
node dist/src/cli.js reset --synthetic-profile <ID>
node dist/src/cli.js pair --synthetic-profile <ID>
```

先检查预览的实例、客户端、确切credentialTarget及重新批准提示；planId不是秘密或远程授权。apply重新检查后，先保存本地invalid状态，再删除并确认该测试条目缺失。它不改变宿主授权或connection，也不证明UNAUTHENTICATED的原因就是维护。reset归档invalid profile后，新pair仍需宿主开启来源/配对并再次可信批准，不继承旧授权。当前没有这项修复的设置界面。

REPAIR_STALE表示计划不再对应当前profile/连接/凭据，应重新核对预览。断线、实例/版本不符或状态不明确时保留凭据。REPAIR_COMMIT_UNCERTAIN表示本地失效状态的保存结果未知，本次未删除；先用recover查看持久状态。若已invalid，recover可继续清理，确认缺失后以PAIRING_RESTART_REQUIRED提示再reset；若仍active/pending且令牌被拒，recover仍报ACTIVATION_UNCERTAIN，再重新预览确认。CLIENT_CLEANUP_REQUIRED同样由recover重试缺失核验。成功apply后无需重复apply，直接reset；重复会报REPAIR_NOT_NEEDED。

2026-10-30 修复检查点 `npm.cmd test` **118/118**（三套编译、600次旧IPC读取；9项新增修复回归，`tests/client-repair.test.ts`）。覆盖预览无修改、确认绑定、已知状态/错误不触发删除、两次身份复核、缺失目录不创建、异步期间profile/凭据变化、失效保存前后故障、删除失败/假成功/读回失败，以及清理后独立批准新客户端。普通回归使用内存凭据；故障注入不算实际断电或强杀验证。

构建TS及固定原生助手后，显式运行 `node dist/tests/probe-client-repair.js --synthetic-client-repair`。独立Node回环宿主与实际CLI子进程串联：历史回收后 **11/11**（`.artifacts/pairing-012dd0f35d6d468dbd91493b2c982c73/repair-result.json`），旧格式归档后 **11/11**（`.artifacts/pairing-c83a9fef767e415497eaa9c55ba720d0/repair-result.json`）。验证普通recover保留、预览/缺失或错误确认不修改、显式清理、reset归档和新批准后doctor就绪；初次及新客户端凭据均写前记录拥有目标、最终精确删除核验，报告/CLI输出无原始秘密。重新配对用真实协调器及可信本地批准，不调用模型。不是Gecko迁移或修复流程验收。

删除后读回检查也已在原隔离Zotero配对/撤销链路回归，**65/65**：`.artifacts/listener-5bc080c385ec41b18788af372e3d1fb4/result.json`，沿用上节宿主命令与Node24.19.0，外层专属凭据清理通过，无在线会话。此宿主运行早于CLI缺失目录保护的小调整；该调整随后由118项回归及两组原生CLI检查覆盖，未改变宿主核心。未在Gecko执行维护或修复，也未重跑VS Code/Copilot/UI、跨用户或OS重启。

上述是客户端修复首轮检查点；后续Gecko历史回收与客户端修复串联范围见下节。

## 宿主设置中的历史记录回收

隔离合成插件的 Zotero MCP Server 设置页现可回收失效记录。先取消“在本次运行中允许合成读取”，在“客户端连接 → 失效连接记录”中逐条选择“回收记录…”。原生确认窗口默认取消；确认后先完整归档授权文件，再移除该invalid/revoked记录，读取仍暂停。已授权/待激活客户端继续显示在原列表，不可直接回收。源文件、来源许可和其他授权变化保护由 [契约](LEGACY_PROTOCOLS.md#已实现的宿主历史记录回收)维护。

归档保留在本次测试profile的 `synthetic-pairing.archive-<planId>.json`，不覆盖、自动删除或恢复。回收不删除客户端Windows凭据；恢复读取后，该旧令牌将被拒绝，可在配置助手中按[显式修复流程](#被拒绝客户端的显式修复)预览/确认清理，再reset及重新配对。普通recover不会因未识别令牌就自动删除。操作失败且显示存储故障时，先重新载入测试插件，不从旧缓存强行恢复读取；根据实际持久状态重新审查。插件重新加载仍按原有行为恢复本次读取开关，暂停不是持久配置。

历史回收页仅支持已正常加载schema2的合成宿主。完整且实例匹配的旧schema1另进入下述恢复专用页；损坏/未知格式仍不可用。不能用Node离线CLI绕过宿主profile锁直接修改文件。没有日常安装包或真实文献接入。

2026-10-30 `npm.cmd test` **124/124**，含三套编译、600次旧IPC读取及6项宿主维护回归（`tests/host-maintenance.test.ts`）：暂停门控、只选终态、归档/文件一致性、其他授权继续可读、队列串行、替换前后结果未知时拒绝恢复旧缓存、重载后复用匹配归档，以及归档后源文件变化保护。I/O故障是注入，不是Gecko真实断电/强杀维护验证。

原生英文 **71/71**：`.artifacts/listener-817133b77e5843d8a7fdf743c90e0f42/result.json`；中文首轮 **71/71**：`.artifacts/listener-fb966ce19c3e44e9acf6760d1e3e0f3b/result.json`。命令为 `scripts/probe-zotero.ps1 -NodeExe <24.19+ Node绝对路径> -ConnectorPort 24120 -Restart -Lifecycle -Pairing -PreferencesUI -UILocale en-US` 或zh-CN。验证正在读取时按钮不可用、暂停后预览/取消字节不变、原生确认默认取消、精确归档/只删除所选记录、成功仍暂停、普通recover保留及CLI显式修复、reset和新的可信批准。上述测试凭据和所属进程均清理确认。英文先完成正常链路，随后补“预览读失败也故障关闭”的边界；后者由124项回归及中文原生正常链路覆盖，不声称原生注入故障通过。

补充滚动到失效记录区域的截图后，中文完整重跑 **71/71**：`.artifacts/listener-6cb99a61face45569a1229e143bef369/result.json`，外层凭据清理通过。已查看该目录history-preferences.png及中英文history-confirmation.png，说明文字按限定内容宽度换行，按钮完整且取消获焦；中文列表中两条终态记录和各自审查按钮无横向裁切。设置页保留原生三组层级，增加连接组内的h3子区；没有新面板或自绘弹层。现有明暗/窄窗口和常规页对照截图仍由同次探针生成；完整键盘、屏幕阅读器、缩放和64条长列表未完成。仅验证隔离Zotero与实际SDK/CLI，未重跑真实VS Code/Copilot或跨用户/OS重启。

首次失败保留 `.artifacts/listener-fe5441467d764bc597d65a38df95643e/result.json`：67项中4项失败（重配检查及上层汇总），当时原生回收/修复已通过，但旧断言仍期待NOT_ACTIVE；记录已删除时正确为UNAUTHENTICATED。修正测试断言后重跑英文/中文均通过；失败运行外层凭据也已清理。首次确认说明过宽的截图保留，后续仅限制对话内容宽度，不覆盖原生控件样式。探针复制清单增加authority-maintenance和host-maintenance两个共享模块。

## 旧授权恢复专用设置

隔离合成宿主识别到完整、实例匹配的旧授权文件时，现在仅显示“服务状态”和“旧授权记录”两组设置；读取接口不启动，也没有开启读取、来源或配对控件。点击“审查旧授权…”查看实例和将移除的连接条数，确认窗口默认取消。确认后先完整归档旧文件，再创建所有来源关闭、无客户端授权的新状态；当前运行仍不启动读取接口。

成功后手动重新加载测试插件（例如在Zotero插件管理器禁用再启用），才回到正常设置。来源默认全关，需手动启用需要的合成来源、开启配对并重新批准；旧授权不会继承。旧客户端凭据仍保留，可在重载后按[显式修复](#被拒绝客户端的显式修复)预览/确认清理、reset，再新配对。读取接口关闭期间无法执行依赖宿主的CLI修复，这不是清理失败。

预览后文件变化、归档冲突或结果无法确认时，接口继续关闭，设置提示重新加载检查持久状态。不要删除原文件/归档来绕过检查。损坏、外来、超限或未知未来格式不提供此归档入口，也不会自动重置。状态、关闭/并发和中断边界见 [契约](LEGACY_PROTOCOLS.md#已实现的旧授权恢复专用模式)。此功能仍是合成原型，不是日常Zotero升级包。

2026-10-30 `npm.cmd test` **131/131**，含三套编译、600次旧IPC读取及7项恢复回归（`tests/legacy-recovery.test.ts`）：预览无修改/无秘密摘要、默认关闭无绑定推断、新格式/未来/外来/损坏及超限文件拒绝、过期确认/归档冲突、归档发布或目标替换结果未知、重新创建控制器复用确切归档、并发/关闭及后续源变化保护。故障是注入，不代表Gecko真实强杀或断电已验证。

原生英文 **48/48**：`.artifacts/listener-88ce5d9de1564891a2188a2c050f89d7/result.json`；中文 **48/48**：`.artifacts/listener-7cdc60eb81794c1ab4e5e328c8686add/result.json`。复现命令在原UI探针基础上增加 `-LegacyRecovery`：`scripts/probe-zotero.ps1 -NodeExe <24.19+ Node绝对路径> -ConnectorPort 24120 -Restart -Lifecycle -Pairing -PreferencesUI -LegacyRecovery -UILocale en-US` 或zh-CN。该模式不与编辑器/人工会话/故障中断模式混用。

探针首轮在自有空profile创建合成授权，停止宿主后仅将本次快照构造成旧格式，第二轮验证：恢复专用页期间端口拒绝连接、取消字节不变、完整归档与空授权目标、确认后仍无监听器、显式重新加载后来源全关/旧令牌不识别、CLI显式修复/reset、手动开Alpha并经新可信批准后可读7条/Beta拒绝、最终停止。详见同目录legacy-result.json；恢复页不访问系统凭据，测试客户端精确目标在两层finally确认清理，输出/元数据无原始秘密。本轮没有原生注入损坏/未来文件、维护中强杀/断电或跨用户验证，不把有效旧文件测试扩大为通用修复验收。

已查看两种语言的recovery-preferences.png和recovery-confirmation.png：原生分组、换行、实例/条数、完整按钮及默认取消焦点正常，基础宽度800px下无横向裁切。恢复页未新增完整明暗/缩放/键盘/屏幕阅读器验收；其他UI历史证据仍按各自范围保留。没有重新连接VS Code/Copilot或真实Tracker/Library。探针复制清单新增legacy-recovery共享模块，正常设置与恢复设置共用注册/卸载机制。

上述为无中断的恢复首轮检查点。后续强杀和异常格式验证见下节，不把早期未测声明改作当时已通过。

## 原生维护中断与异常格式验证

2026-10-30 旧格式恢复的隔离探针使用 `-MaintenanceCrashPoint archive-published` 或 `target-published`，同时使用 `-LegacyRecovery -PreferencesUI -Pairing -Restart -Lifecycle`，不与编辑器/人工会话混用。`scripts/maintenance-pause-wrapper.js` 仅复制到本次生成的测试addon，原始编译模块原样保留为base，包装其文件适配器；普通插件没有停点代码、远程维护工具或新的设置项。节点脚本 `tests/host-maintenance-interruption.ts` 只接受本仓库固定listener-ID/profile目录及明确阶段。在线schema2回收使用下节独立HistoryMaintenance模式，两者不混用。

探针共三轮：首轮创建合成授权；第二轮构造旧格式并经原生确认，在原生I/O完成后写出停点标记；外层验证实例/位置和确切profile进程仍运行，强制终止该进程；第三轮使用同一profile恢复。强杀前、停止后、重启后分别核对归档/活动文件的SHA256，移除的仅是本次已知停点与驱动请求标记，不删除归档。结束后逐一清理预先记录的Windows测试目标，外层finally再核验一次。

| 场景                  | 结果                                                                          | 本地证据                                                           |
| --------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 归档发布后强杀        | 63/63；旧文件字节保留，重启仍是恢复专用页，重新确认复用原归档，然后全关空授权 | `.artifacts/listener-f93d8abea5864fdf98c9fd9c3b837b57/result.json` |
| 目标替换后强杀        | 59/59；停止/重启后目标字节不变，正常页来源全关、无旧授权                      | `.artifacts/listener-86731bf2381d45d88fa7475db186b12c/result.json` |
| 未知未来schema99      | 41/41；拒绝启动读取和设置，不创建归档，源文件哈希不变                         | `.artifacts/listener-13d1668198fa4181a2c2245ce251144f/result.json` |
| 外来实例的完整schema1 | 41/41；同上，不提供恢复清空入口                                               | `.artifacts/listener-34078c2f32c7489cab92a8e982b58bd1/result.json` |
| 损坏JSON              | 41/41；同上，Connector仍响应                                                  | `.artifacts/listener-30710c4b5f0b4200bdeab97919edabc8/result.json` |

两次中断恢复后均验证旧客户端仍需CLI显式修复/reset，再手动开启Alpha并新批准配对后可读7条、Beta拒绝；所有成功/失败会话的外层测试凭据清理均通过。`maintenance-kill.json` 记录确切拥有PID和强杀后零存活；`interruption-proof.json` 只含实例/位置、文件哈希和归档文件名，三个interruption-*-result.json分别记录停点、停止后与重启后核对；最终恢复操作记录在legacy-result.json。已提交目标路径直接验证全关状态，不再重复执行归档。

复现示例（使用已验证Node和显式构建的固定原生助手）：

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-zotero.ps1 -NodeExe <Node绝对路径> -ConnectorPort 24120 -Restart -Lifecycle -Pairing -PreferencesUI -LegacyRecovery -MaintenanceCrashPoint archive-published -UILocale en-US
```

将停点改为target-published可重现第二组。异常格式在相同基础命令中以 `-LegacyFixture future`、`foreign` 或 `corrupt` 替换MaintenanceCrashPoint选项；只修改已停止的本次profile，不能与停点模式混用。格式拒绝还通过独立生命周期驱动核对本插件的设置/控制入口均不存在，保持源文件和Connector。

本轮 `npm.cmd test` **131/131**，三套编译及原有合成回归通过；新增探针是实际原生执行，不增加镜像单元断言。PowerShell探针通过语法检查。保留一次失败 `.artifacts/listener-f3b8d315fe9743248f56be752a413620/result.json`：34项中1项probe-error，新增LegacyFixture枚举参数与原局部变量大小写重名，准备旧文件时赋值被拒，尚未进入目标停点。改用legacySnapshot局部名后，目标停点及三种格式全部重跑通过；该失败运行外层凭据也已清理。

边界：这些停点是归档/目标发布完成后的实际进程强杀，不等于断电、OS崩溃、随机I/O中断或磁盘满/权限故障。此处旧格式证据不替代下节在线schema2回收；超限文件/非法UTF-8仍是普通回归。未改生产协议、依赖、版本、日常配置或Tracker源码；未重跑真实VS Code/Copilot或读取真实数据。

## 在线历史回收原生中断

2026-10-30 新增 `-HistoryMaintenance -MaintenanceCrashPoint <位置>`，需PreferencesUI/Pairing/Restart/Lifecycle，不与LegacyRecovery、编辑器、人工会话或首轮中止模式混用。仅将 `scripts/history-pause-wrapper.js` 放入本次生成的addon，保留原始host-maintenance模块为base；包装文件适配器，在原生归档/目标发布完成后阻塞真实授权队列，尚未更新其内存快照。普通插件和网络协议未增加测试控制。

首轮实际配对保存active和pending；第二轮宿主启动使pending成为invalid，经原生设置暂停并以默认取消的确认窗口选择这一条记录。在明确停点强杀确切profile进程，停止后、第三轮启动后均核对文件精确哈希。`tests/host-history-interruption.ts` 只接受本仓库listener-ID/profile与合成pairing-ID；读取两个精确凭据前核对原始写入意图和客户端profile，不写或枚举OS凭据。

| 停点              | 结果                                                                                      | 本地证据                                                           |
| ----------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| archive-published | 57/57；原文件保持，重启后invalid仍拒绝读取；再次可信确认复用同一归档，只删除选中的invalid | `.artifacts/listener-be36209af7524b458853271da8038c03/result.json` |
| target-published  | 57/57；目标已删除该invalid，停止/重启字节保持，宿主返回UNAUTHENTICATED，不重放或恢复归档  | `.artifacts/listener-665faf87b22d481bae045c3072f85eb1/result.json` |

两组都逐字段核对其他客户端、绑定、来源和修订与原档相同；active仍能读7条Alpha、Beta仍FORBIDDEN。重启后实际Socket自身状态/业务读取与磁盘一致。归档发布后中断的重新确认成功后仍暂停，显式恢复才可读；宿主重启则按已有会话级读取开关重新开始运行，不把暂停记作持久配置。回收不删除客户端凭据，探针在核验其仍存在后由外层finally清理两条确切测试目标并确认缺失；两次测试所属宿主进程最终均为零。

`maintenance-kill.json` 保存实际拥有PID及强杀后零存活；`interruption-proof.json` 仅含实例、位置、被选/保留客户端ID、文件哈希和归档文件名。三个interruption-*-result.json记录停点/停止/重启后检查，最终活动文件等于原档仅过滤选中ID。已知原始秘密的元数据/日志扫描通过。

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-zotero.ps1 -NodeExe <Node绝对路径> -ConnectorPort 24120 -Restart -Lifecycle -Pairing -PreferencesUI -HistoryMaintenance -MaintenanceCrashPoint archive-published -UILocale en-US
```

将位置改为target-published重现第二组。本轮JS/PowerShell语法、三套编译和普通回归 **131/131** 通过。两组为en-US的invalid选择，不新增revoked选择的原生中断、UI键盘/缩放、VS Code/Copilot或OS断电证据；任意I/O中断、磁盘满/权限失败、多用户和正式升级包仍未验证。未接真实来源、改生产逻辑/依赖/版本或修改Tracker。

## Windows 合成凭据探针

见上方开发命令和下文固定助手构建要求；首次运行配对探针前需要同时构建TypeScript和原生助手。

用符合版本要求的 Node 运行：`node dist/tests/probe-credentials.js --synthetic-credentials`。该命令独立于 MCP 服务；仅在 Windows、显式参数和专用随机命名空间下运行。令牌不进入命令行、环境变量或测试文件，进程间交付走继承 IPC；Win32 helper 通过私有 stdin/stdout 管道交换。默认 `npm.cmd test` 的凭据测试使用模拟后端，不操作系统凭据。

当前探针采用 `src/credential-store.ts`、`src/credential-helper.ts` 与预编译的 `native/windows-credential-helper.cs`，显式调用 CredWriteW/CredReadW/CredDeleteW，写入 Generic 类型且 `Persist=2`（Local）。[微软结构体定义](https://learn.microsoft.com/en-us/windows/win32/api/wincred/ns-wincred-credentialw)说明其持久范围；读取时再次拒绝错误类型或持久范围。运行时直接调用固定 EXE，隐藏窗口，秘密仅走私有管道；旧运行时 Add-Type 脚本已移除。缺失、包校验失败、超时或助手错误均返回不可用，没有运行时编译、下载、环境变量或明文文件回退。当前命名空间仍只允许合成目标，不是开放生产授权。

### 固定助手构建与私有协议

开发/打包时显式执行以下命令，随后再运行凭据或配对探针；删掉 dist 后必须重建两部分。最终分发需同时包含 `dist/native/credential-helper-v1.exe` 和同名 JSON 清单，不能只复制 TypeScript 输出。

```powershell
npm.cmd run build
npm.cmd run build:credentials
node dist/tests/probe-credential-helper.js --synthetic-helper-protocol
node dist/tests/probe-credentials.js --synthetic-credentials
node dist/tests/probe-pairing.js --synthetic-pairing
```

构建脚本只调用本机 Windows .NET Framework 4.x 的固定 `Framework64/v4.0.30319/csc.exe`，C# 5、AnyCPU、无外部包；缺少编译器就失败。运行端需要 .NET Framework 4.x，无需调用编译器或安装现代 .NET SDK。此候选只在本机 Windows x64 验证，AnyCPU 不代表其他架构已经验收。[微软编译器说明](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-options/)列出 Framework 编译器与 SDK 构建方式。

私有请求为单个有界二进制帧，随后 EOF；不复用 Socket 的 ZMP1 协议，不接受通用 JSON 命令、命令行参数或任意凭据目标：

| 字段                 | 固定约束                                                                                 |
| -------------------- | ---------------------------------------------------------------------------------------- |
| 标记、操作、条目长度 | `ZMC1` 4字节；操作1字节：put=1/get=2/remove=3/inspect=4；长度1字节                       |
| 命名空间后缀、条目   | 后缀为32个小写ASCII十六进制；助手自行加固定合成前缀；条目1–40个ASCII小写字母/数字/连字符 |
| 值                   | 仅put附加64个小写ASCII十六进制字符；总长最多142字节；其他操作不得附值                    |
| 私有响应             | `{version:1,result:…}`；失败为固定错误、退出1；无原始异常或stderr输出                    |

助手在调用 Win32 前完整验证帧、版本、字符、长度、尾随数据和EOF。Node限制响应8192字节、严格UTF-8和版本、调用10秒截止；非零退出、任何stderr、格式不符均拒绝。inspect/put只返回元数据，get才返回值；适配器拒绝意外返回的秘密，put仍独立读回比对。自有字节缓冲尽力清零，托管字符串及OS/管道复制不承诺可靠擦除；读取分配由 [CredFree](https://learn.microsoft.com/en-us/windows/win32/api/wincred/nf-wincred-credreadw) 释放。

构建清单记录协议、文件名、二进制和源码SHA256；运行前核对固定文件及二进制哈希，清单2048字节、EXE 1MiB上限。它用于发现缺失、损坏或误配，不是代码签名，不能抵御同时改写程序和清单的同账户进程，也不保证可复现构建。正式发行包、签名/更新策略、干净机器和不同用户/注销重启仍未验收。

2026-10-29 验证：普通回归 **73/73**（三套TypeScript编译、600次旧IPC读取、模拟凭据及真实私有管道夹具）；固定助手包校验和14种非法输入 **15/15**，最终证据 `.artifacts/credential-helper-89838e329baf48a9b00b0ad4d719a6a5/result.json`。原生凭据 **10/10**：`.artifacts/credentials-854715ac6aa341c4a0d78af499de7684/result.json`；配对恢复 **10/10**：`.artifacts/pairing-993a544a7bb34c5aa516f30ab8acca53/result.json`。后两者均确认本次目标最终缺失，不枚举凭据。最终编译输出的完整宿主配对、CLI、重启/撤销组合 **63/63**：`.artifacts/listener-3df4c59a45494f4d915ce6e18808285f/result.json`，外层专属凭据清理通过；前一次同组合亦63/63，保留于listener-b7bbaf37055545509aab3760ebca1b5e。未重新运行Copilot人工对话。旧PowerShell后端的历史证据保留下文，不算固定助手本轮结果。

原候选 `@napi-rs/keyring@2.0.0` 已用禁用脚本的方式安装并验证原生模块加载，但其 JS 接口没有显式 Local 持久化设置，不能证明满足当前机器约束，因此未准入并已移除依赖，未用它创建凭据。其 `withTarget` 源码还有构造时写空占位的行为，不采用它作为只读目标句柄。来源：[固定 API](https://raw.githubusercontent.com/Brooooooklyn/keyring-node/v2.0.0/index.d.ts)、[固定实现](https://raw.githubusercontent.com/Brooooooklyn/keyring-node/v2.0.0/src/async_entry.rs)。

证据 `.artifacts/credentials-b3b50bc286074a2bb6f692aca07ce1c5/result.json` 的 10 项通过：首次目标不存在、原生写入/验证、独立进程读回、系统返回 Generic/Local、同进程不同适配器串行写入、再启进程读最新值、删除/缺失、重复删除、最终清理和报告无令牌。已确认本次测试条目不存在；没有枚举凭据。操作失败、错误持久范围、读回不一致与无回退由模拟回归覆盖，没有故意破坏系统权限。新增配对验证见下节；OS 注销/重启、不同用户和系统权限故障仍未实测，不将这些探针视为生产配对完成。

## 合成配对与故障恢复（2026-10-29）

`shared/pairing-core.sys.mts` 管理可信开窗/批准、一次性领取、pending/active、暂停、来源上限和撤销；不导入 Node 模块。`src/pairing.ts` 注入随机数、摘要和时钟，`src/pairing-client.ts` 协调凭据读回、非秘密 profile 落盘和激活。可信控制由宿主原生设置调用，隔离探针也可直接驱动；没有作为 MCP 工具或 Socket 管理接口暴露。授权变化连接共享网关，pending 不能获得业务读取许可，撤销会取消在途读取。

开窗、批准后领取、pending 激活各有 2 分钟期限；开窗最多 5 次尝试，同会话状态查询每秒一次。服务端仅持久化摘要和冻结授权，领取返回一次独立的 32 字节随机令牌。客户端依次保存 Windows 凭据、读回比对、保存 pending profile、请求激活；响应丢失时不重发令牌。激活不确定时保留凭据和 profile，通过自身状态恢复；服务端写入结果不确定则暂停，必须重新加载持久状态后恢复。重启作废 pending，按有效配置恢复 active；损坏、外来实例、未来版本文件均拒绝，不恢复旧备份或覆盖默认值。

`src/pairing-file-store.ts` 仅允许本仓库 `.artifacts/pairing-<随机ID>/`，使用同目录临时文件、文件同步和原子替换；与 Windows 凭据不是同一个事务。Windows 单写者锁现采用按绝对路径派生的命名管道独占实例，只作锁、不处理数据或秘密；进程强制退出后由 OS 释放，不依据 PID 或时间猜测抢锁。依据固定 [libuv 1.52.1 的首次实例实现](https://raw.githubusercontent.com/libuv/libuv/v1.52.1/src/win/pipe.c)，并已通过独立子进程占锁、拒绝竞争者、强制结束后原文件读回测试。其他 OS 不回退到未验证锁。旧版 `.lock` 仍拒绝接管，不自动迁移或删除。

显式 `PairingClient.resetInvalid()` 只接受本实例的 invalid profile，且确认其 OS 凭据已不存在；将非秘密旧 profile 归档后允许新建配对。active、外来实例、仍有凭据或状态已变化均拒绝重置，新连接必须再次可信批准。未验证断电持久性、目录同步或 OS 崩溃；保存前/后故障仍采用注入模拟，不等同这些实测。

自动回归覆盖配对权限、期限/竞争、领取与激活落盘失败、凭据/profile 保存失败、响应丢失、重启恢复、撤销失败后暂停、跨进程系统锁及强制退出、显式重配、受限路由、连接配置校验、身份/版本不符不读凭据、运行中实例变化、取消释放套接字、损坏文件不覆盖、暂停时的管理视图和旧确认不得影响新会话。普通 `npm.cmd test` 使用模拟凭据，不访问 Windows 凭据存储；当前计数见[独立人工验收入口](#独立人工验收入口)。

构建后，使用 Node 24.19+ 的 24.x 显式运行原生集成探针：

```powershell
node dist/tests/probe-pairing.js --synthetic-pairing
```

证据 `.artifacts/pairing-6748b8a7137f4af5802a1ea0e7bdfd83/result.json` 共 10 项通过：新测试目标缺失、本地批准、先保存后激活、激活响应丢失仍保留 pending profile、新进程从原生凭据恢复 active 并仅查询获准合成来源、再重启读取、撤销与恢复清理、元数据/报告无原始秘密、最终目标缺失及锁释放。子进程只接收非秘密 ID，原始令牌直接从专属 Windows 测试目标读取；本次条目已确认删除。这里的重启是关闭句柄后新建进程，不是强杀或 OS 重启；配对调用仍是进程内驱动，不代表网络配对已验证。

上述 10 项是早期进程内驱动证据；现在的宿主集成、原生设置、VS Code 客户端与强制退出验证见下节。独立人工入口及部分Copilot对话已有记录；本轮固定助手合成验证见上节。正式分发包、不同 Windows 用户、OS 注销/重启及配置格式升级仍待验证；当前授权记录上限 64，历史失效记录的回收尚未实现。保持真实来源关闭。

## 合成配置助手与 profile 启动

`src/cli.ts` 只允许显式 `--synthetic-profile <32位小写十六进制ID>`，位置固定在本仓库 `.artifacts/pairing-<ID>/`，不能指定任意本地 profile 或系统凭据目标。需要已验证的 Windows/Node 24.19+ 环境。它仍是合成原型，可信批准可在隔离 Zotero 的原生设置页完成；自动验收由专用驱动操作同一控件。

| 命令                              | 行为                                                                                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `pair`                            | 首次需要 `--instance <UUID> --port <端口>`；显示核对码并等本地批准，保存后激活。后续同配置重配可省略这两个参数，`--name` 只作显示         |
| `serve`                           | 校验 active profile 与宿主身份/版本，读取 OS 凭据，启动唯一读取工具；stdout 仅 MCP 协议，不自动激活 pending                               |
| `doctor`                          | 检查配置、身份/版本、凭据及自身 active 状态；输出非秘密状态，不修改 profile、不激活或清理                                                 |
| `recover`                         | 显式执行 pending/active 恢复；临时错误保留凭据，确认失效后按已有规则清理                                                                  |
| `repair-preview` / `repair-apply` | 仅在已绑定宿主明确拒绝旧测试令牌时预览/确认丢弃该本地凭据；apply必须提供预览的 `--expect <planId>`，见[修复流程](#被拒绝客户端的显式修复) |
| `reset`                           | 原凭据已缺失且 profile 为 invalid 时归档旧 profile，为再次配对留出位置                                                                    |
| `config`                          | 输出 VS Code stdio 配置草稿，只含绝对程序路径和 profile ID；不联网、不读取凭据、不写入 VS Code 设置                                       |

例如在已建立的隔离环境中，执行 `node dist/src/cli.js doctor --synthetic-profile <ID>`，或用 `config` 查看配置草稿。`serve` 等待 MCP 客户端通过标准输入输出通信，不是终端交互程序。配置使用 VS Code 的 `servers`、`type: stdio`、`command` 和 `args` 格式，依据[官方配置说明](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)；没有写入日常配置，也未实际连接 Copilot。

`connection.json` 保存实例、固定 IPv4 回环、端口和合成桥接版本，`profile.json` 保存客户端/凭据引用及状态，令牌仅在本次 Windows 专属命名空间内。连接配置创建前核对宿主，已有配置不能静默改绑实例/端口；缺失、未来版本、外来字段或损坏均拒绝，不自动迁移旧探针目录。

`bridge.hello` 核对实例、bridgeVersion=1、providerContractVersion=2 及合成能力子集；`bridge.call` 绑定每次后续请求，宿主检查绑定后分派，禁止嵌套。版本号仅表示当前合成契约，不等于MCP协议或完整生产提供者契约。启动先核对再读凭据，读取工具每次调用再核对实例；检测到地址对应实例变化时停止后续业务请求，宿主也拒绝绑定不符的请求。这是可信本机边界内的误连接防护，不是加密服务端身份认证。原始探针路由保留为测试兼容路径。

配置助手仅将人用核对码写 stderr，会话证明不输出；Ctrl+C 取消等待/在途请求，并尽力取消未完成会话。激活已可能提交时保留恢复证据，不把中断等同服务器已撤销。写入 OS 凭据前先同步记录非秘密拥有目标，以便探针外层按精确目标兜底清理。启动读取完成后释放 profile 写锁，持续业务读取由宿主权限管理。

原生UI之前的CLI证据 `.artifacts/listener-197e89493d304d438994288bb491e8db/result.json` **63/63** 通过：实际 CLI 无 IPC 启动 MCP、两轮分页/来源拒绝、命令行 recover/reset/pair、诊断和配置只读、实例/版本拒绝、强制宿主重启及撤销取消均通过；另确认首次错误实例不创建连接文件，正确实例核对后才保存。全部三个测试凭据经内外两层清理确认缺失；日志和生成配置未发现已知原始令牌。SDK 自动验收不代替实际 VS Code/Copilot 验收。

## 合成原生设置与可信确认

隔离配对插件在 Zotero 设置侧栏注册独立的 **Zotero MCP Server** 页。按 Tracker 的原生 UI 指南采用服务状态、数据来源、客户端连接三个同级组；复用宿主标题、字体、间距、控件与明暗主题，提供中英文 Fluent 文案。

- 服务状态分别显示插件载入、接口监听和本次最近成功业务读取。“启用合成服务”保存跨重载的服务意愿，新profile默认关闭，关闭时停止接口并保留授权；独立的读取开关仅暂停本次运行，已启用的接口继续监听，重载后仅在服务启用时恢复读取。
- Tracker/Library 均明确标为合成演示，分别控制 Alpha/Beta；初始 Alpha 只读、Beta 关闭，尚未实现的读写选项禁用。切换来源不会扩张已有客户端授权。
- 本地开始/关闭两分钟配对窗口，审查请求，再在真实 XUL 确认窗口核对代码和冻结范围；默认按钮和初始焦点为取消。客户端名称按纯文本显示，不作为身份凭据。
- 客户端列表区分待激活与已授权，可经本地确认撤销。暂停时仍可查看及撤销；旧确认绑定原会话，范围变化后不能批准新授权。管理视图不含令牌、会话秘密或摘要。

### 持久服务开关与凭据更换

只适用于自有合成测试profile。`synthetic-service.json` 与授权文件分开，只有schemaVersion=1、当前instanceId和布尔enabled三个字段，最多2048字节；缺文件默认关闭，不由旧授权推断启用。损坏/未来/外来配置保持原字节，无监听，设置页提示重新载入。保存先比对原内容、原子替换并读回，失败或端口绑定失败都停止接口并禁止从缓存恢复。来源绑定、授权schema2及Socket/MCP契约不变。配置标记不构成同账户恶意写者隔离。

关闭服务先撤回访问、终止包括空闲/半帧在内的现有连接、作废未完成配对，再确认保存；active授权与Windows凭据保留。重新载入/重启后保持关闭，用户在原生设置显式开启才恢复原许可。暂停读取则不关闭监听，不改持久开关。测试退出不改变已保存意愿；下一次启动仍按配置决定，不自动扩权。

凭据遗失或疑似泄露时，先在原生列表撤销旧连接并确认保存成功；用原profile执行CLI recover核验终态并清理确切凭据，再执行reset归档已失效profile，最后重新开启配对、核对代码并批准新连接。若旧记录已被回收，按[显式修复](#被拒绝客户端的显式修复)先预览/确认修复，再reset/新配对。无法确认撤销或凭据删除时先处理错误，不把本地删除配置视为远端撤销。此为允许中断的凭据更换流程，尚无原位、双密钥或自动无中断轮换。

专用验收命令（不能与候选、编辑器、人工会话或维护模式混用）：

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-zotero.ps1 -NodeExe <Node24.19路径> -ConnectorPort 24120 -Restart -Lifecycle -Pairing -PreferencesUI -ServiceControl -UILocale zh-CN
```

普通通信探针在自己生成的profile中显式写入启用配置；`-ServiceControl`不预写，由插件默认关闭，再通过真实原生控件启用。首轮末关闭后由外层结束本次宿主，第二轮验证相同profile仍无监听、Connector正常，再显式开启。两轮都验证服务关闭→AddonManager禁用/启用→仍关闭→同一旧凭据恢复7条Alpha/Beta拒绝，授权字节不变；待激活连接在关闭时作废。

2026-10-30 验证：普通回归 **150/150**，含三套编译、600次旧IPC，以及新增服务存储失败/竞态/卸载和凭据更换失败不复活旧令牌的回归；日志（本机证据：`../.artifacts/service-task-a0de959f9f0f4b2ea693607c77cee926/regression-final.log`）。`npm.cmd run typecheck`、JS/PowerShell/XML语法和中英文69个Fluent键一致性通过。四份修改文档的本地链接/标题/行尾空白轻量检查（本机证据：`../.artifacts/service-task-a0de959f9f0f4b2ea693607c77cee926/record-review.json`）通过；首次检查误计代码块内注释为标题，检查器排除代码块后通过。本项目未配置lint:check/check:docs/check:records脚本，未把相邻Tracker检查记作本项目通过；Tracker未修改，MCP仍无Git提交，不存在可作range检查的task-start commit。改前文件摘要/副本位于同一task目录。

原生英文 **92/92**：报告（本机证据：`../.artifacts/listener-5df39d58557f4461a56db0b0c38fd445/result.json`）；中文 **92/92**：报告（本机证据：`../.artifacts/listener-ca64acf751414cf18d64fbc1bcb1bcac/result.json`）。使用Windows/Zotero10.0.6/Node24.19.0，真实SDK stdio分页、原生配对/撤销/回收及CLI修复/新配对均串联；新增服务关闭断开空闲/半帧连接，两个生成profile的专属凭据由内外两层确认清理。中英文明暗/窄窗口截图已查看，仍无横向溢出；未新增完整键盘、缩放、屏幕阅读器、长列表或Tracker/同步页并排验收。

首轮英文92/92（本机证据：`../.artifacts/listener-3e9bc48731644937b065d617667d9abe/result.json`）在补充半帧断言和凭据更换说明前完成，不取代上述最终驱动证据。首次新增单测在受限沙箱遭spawn EPERM，提升测试子进程权限后通过；未发生失败的原生测试运行。最后仅补关闭时落盘失败仍释放资源的处理，普通150项与中文原生在该代码上通过，英文正常路径结果沿用。保存失败/读回不符/端口绑定失败由注入验证，未作原生随机I/O、断电/OS重启、跨用户、候选包/实际VS Code/Copilot或真实来源复验，不记阶段2整体完成。没有保留在线服务或导出日常安装包。

### 既有原生设置与确认验证

`shared/settings-ui.sys.mts` 只依赖原生 DOM 和可信宿主后端，界面资源在 `plugin/ui/`、`plugin/locale/`。确认前完成 Fluent 翻译再由原生窗口调整尺寸，避免底部按钮被裁切；关闭、卸载时清理轮询和自有确认窗口。上述管理能力没有新增到 MCP 工具或 Socket 路由。

构建后运行以下命令，仅生成独立测试 profile；测试结束关闭其 Zotero 并清理本次专属凭据，不创建日常安装包：

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-zotero.ps1 -NodeExe <Node24.19路径> -ConnectorPort 24120 -Restart -Lifecycle -Pairing -PreferencesUI -UILocale zh-CN
```

将 `-UILocale` 换成 `en-US` 可验证英文。`-PreferencesUI` 必须与 Pairing/Restart/Lifecycle 一起使用。测试驱动只在生成的合成 profile 中加载，通过原生控件的 command 和 dialog 方法操作；截图仅绘制这些自有窗口，不捕获桌面。

2026-10-29 最终代码的普通回归 **65/65**（三套编译，含600次旧 IPC 读取）；Zotero 10.0.6 / Windows / Node 24.19.0 原生链路：英文 `.artifacts/listener-da57d840eb404955a668136694989260/result.json` **68/68**，中文 `.artifacts/listener-5a5537ab1ab44af4ab3ecbe85cc4345e/result.json` **68/68**。覆盖实际设置控件、确认/取消、纯文本名称、旧确认失效、冻结授权、暂停恢复、撤销在途读取、强制宿主重启、CLI重配与内外两层凭据清理；每次三个专属凭据均确认缺失。JS/PowerShell/XML语法及两种语言各47个Fluent键的一致性检查通过。

已查看两种语言的明暗、窄窗口和确认截图，并对照 Zotero 常规页；文件位于上述目录的 `preferences.png`、`preferences-dark.png`、`preferences-narrow.png`、`confirmation.png`、`general.png`。窄窗口受宿主最小尺寸限制，实际内容宽800px；无横向溢出，允许纵向滚动。验证了默认取消，尚未完成完整键盘遍历、屏幕阅读器、缩放、超长客户端列表，以及与 Tracker/同步页的并排人工验收；不记阶段2整体验收完成。

本轮失败证据保留：`listener-086c54d0c00d44e8b49e95cd98377cd1`、`listener-76aa9a63a2094206b6ff03a5a50c3ef1` 截图写入路径含未归一化 `..`，已改用父目录；`listener-fdad3a3e7c37427988219725bbc3c46f` 多图捕获超过原5秒控制期限，现单独限25秒。中文初轮 `listener-66b08c20859241299a58ccab371b9fd0` 在来源变更检查等待失败，未捕获具体操作，根因未确认；已补失败操作名，将普通外层等待改为8秒以覆盖驱动自身6秒期限，随后中英文完整通过，不据此宣称间歇问题彻底消失。所有这些运行均执行专属凭据清理。

## VS Code 客户端合成验收

`scripts/probe-zotero.ps1` 新增 `-VSCode -CodeExe <Code.exe路径>`，必须同时指定 Pairing/Restart/Lifecycle/PreferencesUI。它将 CLI `config` 生成的原样配置写入本次自有工作区 `.vscode/mcp.json`，在独立 VS Code 实例启动真实 stdio MCP，再调用编辑器的工具 API；不使用 SDK 客户端替代这部分验证。

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-zotero.ps1 -NodeExe <Node24.19路径> -ConnectorPort 24120 -Restart -Lifecycle -Pairing -PreferencesUI -VSCode -CodeExe <Code.exe路径> -UILocale en-US
```

每次生成独立的 `user-data`、`extensions`、`copilot-home` 和空白工作区，不读取日常客户端配置或安装扩展。对子进程清除继承的 `VSCODE_*`/Electron 引导变量，设置本次专属 `COPILOT_HOME`，并关闭其他应用 MCP 配置发现。`--user-data-dir`/`--extensions-dir` 依据 [VS Code CLI](https://code.visualstudio.com/docs/configure/command-line)；`servers` 格式与 Copilot portable 格式不同，不能把本配置当作 Copilot CLI 的配置文件，见[官方 MCP 配置](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)。

测试驱动位于 `scripts/vscode-driver/`，只通过开发测试入口加载，没有注册工具或 MCP 提供者。它执行编辑器为该配置文件提供的原生启动/重启/停止 CodeLens，然后用公开的 `vscode.lm.tools` / `vscode.lm.invokeTool` 调用真实 MCP 工具（[API](https://code.visualstudio.com/api/references/vscode-api)）。原生动作的命令标识属于当前1.143.1的测试适配细节，不是本产品依赖的公开运行接口。

本机安装版 VS Code 1.143.1 因 `vscode-updating` 锁持续占用，等待约30秒后拒绝启动独立实例。本轮未干预安装器、锁或日常编辑器，改用明确选定的微软官方同版本 x64 ZIP 副本：`.artifacts/runtimes/vscode-win32-x64-1.143.1/Code.exe`。已核对[官方版本元数据](https://update.code.visualstudio.com/api/versions/1.143.1/win32-x64-archive/stable)的 SHA256 `b4f9643b8a549ca2c85a1bbc9063fc76f1e08fc0036a7f6a1a181cdc05235eca`、提交 `e646868227c3e3a9e3f24277c8c7220be42c0be7` 及有效微软签名，记录为该目录的 `verification.json`。没有创建会覆盖命令行 profile 参数的 `data` 目录，符合 [ZIP/Portable 说明](https://code.visualstudio.com/docs/setup/portable)。这不是生产客户端的自动下载或故障降级逻辑。

2026-10-30 当前契约复验：普通回归 **131/131**（含三套编译与600次旧IPC读取），JS语法检查通过；Windows x64 / Node24.19.0 / Zotero10.0.6 / VS Code1.143.1 的隔离组合 **89/89**，证据 `.artifacts/listener-128ee769119b4887b9022b72f7f47dc8/result.json`。使用上述同一命令，不登录或调用模型；生产协议/依赖/版本未改，本轮只增强测试驱动：

- 在bridge/provider 1/2及必需source-binding.v1下加载生成配置、发现实际工具；重启前后都读取7条Alpha、Beta拒绝。每轮验证精确v2字段、独立请求UUID、固定能力、跨页修订一致、条目ID/标题、2/2/2/1分页、coverage及warnings，结果保存在各轮operations.json。
- 新增来源initializing检查：实际编辑器返回PROVIDER_UNAVAILABLE且宿主业务read计数不增加。degraded仍可读，四页均保留PROVIDER_DEGRADED及正确覆盖范围；恢复ready后警告清空。
- 原生MCP重启、编辑器取消传播、暂停/来源关闭/恢复、授权不随来源上限扩大、宿主重启恢复原绑定active而pending失效、撤销与宿主停止后的缓存工具拒绝均通过。宿主重启前关闭首个编辑器，重启后新建第二个，仍未验收同一窗口持续打开的宿主重连。
- 组合还实际执行原生历史回收的取消/精确归档、CLI显式修复/reset及新批准配对。两轮编辑器退出码0；三条专属凭据删除且确认缺失，外层再次清理确认，无本次MCP子进程残留。文本证据的已知秘密扫描通过。

逐次结果为该目录 `vscode-first/operations.json`、`vscode-restart/operations.json`；两轮environment.json均记录GitHub账号数0、modelRequestSent=false、trustPromptTested=false，Copilot扩展未向测试宿主公开。本轮不是Copilot自然语言/信任提示人工补证，也没有测试Gecko换owner、在线历史回收中断、OS重启或断电。普通测试首次在沙箱中因子进程spawn EPERM未启动，放宽本次测试进程限制后131项通过；不将沙箱阻止当作产品失败或省略测试。

以下为2026-10-29的历史验收范围：普通回归 **65/65**，包含三套编译与600次旧IPC读取；后续新增原生测试场景的构建及JS/PowerShell语法检查通过。最终 Windows x64 / Node24.19.0 / Zotero10.0.6 / VS Code1.143.1 组合 **84/84**，证据 `.artifacts/listener-553f41de54484553ac77ba09ebbefdbb/result.json`：

- 编辑器实际加载生成配置、发现工具，通过原生 API 分页读取7条合成 Alpha，Beta拒绝。
- 原生 MCP 服务重启后从已保存 profile 恢复；宿主强制重启后，新建 VS Code 实例仍可使用原 active 许可，pending失效。没有据此验证“同一编辑器窗口一直打开时宿主重启”的恢复体验。
- 编辑器取消传播到宿主提供者，400ms发取消、900ms内观察到提供者已取消，早于1000ms宿主读取截止，避免把超时误算取消。
- 扩大来源上限不扩张旧许可；暂停、来源关闭、撤销及宿主停止后，缓存的工具仍分别返回受控拒绝。重新开启原来源恢复原有许可，不增加新来源。
- 两个自有编辑器进程正常退出，外层确认没有本次 CLI/MCP 子进程残留；三个专属凭据清理并确认缺失。扫描自有配置、JSON/CJS及日志中的已知原始令牌/会话秘密，未发现匹配；不声称检查了所有内存或二进制存储。

逐次操作结果在该目录 `vscode-first/operations.json`、`vscode-restart/operations.json`；环境和退出码分别见 `environment.json`、`process.json`。ZIP中有内置 `GitHub.copilot-chat` 0.71.0，但 extension-tests 模式的本次测试宿主未公开该扩展，两轮独立 profile 的 GitHub 账号数均为0。没有发模型请求，没有验证 Copilot 自然语言选择工具、分析或展示体验。

上述自动测试使用自有工作区的 extension-tests 模式和 `--disable-workspace-trust`，没有验收用户工作区信任提示、MCP信任提示或账号登录流程；Zotero 数据许可仍由实际宿主配对/授权执行。只验证编辑器 MCP 客户端，不记探针C或阶段2整体完成。运行结束会关闭宿主和清理凭据，留下的目录是证据，不能直接当作在线服务连接。需要在线对话时，使用下方独立人工入口；真实来源仍不接入。

失败记录均保留：`listener-abab2b2903014c20bcb5cba199a20bd2` 首次启动未进入驱动，随后清理继承引导环境并增加进程诊断；`listener-6751ce1787774fcd9234eea67dfe84bd` 明确记录安装版更新锁拒绝启动；`listener-12e08abb125542c2bd2df05a66df8931` 配置/工具发现已成功，但夹具错误地把 Copilot 扩展可见性作为 MCP 前置，已改为环境记录；`listener-f4f3d7b33d164c9bb3366a0422bbc1e7` 夹具把宿主断连预期写成不存在的错误码，已按桥接实现改为 `BRIDGE_UNAVAILABLE` 等明确不可用状态。修正后 `listener-08df23404a6f43528de202668f535c7b` 的82项通过；补来源开关检查时 `listener-eacbe6aed5cb4d33bae5b214ae935311` 在后续原生重配的 ui-review 等待失败，完整组合未通过。已修复探针 delay 的 nsITimer 未持续持有引用的风险，并为本地化等待增加整个操作截止及分阶段记录；最终84项通过，不据此宣称所有间歇条件均已消除。上述运行均清理本次专属凭据，没有把失败改记为通过。

### 同一窗口跨宿主重启

2026-10-30 新增显式 `-VSCodeHostRestart`，与VSCode/Restart/Lifecycle/Pairing/PreferencesUI一起使用，不与维护停点、人工会话或首轮中止混用。此模式只有一轮配对链路：`scripts/vscode-restart-functions.ps1` 以stdin向测试子进程传配置，先在读取开始前核对本次编辑器/CLI/宿主所属身份，再在提供者实际开始读取后终止确切profile宿主并重启。读取预算仍为1000ms，不因探针放宽。

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-zotero.ps1 -NodeExe <Node24.19绝对路径> -ConnectorPort 24120 -Restart -Lifecycle -Pairing -PreferencesUI -VSCode -VSCodeHostRestart -CodeExe <便携Code.exe路径> -UILocale en-US
```

最终隔离组合 **61/61**，证据 `.artifacts/listener-c696fc38270c43faaeba0ae00c5a2c60/result.json`。本轮普通回归 **131/131**，包含三套编译与600次旧IPC读取；后续测试时序/重启前置条件调整再次通过三套编译，JS/PowerShell语法检查通过。生产逻辑/协议/依赖/版本未改。

- 宿主重启时原编辑器进程、扩展测试宿主、stdio MCP子进程保持；外层按PID和创建时间核对编辑器/MCP，内层每次响应都检查同一driverPid。`host-restart-processes.json` 保存所属进程证据，17次编辑器操作均来自同一驱动。
- 旧读取已由宿主统计确认进入提供者，终止宿主后实际返回BRIDGE_UNAVAILABLE；测试只接受连接类错误，不把TIMEOUT、CANCELLED或旧结果当作重连通过。宿主ready后另发新调用，实际按2/2/2/1页读7条Alpha、Beta仍FORBIDDEN。原授权文件字节未变，未重新配对或重启MCP。
- 同一编辑器继续通过来源上限扩大不扩张原许可、暂停/恢复、来源关闭/恢复、撤销、宿主停止后的缓存工具拒绝；组合还包含历史回收、CLI显式修复/reset及新批准。这些动作不依赖重开编辑器。
- 编辑器退出码0，本次MCP子进程释放，两条专属凭据删除且缺失核验通过，外层再清理确认。三次运行的本次Zotero/Code进程最终均为零。已知秘密的文本扫描通过，无在线服务；独立GitHub账号数0，没有登录、模型请求或信任提示验收。

逐次工具结果在 `vscode-first/operations.json`，ready/environment/process.json分别记录驱动、账号/模型状态与退出。此前常规两轮模式仍保留，不将其“关编辑器再重启宿主”扩大为本节证据。

保留两次未通过运行：`listener-53196af5d78145ada9ed57cdfef87fb7` 为21/23，旧调用未满足连接错误预期，驱动finally关闭MCP后外层原进程断言失败；当时只记录CHECK_FAILED，没有保存具体原错误码，不能确定唯一原因。随后把耗时的进程核验移至读取前，并补固定码诊断。`listener-e108da785f6f4174a08cf2f4d6308100` 为46/50，重连本身通过，但后续夹具点击了宿主重启后已禁用的“关闭配对”按钮；只修正这一前置条件后，完整61项通过。两次失败均清理专属凭据，未改记成功。

本节只验证实际VS Code MCP API的合成链路，不替代Copilot人工分析/信任提示、真实库、换owner、OS重启/断电、正式升级包或长期反复重连测试。

## 独立人工验收入口

在项目目录构建后运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/manual-acceptance.ps1 -ShowWindows
```

入口默认使用本仓库已校验的便携 Node24.19.0、VS Code1.143.1 和已安装 Zotero。其他符合要求的运行时可通过 `-NodeExe`、`-CodeExe` 指定绝对路径；不自动下载或修改日常安装。VS Code 所在目录不得有覆盖隔离参数的 `data` 目录。`-ShowWindows` 明确打开本次测试窗口，省略时隐藏运行供脚本验证。会话默认保持30分钟，`-SessionSeconds 15..7200` 可调整；保留启动终端，等待 `Manual session ready` 和会话ID。

每次创建独立 Zotero profile、空数据目录、VS Code 工作区及用户/扩展/Copilot目录。共享的 `tests/vscode-workspace.ts` 校验并原样写入 CLI 配置，清除继承的编辑器引导与已知 GitHub/Copilot 令牌环境变量，不复制账号会话。人工入口不加载测试扩展，不传 `extensionTestsPath`、`extensionDevelopmentPath` 或关闭工作区信任的参数，不自动登录、不发送模型请求。

在新工作区打开 `MANUAL_ACCEPTANCE.md`，依说明核对配置、自行处理信任提示、登录 GitHub 并选择 Copilot 会话方式和模型。Alpha 已由合成测试夹具通过原生确认控件预配对，Beta 默认拒绝；这不代表生产授权流程已验收。用工具列表或 `MCP: List Servers` 启动服务，要求 AI 分页读取全部 Alpha、报告条数与标题，再尝试 Beta 并报告实际拒绝。检查工具执行结果，分析必须说明仅基于合成测试数据。记录实际会话方式、模型、工具结果、信任提示及重启后的行为。

在另一终端用启动时打印的32位会话ID管理测试：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/manual-acceptance.ps1 -Action Status -Session <会话ID>
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/manual-acceptance.ps1 -Action RestartHost -Session <会话ID>
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/manual-acceptance.ps1 -Action Stop -Session <会话ID>
```

`RestartHost` 保持本次编辑器窗口，重启相同合成 Zotero profile。关闭测试编辑器、到期或 `Stop` 都结束会话，清理本次应用进程及精确命名空间的桥接凭据；先保存人工验收记录，退出可能在短暂等待后强制结束测试窗口。`Status` 的 ready 只表示会话运行，不表示 Copilot 验收通过。`Stop` 可重复执行；若启动脚本被强杀，控制器仅在取得该会话的 Windows 命名互斥锁后恢复清理，不按PID或时间猜测接管。不会自动运行后台孤儿清理，也不读取或删除 GitHub 登录凭据；账号退出由用户在测试客户端处理。

2026-10-29 验证：普通回归 **68/68**，含三套编译、600次旧IPC读取，以及环境隔离、严格配置、人工启动参数的3项新增测试。共享准备逻辑调整后，实际 VS Code 自动组合重新 **84/84**，证据 `.artifacts/listener-de6b77dbfcaa4305aeb9ea1225811cdb/result.json`；范围同上方客户端测试，不包含模型对话。PowerShell5.1 控制文件原子替换、并发请求拒绝覆盖与临时文件清理 **3/3**，证据 `.artifacts/manual-controls-be3c8184f8db4cc9ada82ebec193ac58/result.json`，复现入口 `scripts/test-manual-controls.ps1`。

人工生命周期的隐藏窗口实测：`.artifacts/listener-e0597cf62108442a934966a072683829/result.json` **15/15**，涵盖正常停止、同一编辑器PID保持时重启宿主，CLI doctor 随后确认宿主可用。修正控制文件写入后的最终到期退出 **16/16**，证据 `.artifacts/listener-3d0efdd13686405db856b7fcc89d7206/result.json`，`manual-session.json` 为 stopped/expired/cleanupPassed=true，配对清理报告确认本次凭据缺失。每次的 `manual-setup-result.json` 另记录 Alpha 读取及 Beta 拒绝、无测试/信任绕过参数的准备检查。未在本轮打开可见窗口供人工验收，未登录或发送模型请求；保持同一窗口时的真实 Copilot 重连仍未验证。

故障证据保留：会话 `listener-f2e39fc07c74403a8735e1f7601581b0` 在 ready 后故意强杀所有者，原运行非零，不记全通过；随后 `Stop` 取得释放后的系统锁，清理成功，状态为 stopped/orphan_cleanup/cleanupPassed=true，专属凭据确认缺失。这不覆盖准备中或凭据写入中断电。`listener-dad6fb8b5ad04fadb2acc58109b15adf` 因 PowerShell5.1 将 File.Replace 的 `$null` 备份路径错误绑定而非零退出，进程和凭据已清理但最终状态写入失败；已改用 `[NullString]::Value`、保证释放会话锁，补上述3项回归并以最终16项重新验证。该失败会话亦通过 `Stop` 恢复状态，不把旧失败改记为通过。

可见人工启动的失败范围：`.artifacts/listener-8f2f8a75dae34cf8a6cea3c0bc69a3bb/result.json` 为15项通过、1项失败。准备检查与CLI doctor曾确认就绪，但约一分钟后编辑器退出，控制器报 `Plain VS Code exited with an error`；当前报告没有保存编辑器主进程的实际退出码，尚不能判定崩溃、手动关闭或退出码读取问题。状态最终为 stopped/session_failed/cleanupPassed=true，本次所属进程释放、精确凭据清理及已知秘密扫描通过。不据此记登录或模型对话通过；重新启动后的人工验收检查点由CODEX_HANDOFF维护。

Copilot人工对话观察（2026-10-29）：用户提供会话 `5de2ea1850964afd8ab245cbe1eecf8a` 的截图，输出面板显示MCP Running、发现1个工具；Local/Agent对话在Auto/Balance选择下完成8步。回复明确仅基于合成数据，报告按limit=2读完Alpha的7条记录（Synthetic record 0至6，无nextCursor），Beta返回FORBIDDEN且没有记录。随后RestartHost控制成功、同一编辑器PID保持、CLI doctor恢复ready，见 `manual-response.json`。第二张截图在同一对话显示用户要求重新实际调用，6步/1分28秒后回复Alpha各页2、2、2、1条，共7条，Beta仍为FORBIDDEN且没有记录。展开步骤后的第三张截图显示该服务的5条synthetic_zotero_read执行记录，4条正常完成、1条标记错误，回复页脚模型为GPT-6 Luna；可确认UI记录了重启后的新工具执行，与回复摘要相符。按暂停设置的操作指引后，第四张截图显示对Alpha/limit=1的新调用标记错误，回复报告SERVICE_UNAVAILABLE、没有记录，符合暂停后的读取拒绝；设置复选框本身及原始工具载荷未截图。登录过程、信任提示及是否手动重启MCP服务未记录，不据此记原始分页内容独立核验或无干预自动重连。结构化摘录为该会话目录的 `manual-chat-observations.json`，原图由用户在聊天中提供；原始工具载荷仍作为未补证据保留。本段不替代上述自动测试，也不把C/B/阶段2整体记完成。

本次可见会话已执行Stop，脚本退出0，生命周期/清理检查 **16/16**，同目录 `result.json` 与 `manual-session.json` 显示stopped/requested_stop/cleanupPassed=true；所属进程释放，`.artifacts/pairing-156f2017c5dc41e28fc03a4eabd9b361/cleanup-result.json` 确认精确桥接凭据缺失，已知秘密扫描通过。这16项不包含人工对话断言。停止前追加的bridge.hello诊断仍收到结构化SERVICE_UNAVAILABLE，诊断进程退出1；源码中identity()也要求running，暂停时拒绝，因此它仅证明接口仍响应，没有完成身份核对，不能记为身份诊断通过。尚未人工验证暂停后恢复、来源开关或撤销，已有自动测试范围保持独立。GitHub登录凭据由客户端管理，本次清理没有读取或删除这些账号凭据。

### 编辑器退出诊断

人工入口在 `manual-editor/process.json` 保存启动观察、运行中检测到的退出、清理前和清理后的最终观察，以及会话结束原因。启动后立即保留原Process的句柄，直到外层进程清理和最终采集完成才释放；显式调用退出码getter，分别记录known、not_exited、unavailable，不把缺失码转换为0。运行阶段观察到0才记client_closed，非零码写入错误详情，不可用状态明确失败；启动阶段即使正常退出0，也不能记会话就绪。Stop/到期结束时，外层可能强制结束隐藏窗口，所以要结合sessionReason判断最终非零码的原因。报告只含固定状态和进程编号，不保存命令行、环境或凭据。

2026-10-29 本机PowerShell5.1复现：重定向输出的Start-Process若未提前保留句柄，退出0和17都读到null，显式getter抛异常；保留句柄后分别正确读到0和17，见 `.artifacts/manual-exit-repro-aa4d78b139db4c48b6cd36d5c0db74bd/result.json`。与 [PowerShell原生问题记录](https://github.com/PowerShell/PowerShell/issues/5421)一致；[.NET ExitCode说明](https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.process.exitcode?view=netframework-4.8.1)也列出无效句柄导致异常。本轮修复退出码缺失与分类风险，不反推此前可见窗口那次退出的实际原因，历史失败保持原记录。

验证：`powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/test-manual-exit.ps1` **16/16**，真实独立Node子进程覆盖正常0、非零17、强制结束、无关联Process的未知状态及释放前最终记录，证据 `.artifacts/manual-exit-a39bfcdc17dc4c549110e06c3de8f85b/result.json`。普通 `npm.cmd test` 重新 **68/68**，含三套编译及600次旧IPC读取；4个改动PowerShell脚本语法检查通过。项目没有lint:check/check:docs脚本，文档另查围栏及本地文件链接；本次没有重新运行旧84项编辑器自动组合。

真实隐藏编辑器故障注入：`scripts/test-manual-editor-lifecycle.ps1` **6/6**，证据 `.artifacts/manual-editor-exit-f8cce88fca8a4baeae7cce3ce8accf92/result.json`，对应 `listener-dd9189e930d34be58b85fd56af0a989c`。只结束核对过随机用户目录的Code根进程，运行中及最终退出码均保存为-1；该会话脚本预期退出1、只有编辑器故障检查失败，其余所属进程/凭据清理通过，不能把被注入故障的会话记全通过。最终到期复测 `listener-9190a98b06254608b26bcc77294d5630/result.json` **16/16**，状态stopped/expired/cleanupPassed=true，最终退出码-1已记录，属于到期后的外层清理。所有本轮合成会话均已停止，专属凭据确认清理；没有登录或发模型请求。隐藏窗口不接受CloseMainWindow请求，因此实际Code的正常用户关闭路径未在本轮重演，退出0的验证来自上述真实Node子进程。

保留失败边界：首轮故障夹具 `manual-editor-exit-448b05fad1c240b6b903099e4d3321d6` 把ConvertFrom-Json数组再包一层，误判失败项数量；修正读取后才得到上述6/6。到期运行 `listener-5cb5fa7c8bd14555974d3521abaef751` 出现一次File.Replace报“Unable to remove the file to be replaced”，会话非零；最终退出码仍成功保存，进程和凭据清理通过。具体文件及Win32错误码当时未记录，旧报告无法补推根因。后续复现、诊断与处理见下方控制文件读写；失败报告保持不变。

### 控制文件读写与故障诊断

人工入口的状态、请求、响应和启动描述改用 `Read-ManualJson`：一次打开的句柄允许ReadWrite/Delete共享，在该句柄上限制字节数、严格解码UTF-8并解析完整JSON；UTF-8 BOM可读。状态上限16 KiB、控制请求/响应1 KiB，原有状态格式与session校验保留。允许删除共享使读者不会阻止文件名被替换，见 [FileShare定义](https://learn.microsoft.com/en-us/dotnet/api/system.io.fileshare?view=netframework-4.8.1)。

`Write-ManualJson` 仍先写同目录唯一临时文件，再原子替换；已有会话锁负责串行写入。仅Replace阶段的Win32 32、33、1175允许对同一临时文件重试，最多8次、间隔25ms（累计等待最多175ms）。每次重试前确认目标和临时文件仍存在；1176/1177、权限错误、序列化、创建冲突和其他错误不重试，不改为先删除或直接覆盖目标。[ReplaceFile文档](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-replacefilew)说明1175下两个文件保留原名，而1176/1177可能留下不同的文件状态，因此不能统一重试。

失败或重试后恢复都会尽力在目标旁保存 `<文件名>.write-error-<随机ID>.json`。记录只含目标文件名、阶段、HRESULT、Win32错误码、尝试次数、failed/recovered及时间，不复制原始异常文本、文件内容、命令行、环境或凭据。最终失败仍抛出安全摘要，并在异常Data中携带诊断；诊断文件自身写不成也不把原写入误报成功。CreateOnly保持一次尝试且不覆盖已有请求；失败后清理本次临时文件，原错误优先保留。

验证（2026-10-29）：`.artifacts/manual-io-repro-9801b8f397714e0e916afba1f9e99fea/result.json` 复现不带Delete共享的句柄和PS5.1 Get-Content均阻止替换、返回32，而带Delete共享的句柄允许替换。只改读法后的首次并发回归 `manual-io-678acc06cd9740d187daf2bc7235b322` 又捕获state.json/replace/HRESULT=0x80070497/Win32=1175，说明不能只修读者就断言问题消失。这个新场景定位到同类错误，历史失败的唯一原因仍无法回推。

加入有限重试后，`powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/test-manual-io.ps1` **16/16**，证据 `.artifacts/manual-io-0f8885683ece462a9822bd2ff9f23194/result.json`：独立进程500次完整读取与100次替换并行，读者观察到版本0至100；3次1175在第2次尝试恢复并留证。永久锁8次后仍失败且保留旧JSON，CreateOnly拒绝覆盖，超长/非法UTF-8拒绝，BOM、临时文件清理、诊断脱敏及诊断文件写入失败的兜底均通过。控制文件 **3/3**（`manual-controls-2e9667c91a3f4f0e833a97f3820aea17`）、退出诊断 **16/16**（`manual-exit-09e36b76e59048e89c627ceb7c56d986`）及普通构建/回归 **68/68** 通过；上述结果各自独立计数。

最终隐藏Zotero/Code合成到期 **16/16**，证据 `.artifacts/listener-17a881c129e4466aa3d3376e7416ed90/result.json`，状态stopped/expired/cleanupPassed=true、清理后退出码已知。3次Status查询均在停止后成功，不把它们算作运行中并发；并发依据上段跨进程压力测试。专属凭据确认删除，本轮未登录或调用模型，旧84项编辑器自动组合与6项故障注入未重跑。此次覆盖已复现的共享冲突和短暂1175；长期外部锁或其他I/O失败仍会明确报错，不据此宣称所有系统级文件故障都已消除。

## Zotero 宿主配对探针

`shared/pairing-router.sys.mts` 和 `src/pairing-socket-client.ts` 为合成配置助手提供受限 Socket 应用路由：请求/查询/取消/领取会话、查询自身状态、激活和获准读取。没有批准、开窗、修改授权、列出客户端或撤销路由。配对模式下，原始探针令牌只能停止测试服务，不能读取或替代客户端身份；旧测试授权不会给配对客户端授权。MCP 只暴露 `synthetic_zotero_read`。

宿主使用同一配对核心，注入平台随机数与 SHA-256，状态仅写当前生成 profile 的 `synthetic-pairing.json`。有界读取 128 KiB；严格验证实例和格式，通过 IOUtils 的同目录 tmpPath 与 flush 写入，不恢复旧备份。原子替换语义依据 [Mozilla IOUtils 定义](https://raw.githubusercontent.com/mozilla/gecko-dev/master/dom/chrome-webidl/IOUtils.webidl)，已在当前 Zotero 运行验证；宿主互斥依赖 Zotero 自身的 profile 进程锁。强制结束测试宿主后，持久 pending 作废、active 保留；这不代表 OS 重启或断电验证。

构建后用已验证 Node 执行：

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts/probe-zotero.ps1 -NodeExe <Node24.19路径> -ConnectorPort 24120 -Restart -Lifecycle -Pairing
```

最终配对证据 `.artifacts/listener-54f75affcde347b1bbd06a7bae7db8b4/result.json` 共 **59/59** 通过，覆盖 Windows 凭据、网络配对、实际 MCP 分页/来源拒绝、宿主强制重启、pending 失效、撤销在途读取及旧工具拒绝、显式重配和双层清理。三个本次测试凭据均确认缺失。原合成模式另以 `-Restart -Lifecycle -ReadSamples 20` 运行，`.artifacts/listener-5c5407b2b35c412b8f4da06cc28ea904/result.json` 的 **119/119** 通过，覆盖两轮读取、帧/连接边界、取消与 Connector 共存。

`-Pairing` 限定有界 Socket，必须同时指定 Lifecycle，以及 Restart 或上述 ManualAcceptance；人工入口不执行自动双轮流程。双轮测试可信控制由独立驱动在合成 profile 内执行，不开放给远程连接。第一轮保留一个 active 和一个 pending 测试凭据，关闭 Node 文件句柄，外层只强制结束该生成 profile 的 Zotero；同 profile 第二轮校验恢复、撤销和重新配对，最后确认所有测试目标缺失。原生凭据只在随机专属命名空间内按确切目标访问；写入前先记录非秘密拥有目标，外层 finally 也会兜底清理，第二轮启动失败不跳过清理。

`-PairingAbortAfterFirstRound` 仅用于上述命令的故障注入：预期非零退出，随后必须确认 outer-owned-credential-cleanup。证据 `.artifacts/listener-ffa83e5228e24a3c904348b958dfda5c/result.json` 为 26 项通过、1 项预期中断；不是全通过运行。对应 `.artifacts/pairing-b00dd25d90c44856b3eed88434ab9b67/cleanup-result.json` 确认两个测试目标缺失，目标列表格式有效。该注入不修改系统权限，不枚举凭据。

## 隔离 Zotero 监听器探针

当前默认运行有界 Socket 候选；`-Transport http` 仅用于复现旧 HTTP 方案的未通过项。外部 MCP 仍使用官方 SDK stdio；内部 Socket 帧不是新的 MCP 传输标准或加密协议。

构建后运行 `scripts/probe-zotero.ps1`。当前机器限制 PowerShell 脚本执行，测试时仅对子进程指定策略，不更改系统策略：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/probe-zotero.ps1
```

脚本在 `.artifacts/listener-<随机ID>/` 创建全新 profile、空数据目录和测试插件，关闭测试 profile 的同步、标准 Local API、共享 HTTP 服务及 Word/LibreOffice 自动安装；不复用日常配置。固定探针端口 24119 被占用时直接失败。令牌只保存在测试进程内存，profile 只写摘要。测试后关闭本次唯一 profile 的 Zotero 进程，保留证据和空库文件，不直接读写其数据库。测试不是用户安装包，不向日常 profile 安装插件。

2026-10-28 在 Zotero 10.0.6 上通过 12 项检查：启动、回环绑定、拒绝路径、合成读取、停止/端口释放和捕获日志无令牌。证据见 `.artifacts/listener-77f93f0c8bb44f26ba482039a2f2c743/result.json`。尚未验证慢连接、底层读入上限、占用冲突实测、多次启停、Connector 并行不受影响及与 MCP 串联；探针不应部署到真实库。

早期失败试验修复了 Windows 混合路径和启动器派生进程问题。早期新 profile 日志报告 Word 集成安装成功，实际外部文件变动未核实；后续已显式禁用自动安装，并在成功运行日志确认两种办公集成都跳过安装。

最新串联验证（2026-10-28）：`.artifacts/listener-406d19042e8a4e8ab3d525ce3a8fd90e/chain-result.json` 记录 stdio 工具发现、Zotero 合成读取和来源拒绝通过，以及错令牌、错 Host、完整超大请求拒绝通过。测试令牌经测试进程 stdin 和继承 IPC 管道传递，不进入命令行、环境变量或 MCP 工具参数；生产配对仍未实现。HTTP 客户端固定回环目标、禁止重定向，设置 5 秒总截止、8 KiB 响应头和 2 MiB 响应体上限，校验返回确为合成数据。

**探针 A 尚未通过资源边界验收。** 只发送超大 Content-Length 而不发送正文时，500ms 内未观察到提前拒绝；完整正文发送后拒绝不能证明解析前有大小限制。安装版 httpd.sys.mjs 静态检查也显示其先读 body 再分发，且包含请求超时待实现注释。客户端截止不能保护宿主接收其他请求。下一步评估可在读入前施加上限和超时的传输方式；不修改宿主共享模块、不接真实来源。

当前脚本已将该未通过项合并到顶层结果并以非零退出，仍完成停止/清理检查；上述首次串联运行的顶层退出为零，不能据此称为全通过，具体限制见 chain-result.json。8 项自动回归通过，覆盖重定向拒绝、响应超限、响应校验和取消。

## 有界 Socket 候选实测

统一网关实测（2026-10-28）：`scripts/probe-zotero.ps1 -ConnectorPort 24120 -Restart -Lifecycle -ReadSamples 100` 的 `.artifacts/listener-7fff483389604b6494a389f5cd1a7105/result.json` 共 279 项通过，两轮均验证实际 stdio → Socket → 宿主网关 → 合成提供者。覆盖 4 页/7 条读取、未授权来源不执行读取、来源注销后旧游标失效、单来源故障/注销保留 beta、在途撤销/注销取消、对端断连及 MCP 取消通知到达提供者、1000ms 读取截止和并发预算；并覆盖插件启停、重启及 Connector ping 共存。18 项自动回归通过。

测试控制仅在 syntheticOnly/lifecycle 双标记下注册为 Zotero 进程内固定钩子，由独立测试驱动处理固定操作；控制路径不暴露为 Socket 操作或 MCP 工具。它临时改变测试授权、注销来源及注入延迟/故障，最后恢复默认授权。生产设置与凭据尚未实现。文件直载系统模块的两次失败保留于 listener-68632836be3e42babf1932bfb54cb034 和 listener-a94bbafac2954b5bb454c3acf212aafa；改用专属 resource 映射后宿主加载通过，退出/禁用清除映射。

此前“网关与宿主为两条未集成路径”的段落描述历史进度；当前 Socket 合成路径已统一，HTTP 失败路径未迁移。历史 MCP 管道 EOF 本轮未复现，继续保留为未解决问题。

连续读取与关闭顺序（2026-10-28）：新增 `-ReadSamples 1..200`，固定次数读取不自动重试；大量检查只在终端输出汇总，完整结果仍写入本次证据目录。宿主新增最多 32 条合成连接事件，记录相对耗时、复制状态码和关闭方式，不记录请求/响应正文、令牌或对端地址。

旧关闭顺序的复现证据 `.artifacts/listener-da0df55508384f3c848a249755fd498c/chain-result.json`：50 次读取中 7 次 `CONNECTION_CLOSED`，宿主同时记录复制成功。`NetUtil.asyncCopy` 已自动关闭输出流，随后强制关闭整个 transport 会干扰待发送缓冲。现改为成功时关闭输入流、让输出流正常排空；异常、超时及插件停止仍强制关闭。修正后两个独立 profile 各 200 次读取通过（listener-4846bbc4771449dcbe501c403ab3268d、listener-11230d6fe9274a77bd01cb3bec5d0eb0）。

最新完整命令：`scripts/probe-zotero.ps1 -ConnectorPort 24120 -Restart -Lifecycle -ReadSamples 200`。证据 `.artifacts/listener-7e4467439dd1429981de5d376c1b5d06/result.json` 共 459 项通过，包括两轮各 200 次读取、插件启停、进程终止后重启、在途连接关闭和 Connector ping 共存；15 项自动回归通过。

另保留尚未定位的 MCP 管道提前结束：listener-6a649697bf454d0884ebb5d348bf12fb、listener-88e79c34fbed4808be80cfbc75776d22、listener-fa4cd8a1f91c482ea0e7bf3336257495 均有失败记录。最后一份确认子进程 stdout 提前到达 EOF，客户端报告 `SDK_CONNECTION_CLOSED`；不等同于宿主 Socket 的 `CONNECTION_CLOSED`。测试已新增限定错误码、管道状态和提前退出码诊断，断开后停止发送并等待退出事件。最新全通过不证明该问题已修复；整体稳定性仍未验收。早期 listener-7ebebc4d2a284227aa220e181fc348b0 的连续读取失败也保留。

在途工作补充（2026-10-28）：同一命令的两轮生命周期检查中，禁用前各保留一条空闲连接和一条半帧连接，两条均在接受后 1200ms 内关闭，早于原型的 1500ms 空闲截止；启用后合成链路恢复。证据 `.artifacts/listener-d7993eb287814f7290e7420d369efccb/result.json` 的 61 项通过。内存网关另有 15 项自动回归通过，新增取消信号、忽略取消时及时结束调用、来源注销、晚到失败处理和客户端撤销隔离测试。内存网关取消与 Zotero Socket 生命周期仍是两条测试路径，未验证真实提供者在宿主中的在途业务调用。

保留未解释失败：此前 `.artifacts/listener-b08e9aba888a4112bd327187c12a476f/result.json` 已通过禁用关闭在途连接，但首次 MCP 读取失败，同轮来源拒绝成功；脚本正确非零退出并清理。添加仅记录白名单错误码的诊断后，上述复测通过，不能据此认定间歇失败已修复。下一步统一提供者边界并继续定位该失败；当前不宣称启动/读取稳定性验收通过。

生命周期补充（2026-10-28）：运行 `scripts/probe-zotero.ps1 -ConnectorPort 24120 -Restart -Lifecycle`，在同一个隔离 profile 中完成两轮启动，每轮通过宿主 AddonManager 禁用/启用测试插件，再验证合成 MCP 链路及连接边界。证据 `.artifacts/listener-e53482e515ce447a8810fc84770918b8/result.json` 全部通过：禁用释放端口、启用产生新的就绪标记、读取/拒绝恢复、Connector ping 持续可用。独立驱动脚本 `scripts/lifecycle-driver.js` 只安装进本次生成的测试 profile，要求 syntheticOnly/lifecycle 双标记，固定目标测试插件，不增加远程管理接口。

`-Restart` 会在桥接停止后终止本次测试 profile 的 Zotero 进程，再用原 profile 重启；保留 profile/数据，仅清除两个测试就绪/停止标记。它验证的是进程终止后的恢复，不是 Zotero 正常退出、系统重启或在途请求恢复。两轮分别保留链路结果和日志，均检查无测试令牌。插件生命周期尚未覆盖卸载、升级及在途工作取消，不能宣称整体生命周期验收完成。

补充验证（2026-10-28）：`scripts/probe-zotero.ps1 -ConnectorPort 24120` 在隔离 profile 中开启独立端口的 Zotero Connector HTTP 服务，Local API 仍关闭。21 项检查通过，证据 `.artifacts/listener-4bfc79ae11cf4d549cab713f7e242aa4/result.json`；Connector ping 在桥接运行期间和停止后均返回 200。这里只验证服务端共存，没有测试浏览器扩展保存文献。

追加 `-Conflict` 时，由测试进程先占用桥接端口，再启动隔离 Zotero；5 项检查通过，证据 `.artifacts/listener-87c70cdfaf324e41b51ca41e901f48cf/result.json`。插件报告启动失败，原监听器归属不变，Connector 仍可响应。脚本仅释放自己创建的占用监听器。默认不传这些参数时继续关闭共享 HTTP 服务。相同 profile 重启、插件禁用/启用和长期稳定性仍待验证。

2026-10-28 新增 `plugin/socket-bootstrap.ts` 和 `src/socket-probe-client.ts`。宿主直接使用独立 nsIServerSocket，未修改共享 HTTP 模块。每连接一个 `ZMP1` + 4 字节大端长度 + UTF-8 JSON 帧；请求/响应上限 4096 字节、活动连接上限 8、接受起算固定 1500ms 总期限。长度检查在 JSON 解析前执行，分段发送不重置截止；浏览器 HTTP 格式直接关闭。原型限额不代表未来正文接口的产品容量。

证据 `.artifacts/listener-3547f6cf110745878f3c77ea1a404031/result.json`：19 项隔离检查通过，包括超大声明提前关闭、空闲/慢发送截止、连接上限、异常请求后恢复、分段帧、MCP 读取/拒绝及停止清理。此前一次新 profile 未触发插件 startup，重试后恢复，启动稳定性仍需后续验证。

仅把此方案提升为优先验证候选。普通 TCP 不提供服务端身份认证或加密，同账户拦截仍不在当前防护保证内；总时限依赖宿主事件循环，不能保证主线程阻塞时实时断开。尚未验证长期压力、重启冲突、共享 Connector 共存、完整提供者生命周期、生产配对和实际 Copilot。旧 HTTP 失败结论仍保留，不能将候选的局部成功视为整个阶段 A 通过。

设计与后续任务见 [设计方案](../DESIGN_PLAN.md)、[实施计划](../IMPLEMENTATION_PLAN.md) 和 [工作交接](../CODEX_HANDOFF.md)。参考项目未被复制进源码。

## 文档整理验证（2026-11-02）

本轮审查原有8份项目Markdown，对照当前live CLI、插件启动、两个来源、读取/写入授权、原生笔记保存、Socket、运行时和打包源码，并抽核阶段5/6最终证据索引。新增文档索引、集中验证记录、旧协议参考和冻结快照，形成12份文档；修正旧阶段待办、候选/产品入口混淆和安装指南中“所有CLI stdout均为MCP”的错误。没有修改源码、依赖或版本。

原README自阶段5/6起的证据章节搬至本文件，仅调整标题/导语、格式和链接目标，原有通过/失败/未测内容保留。整理前交接、计划、设计和契约完整原文保存在冻结快照，原始2026-10-26设计/上游审查正文也保留；冻结记录不因后续实现而重写为通过。

Validation: 2026-11-02仅Markdown范围：复用相邻Tracker已有checkDocumentation函数对本仓库根文件/doc执行标题、索引分类、冻结通知、本地路径和标题锚点检查；现行文档按本机既有Prettier检查。改前摘要核对确认源码/测试/脚本/配置/依赖未改，四份整理前全文及迁移运行记录的Markdown内容保留。复核原本地交付树和XPI/ZIP摘要，已有包未被本轮改写。检查结果保存在本机 `.artifacts/docs-review-20261102/result.json`；未运行不存在的本项目npm check:docs/check:records，仓库无HEAD亦无可用提交范围。没有重新运行历史业务回归、原生或日常库验收，没有重建安装包、提交、推送或发布；这些不计为本轮新增通过。初查发现两处失效标题锚点，修正后复查。

## GitHub初始源码提交准备（2026-11-02）

用户授权创建 `wangshang-one/zotero-mcp-server`，暂时保持私有。原创源码/文档选择AGPL-3.0-or-later，新增LICENSE、NOTICE、第三方依赖/借鉴说明和17个锁定npm包的18份原始许可/附带声明；package及lock仅新增许可元数据，版本保持0.0.0，依赖版本/完整性未改。源码仓库不上传node_modules、dist、.artifacts、本机凭据/profile、XPI/ZIP或宿主运行时；原验收目录链接在现行文档中改为明确的本机路径，冻结快照保留历史正文。

Validation: 2026-11-02 Windows/Node24.19.0，三套TypeScript类型检查通过，npm test包含三套构建及普通回归288/288通过。首次在沙箱中执行因Node测试runner的spawn EPERM失败，随后允许已有本地测试子进程后完整重跑通过，保留两次日志于本机 `.artifacts/publish-prep-20261102/`。普通回归不运行Zotero或读取系统凭据，本轮未重跑原生、VS Code、日常库或断电验收。项目许可文本与Tracker既有AGPLv3文本逐字一致；依赖许可文件与已安装锁定包逐字核对，SDK过渡说明及TypeScript的完整第三方声明未删改。提交范围、格式/链接和敏感模式检查在本机 `publication-check.json` 记录，原始日志和运行profile不提交。MCP仓库在本轮开始时没有HEAD、远程或check:records脚本，初始提交按完整暂存文件清单人工审查，不能伪称运行不存在的提交范围检查。

本次只推送MCP源码，不提交相邻Tracker工作树；Tracker来源要求包含tracker.read.api.v1的配套构建，发布的旧0.20.1不能据此推断具有该API。既有本地包与原manifest未重建，新增项目许可尚未纳入旧package-local输出，不将其标成可公开发行的安装包。远程创建/推送及最终HEAD结果在完成后追加。

暂存复查补充：Git自动换行会改变部分许可原文字节，因此新增.gitattributes对LICENSE、licenses和冻结正文关闭文本归一化，并保持普通源码使用LF；这些原文按哈希核对而不自动修剪空白。仅清理src/live-cli.ts一处行尾空格，重新build通过且编译后live-cli.js与288项通过时的输出逐字节相同，复用该普通回归；不改变运行行为。最终全暂存diff空白检查、许可完整性、文档链接及敏感模式检查通过后才创建初始提交。

交付补充：初始源码提交 `cabf3ec076e8a4e97e7423204570b6239bbe113f` 已推送至 `https://github.com/wangshang-one/zotero-mcp-server`。GitHub API确认isPrivate=true、默认分支main，git ls-remote确认远程main与该初始提交一致；已设置origin/main跟踪。提交包含251个文件，完整暂存diff空白检查通过，许可/冻结记录的暂存blob与本机原文件字节一致，173处现行本地链接/锚点有效，敏感模式扫描无命中。没有GitHub Release、tag、npm发布或二进制上传，没有提交相邻Tracker改动。此交付记录和交接刷新作为后续纯文档提交，同样推送到私有main；最终本地/远程HEAD由收尾核对，不把新增文档提交当作新业务验收。

## 系统审查计划编制（2026-11-02）

在IMPLEMENTATION_PLAN中加入八轮系统审查顺序、每轮修复/验证步骤及完成范围，交接下一步更新为第1轮工程基线与产品入口。基线为main/c840c18，开始时工作区干净。本轮仅规划，未执行模块源码审查或修复，没有把既有测试或已知待办记作新审查结论。

Validation: 本轮仅修改实施计划、交接和本验证记录三份Markdown；完成格式、文档结构/索引、本地链接/锚点及git diff空白检查，检查结果保存在本机 `.artifacts/system-review-plan-20261102/result.json`。未改源码/依赖/版本，未运行build、业务测试或原生探针，未改安装包，未提交或推送。后续实际审查按计划逐轮记录其确切基线和验证范围。

## 系统审查执行（2026-11-02）

按八轮计划审查现有产品，基线为main/`c840c1832d679667454444003c9a93c126583b3e`；执行开始时保留计划、交接和本记录三份既有修改。没有改版本、依赖、协议/schema编号或相邻Tracker源码，没有连接日常库/账号；该次审查结束时尚未提交或推送，后续私有交付见本节末尾。本机证据统一在 `.artifacts/system-review-20261102/`，不随Git克隆提供。

| 轮次        | 已核对范围与发现                                                                                                                                                            | 修复及适用验证                                                                                                                                                                                                                                                        |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 工程入口  | 核对Node基线、三套编译配置、live CLI和产品/合成隔离。实际bootstrap在目录IO或偏好页注册期间停止，晚到工作仍可能创建来源/发布设置；构造失败泄漏已订阅来源，关闭失败跳过清理。 | 每次启动独占资源，立即限制访问、等待在途初始化再清理；替换启动串行退场。保持startup同步返回，避免等待Zotero自身初始化。直接执行产品JS的5项VM回归修复前0/5、修复后5/5。                                                                                                |
| 2 授权/凭据 | 核对配对领取/激活、权限绑定、服务意愿、范围存储、客户端租约和ZMC1/ZMC2凭据边界。共享读取authority只await save，未确认落盘就接受新状态。                                     | save后load、同实例/schema校验并比较完整内容；不一致即撤回权限、锁定resume。首批6项回归修复前5失败/1通过，修复后全通过；另补实际schema5宿主拒绝未确认激活的用例，共7项。测试包含保存丢失、已写入但读回失败、缺失/无效/内容分歧、策略缩减和对象字段重排。               |
| 3 通信/网关 | 沿bridge.hello/call、Socket双端和共享调度核对实例/版本/能力、4KiB输入/256KiB输出、8连接/11s期限、来源/客户端并发、取消占位及游标绑定/失效。                                 | 未发现需要修改的问题；复用本轮完整普通回归中的协议、路由、Socket、共享网关和游标测试。审查不构成同账户恶意进程隔离或同步阻塞可抢占保证。                                                                                                                              |
| 4 Library   | 核对选库与稳定身份交集、查询规范化、过滤/计数/排序、回收站父链、子项投影、精确索引文件和宿主PDF页选择。                                                                     | 未发现需要修改的问题；本轮普通回归覆盖隐藏内容拒绝、编号复用、文件变化、预算和错误状态。原生组合只覆盖其生成库功能；独立PDF探针沿用先前证据，本轮未重跑，不把组合运行当作全部PDF模式重验。                                                                            |
| 5 Tracker   | 核对中心固定AddonManager owner/当前API关联、订阅和同步撤回、两加载顺序；源端API、Facade、内存快照、被动监控、缓存修订及引用方向。                                           | 未改Tracker工作树。现有源端离线脚本加独立MCP契约联测43/43通过，证据 `.scaffold/baselines/tracker-read-f375b23280b44b5b83138646f39340a4` 位于Tracker仓库。实际产品XPI仍只验证新存储/空快照，不推及填充生产缓存或历史迁移。                                             |
| 6 笔记      | 核对输入/预览冻结、新连接写入批准、每操作原生确认、executing读回、Item事务中的版本/正文复核、结果丢失和同ID终态。                                                           | 未发现需要修改的问题；本轮普通回归覆盖未知结果跨重启不重试、取消不假装回滚、HTML转义和创建key加载顺序，原生组合覆盖生成笔记创建/编辑/冲突/拒绝。没有增加写入能力或业务元数据标记。                                                                                    |
| 7 UI/CLI    | 核对可信设置状态、默认取消确认、双语Fluent、CLI配对/恢复/forget及固定错误映射。设置Chrome注册在try外，失败遗留映射；一个卸载器异常会阻断后续资源释放。                      | 注册资源纳入统一幂等清理，每步独立清理，校验设置入口归属并拒绝已销毁入口attach。直接执行实际设置JS的2项回归修复前0/2、修复后2/2；没有调整布局/控件/文案。                                                                                                             |
| 8 打包/组合 | 已有包缺少项目LICENSE/NOTICE、第三方声明和对应源码，README打包命令在当前执行策略下被拒绝。                                                                                  | 新包根/bridge/XPI保留声明和18份第三方原文，audit/source保存源码/测试/脚本/锁文件/文档，源目录限定文件类型且拒绝链接。ZIP同步复制，核验器检查licenses精确树并兼容旧包清单。README使用仅当前PowerShell进程的执行策略参数。实际新包、许可/源码逐字节和篡改拒绝检查通过。 |

Validation: Windows、独立Node24.19.0，三套build与完整普通回归302/302通过（原288项加14项），日志 `full-test-final.log`。普通回归不启动Zotero或访问系统凭据；需要runner创建已有本地测试子进程时在允许该操作后执行。新增针对性用例先运行在原实现上确认失败，再修复；字段顺序容忍用例原先即通过。Tracker源端43项是独立计数，不与302项合并。类型、语法和文档收尾检查及本轮清单由本机 `result.json` 记录；本项目无npm check:docs/check:records，不声称执行过这些脚本。

新本地开发包 `.artifacts/local-delivery-6cdcc71c6adc4bb69f61bedec49dd572` 共1227个清单文件、15880101字节。manifest SHA256为 `a89cb34cdd4123b1c68ac9a6aca300afeda668bcea6c366fb455b5961ae07607`，XPI为 `44fee44d687b2d7f6285ac51012daaa2bf877746e92869a79c5dd21a693e7f81`，ZIP为 `e2840311b1b808f0c626a221cf1a72898cbb4bc797e895ef030ccfc2df5712ed`。保存于 `package-final.json`；离线核验通过，`package-check.json`含333项许可/源码字节与篡改拒绝检查。包内文档为打包时副本，随后的审查收尾记录仅在源码文档追加；运行源码与本轮受测代码一致，旧包和原manifest不改写。新增源码白名单初次遗漏既有cjs驱动而拒绝打包，核实后加入；未将拒绝记为通过。初次README旧命令被系统执行策略拒绝，使用进程参数后成功，不更改系统策略。

英文原生组合证据 `.artifacts/live-native-c1706e42092947c39ea13b353a27abc1`：外层9/9、打包CLI两轮18/18与11/11、原生驱动17/17与3/3、隔离VS Code1.143.1的5/5通过；包含12工具、配对、读写确认、来源卸载/重载、进程重启、暂停、撤销及精确凭据删除/确认不存在。诊断扫描130个自有文件、两个测试凭据样本无泄漏，探针确认所属宿主进程释放。没有向模型发送请求或测试信任提示，不把编辑器自动调用记作Copilot人工验收。生成1200篇文献24页全部返回，耗时约8.08s，响应最大10008字节；RSS样本不是峰值或硬内存上界。

同一最终包的简体中文组合证据 `.artifacts/live-native-45222625f50a49b3ac1b052a27a58c64` 也通过：外层9/9、CLI18/18与11/11、原生驱动17/17与3/3、编辑器5/5；131个自有诊断文件、两个测试凭据样本无泄漏，精确凭据及所属进程清理检查通过。两种语言均未修改布局或翻译文本，不把生成环境检查扩大为真实读屏或模型信任流程。ZIP的1227个清单文件和XPI的60个文件逐项比对归档字节与manifest均通过，篡改测试仅使用独立复制件。打包时218个源码/测试/插件/构建输入与收尾工作树逐字节相同；仅文档追加收尾结果。

配套Tracker仍使用单独规定目录的 `citation-tracker_11010728.xpi`，SHA256 `a11d70edc287c285db319681e1f677c03ae39745ae90164a627c32b698c744cc`，没有重新导出或改其版本。此前仅bootstrap修复后的中间包/英文探针也通过，证据 `package.json` 与 `.artifacts/live-native-70fe950cc2b0448c9ae1641c5719619e`；它不含后续授权、设置和打包修复，最终结论仅适用于上列新包。

本轮完成现有功能首遍静态审查与上述适用回归，不证明无缺陷或公开发行就绪。日常库/账号、填充生产缓存/历史迁移、网络监控、真实双设备、跨平台/用户、真实断电/OS重启、干净机器安装、真实读屏、完整Copilot人工信任流程和长期压力保留未测；独立PDF原生验收的旧范围不扩大。所有生成profile和本机证据继续被Git忽略。

私有交付补充：用户要求继续完成后续工作后，17个已审查文件提交为 `00976ec116151b6a498a7ea753eadc951b70acce`，已推送到 `wangshang-one/zotero-mcp-server` 的main。推送前后均核对仓库isPrivate=true、默认分支main，远端从原基线快进到该修复提交；不强推、不改版本、不发布tag/Release/npm或上传XPI/ZIP。本次交接及交付记录另作纯文档提交同步，最新HEAD以最终Git核对为准。相邻Tracker工作树保持原有修改，没有随本次提交。

Validation: 私有交付前再次匹配218个已验证源码/构建输入，复用上述302项普通回归、43项源端及双语组合证据，没有重新声称运行这些测试。对254个源码文件做路径/大小/链接和敏感模式检查，17个锁定依赖与18份原文核对通过；package/lock、项目许可与冻结记录保持原字节。完整暂存清单恰为17个预期文件，暂存内容仅按既有.gitattributes将普通文本CRLF归一为LF，无额外内容差异，git diff --cached --check及13份文档格式/170处本地链接检查通过。证据 `.artifacts/review-submit-20261102/` 记录核对、提交和推送结果；本轮仅交付已有修复，不把许可清单核对称作完整供应链审计，也不把未签名本地包称为正式发行。

## 工作区结构与归属梳理（2026-11-02）

基线main/`4001fa38238c01e3d871f9658be1a00efd951e44`，开始时MCP工作树干净。盘点254个受控文件：根17、doc4、licenses19、native1、plugin17、scripts46、shared38、src34、tests78；排除被Git忽略的输出、依赖、缓存和本机证据。按实际编译后导入而非文件名前缀分析Node产品入口和宿主打包入口，新增WORKSPACE_LAYOUT说明目录、输入/产物、文件系列归属、脚本/测试执行方式、外部仓库和生成目录边界，加入文档索引并更新README/设计/交接。根目录入口和冻结正文保留路径，未搬移源目录、删除保留代码、清理缓存或更改用户安装。

发现产品Node通过src/pairing、src/gateway及socket-probe-client三个合成适配器取得错误类型和通用传输，令宿主/试验模块进入产品客户端导入链。将PairingError移至shared/pairing-error.sys.mts，pairing-core保留同一类型的转发导出；将frame和socketFrameRequest原函数体移至src/socket-transport.ts，旧探针保留导出与专用socketRequest。产品及独立Tracker客户端改为直接依赖基础模块。没有改帧、限额、状态机、错误码、协议或凭据路径，也没有改版本/依赖。

Validation: 新增workspace-boundaries.test沿实际编译产物递归导入，旧结构下失败，调整后通过；产品Node图由30降为24个模块，三个合成适配器均不再加载，共享宿主图新增错误模块后为28个。这些图只计本仓库静态运行期模块，不含npm依赖、类型或直接复制的UI资源。三套TypeScript类型检查、build及完整普通回归303/303通过，定向Socket/授权/边界11/11通过；完整测试需要Node runner启动已有本地子进程时在允许该操作后运行。普通回归未启动Zotero或读取系统凭据。盘点与日志在本机 `.artifacts/workspace-layout-20261102/`，不把前轮组合证据计作本轮重新通过。

新验证包 `.artifacts/local-delivery-e8a6a2eedaeb474ebfb109b3afdfb452`，清单1226文件、15852361字节；manifest SHA256为 `df58025ae163427ec2d6acce2fbbfc7ed79a694029c557ea5cd71eb6cfa9d8ff`，XPI为 `e344cc5143f1d6f29c17dc16c1d6fc6b5c1ed54890b293780e5e72fb370fcc72`，ZIP为 `5595d6688de6f0afde06c12184c6e3d2131af527beb671d66be7ea20c212c04a`。离线核验通过。新公共模块分别进入bridge/addon，三个合成适配器从bridge运行图移除；完整audit/source仍保留本项目旧协议源码，不将“运行图缩减”说成“整包删除旧源码”。包内文档是打包时副本；打包后仅加强边界测试的动态导入检查及追加收尾文档，产品运行输入与新包逐字节一致。

本轮英文实际产品组合证据 `.artifacts/live-native-33e7fa41eab44fa391cf5e78085648b9`：外层9/9、两轮CLI18/18与11/11、宿主驱动17/17与3/3、VS Code5/5通过，包含配对、来源、笔记与重启/撤销；131个自有诊断文件、两个测试凭据样本无泄漏，精确凭据删除/不存在与所属宿主进程释放检查通过。未改UI/翻译，未重跑中文或独立PDF专项，不把旧证据记作本轮新通过；没有发送模型请求或验证人工信任提示。仍使用既有Tracker测试XPI，未改源端或重新导出。

`result.json`记录173项模块归属、包输入、函数体一致、错误构造器身份、未变资源/许可/版本、旧包摘要及原生报告核对，全部通过。原已验包保持原manifest/XPI/ZIP字节，没有替换用户日常安装。14份项目文档执行格式、索引/标题和本地链接检查；本项目仍没有npm check:docs/check:records，不伪称运行相邻仓库的完整检查脚本。

当前遵循私有本机使用范围，数字签名、干净机器安装和完整发行升级检查暂缓；未将这些标记为通过。相邻Tracker、外部参考仓库及历史交付没有改变，本轮尚未提交、推送或公开发行。

结构复核补充：依据真实入口、打包图、编译输出、旧导出调用者和工具副作用复查修改方案，未发现需要继续拆目录或调整产品运行代码的问题。保留两项公共基础提取及兼容转发：通用传输与错误类型确有两类调用者，旧探针导出仍被现有测试/驱动调用；带probe名称的字段验证器仍被真实契约复用，不能按名称删除。模块数减少仅证明导入范围变化，不作为性能提升或权限隔离的证据。

确认一处工具归属说明不准确：review-live-resources.mjs实际会扫描全部live-native生成会话、按记录检查/删除精确测试凭据，并覆盖phase56-20261101/credential-review.json；将其归入当前产品组合验收容易把历史清理工具当成普通检查。现已移入固定阶段工具组，明确副作用及不应在生成会话运行中调用，当前run由对应产品探针管理。没有执行该清理脚本或改写旧阶段报告；没有为了文档分组新增一套清理框架。另将glob文件模式改用代码标记，并让分发暂缓状态只引用实施计划。

Validation: 此次复核只改工作区说明、交接和本记录三份Markdown。匹配上轮盘点的非Markdown文件哈希，确认源码/测试/脚本/配置/许可未变，复用其303项普通回归及英文原生/编辑器结果；本次仅新增文档格式、索引/链接和差异检查，不重跑build或业务/原生测试，不重新打包。复核证据在本机 `.artifacts/workspace-recheck-20261102/`，不覆盖上轮原始检查报告。

## 测试模块审查（2026-11-02）

基线仍为main/`4001fa38238c01e3d871f9658be1a00efd951e44`，保留前轮工作区梳理/结构复核的既有修改。按普通回归、共用夹具、子进程和显式探针盘点tests，再核对调用关系、同层重复断言、异步等待及实际产品边界；不以文件数量设删减目标，也不扩成新一轮产品功能审查。本机证据 `.artifacts/test-review-20261102/` 保存修改前快照、清单、迁移对应、日志和收尾核对。

原79个文件包含42个普通回归入口及37个辅助文件。probe-candidate-package、probe-candidate-state、probe-client-repair、probe-credential-helper、probe-credentials和probe-pairing虽无代码调用者，但仍有记录中的显式操作入口，不能认作废弃孤儿；本轮不执行这些探针。共用状态机、协议/持久化边界和组合层的类似拒绝测试有不同责任，保留；runtime等小suite也不因用例少而并入无关模块。没有发现足以整文件删除的依据。

| 确认的问题                                                           | 处理                                                                                                                                                                     |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| note-mutation混入端口、Library容量、CLI、凭据帧及状态目录测试        | 端口用例归socket-client；10000/10001目录容量归library-read；CLI/目录归live-workspace；帧命名空间断言并入credential-helper既有wire用例。笔记suite只保留笔记及其授权组合。 |
| Library的10001项目录拒绝断言重复                                     | 删除仅模拟10001 ID的重复分支，保留生成10000项成功、增加到10001项拒绝且不读文件的完整边界；独立行字节预算拒绝继续保留。                                                   |
| 产品startup同步返回，测试却await其返回值并固定等待60轮微任务         | 成功等待ready通知，失败等待alert；中途停止等待shutdown完成，沿用现有3秒测试上限。                                                                                        |
| 既有Socket测试只验证旧包装器4KiB响应上限，未直接覆盖产品配置的256KiB | 新增完整256KiB帧成功及256KiB+1声明在正文到达前拒绝两项；不增加其他负面组合矩阵。                                                                                         |

整理后为80个文件：43个普通回归入口、37个辅助文件；增加live-workspace是为了明确产品状态职责，没有仅为降低数量强行合并文件。原端口、目录容量、状态目录用例迁移后正文一致；原CLI拒绝与帧命名空间断言保留，CLI明确检查CLI_USAGE。除两个新Socket用例外，没有增加普通回归数量。

Validation: Windows、独立Node24.19.0，build、三套TypeScript类型检查、完整普通回归305/305通过。初次定向运行49/51通过，两项模拟Node子进程测试因沙箱spawn EPERM失败；允许启动已有测试子进程后，完整npm test全部通过。保留初次失败日志，不把环境限制写成产品缺陷。普通回归没有启动Zotero、原生凭据助手或访问系统凭据；历史资源清理脚本没有执行。

本轮仅改六个测试文件及交接、工作区说明、本记录；164个非测试/非Markdown输入与前轮盘点哈希一致，覆盖运行源码、插件资源、脚本、配置、依赖与许可。收尾result.json的331项核对通过，包含迁移正文一致、无关测试/辅助文件未变及显式手动入口依据。没有重新打包或重跑原生/编辑器验收，上轮已验包及其报告保持原字节，不把其audit/source称为包含本轮测试的完整源码副本。14份文档完成格式、结构/索引、本地链接及git diff空白检查；本项目仍没有npm check:docs/check:records。本轮未提交、推送、发布或改用户安装，相邻Tracker及参考仓库未改。

## 文档模块与架构审查（2026-11-02）

基线仍为main/`4001fa38238c01e3d871f9658be1a00efd951e44`，保留前轮结构、测试与文档的未提交修改。本轮审查14份项目Markdown的读者/维护责任、导航、历史性质及关键说明与实际入口的一致性；不扩成新一轮业务实现审查。修改前快照与检查在本机 `.artifacts/docs-architecture-review-20261102/`，不覆盖先前文档整理证据。

| 确认的问题                                                                                  | 修改                                                                                                                   |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 交接重复列多轮发现、旧包路径/摘要；“本次修复推送后再次核对”无法区分历史交付与当前未提交工作 | 精简为当前状态、最近源码验证、最近已验包及本轮文档检查入口；精确包输入/摘要留在原验证章节，明确本轮未重新核对远端。    |
| 验证记录开头把阶段5/6包称为最终交付，后续修复、结构及测试记录却在后文                       | 开头说明每节结论绑定当次输入，新增短导航，区分产品验收、保留试验和后续维护；原业务记录、哈希、失败和未测范围保持。     |
| 旧协议参考有16处链接仍显示README，实际目标为VALIDATION_RECORDS                              | 仅修正显示名称为验证记录，保持原目标与正文语义。                                                                       |
| 八轮系统审查表仍用逐轮执行、本轮计划等措辞，容易重复启动已完成的整套维护                    | 保留可复用的模块划分，链接首次执行记录，明确按影响选用；没有新证据时收尾，不从表格推导新任务或交付授权。               |
| “单一维护位置”未说明必要摘要与冗余正文的区别                                                | 在既有索引补充：概览和安装指南可保留完成任务所需摘要；同读者、同责任的重复正文才考虑合并。交接不累积包摘要或逐轮经过。 |

保留现有文件及路径，没有整文件合并、删除或新增文档。设计说明架构与取舍，契约定义精确字段/边界，实施计划维护阶段规格，安装指南服务实际操作，工作区说明维护文件归属，不能仅因主题相似合为一份。旧协议参考仍服务保留源码/回归；三份冻结文档保存历史决策和原检查点，不清除或格式化其正文。LICENSE/NOTICE、第三方声明及上游许可继续独立维护。验证记录虽长，但本轮补导航即可解决查找问题，不拆成每轮一份报告或重排历史正文。

静态核对package脚本、live-cli命令参数、bridge版本/必需能力、Library/笔记主要限额及package-local的文档复制规则；未发现需要修改现行契约或安装步骤的依据。源码文档、包内audit/source和LOCAL-INSTALL副本按各自输入解释，本轮文档不就地替换旧包内容。

Validation: 纯Markdown修改，245个非项目文档输入及三份冻结文档与本轮开始快照逐字节相同；既有源码和测试修改保持原样。检查现行格式、标题/索引、本地文件/锚点、旧协议16处显示名替换及原验证正文保留，git diff空白检查通过；具体清单与结果见本机before.json、docs.json和result.json。本轮复用测试审查的305项普通回归及三套类型/build结果，没有重跑业务或原生测试、重新打包、执行历史清理、读取凭据/日常库或改相邻仓库。未提交、推送、发布或更改用户安装。

## 审查修改私有交付（2026-11-03）

用户授权提交并推送前述工作区、测试和文档审查修改，起点为main/`4001fa38238c01e3d871f9658be1a00efd951e44`。范围为24个文件，含通用帧传输/配对错误基础提取、产品导入边界、测试归属/异步等待/响应上限及文档结构与导航；不包含相邻Tracker工作树、参考仓库、本机证据、二进制或用户配置。项目版本、依赖、协议和许可不变，不发布tag、Release、npm或安装包。

提交前通过现有本机Git/gh认证核对`wangshang-one/zotero-mcp-server`为isPrivate=true、默认分支main，远端main与起点一致。匹配259个源码树文件与适用的审查快照，245个非项目文档输入未变，复用305项完整普通回归、三套类型检查/build及原适用原生范围，不将其记为本次重跑；本轮只更新交接和交付记录。受控路径、文件类型/大小、链接及常见敏感密钥模式检查通过，许可原文和冻结记录保持原字节。本机检查与实际提交/推送结果保存在 `.artifacts/review-push-20261103/`，后续交付结果在本节追加。

实际交付：24个预期文件提交为`d1a8ed2be409d50fc2dab5081776757a7f13219b`，已正常推送至origin/main，远端从起点快进到该提交；推送后再次核对isPrivate=true、默认分支main及远端提交一致。暂存逐项匹配已审查工作文件，普通文本仅按既有.gitattributes归一为LF，无额外内容变化，完整暂存差异空白检查通过。14份文档适用格式/索引/本地链接检查通过；没有重跑业务或原生测试，也未改变先前通过范围。

本段与交接刷新另作纯文档提交同步，不将其视为新产品验收；最新本地/远端HEAD和工作树状态以本机收尾核对为准。相邻Tracker及参考仓库保留原状态；未强推、改版本、发布tag/Release/npm或上传二进制，用户安装不变。

## 本地插件导出（2026-11-10）

用户要求日期命名、固定安装目录并清理本次旧导出记录。以`f36b9ac9566fbfa7b9d085ba74597feb9712ce37`及本轮未提交修改为输入：package-local.ps1将安装文件复制并核验到`.scaffold/build/zotero_mcp_server_yyyyMMddHHmm.xpi`，本地年月日时分、24小时制补零、不含版本；同分钟重复导出替换同名安装文件。完整交付、bridge、源码和manifest仍在内部`.artifacts/local-delivery-*`，默认不生成ZIP，`-IncludeZip`才另生成完整压缩包。结果JSON的xpiPath指向固定安装目录，deliveryXpiPath指向内部原件；旧交付的探针文件名选择兼容保留，多个候选拒绝。

仅合并本次对话新增的两段重复导出记录，清理本次已被替代的三个交付目录及两个临时检查目录；更早的产品/原生验收记录、运行时、生成profile和用户配置不在清理范围。项目/插件版本仍为0.0.0，未改产品运行源码、依赖或协议，未安装、配对、访问日常库/账号、提交、推送或公开发行。当前包内audit/source是收尾追加验证结果前的快照。

当前安装文件为`.scaffold/build/zotero_mcp_server_202611101635.xpi`，142943字节，SHA256为`26deac260ee1ccf57a09c22abe15dc66907a16a8a5dbb576c8108256cedf94c1`。内部交付`.artifacts/local-delivery-bfab21087bff44e8baaf181a37010b29`保存1227个清单文件、15875995字节，manifest SHA256为`fcbd4d519d31668b87075d4d9933ce84b15d03dc508c8ac9a48f022b1b221182`；默认没有ZIP。唯一安装导出目录当前只保留此XPI。

Validation: 独立Node24.19.0下重新通过三套类型检查、build与完整普通回归305/305；原生助手源码未改，复用同日编译产物。PowerShell打包脚本语法、固定路径和日期名检查、默认无ZIP、verify-local.mjs完整交付清单、安装副本与内部原件SHA256一致，以及XPI的61项路径/数量/内容核对全部通过。此前首次回归曾因沙箱spawn EPERM受阻，允许测试子进程后通过；其旧临时日志按用户要求清理，不将环境限制改记为产品缺陷。当前默认导出与清理证据保存在`.scaffold/logs/local-export-20261110/`；本次未重跑可选ZIP或原生/编辑器组合验收。

清理前逐一确认五个确切目录位于本仓库`.artifacts/`内且无重解析点，删除后复核均不存在；cleanup.json保存清理清单。文档中的重复本轮记录合并为本节，更早的验证正文保持原样。

## 文档与集成方向记录（2026-11-10）

用户要求先更新并提交文档。本轮整理本次尚未提交的导出说明，并新增[科研应用集成方向](SCIENTIFIC_APP_INTEGRATION_PLAN.md)，记录用户已有自研仪器应用、独立专业模块、Zotero数据源和共同基础的讨论；应用源码尚未取得，所有具体集成方案保持待评估。安装指南补充本机stdio、回环Socket与同机运行边界，区分标准支持网络传输与本项目未实现远程能力。文档索引将新文件归入方案，实施计划与交接同步下一步。

本地提交范围仅为Markdown文档；`.gitignore`及两个导出/探针PowerShell脚本保持原本地修改且不暂存。前节导出流程及305项回归属于此前已记录的工作区验证，本次不将它们记作重跑或已提交代码的验证，也不将该导出包称为包含新方案文档。版本、依赖、安装XPI和原始交付摘要保持不变，未访问现有仪器应用、日常库或系统凭据，未安排推送或发布。

Validation: 本次8份Markdown完成单一H1、代码围栏、UTF-8/换行、本地文件与标题锚点检查，151个本地链接通过；新方案在索引中单独归类，差异空白检查通过。非Markdown受控输入与本轮检查快照逐项核对，安装XPI SHA256仍与前节一致；未重跑生产build、普通测试或原生探针。检查与输入快照保存在本机`.scaffold/logs/docs-integration-20261110/`。

后续交付：用户另行授权推送。核对wangshang-one/zotero-mcp-server为私有仓库、默认分支main，远端起点为`f36b9ac`；8份文档提交`fef9c768341707cfa5cf4a871a6dccc747a679b8`已正常推送到origin/main，ls-remote复核一致。未提交的`.gitignore`和两个PowerShell脚本未进入推送。本段与交接交付状态另作纯文档收尾同步，复用上段未受影响的链接/结构检查并核对暂存差异空白；没有代码、包、版本、tag或Release变更。

## 导出源码同步与换机说明（2026-11-10）

用户需要在新电脑继续项目，本轮从`7192629`将此前保留的三个导出相关修改纳入源码交付：忽略.scaffold、固定目录/日期命名XPI与按需ZIP、原生探针选择新旧唯一文件名。README补充克隆后的环境准备、重新构建和重新配对边界，交接撤销三个文件仍待提交的当前状态。目标为正常提交并推送到私有origin/main；不包含XPI、日志、原生二进制、凭据、Zotero profile或其他本机状态。版本和依赖不变，未发布安装包。

Validation: 三个源码/配置文件与本机docs-integration-20261110/non-markdown.json中记录的已验证输入逐字节一致，复用[本地插件导出](#本地插件导出2026-11-10)的三套类型检查、build、305/305普通回归和默认导出/XPI核验；本次不记作重跑。重新检查文档链接/结构、PowerShell语法和提交范围，安装XPI摘要保持不变。没有重新打包或执行原生探针，新电脑和干净机器验收仍未运行。

## 与Tracker统一导出命名2026-11-10

按用户要求，当前导出改为 `.scaffold/build/zotero-mcp-server_MMDDHHmm.xpi`，
与 Tracker 的项目名、连字符和月日时分规则一致。同步打包脚本、安装说明及原生
探针识别；冻结交付旧文件名仍可被明确指定的探针识别，没有修改产品运行逻辑或版本。

本轮 Node 24.19.0：三套 typecheck、build、305/305 Node 回归、原生助手编译与
XPI ZIP/manifest 检查通过。初次默认 TEMP 的短路径导致4项路径校验失败；项目内
TEMP重跑304/305，剩余用例要求源码外目录。改用系统 TEMP 的规范长路径后305/305。
未放宽校验或修改测试。原生助手首次因子进程模块路径缺失 Get-FileHash 失败；仅本次
进程使用 Windows PowerShell 标准模块目录后构建成功。没有修改持久环境变量。

安装包：`.scaffold/build/zotero-mcp-server_11101750.xpi`。
SHA256：`a453635d44c163a8501b52979908f99a3d65501d6365e1c208ec9b938d6324e4`。
完整内部交付及bridge：`.artifacts/local-delivery-a51748950dc84e149d9c0e68bc7bb1db/`。
测试日志保留在 `.artifacts/export-test.log`、`export-test-canonical.log` 和
`export-test-final.log`，导出结果为 `.artifacts/export-result.json`。
未启动用户Zotero、安装插件、配对、读取凭据或进行原生/真实库验收；未提交或推送。

## 构建环境规范化修复2026-11-10

测试夹具对系统临时父目录调用 realpath，创建/清理复用该路径；运行时规范路径检查
不变。构建明确选择Windows PowerShell，按PSHOME导入Management/Utility模块，不覆盖
模块环境。新增Node入口验证.node-version所指定的最低版本及同一major、编译器和工具，
以当前Node执行typecheck/build，串联原生助手和导出，任何失败均停止后续步骤。

默认TEMP（含Windows短路径）、默认PSModulePath下三套类型检查及306/306测试通过；
新增真实PowerShell空模块路径回归，不编译助手、不接触凭据。日志为
`.artifacts/tooling-regression-final.log`。单命令导出在未覆盖环境下通过，日志为
`.artifacts/tooling-export-final.log`。前次原始路径失败记录保留，不放宽保护逻辑。

新XPI：`.scaffold/build/zotero-mcp-server_11101758.xpi`，SHA256
`5967584cc04c88889d5fffe062737a516200517ffc307d5b736c02509f2468c3`。
交付：`.artifacts/local-delivery-51205ca747624d1b98cdbaadd8ba7f9e`，manifest SHA256
`cfaf478b9ec3e0158cb9a25acbf954f811d81057d37aafb032904305fc5eaedb`。
未安装到用户Zotero，未配对或进行原生/真实库验收，版本与依赖不变。
