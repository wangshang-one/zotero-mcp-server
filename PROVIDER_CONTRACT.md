# 数据提供者接口契约

本文件定义当前本地产品的桥接、Tracker/Library读取和有限笔记变更契约；它独立于外部标准MCP协议。产品权限与架构见[设计方案](DESIGN_PLAN.md)，旧合成/独立试验入口见[旧协议参考](doc/LEGACY_PROTOCOLS.md)，运行结果和未测范围见[验证记录](doc/VALIDATION_RECORDS.md)。声明能力或注册来源不等于授予权限。

## 协议与持久格式

| 入口                | bridge/provider      | 宿主读取授权 | 客户端connection/profile                         | 来源                                       |
| ------------------- | -------------------- | ------------ | ------------------------------------------------ | ------------------------------------------ |
| 当前live产品        | 4/5，synthetic=false | schema5      | schema1 / schema3，protocol=library-read-v5      | Library契约1、Tracker契约4及独立笔记ledger |
| 独立Tracker只读入口 | 3/4，synthetic=false | schema4      | 无产品CLI入口                                    | Tracker契约4                               |
| 显式Tracker生成入口 | 2/3，synthetic=true  | schema3      | schema2 / schema2，protocol=tracker-generated-v3 | 生成Tracker契约3及合成来源                 |
| 旧合成入口          | 1/2，synthetic=true  | schema2      | schema1 / schema1                                | 固定Alpha/Beta契约2                        |

这些版本与插件/包版本、提供者运行代次、数据修订、授权修订分别管理，不能互相替代。当前产品不读取旧合成状态，不自动迁移/降级、不补写旧批准。synthetic=false表示该契约能承载真实来源，不证明已读日常数据。

产品`bridge.hello`只接受operation、预期instanceId和bridgeVersion。成功身份含synthetic、instanceId、bridgeVersion、providerContractVersion、capabilities五字段；严格校验结构，依次核对实例、精确版本和必需能力。产品必需能力为pairing.v1、source-binding.v1、library.read.api.v1、library.scope.v1；笔记宿主另声明library.notes.mutate.v1。未知可选能力不注册工具、不扩大授权；额外顶层字段、重复或畸形能力拒绝。实际能力/检查实现在`shared/bridge-protocol.sys.mts`。

每个业务/配对请求经`bridge.call`绑定instanceId和bridgeVersion。客户端在读取OS凭据或发送业务token前核对握手；hello不授予权限、不读业务数据，实例UUID不是加密宿主认证。暂停时hello保持SERVICE_UNAVAILABLE，不将该拒绝记为身份已验证。

产品状态根由用户显式选择，位于程序目录外，拒绝重解析路径；每个32位小写hex profile使用独立client目录和系统租约。connection/profile只保存非秘密配置，客户端原始凭据由ZMC2助手访问专属Windows Generic/Local目标；ZMC1合成目标不重叠。宿主长期原始凭据不落盘，仅保存摘要和授权。精确实现见`src/live-workspace.ts`及`plugin/live-bootstrap.js`。

## 统一注册与授权边界

注册校验固定来源、可信owner、API、契约与已审查能力，创建精确句柄/运行代次，不读取业务内容或授权。未知Schema不能自动成为MCP工具。来源注销幂等、取消在途读取并作废旧游标；旧注销句柄不能删除新来源。Tracker身份来自固定AddonManager记录及当前实例/API关联，不凭全局名称、自报owner或显示名。

执行顺序为认证客户端、解析静态路由、检查当前策略与原批准、严格输入、创建可信上下文、来源读取、重新检查授权/实例/修订及输出。token由客户端reader闭包提供，不接受模型传clientId、scope、authorized、SQL、路径或任意操作名。上下文包含请求ID、身份/批准、来源代次、数据与授权修订、截止、取消信号和结果预算；不向来源传原始凭据。

服务/来源默认关闭，持久批准恢复前核验启用意愿。每个客户端sources与bindings一一对应，恢复保留原owner/能力/范围，不用当前来源补写。当前上限与原批准取交集；来源扩大不扩大旧客户端，来源缺失保留批准但不可读取。所有等待及返回前复核；持久化失败或未知结果不得从缓存恢复访问。管理来源、库范围、配对批准、撤销和笔记确认只有可信本地入口，不是MCP工具。

