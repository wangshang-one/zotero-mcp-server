# 工作区结构与文件归属

本文件回答“文件放在哪里、由哪一层负责、修改时需要联动哪里”。产品行为由[设计方案](../DESIGN_PLAN.md)维护，字段与版本由[接口契约](../PROVIDER_CONTRACT.md)维护，运行结果由[验证记录](VALIDATION_RECORDS.md)维护。目录名不是运行权限：是否进入产品取决于实际导入链和打包白名单。

## 顶层布局

```text
zotero-mcp-server/
├── src/          Node程序、MCP工具、客户端与本机凭据适配
├── shared/       共用契约/错误，以及Zotero宿主授权、网关、来源和设置逻辑
├── plugin/       Zotero启动入口、manifest、原生UI资源与双语Fluent
├── native/       Windows凭据助手的C#源代码
├── tests/        普通回归、夹具、子进程和隔离探针客户端
├── scripts/      构建/打包、原生探针、驱动与证据整理
├── doc/          文档索引、工作区说明、协议参考、验证和冻结记录
├── licenses/     锁定依赖清单及上游许可原文
├── 根目录文档    使用/开发入口、当前设计、契约、计划、交接与许可
├── dist/         本机构建输出，Git忽略
├── node_modules/ 本机安装依赖，Git忽略
├── .npm-cache/   本机npm缓存，Git忽略
├── .scaffold/   用户安装导出build及本地检查日志，Git忽略
└── .artifacts/   本机证据、生成profile、开发交付及独立Node运行时，Git忽略
```

`src`与`shared`按运行职责划分。工具名称相同的Node文件和宿主文件不是重复实现：Node负责标准MCP和客户端校验，宿主负责当前授权、业务读取与原生确认。Zotero中不加载Node或MCP SDK。

## 产品入口与构建产物

| 输入/入口                                                                     | 运行环境与职责                                       | 产物/联动                                                                          |
| ----------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [src/live-cli.ts](../src/live-cli.ts)                                         | Node产品CLI；pair/recover/doctor/config/serve/forget | 根tsconfig编译到dist/src/live-cli.js；配置助手和离线bridge使用它                   |
| [plugin/live-bootstrap.js](../plugin/live-bootstrap.js)                       | Zotero产品生命周期、持久端口和宿主组合               | 直接复制为XPI的bootstrap.js，不由两个插件tsconfig编译                              |
| [plugin/live-settings.sys.mjs](../plugin/live-settings.sys.mjs)               | 产品偏好页/Chrome资源注册与销毁                      | 直接复制到XPI；调用shared/settings-ui的编译产物                                    |
| [plugin/live-manifest.json](../plugin/live-manifest.json)                     | 产品插件身份和宿主版本                               | 打包后命名为addon/manifest.json                                                    |
| [native/windows-credential-helper.cs](../native/windows-credential-helper.cs) | 独立Windows凭据助手源码                              | build:credentials生成dist/native的exe及源码/二进制哈希清单；运行时不编译           |
| [scripts/package-local.ps1](../scripts/package-local.ps1)                     | 本地开发打包入口                                     | 安装XPI输出到.scaffold/build；内部.artifacts/local-delivery-*保留完整交付及manifest；-IncludeZip另生成完整ZIP |
| [scripts/verify-local.mjs](../scripts/verify-local.mjs)                       | 离线文件树与可信manifest摘要核验                     | 核验文件不等于实际安装或业务验收                                                   |