读取授权快照保存后必须经store.load读回、按同一实例/版本严格校验并确认内容一致；JSON对象字段顺序不影响比较，数组顺序仍须一致。确认前不返回领取token、不发布active许可或完成策略变更。保存/读回失败或不一致返回STATE_STORE_UNAVAILABLE，立即限制现有权限并锁定普通resume，重新加载才可独立核验已存状态；这不保证真实断电下的文件系统持久性。

## Library只读契约1与聚合桥接5

精确绑定为providerId=zotero-library、owner=zotero-mcp-server@wangshang-one、contractVersion=1、api=library.read.api.v1，固定顺序能力library.metadata.read/library.notes.read/library.text.read，以及scope和identities。严格拒绝未知字段并复制冻结。

scope为`{libraries,notes,text}`：最多64个唯一正安全整数libraryID，规范化升序；notes/text为布尔。identities与libraries一一对应并按libraryID排序，元素为`{libraryID,type,groupID}`；个人库type=user且groupID=null，群组type=group且groupID为宿主确认的稳定正整数。来源范围与每客户端批准分别保存身份，调用前后核对；删除/重建及重启编号复用不继承旧许可。缺少稳定身份的早期快照拒绝，不猜填。

metadata包括元数据、摘要、标签、分类和附件列表；notes包括笔记/批注，text包括索引和PDF正文。范围配置为独立实例绑定schema1，初始仅预选个人库且notes/text=false；群组逐个选择，未来群组不加入。保存范围先限制/暂停再写入读回，失败停止监听/授权，普通resume或启用不能绕过故障，需重新加载核验。

唯一读取路由为library.read，携带token和严格query。条目身份为正安全整数libraryID及8位大写字母数字key，limit为1—50，search最多256字符。

| MCP工具             | query.kind  | 参数                                                                                |
| ------------------- | ----------- | ----------------------------------------------------------------------------------- |
| library_libraries   | libraries   | limit、可选cursor                                                                   |
| library_items       | items       | libraryID、limit、可选cursor/search/collection/itemType                             |
| library_details     | detail      | item                                                                                |
| library_collections | collections | libraryID、limit、可选cursor                                                        |
| library_children    | children    | item、content=attachments/notes/annotations、limit、可选cursor                      |
| library_text        | text        | item、mode=indexed/pdf-page；indexed可选cursor，pdf-page必须pageIndex且不接受cursor |

默认items仅文献信息，显式attachment/note/annotation类型可发现独立对象，后两者仍需notes许可。默认metadata搜索不匹配隐藏笔记/全文，显式note/annotation搜索仅使用相应获准内容。collection筛直接成员，不递归；非法宿主itemType失败。过滤、排序、总数使用同一范围。

children的notes/attachments父项为文献，annotations父项为附件。附件列表仅身份、父项、标题、contentType，不返回本地路径或嵌入笔记。回收站和已删除祖先排除；单条范围外、已删除和不存在均not-found，不探测隐藏业务内容。未授权与不存在的列表库请求同样拒绝，不泄露计数。

indexed仅读已有UTF-8索引，每8192个UTF-16码元分块，coverage报告complete/partial，页信息为null；不触发提取、索引或下载。pdf-page的pageIndex为0—9999零基物理页，仅Zotero10.0.7已核验worker支持，其他版本unsupported。pageLabel始终null，totalPages来自宿主，单页超过8192码元明确失败，不截断。缺文件、无索引、unsupported、encrypted、corrupt、empty-text、page-out-of-range独立返回，不做OCR、不收密码或上传。

成功信封schema=library.read.result.v1，含requestId、instanceId、providerId、非负revision、coverage `{basis:authorized-local-library,network:false}`、data及可选nextCursor。data区分page/present/not-found/text/unavailable；page含rows/hasMore/total，总数与过滤一致。只投影声明字段，未知字段、错身份/父项、越权行、类型/计数/顺序错误或超预算均失败。libraryID只绑定本地实例，不当作跨设备ID。规范实现为`shared/library-read-contract.sys.mts`，MCP再按`src/library-read-mcp.ts`的严格Schema核验。

Library游标绑定客户端原批准对象、当前范围代次、来源对象、完整规范化查询和数据修订；不得跨库/父项/类型/模式/页大小使用。Notifier和已检测文件指纹变化拒绝旧读取和续读，不保证任意外部写者下原子快照。

## Tracker只读契约4

聚合产品保留Tracker自身精确绑定：providerId=citation-tracker、owner=zotero-citation-tracker@wangshang-one、contractVersion=4、api=tracker.read.api.v1，以及固定顺序tracker.records.read、tracker.details.read、tracker.relations.read。三项整体批准，旧records-only许可不能扩为全部能力。独立3/4入口复用同一来源契约，不能把它的schema4与产品schema5混用。