根[tsconfig.json](../tsconfig.json)同时编译src、shared和tests，保持对应dist/src、dist/shared、dist/tests路径。普通回归只匹配dist/tests/*.test.js；其他tests文件不自动作为普通测试启动。

[plugin/tsconfig.json](../plugin/tsconfig.json)只编译HTTP合成bootstrap到dist/plugin；[plugin/socket-tsconfig.json](../plugin/socket-tsconfig.json)只编译Socket合成bootstrap到dist/socket-plugin。两个配置仍属保留试验，不能因为npm build包含它们就认作产品XPI入口。

## 源码归属

### Node层：src

| 文件或系列                                                                                 | 主要归属                                         | 修改边界                                                                |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------ | ----------------------------------------------------------------------- |
| live-cli、live-workspace、live-socket-client                                               | 当前产品入口、状态根/租约与产品Socket组合        | 不增加模型可调用的管理权限；不读取旧合成profile                         |
| library-read-mcp、tracker-read-mcp、note-mcp                                               | 标准MCP工具、参数/输出Schema、固定错误映射       | 不调用Zotero私有存储；精确业务结构与shared契约联动                      |
| library-read-socket-client、pairing-socket-client                                          | 产品使用的可信reader与配对传输基础               | 先核对实例/协议，再由闭包提供token；基类也保留旧协议方法                |
| socket-transport                                                                           | Node通用ZMP1封帧和回环请求                       | 只管字节、超时、取消和连接；不得依赖合成宿主或探针客户端                |
| pairing-client、credential-helper、credential-store、runtime                               | 客户端配对协调、固定助手、精确凭据操作和运行要求 | 不替代宿主批准，不回退明文                                              |
| tracker-read-socket-client                                                                 | 独立Tracker只读协议3/4客户端                     | 与live的4/5客户端分开；不是另一个产品CLI                                |
| gateway、pairing                                                                           | Node合成宿主/测试适配器                          | 可复用shared核心，但当前产品客户端不经它们获取错误类型                  |
| socket-probe-client、probe-client、probe-main、probe-diagnostics                           | 保留Socket/HTTP合成探针与诊断                    | 不作产品入口；旧Socket封帧导出转发到socket-transport，兼容既有探针/测试 |
| main、synthetic、synthetic-mcp、page-schema                                                | 合成运行入口、提供者、工具和Schema               | page-schema仍被多协议客户端基类复用；不能仅按名字移除                   |
| cli、profile-workspace、profile-session、pairing-file-store、synthetic-state               | 旧合成/显式生成数据CLI及文件/租约                | 与live-workspace的状态格式和命名空间分开                                |
| tracker-mcp、tracker-pairing-socket-client                                                 | 显式生成Tracker记录契约3                         | 不替代真实Tracker读取契约4                                              |
| authority-maintenance、authority-maintenance-cli、client-repair、client-connection-upgrade | 旧协议的离线归档、修复和迁移工具                 | 不作为live通用恢复/清理命令                                             |

### 宿主与共用层：shared

| 文件或系列                                                                                                   | 主要归属                                      | 联动                                                                  |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------- | --------------------------------------------------------------------- |
| bridge-protocol、gateway-error、pairing-error                                                                | 两端共用身份/版本/错误码及错误类型            | 错误类型独立于宿主实例，保持跨入口instanceof一致                      |
| pairing-core、pairing-router、service-control、service-config-store                                          | 版本化授权状态机、路由与服务意愿/存储         | 产品和保留入口各固定自己的规则；不把共用核心当成合成专用              |
| gateway-core、provider-contract、contract、contract-types.d.ts                                               | 共用调度/预算及保留合成提供者类型             | gateway-core组合多个来源；contract是类型转发，d.ts是编译声明          |
| native-read-socket、native-port-probe                                                                        | Gecko监听、帧处理与单端口预检                 | 与src/socket-transport协作，但没有Node依赖                            |
| library-read-contract/gateway/pairing/host/native                                                            | Library结构、范围、授权、组合与Zotero API适配 | 不解析zotero.sqlite；原生适配与纯投影/验证分别负责                    |
| tracker-read-contract/gateway/connector/host/pairing                                                         | 实际Tracker来源契约4、固定owner关联与授权组合 | Tracker源端业务门面在相邻仓库，本仓库不接管缓存解释和监控刷新         |
| note-mutation、note-native、note-read-host                                                                   | 持久笔记协调、原生事务与读取/写入批准组合     | 预览、确认、执行和unknown恢复分别验证                                 |
| settings-ui                                                                                                  | 宿主原生设置及确认逻辑                        | 与plugin/ui、双语Fluent和宿主backend联动；不作为远程管理接口          |
| tracker-read-probe、tracker-records-*、tracker-registration-probe、tracker-pairing、tracker-native-inventory | 保留生成契约/探针、验证器与原生清单接口       | 部分验证器或类型仍被产品契约引用；“probe”名称不等于整个文件无产品用途 |
| archive-recovery、authority-maintenance、host-maintenance、legacy-recovery、tracker-authority-upgrade        | 保留协议的离线维护逻辑                        | 只在相应显式工具中使用，不自动解释未知产品格式                        |

shared不是“所有环境都能直接运行”的承诺：契约/错误可两端共用，*-native和设置逻辑需要Zotero/Gecko或注入宿主端口。新增模块应按职责放置，不把Node文件系统、进程或SDK代码放进这里。

### Zotero资源：plugin

产品使用live-bootstrap、live-settings和live-manifest。bootstrap.ts、socket-bootstrap.ts及manifest.json保留为早期HTTP/Socket合成宿主；前者的失败边界与后者的4KiB试验限额见[旧协议参考](LEGACY_PROTOCOLS.md)。

ui/preferences、confirmation、note-confirmation与settings.css是原生界面资源；ui/recovery只服务旧协议恢复。两份locale中的zotero-mcp-synthetic.ftl虽沿用早期文件名，仍是当前产品使用的双语源文件。package-local显式选择UI文件，并把合成resource命名空间/Fluent引用改成产品命名空间；不能直接重命名文件或批量替换所有“synthetic”字样。

## 开发工具与测试归属

### scripts

| 组别                | 入口与关联文件                                                                                                                  | 作用                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 构建/打包           | build-credential-helper.ps1、package-local.ps1/.mjs、verify-local.mjs                                                           | 生成助手、本地包与离线核验；不启动日常Zotero            |
| 产品组合验收        | probe-live-native.ps1、probe-live-client.mjs、probe-live-vscode.mjs、live-native-driver.js                                      | 测实际打包产品；生成独立profile并管理本轮进程/测试凭据  |
| Library专项         | probe-library-native.ps1、prepare-library-native.mjs、library-native-addon.js                                                   | 生成库、索引和PDF专项探针                               |
| Tracker只读专项     | probe-tracker-read-native.ps1、prepare-tracker-read-native.mjs、tracker-read-native-*                                           | 真正契约4的生成环境接入；与产品空快照组合范围分开       |
| 生成Tracker试验     | probe-tracker-native.ps1、probe-tracker-socket.ps1、prepare-tracker-native.mjs、tracker-native-*、test-tracker-registration.mjs | 旧显式生成来源/Socket/设置测试                          |
| 合成监听/设置       | probe-zotero.ps1、lifecycle-driver.js、preferences-driver.js、preferences-audit.js                                              | 早期合成监听与UI探针                                    |
| 人工/编辑器合成验收 | manual-acceptance.ps1、manual-session-functions.ps1、test-manual-*、test-vscode-restart.ps1、vscode-restart-functions.ps1       | 显式启动/停止生成会话；不是产品用户安装命令             |
| 编辑器驱动资源      | vscode-driver/extension.cjs、runner.cjs、live-runner.cjs、package.json                                                          | 仅隔离VS Code测试扩展；其package.json不属于第二个发布包 |
| 阶段证据/中断夹具   | record-phase56.mjs、review-live-resources.mjs、history-pause-wrapper.js、maintenance-pause-wrapper.js                           | 固定阶段记录/资源清理或合成中断；不作当前通用验收入口   |

这些脚本互有相对路径和生成配置引用。新增脚本应归入现有组；需要按组拆子目录时，须同时调整PSScriptRoot、项目root计算、驱动复制与测试参数，不能只在文件管理器中搬动。

`review-live-resources.mjs`是阶段5/6的历史资源复核/清理脚本，执行会遍历全部`.artifacts/live-native-*`生成会话，检查并删除其中profile记录的精确测试凭据，再写入固定的`.artifacts/phase56-20261101/credential-review.json`。它不是只读检查，也不限定当前一轮；有生成会话仍在运行、或需要保留旧阶段报告时，不应调用。当前产品探针`probe-live-native.ps1`管理自身run的清理与报告。历史清理脚本不从工作区说明推导为每轮必跑命令；以后若需要通用清理工具，应先支持显式run选择和独立报告位置。

### tests

- `*.test.ts`是普通回归入口，按源码模块/行为命名；新用例优先加入对应现有suite。`workspace-boundaries.test.ts`检查产品Node导入图，防止重新加载合成宿主/探针适配器。
- `*-fixture.ts`保存生成内存数据与注入端口；与生产实现区分，不从产品入口导入。
- `*-child.ts`、`*-chain.ts`、`host-*`保存回归需要的子进程/宿主驱动；本身不是普通suite，也不能作为产品服务运行。
- `probe-*`、`prepare-synthetic-state`、`manual-session`、`vscode-*`、`candidate-*`用于隔离探针、候选包或编辑器会话；部分fixture/tool仍在tests是现有工程组织，不代表运行npm test会启动其顶层程序。

归属按执行方式和调用者确定。例如probe-client.test是普通回归，probe-credentials是显式凭据探针。新测试工具在tests保存生成/断言逻辑，脚本在scripts编排本机进程和资源；不要从业务代码反向导入这两层。

普通回归按实际责任放置，不以文件大小决定合并：

| 文件或系列                          | 覆盖责任                                                                        |
| ----------------------------------- | ------------------------------------------------------------------------------- |
| socket-client                       | Node帧传输、响应限额、取消及宿主端口预检                                        |
| library-read                        | Library授权、投影、分页与目录/输出预算                                          |
| note-mutation                       | 笔记预览、原生确认、执行、恢复及读写授权组合                                    |
| live-workspace                      | 产品CLI参数限制、状态目录租约、未知格式保留及profile隔离                        |
| credential-helper、credential-store | 凭据帧/命名空间、模拟子进程协议及注入后端；普通回归不使用系统凭据               |
| live-bootstrap、live-settings       | 直接执行产品JS的生命周期/资源清理回归；等待明确事件，不以固定微任务轮数推断完成 |

共用状态机、协议边界与最终组合可以验证相似的拒绝结果；只要入口、持久化或资源生命周期不同，就不能仅凭标题相似合并。保留协议仍有运行调用者时，其回归也继续保留。判断辅助文件能否删除须同时查代码调用和文档中的显式命令，不能仅以未被`npm test`自动发现为依据。

## 文档、许可与外部项目

根目录保留README、CODEX_HANDOFF、DESIGN_PLAN、PROVIDER_CONTRACT、IMPLEMENTATION_PLAN及LOCAL_INSTALL这些稳定入口，避免同时更改IDE标签、打包输入和既有链接。历史设计及固定上游审查也保留原路径/正文；其历史性质和文档职责由[文档索引](README.md)维护，不复制新的状态清单。

LICENSE、NOTICE、THIRD_PARTY_NOTICES和licenses是法律/来源材料；licenses中的原文按字节保留，不自动格式化。根package/lock是唯一项目依赖与版本入口，plugin的两个manifest和编辑器测试扩展package分别描述各自宿主资源，不能混为三个待发布npm项目。

根工程配置分别归构建与版本管理：tsconfig.json决定源码/测试编译范围，.node-version固定已验Node基线，.gitignore排除依赖、产物、凭据类文件和本机证据，.gitattributes统一普通文本换行并保护许可/冻结原文的字节。.git是Git管理的仓库元数据，不作为项目源文件移动、复制到包内或手动清理。

IDE中另列的“Reference - 54yyyu zotero-mcp”和Citation Tracker属于工作区的外部参考/相邻仓库，不是本仓库的源码子目录。上游固定提交与借鉴边界见[第三方声明](../THIRD_PARTY_NOTICES.md)；Tracker文件遵循自己的AGENTS、版本、记录和导出规则，不随MCP整理提交。

## 生成目录与清理边界

| 目录                           | 能否重建                                                           | 使用/清理边界                                                            |
| ------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| dist                           | TypeScript输出可用npm build重建；native助手需另跑build:credentials | 不手改产物修源码；tsc不会自动删除改名前的旧产物，迁移时须核对残留        |
| node_modules                   | 依赖可按lock用npm ci --ignore-scripts恢复                          | 不把已安装包改动当项目修复，不提交到Git                                  |
| .npm-cache                     | 可重新获取缓存，离线可用性会受影响                                 | 不是源码或交付；无必要不做全盘删除                                       |
| .scaffold/build                | package-local.ps1重新导出安装XPI                                  | 唯一用户安装导出目录，同分钟导出替换同名文件；完整交付/证据另存.artifacts |
| .scaffold/logs                 | 本地导出与检查日志                                               | 按具体任务保留或经用户要求清理，不放入安装目录                           |
| .artifacts/runtimes            | 独立已验Node由本机准备                                             | 不是普通可丢弃测试输出；某些脚本默认使用此路径                           |
| .artifacts/local-delivery-*    | 每次打包创建新目录                                                 | 已验包按原摘要保持，不覆盖、就地更新或随意清理                           |
| 其他.artifacts记录/生成profile | 依赖确切输入才能复现；有些含敏感预览和测试状态                     | 保留证据，清理前核对进程和精确凭据；不能把整个.artifacts视为缓存递归删除 |

分发验收的范围和暂缓事项由[实施计划](../IMPLEMENTATION_PLAN.md#尚未验收与完成规则)维护，当前工作状态由交接维护。工作区整理不自动安装新XPI、不连接日常库、不改系统PATH、不清理用户配置。

## 新文件与迁移原则

1. 先确定运行环境和调用者：Node放src，宿主装配/原生资源放plugin，契约/可移植逻辑与宿主业务实现按上述边界放shared；测试与本机编排分别放tests/scripts。
2. 共用基础按职责命名，产品代码直接依赖基础模块，不借用synthetic/probe宿主适配器取得常量、错误或通用传输。
3. 新文档先确认独立职责并加入索引。当前结果写交接，验证写验证记录，文件放置规则写本文件；目录README若有需要，只记录该层专有约定，不复制当前状态或验证计数。
4. 路径迁移必须同时检查静态/动态导入、tsconfig、脚本root/PSScriptRoot、打包图、资源URI、驱动路径和现行文档。冻结证据记录旧路径，不改写成新一轮通过。
5. 本次梳理保持稳定入口和顶层布局，处理有证据的依赖归属问题；大规模拆分产品/旧协议目录须作为单独迁移执行，不能只凭文件名前缀删除仍在共用导入链中的模块。