源端句柄仅元数据、stamp、onDispose及read；构造、发布和发现不调用stamp。read接查询、预期修订、取消信号、字节预算和可信assertAuthorized，每次await后核对；中心外层再次认证/复核。源端在运行时就绪后发布，ready通知前安装清理，卸载首次await前移除精确句柄并dispose。固定AddonManager记录与当前实例/API双核对先订阅后发现；迟到onEnabling只触发重核。

唯一远程读取路由为tracker.read，参数token及query。item同Library身份格式，limit为1—50，cursor最多100字符；不接受offset或身份/自授权字段。源端offset只由中心持有。

| MCP工具           | query.kind | 参数                                                    |
| ----------------- | ---------- | ------------------------------------------------------- |
| tracker_records   | records    | limit、可选cursor                                       |
| tracker_details   | detail     | item                                                    |
| tracker_relations | relations  | item、direction=citations/references、limit、可选cursor |

静态工具声明只读、非破坏和非开放世界。成功信封schema=tracker.read.result.v1，含requestId、providerId、capabilityId、四部分revision、coverage、data及可选nextCursor。coverage.basis=tracker-collected-records、completeNetwork=false，monitoring为current/unavailable；冷或失效监控副本不得伪装完整空表，历史行monitoring可为unknown。条目身份与OpenAlex作品身份分开，同一作品对应不同条目时不去重其未读关系。

records返回records/hasMore，不打开缓存，metadata为not-requested。detail区分not-found/present，present包含同一条目历史/监控及缓存元数据；availability区分current、missing、corrupt、unavailable、stale、mismatch，未初始化标not-requested。只有目标、seed及checkedAt匹配才返回有界标题/DOI，不从Library补读。

relations来自持久历史，方向为citingWorkId到citedWorkId，保留trackedItem、unread、discoveredAt=null、totalCollected和hasMore。references返回unavailable/not-persisted，未初始化返回unavailable/uninitialized，不调用联网关系服务或临时图谱。knownCitations、unreadCitations、reportedTotal和检查时间不能互相代替。

四部分修订覆盖runtime/state/monitoring/cache。游标绑定客户端原批准、精确注册、完整查询及四类修订；来源/权限变化撤回读取与游标。输出严格复制投影，标题超过512字符或DOI超过256字符明确失败，不截断。缓存仅读精确文件并做读前预算、读后时间/大小/修订核对；业务写入开始/结束推进cache修订。源端默认25MiB组件、1MiB缓存、50行页为保护阈值，非真实库容量保证。源契约实现见`shared/tracker-read-contract.sys.mts`，源端语义由Tracker自己的读取API拥有。

## 有限笔记变更契约

产品仍用bridge4/provider5、schema5读取authority及profile schema3，hello额外能力不授予写入。独立note-ledger.json schema1绑定实例，保存enabled、每客户端完整Library binding和冻结操作；只有可信新配对确认才保存写入批准。旧客户端保持只读，来源改为读写不补发批准；关闭写入立即限制并清除许可，再开不恢复。

来源/客户端撤销、暂停、稳定库身份/范围变化和笔记读取关闭均阻止执行。损坏、未知格式、保存/读回失败不重置为可写默认；模型没有授权或确认管理路由。

| Socket操作   | MCP工具              | 严格输入                                       |
| ------------ | -------------------- | ---------------------------------------------- |
| note.prepare | library_prepare_note | change为create含parent/text，或edit含item/text |
| note.execute | library_execute_note | 仅operationId                                  |
| note.status  | library_note_result  | 仅operationId                                  |

MCP prepare直接接受kind及对应parent/item/text，再由可信适配器封装change。身份仅libraryID/key；拒绝额外字段、空白正文、NUL及超过2500 UTF-8字节。create只允许regular父项，edit只允许note，复核库/条目可编辑性和回收站；模型不能指定新key或更改父项。prepare不修改Zotero数据，返回已持久保存的冻结预览；输入纯文本由原生适配器转义生成笔记HTML，不解释客户端HTML。

预览冻结目标、父项、完整before/after、原始参数、来源binding、运行epoch、对象版本和两分钟期限。原生窗口按文本展示并默认取消，只接受同操作ID/客户端的确认。execute不接受confirmed、scope等自授权字段，参数变化须重新prepare和确认。before保留原笔记HTML，after为转义生成的笔记HTML，确认显示完整冻结内容而非解释外部标记。

信封schema=library.note.operation.v1，含operationId、state、target、expiresAt、retryAllowed=false；prepare另含kind/preview。preview有target、parent、before、after、version。state为prepared、approved、executing、committed、cancelled、expired、unknown。unknown可有固定failureCode=STATE_CHANGED/FORBIDDEN/CANCELLED/NATIVE_FAILED，不附异常正文/路径。

executing先持久保存并精确读回，再进入单个Zotero原生事务；检查同步version、本地clientVersion、dateModified、原笔记内容和来源修订。create的原生key在prepare分配/保存，不写隐藏业务标记。保存成功记committed，执行抛错保守记unknown，结果存储失败停写。重启executing变unknown、未执行预览/确认变expired。终态同ID不重做；unknown不得重试或自动另建操作代替，取消不回滚已提交保存。笔记文件与Zotero数据库不是同一跨系统事务。

status仅查自己的持久结果并复核当前读取访问，不再执行变更；不承诺撤销或失去访问后仍可远程取结果。完整规范实现见`shared/note-mutation.sys.mts`和`shared/note-native.sys.mts`。没有批量、合并、删除、附件替换、元数据或Tracker写入工具。

## 预算与一致性

| 边界                         | 产品保护值                             |
| ---------------------------- | -------------------------------------- |
| 列表页                       | 1—50行                                 |
| 中心单次读取                 | 10秒                                   |
| 全局/客户端/来源真实在途读槽 | 8/4/4                                  |
| 全局/客户端游标池            | 128/32，5分钟                          |
| 每库/子项目录                | 最多10000个ID                          |
| Library索引/PDF文件          | 1MiB / 32MiB                           |
| 单块索引或单页文本           | 8192个UTF-16码元                       |
| Socket输入/完整输出          | 4KiB / 256KiB                          |
| Socket活动连接/绝对截止      | 8 / 11秒                               |
| 笔记等待队列/同时执行        | 最多16个排队或执行任务 / 串行          |
| 笔记ledger                   | 最多256个保留操作、128份写入批准、1MiB |

完整请求的JSON转义和封装也计入4KiB，2500字节正文不能保证任意字符组合都可发送。完整结果信封和游标计入输出预算，超限明确失败，不裁剪为完整成功。ledger含敏感正文且保留终态、不自动淘汰，没有自动清空/归档UI；达到上限拒绝新写入，人工管理不能代替unknown结果核对。

取消/超时丢弃结果，但实际源任务结束前保留并发占位。同步JS阻塞不能强制打断。Zotero getAllIDs先分配原生ID目录，再检查10000项阈值；PDFWorker也有宿主内部分配。stat/读后检查不能阻止任意外部扩展文件，不声称全程读入前硬内存上界或原子快照。游标到最后一页不证明调用者读取过前面所有页，更不证明引用网络完整。

内部ZMP1为4字节magic加4字节长度和JSON正文。Socket仅回环，输入/输出/连接/截止有界，成功输出须排空再关闭；失败/超时/退出清理连接。预检只操作配置端口，未知失败拒绝；Windows地址复用意味着预检到bind不是独占租约，不提供同账户恶意程序隔离。

## 错误与兼容

错误信封只有`{error:CODE}`，使用`shared/bridge-protocol.sys.mts`固定白名单；Tracker路径另允许SOURCE_CORRUPT、SOURCE_RECOVERY_REQUIRED。未知内部异常转INTERNAL_ERROR，未知但格式有效远端码转REMOTE_ERROR，畸形结构转INVALID_RESPONSE，不透传异常正文/堆栈/路径。

实例不符为INSTANCE_MISMATCH、版本不符为INCOMPATIBLE_PROTOCOL、缺必需能力为UNSUPPORTED_CAPABILITY。业务错误区分未认证/未激活/FORBIDDEN、来源不可用/损坏/需恢复、STATE_CHANGED/CURSOR_EXPIRED、CANCELLED/TIMEOUT/BUSY、INVALID_OUTPUT/RESULT_TOO_LARGE/CURSOR_LIMIT及存储故障。正常空、not-found、unavailable和失败不能混同。

MCP失败isError=true且无成功data，不将超时/取消作为配对领取、激活或笔记写入自动重试理由。只静态发布已审查工具；同账户高权限插件环境不是安全沙箱。支持版本、已验/未验范围由[验证记录](doc/VALIDATION_RECORDS.md)维护，不从契约存在推导生产或跨平台通过。
