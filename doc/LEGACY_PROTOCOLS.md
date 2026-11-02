# 合成与独立试验协议参考

本文件维护保留在源码和回归中的旧合成/独立试验入口；当前本地产品使用[聚合契约](../PROVIDER_CONTRACT.md)。下列协议不会因为新增产品能力、握手可选能力或旧批准而升级。维护这些入口时仍须保持身份、授权、预算和恢复语义；文中的“未接真实来源”“默认CLI未切换”均限定于对应旧入口，不描述live-cli。阶段验证和历史未测项见[验证记录](VALIDATION_RECORDS.md)。接入前的Tracker源码审查是历史问题清单，后续实际实现以现行契约为准。

## 已实现的合成桥接协议

`shared/bridge-protocol.sys.mts` 维护合成 Socket 应用层的版本、身份结构、必需能力和错误码；Node 客户端和 Zotero 配对核心共用，独立于 ZMP1 帧格式、外部 MCP 协议版本以及各修订计数。默认旧模式bridgeVersion=1、providerContractVersion=2：业务成功信封增加必需字段，因此提供者契约由1提升到2，旧版本在读取凭据前明确拒绝，不兼容猜测或自动降级。这不是插件发布版本变更，该模式没有改变本地配置schema，也不迁移旧授权。显式Tracker生成模式的独立版本见下节。

`bridge.hello` 请求只含operation、预期instanceId和bridgeVersion；成功返回synthetic=true、instanceId、bridgeVersion、providerContractVersion、capabilities。配置助手和serve在取Windows凭据前验证，业务读取前再验证；其他请求由bridge.call绑定实例与桥接版本。握手不授予权限，不枚举来源或返回业务数据，不提供抵御同账户攻击的加密身份保证。暂停时hello仍返回SERVICE_UNAVAILABLE，维持当前行为；不能把暂停时的握手记作身份已验证。

兼容检查先验证严格结构及字段类型，再比较实例、两个精确版本和必需能力。实例须为36字符小写UUID；版本须为正安全整数。能力为不重复、最多32项的ASCII标识集合，每项最多64字符；必需项为pairing.v1、synthetic.read和source-binding.v1，顺序无意义。缺少新绑定能力的旧宿主在取凭据前被拒绝；桥接/提供者版本仍为1/2，私有凭据助手协议不变。未知可选能力可保留但不启用，不注册新工具、扩大来源或改变现有客户端授权。重复/畸形项或未知顶层字段属于INVALID_RESPONSE；不将任意响应Schema自动当作兼容扩展。两个版本任一不匹配均拒绝，不自动降级。

| 兼容失败                                     | 客户端固定错误         |
| -------------------------------------------- | ---------------------- |
| 格式不符、附加顶层字段或错误信封携带额外详情 | INVALID_RESPONSE       |
| 结构有效但实例与profile不同                  | INSTANCE_MISMATCH      |
| 桥接或提供者契约版本不匹配                   | INCOMPATIBLE_PROTOCOL  |
| 缺少必需能力                                 | UNSUPPORTED_CAPABILITY |

Socket错误信封固定为单字段 `{error:CODE}`，只发布以下白名单；方法中抛出的未知异常、甚至携带未知code的已知异常类，均转INTERNAL_ERROR，不附异常文本、堆栈、路径或原始对象：

| 类别         | 已定义的Socket错误码                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------ |
| 请求与兼容   | INVALID_INPUT、INVALID_OPERATION、INCOMPATIBLE_PROTOCOL、INSTANCE_MISMATCH                             |
| 认证与访问   | UNAUTHENTICATED、NOT_ACTIVE、FORBIDDEN                                                                 |
| 配对         | PAIRING_CLOSED、PAIRING_BUSY、RATE_LIMIT、PAIRING_INVALID、NOT_APPROVED、ALREADY_CLAIMED、CLIENT_LIMIT |
| 服务与来源   | SERVICE_UNAVAILABLE、STATE_STORE_UNAVAILABLE、PROVIDER_UNAVAILABLE、PROVIDER_FAILED                    |
| 一致性与取消 | STATE_CHANGED、CURSOR_EXPIRED、CANCELLED                                                               |
| 预算与输出   | TIMEOUT、BUSY、INVALID_OUTPUT、RESULT_TOO_LARGE、CURSOR_LIMIT                                          |
| 未知内部失败 | INTERNAL_ERROR                                                                                         |

客户端收到结构正确但不认识的错误码（1–64字符ASCII大写字母/下划线）时返回本地REMOTE_ERROR；畸形错误码返回INVALID_RESPONSE，不转发原文。UNSUPPORTED_CAPABILITY、REMOTE_ERROR、INVALID_RESPONSE及连接/帧错误属于本地检查结果，不伪装成服务端已经声明的能力。CLI和Socket的错误层次不同，配对/文件/凭据本地错误继续由各适配器处理；此表不声称统一了所有CLI存储错误。

MCP读取失败使用isError=true，仅给出固定错误码，没有成功data或空列表。正常无记录、未知远端错误及提供者失败保持不同语义；取消、超时、BUSY均不触发自动重试，尤其不能据此重放配对领取或激活。固定错误码不作为模型可调用的管理能力。普通回归通过真实SDK内存传输检查失败映射，真实宿主范围及证据由 [README](VALIDATION_RECORDS.md#合成契约兼容与错误处理)维护，不等同Copilot人工对话验收。

## 已实现的合成提供者契约 v2

`shared/provider-contract.sys.mts` 校验描述和已审查能力；`shared/gateway-core.sys.mts` 是Node/Zotero共用注册、调用与输出中心。只接固定Alpha/Beta，未开放第三方插件注册入口，不因描述声称只读就信任任意插件代码。

| 描述字段                   | 当前约束                                                                                                                                                                                                   |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id、owner                  | id为最多64字符的小写ASCII字母起始标识；owner为最多128字符的非空字符串，须等于可信本地注册方单独传入的trustedOwner                                                                                          |
| displayName、pluginVersion | 非空名称最多128字符；版本为最多64字符的数字三段及可选小写预发行标识；名称不作认证                                                                                                                          |
| contractVersion            | 精确为2                                                                                                                                                                                                    |
| capabilities               | 当前只接受一个synthetic.read，version=1、kind=read、content=synthetic-records、network=none、pagination=revision-bound、inputSchema=synthetic.query.v1、outputSchema=synthetic.page.v2；未知字段或能力拒绝 |

Schema标识指向中心已审查的输入检查和`src/page-schema.ts`，不是可执行代码或任意JSON Schema的自动工具发布接口。来源注册不会创建授权；当前唯一只读能力不要求更改已有来源许可模型，未来能力必须另行设计授权绑定。Node测试适配器使用固定synthetic-test-owner，Zotero显式传入本插件UUID，不从远程请求取得trustedOwner。

注册先校验描述和方法，再创建冻结描述快照、运行代次及独立注销句柄，不调用业务read或getStatus。重复活动ID拒绝；首次成功注册的owner在本Gateway生命周期内保留，即使注销也不能换owner接管。最多保留64个来源ID，达到上限不能继续新注册；旧owner可重新注册。旧注销句柄不能删除新代次。INVALID_PROVIDER、OWNER_MISMATCH、PROVIDER_CONFLICT、PROVIDER_LIMIT等是本地注册错误，不新增Socket管理路由。注册表owner预留不跨宿主重启保存；客户端授权另行持久绑定owner/能力，见下节。两者都不代表已通过AddonManager核验第三方插件身份。

describe(client,source)先复核来源授权，再返回冻结描述；未授权的存在/不存在ID均FORBIDDEN，不提供无鉴权目录。读取前后重新校验描述、数据修订、授权及运行代次；描述/能力变化需注销重新注册，不能静默替换。注册时捕获read/getStatus方法；修订仍由提供者维护，需覆盖其读取依赖。注销继续取消在途读取并作废游标。

提供者getStatus必须同步、轻量且不联网：ready可读；initializing/unavailable在业务read前返回PROVIDER_UNAVAILABLE；degraded可读但由中心附固定PROVIDER_DEGRADED警告。未知状态返回INVALID_OUTPUT，异常返回PROVIDER_FAILED；意外异步返回也拒绝并观察拒绝，避免未处理Promise。读取中状态变化拒绝结果。普通JS同步阻塞仍不能被超时强制打断，此约束不构成插件沙箱。

中心向read(offset,limit,signal,context)提供冻结context：requestId、clientId、providerId、固定capabilityId、generation、grantRevision、dataRevision、deadlineAt、maxResultBytes及synthetic=true；取消信号单独传入。read获得的条数预算包含一条分页前瞻记录。原始凭据不传给提供者；上下文不是网络输入。实例/授权记录身份、库/字段范围尚未加入此合成上下文，不能宣称完整目标已完成。

成功信封固定如下，错误信封继续沿用上节定义：

| 字段                                          | 含义与校验                                                                                   |
| --------------------------------------------- | -------------------------------------------------------------------------------------------- |
| requestId                                     | 每次查询独立UUID，与提供者上下文一致；不是持久操作ID或幂等键                                 |
| providerId、capabilityId、revision、synthetic | 中心选定来源、固定synthetic.read、非负安全整数数据修订、true                                 |
| data                                          | 仅投影id/title；id非空且最多128字符，页内无重复；title最多4096字符；不返回来源对象的附加字段 |
| coverage                                      | basis固定synthetic-fixture；returned等于本页条数；hasMore与nextCursor是否存在一致            |
| warnings                                      | ready为[]；degraded只含PROVIDER_DEGRADED，不透传提供者的任意文本                             |
| nextCursor                                    | 可选的中心不透明游标，后续页仍绑定修订、客户端、授权、代次及limit                            |

coverage只描述本页，最后一页hasMore=false不证明调用者已读取前面全部页，也不表示覆盖整个Zotero/引用网络。当前只允许合成basis，真实Tracker将另行声明其“已收集数据”的覆盖范围。完整信封与游标均计入序列化字节预算，包括空data时的元数据；超限明确失败，不裁去warnings/coverage冒充成功。两个Socket客户端采用同一严格v2 Schema并复核returned/hasMore及ID唯一性，旧信封不能混用。

当前v2格式亦已通过隔离VS Code实际工具API复验：逐页核对严格字段、请求UUID/能力/修订、coverage及ready/degraded警告；initializing在业务read前拒绝，恢复ready后不残留警告。驱动不注册替代工具，不调用模型；证据及未测边界由 [README](VALIDATION_RECORDS.md#vs-code-客户端合成验收)维护，不代表Copilot人工分析或真实来源覆盖验收。

## 本地 Tracker records 契约 v3：仅生成数据入口

该独立契约由tracker-records-contract.sys.mts校验，Gateway.tracker显式承载，不改变上节synthetic提供者v2或默认Socket的bridge/provider 1/2。生成租约适配器和可选MCP reader可通过显式配对v3及Socket 2/3组合，CLI现有显式生成模式；默认模式、设置和冻结候选未切换。实际产品数据仍未接入，旧客户端不能把它当作v2兼容扩展。

| 字段             | 已审查约束                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| provider / owner | citation-tracker / zotero-citation-tracker@wangshang-one，可信注册方独立传入固定owner；不能以旧synthetic能力注册保留来源ID                  |
| contractVersion  | 精确3，与旧synthetic绑定2分开校验                                                                                                           |
| capability       | 唯一tracker.records.read，version=1、kind=read、content=tracker-citation-summaries、network=none、pagination=revision-bound                 |
| Schema           | tracker.records.query.v1 / tracker.records.page.v1，当前成功页严格synthetic=true                                                            |
| 绑定             | providerId、owner、contractVersion及完整capabilities，严格键/值、复制冻结；不含显示名或运行期代次，不接受synthetic.read或附加能力           |
| 输出             | requestId、固定providerId/capabilityId、四类revision、coverage、data及可选nextCursor；拒绝未知字段、失配条目ID、计数错误和非current缓存正文 |
| coverage         | basis=tracker-collected-records，returned等于本页条数、hasMore与游标一致；仅已收集摘要，不代表全库/引用网络完整                             |

data仅含ct-item身份、libraryID/key、seedWorkId、监控来源、未初始化或已知/未读/报告总数与检查时间，以及缓存availability/title/doi。保留条目与作品身份差别、历史未监控记录和各种缺失/损坏/过期覆盖；不返回基线数组、Zotero对象、关系推断或网络补全。真实运行期改为非synthetic输出不能悄悄套用当前精确Schema，须再审兼容范围。

Gateway.tracker.grant须显式传入完整v3绑定；旧grant中的来源字符串和v2绑定均不能启用。旧grant替换任一客户端权限会清除其Tracker许可，保证旧撤销/暂停路径失败关闭；Tracker单独revoke不影响其synthetic许可。Gateway本身不持久保存，持久绑定由显式配对入口提供；没有默认授权、自动批准或从模型参数取得客户端身份。来源缺失保留已批准绑定但返回PROVIDER_UNAVAILABLE；可信方注册兼容新租约后可恢复，新owner/能力仍拒绝。租约撤回同步注销、取消读取、清除本代次游标；旧注销句柄不能影响新注册。

Tracker与synthetic共用原有读槽位和游标池：8/4/4并发、128/32游标、300秒期限。Tracker本地continuation只由中心持有，模型得到随机令牌，绑定客户端、授权修订、来源注册、完整state/monitoring/cache/runtime修订和limit。任何等待后复核授权/身份/修订，取消或超时丢弃结果；底层不合作任务在真正settle前仍占用共享槽位，不以内部读包装器已返回为释放依据。完整成功信封与nextCursor计入字节预算，超限归还游标保留额并失败。

src/tracker-mcp.ts只静态注册已审查的tracker_records，不自动发布提供者Schema。createSyntheticServer的可信第二参数显式启用它；CLI仅在已保存的新协议连接/profile匹配并完成认证后提供该reader，旧模式不传。工具只接受1–50条limit及不透明cursor，客户端闭包不可由输入覆盖；严格输出结构另加语义校验。SOURCE_CORRUPT / SOURCE_RECOVERY_REQUIRED也可用于显式新Socket路径，没有加入旧Socket错误白名单。组合、普通及原生回归由 [README](VALIDATION_RECORDS.md#tracker-独立契约与-gatewaymcp-生成入口)维护；实际Tracker产品和完整阶段3未验收。

## 显式生成数据配对 v3 与 Socket 2/3

`shared/tracker-pairing.sys.mts`提供独立TrackerPairingAuthority，与原PairingAuthority共用串行状态机，分别严格接受schema3和schema2。schema3允许Alpha/Beta与citation-tracker三项来源，默认策略为空；旧来源只接受原v2绑定，Tracker只接受上节精确v3绑定。客户端sources和bindings仍一一对应，新增来源策略不改写已有批准或给旧客户端补Tracker绑定。该模式须可信调用方显式构造，CLI须显式配置；默认宿主、设置和冻结候选没有切换。正常启动仍不迁移或覆盖schema2，schema3也不被旧入口解释；显式归档操作见下节，原生生成夹具使用独立tracker-socket-pairing.json。

显式新模式握手仍使用严格五字段身份，但精确声明bridgeVersion=2、providerContractVersion=3，以及pairing.v1、synthetic.read、source-binding.v1、tracker.records.read、tracker-binding.v1五个必需能力。provider版本3表示已审查的绑定联合，Alpha/Beta自身仍为契约2。新旧客户端互不降级；旧握手即使带Tracker可选能力也不启用新模式。新Router要求所有配对/业务调用都经bridge.call绑定实例与bridgeVersion=2，不接受裸调用；握手不授予权限。

`tracker.records`仅接受token及可选limit/cursor，没有provider/clientId/owner/授权参数。授权来自authority.authorize和Gateway绑定的双重检查；token不传给来源。TrackerPairingSocketClient每次读取先完成2/3握手再发送业务token，校验严格输出Schema和语义；trackerSocketReader只把可信闭包接到现有MCP第二reader参数。SOURCE_CORRUPT、SOURCE_RECOVERY_REQUIRED仅在显式新Router和客户端扩展白名单中识别，旧端仍按原错误规则处理。MCP另接收固定认证、暂停、兼容和传输错误码，失败保持isError且无成功数据，未知异常不转发原文。

领取只交付一次；并发请求与重复领取继续串行约束，pending没有读取权限。领取响应丢失或本地凭据保存失败时，客户端取消并作废pending；激活响应丢失返回ACTIVATION_UNCERTAIN，保留凭据和pending profile，显式recover查询权威状态后才报告active，不把未知结果当成功。来源绑定在领取/激活写盘期间失效，持久记录立即改为invalid，恢复来源或重启均不复活；补写invalid失败则暂停并要求重新加载。所有保存异常继续失败关闭，重启作废剩余pending；关闭幂等，重复关闭不再次向已关闭Gateway发布许可。故障注入不是实际断电验收，原生生成Socket范围见 [README](VALIDATION_RECORDS.md#tracker-独立契约与-gatewaymcp-生成入口)。

## schema2 到 schema3 的显式授权归档

`shared/tracker-authority-upgrade.sys.mts`的archive-v2计划只接受当前实例的完整schema2，并验证原有来源和每个客户端的v2绑定。不同于prune-history，本操作不能选择部分客户端；归档包含active、pending、invalid、revoked的全部原始记录。目标仅为schema3、同一instanceId、policyRevision加1、sources=[]、clients=[]；修订溢出、缺绑定、外来实例、schema1/3/未来格式均拒绝，不将当前插件描述补进旧批准，也不把存量active转换成新授权。

Node离线维护复用原有系统租约、精确计划、create-only完整归档、sync/rename和中断重试事务，新增显式archive-v2动作；参数/输出/路径约束保持。归档文件为authority.archive-<planId>.json，只在已存在的生成pairing目录操作。精确归档后源未变可按同一计划继续，目标已提交只识别alreadyApplied，不恢复旧来源或记录。普通PairingFileStore和旧authority仍不能读schema3；维护完成必须关闭旧对象，再由显式新模式载入。

`shared/archive-recovery.sys.mts`抽取原LegacyRecovery的唯一恢复事务，旧入口仍严格schema1→2；新的TrackerAuthorityUpgrade用同一控制器执行schema2→3。其本身没有authority、注册或监听器，只接可信文件适配器；默认取消是只预览不提交。planId绑定动作、实例、记录选择及源/目标字节；先归档、读回核对、复核源文件，再发布并读回目标。计划/归档冲突、未知写入结果标faulted，要求重载，未确认不报完成；关闭等待在途工作且不得在关闭后开始目标发布。已提交目标始终保持新空授权，不恢复归档。

原生生成夹具在创建authority/listener之前执行恢复：使用固定tracker-socket-pairing.json，IOUtils有界读取及独有临时文件flush/noOverwrite发布tracker-socket-pairing.archive-<planId>.json。早期预览/取消/确认由本地生成控制文件驱动，同进程显式重建authority验证来源全关/客户端为空、新批准才能读取；不能把该证据算作进程重启。后续RecoveryUI已接原生确认并用独立宿主进程重启组合验证，见下节；两者均没有Socket/MCP管理接口，完成确认不自动启动读取。

两种归档本身均不读写OS凭据，不修改客户端profile/connection，也不自动清理旧客户端。旧令牌不进入新授权；客户端另经下节显式本地迁移、reset及新的可信批准，不沿用旧凭据。进程强杀验证仅覆盖Node授权归档的两个已完成I/O停点；Gecko新归档的断电、随机I/O中断、宿主重启和实际产品来源未验收。使用命令及分层证据见 [README](VALIDATION_RECORDS.md#schema2-授权归档与重新批准)。

## 显式生成协议的客户端配置与清理

客户端模式取自严格保存的连接/profile，不由hello的可选能力推断。CLI首次pair通过--protocol tracker-generated-v3明确选择2/3并提供实例/端口；不带此参数的新连接仍为旧协议。两种模式都只用127.0.0.1，握手检查发生在OS凭据读取前；错误实例、版本或必需能力拒绝，不自动降级。各种版本分别表示：

| 对象                   | 旧生成模式               | 显式Tracker生成模式                                                                |
| ---------------------- | ------------------------ | ---------------------------------------------------------------------------------- |
| Socket bridge/provider | 1/2                      | 2/3                                                                                |
| 宿主授权快照           | schema2                  | schema3                                                                            |
| connection.json        | schema1，bridgeVersion=1 | schema2，bridgeVersion=2、providerContractVersion=3、protocol=tracker-generated-v3 |
| profile.json           | schema1                  | schema2，增加精确protocol=tracker-generated-v3                                     |

profile仍只含实例、clientId、派生credentialRef和pending/active/invalid状态，不含原始令牌。新PairingClient仅在可信显式模式下创建profile2；恢复和读取在访问凭据前比较profile/连接协议，错配返回PROFILE_PROTOCOL_MISMATCH。离线config也拒绝错配，不输出看似可用的配置。serve仅在显式connection2+profile2已active且核对权威状态后，通过可信reader闭包静态注册tracker_records；是否可读仍由服务端独立授权判断。旧模式即使收到Tracker可选能力也不增加工具。

已有旧客户端使用独立upgrade-preview/upgrade-apply，本地两份文件租约由CLI持有，必须显式指定新模式及同一实例/目标端口。client-connection-upgrade先核对严格2/3握手再读取确切旧credentialRef，不向新宿主发送旧令牌，也不请求自动批准。预览摘要只含客户端/确切凭据目标、格式迁移及重新批准提示；planId绑定旧连接规范值和原始字节修订、目标连接、profile、namespace及当前凭据，不公开原始令牌或单独令牌摘要。来源/目标/凭据/文件空白变化均使旧确认失效。

apply重新核对后按顺序执行：持久保存旧profile为invalid；确认当前凭据仍匹配后删除该确切条目并读回缺失；完整归档旧连接字节为connection.legacy-<源SHA256>.json，create-only且核对归档/当前源；sync+rename发布严格connection2并读回。目标连接最后更新，因此不会留下“新连接已生效但旧凭据仍保留”的已确认成功。此操作remoteAuthorizationChanged=false，不撤销仍运行的旧宿主授权或已缓存令牌；应先停止旧客户端，并在宿主完成归档/撤销。不会改变来源策略或给旧客户端补Tracker许可。

invalid写入抛错返回UPGRADE_COMMIT_UNCERTAIN，本次不删凭据；删除/读回失败返回CLIENT_CLEANUP_REQUIRED，不更新连接。连接归档/替换结果未知返回CONNECTION_UPGRADE_UNCERTAIN，此时旧profile已invalid且旧凭据已确认缺失，不能报告完成。旧连接仍在时重新预览/确认可继续；connection2已提交时返回CONNECTION_UPGRADE_NOT_NEEDED，应reset旧invalid profile，再新批准pair。默认recover不将协议错误当作凭据失效而自动删除；invalid清理/reset仍允许处理旧格式，但要求同一实例且凭据缺失才归档profile。新连接不复用旧active/pending profile。

租约与读回约束合作的CLI写者，不是OS凭据原子比较删除或同账户攻击防护。客户端迁移的故障点为注入，不借用宿主授权归档的强杀记录来声称该流程已验证断电。原生生成宿主+实际Windows测试凭据+真实stdio MCP的范围、命令及清理证据由 [README](VALIDATION_RECORDS.md#新版生成协议的-cli-与旧连接清理)维护；持久服务、原生设置及恢复确认/进程恢复组合分别见下节，完整UI验收仍待。

## 新版生成宿主的持久服务与恢复

显式2/3生成宿主先以initialize(true)载入schema3并暂停授权，再由ServiceControl读取独立tracker-socket-service.json。格式仍为schema1、instanceId、enabled三个精确字段，与授权3/连接2/profile2/bridge2/provider3分别计版。缺文件保存关闭，不从已有授权或旧synthetic-service.json推断开启；未知/损坏/外来文件保留并拒绝监听。

service-config-store仅接受宿主固定路径的read/replace端口：最多2048字节、严格UTF-8和结构，load后保存须原文未变；独有tmpPath、flush和原子替换由Gecko适配器完成，保存后精确读回。任何失败令ServiceControl停止监听及现有连接、暂停授权，要求显式重载；写入结果未知不从缓存resume。仅约束合作写者及本次profile，不是外部写者原子事务或同账户认证边界。

关闭在保存前限制访问和作废未完成配对，保留active及原绑定/OS凭据；会话暂停不改持久意愿，resume不能越过关闭值。新进程先重新验证持久服务及授权才能恢复原批准，旧运行游标不能继承；退出不改服务意愿。生成控制文件仅属本次可信驱动，没有增加远程服务管理操作。默认旧宿主及设置未切换；同profile三进程、实际CLI/Windows测试凭据/stdio MCP及故障注入范围由 [README](VALIDATION_RECORDS.md#新版生成协议的持久服务与宿主重启)维护，不等同下节原生设置与重启组合、OS重启/断电或真实产品读取。

## 新版生成模式的原生设置与确认

settings-ui的来源类型显式包含citation-tracker，由可信宿主传入tracker-generated-v3模式选择控件映射；默认legacy仍对应Alpha/Beta。新模式显示Tracker生成记录摘要与Alpha示例，两项默认关闭、写入禁用，没有Library或真实产品入口。来源显示、客户端范围和确认说明区分生成数据；确认携带可信本地模式，Alpha不再沿用旧Tracker演示标签。mode不是远程输入、能力协商结果或授权证据，不改变bridge/provider、授权/配置版本。

独立面板沿用Zotero原生三组、宿主标题、Fluent及实际XUL确认，后端仅在进程内连接当前authority/service。新配对只取已选来源，确认快照绑定sessionId/截止/冻结范围；默认取消，拒绝及窗口关闭只针对原会话，不授予或批准下一会话。来源变化时后端拒绝旧确认，前端保留错误状态；名称通过textContent显示，不执行HTML。新增来源不会更新旧客户端许可。

服务开关/会话暂停、来源选择、配对及确认撤销均通过可信后端；服务关闭时本地撤销仍可用。成功业务回调才更新最近访问，拒绝/握手不记成功。新版backend未提供maintainHistory，历史仍可见但按钮禁用并明确提示，不把源码有归档工具视为该页已接入。关闭面板/宿主会清理轮询、绑定、确认窗口及注册资源；无远程设置或管理工具。基础中英文原生、实际CLI/凭据/stdio、旧默认回归及视觉范围由 [README](VALIDATION_RECORDS.md#新版生成协议的原生设置与可信确认)维护，恢复确认与进程组合见下节。

SettingsView的可选availability为可信本地诊断，不写入持久授权或远程状态协议。新版生成宿主仅核对当前注册/绑定和同步revision，映射ready、unavailable、SOURCE_CORRUPT、SOURCE_RECOVERY_REQUIRED及未知失败；不调用rows/cache/query、自动重试业务请求或修改批准。没有诊断不推断ready；旧默认后端不提供该字段时隐藏来源健康文字。服务关闭、来源关闭、暂停及错误优先显示各自说明；客户端active只表示授权，读取仍检查当前策略、来源绑定/修订与游标。停用来源保留批准，相同绑定恢复后新请求可读，旧游标CURSOR_EXPIRED；不认可替换提供者的其他绑定。

backend.view抛错时，界面将接口/最近访问/配对显示为未知，来源选择清空并锁定全部操作，隐藏旧客户端/历史列表但不显示“没有连接”。使用固定本地化错误，不暴露原异常，不记成功或改变后台监听/授权；下一次可信视图恢复控件与列表并清除本次视图错误。来源健康提示与错误布局、读拒绝/成功时间及授权不变的生成验收由 [README](VALIDATION_RECORDS.md#新版来源状态与错误视图)维护。任意持久化错误、完整辅助功能及长列表仍待。

设置控件的忙碌/确认焦点处理不改变后台授权：输入事件完成后才刷新忙碌禁用状态，重复命令仍由同步busy守卫拒绝；保存后仅恢复已丢失的原焦点，不抢占用户的新位置。新建chrome窗口可能先卸载初始about:blank，关闭绑定须在实际confirmation文档加载后注册；真正关闭后再核对当前列表，撤销移除原行时聚焦下一可用客户端操作。操作按钮以aria-describedby连接当前名称，名称仍为纯文本。上述都是本地UI语义，不成为远程身份、能力或scope证据。

## 新版恢复确认与设置重启组合

RecoveryUI仅用于可信显式生成宿主。启动先有界读取固定tracker-socket-pairing.json并按实例完整验证：合法schema2只构造TrackerAuthorityUpgrade及恢复页，不创建Gateway/authority/listener；合法schema3才进入正常设置，损坏/外来/未知格式拒绝保留，不降空或提供任意重置。未配置RecoveryUI的入口仍按自身严格版本拒绝，不能由可选能力或远程参数启用迁移。

原生恢复页的upgrade确认区别于旧schema1缺绑定恢复：显示实例、条数、sourceHash、targetHash和完整archiveFile，默认取消；闭包只捕获本次planId，确认重新计算，文件变化令旧确认失效。错误终止恢复，确认/预览按钮禁用，页面不显示成功，须重新载入检查磁盘；本地化错误显示后用原生sizeToContent保持按钮可见。事务仍由原ArchiveRecovery执行完整create-only归档、源字节再核对、原子替换/flush和目标读回，未新建授权迁移算法。

成功后仍只有恢复页，无服务开关或配对接口；当前运行不能切换为新authority。显式重载后读取空schema3、核对独立服务意愿，旧synthetic-service.json的开启值不启用新版；再分别操作原生服务、来源及新批准。归档不读写OS凭据/客户端配置，新批准不能复活旧许可。正常三组设置与恢复页复用独立注册/卸载机制，核心不增加Socket/MCP管理路由。五进程验证包括受控源文件空白变化后旧确认拒绝、新进程精确归档、正常设置/原客户端跨关闭和启用重启、旧游标拒绝与撤销清理；准确范围见 [README](VALIDATION_RECORDS.md#新版授权恢复确认与设置重启组合)。不是OS重启/断电、任意Gecko故障或真实来源验收；新模式历史记录回收适配器仍待。

## 已实现的授权与来源恢复绑定

默认旧模式的授权快照PairingSnapshot使用schemaVersion=2；每条客户端记录保留原sources，并增加一一对应的bindings。每项固定包含providerId、owner、contractVersion和已审查capabilities（包括输入/输出Schema、内容类型、分页及网络副作用声明）。严格校验数量、ID对应关系、重复、未知字段和能力形状。名称、插件补丁版本、运行代次、数据修订不作为持久身份，因此声明兼容的插件更新不要求扩大授权。实例身份仍由快照的instanceId单独核验，该模式的客户端profile/connection格式保持1；显式新模式见上节版本表。

绑定由可信注册集成的getBinding(source)取得，不接受客户端参数。开配对窗时捕获；提交请求、可信批准、领取、激活前再次核对；领取/激活落盘等待后也复核。身份/能力变动使该次配对返回PAIRING_INVALID，不把新身份填进旧批准。写盘后才发现变化时，立即作废该记录并持久化invalid；来源恢复或重启不能复活它。补写失败继续暂停并要求重新加载，不交付凭据或报告激活成功。

恢复active时把已保存绑定原样交给Gateway，不根据当前插件补写。绑定grant在每次访问前、结果返回前均与注册描述比较；不兼容返回FORBIDDEN且不执行来源read。一个来源不兼容不阻断其他获准兼容来源；来源未加载返回PROVIDER_UNAVAILABLE，保留授权，稍后只有匹配的来源才可恢复。声明完全匹配的原来源回来可以继续原授权，并非永久撤销；新owner或新能力需要新的可信授权，不自动替换已保存绑定。

Gateway.grant(client,sources,bindings)会复制并冻结经过校验的绑定；缺项、重复或不匹配的来源数组拒绝，已绑定客户端不能在本次Gateway中降为不带绑定的grant。可选无绑定形式仅保留给非配对合成探针，不用于CLI/配对恢复。可信getBinding不是远程目录或认证凭据；所有者仍由本地注册适配器提供，不抵御同账户篡改或恶意高权限插件。

凭据state=active只表示连接授权记录有效，不保证每个来源可读；ownStatus/doctor不把绑定错误自动写为revoked/invalid，也不删除凭据。source检查由Gateway执行，查询仍返回明确错误而非空列表。可信设置中的sources是获准上限而非实时可用性证明。界面展示第三方身份变化的细化提示仍未实现。

schemaVersion=1缺少被批准身份的证据，即使当前插件看似相同也不自动补绑定、覆盖或迁移；读取服务仍拒绝缺绑定/未知将来格式，保留文件。完整匹配实例的旧格式可经显式离线操作或下述宿主恢复页归档，但不会恢复旧授权。此处只验证合成快照，不涉及真实Tracker/Library授权迁移。验证范围、独立进程错误owner拒绝与宿主证据由 [README](VALIDATION_RECORDS.md#授权与来源恢复绑定)维护。

此合成入口不承载真实库/字段范围或写入，不开放任意第三方注册。产品的Tracker/Library身份、范围和有限笔记操作已在独立[现行契约](../PROVIDER_CONTRACT.md)中实现；这些能力不向旧合成批准扩展，也不能将合成子集的通过当作产品完整验收。

## 已实现的合成授权离线维护

`shared/authority-maintenance.sys.mts` 只生成严格校验后的维护计划，`src/authority-maintenance.ts` 通过新建文件存储对象独占操作。此离线CLI仅接受本项目已存在的 `.artifacts/pairing-<32hex>/authority.json`；不创建缺失目录，不遍历或接受任意路径，不接触Gecko profile里的授权文件。运行中的Node authority持有同一系统租约时，即使同进程维护也返回STATE_STORE_BUSY。此CLI不暴露到Socket/MCP或设置页；宿主历史回收另走下述可信队列，不等于正式配置升级流程。

| 显式操作       | 校验与结果                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| archive-legacy | 仅接受当前实例的完整schema1；逐字节归档原文件，再生成schema2，沿用instanceId、policyRevision加1、sources与clients全部为空。没有推断来源身份或保留有效客户端，需重新开启来源和可信配对 |
| archive-v2     | 仅接受当前实例完整schema2且不得传clients选择；同一归档事务后生成来源全关、客户端为空的schema3。仅显式生成入口，旧runtime不能继续使用；详见上节                                        |
| prune-history  | 仅接受当前实例schema2及明确选中的1–64个唯一client UUID；每项必须存在且为invalid或revoked。active、pending（包括已过期pending）拒绝；未选记录及来源/绑定/修订保持原值                  |

CLI分preview/apply。预览不写文件，只返回操作、实例、schema、选中ID、条数、关闭来源/重新批准标志、credentialsTouched=false、源/目标SHA256、planId和归档文件名；不输出客户端名称或tokenHash。planId绑定完整计划和原文件字节。apply必须显式提供预览planId，独占后重新计算；预览后即使只改变空白也返回MAINTENANCE_STALE，不覆盖变化后的文件。

归档先写入独立临时文件并sync，再用同目录硬链接发布为 `authority.archive-<planId>.json`，create-only，不覆盖已有归档；需要支持硬链接的文件系统。发布归档后再校验原文件，目标经临时文件sync后rename替换。相同planId重试时只检查其确切归档：原文件仍等于归档可继续；当前文件已等于该计划目标则返回alreadyApplied=true；其他变化拒绝，不将归档恢复为活动授权。归档无效/内容冲突返回MAINTENANCE_ARCHIVE_CONFLICT，损坏/外来/未来格式均不自动修复或重置。

档案包含旧授权元数据（含摘要），并非新有效授权，也没有自动删除或恢复策略。维护操作从不读取/删除OS凭据，不修改客户端profile/connection；同协议内被移除记录的旧令牌将返回UNAUTHENTICATED。recover遇到该错误仍保留本地凭据并报ACTIVATION_UNCERTAIN；客户端须另经下节的显式修复。archive-v2还改变宿主协议，旧连接会先拒绝版本，需上节的显式客户端迁移；同协议修复不代替跨协议配置/凭据清理。旧格式宿主的恢复专用界面见后节。

进程在归档/目标发布后被强制结束的重试已有Windows回归；不代表真实断电、OS崩溃、目录持久性或同账户非协作写入已验证。强杀可能留下本次唯一临时文件，不自动扫描删除未知文件。Node普通authority不调用旧格式维护入口，宿主只读识别旧格式不会自动执行归档；未知将来格式和已有旧锁仍原样拒绝。操作命令及准确验证范围见 [README](VALIDATION_RECORDS.md#合成授权离线维护)。

## 已实现的被拒绝客户端修复

`src/client-repair.ts` 由可信本地CLI的repair-preview/repair-apply调用，不注册为MCP工具或Socket管理路由。使用既有profile/connection租约和固定synthetic命名空间；只处理当前实例、本地active/pending profile的确切credentialRef。缺失目录不创建，profile缺失/外来/格式不符拒绝；invalid或凭据已缺失应走既有recover/reset，不由修复猜测旧状态。

预览先通过bound transport验证实例、版本和必需能力，再读取OS凭据，仅接受client.status明确返回的UNAUTHENTICATED。已知状态（包括active/pending/invalid/revoked）、畸形响应和其他错误均不能作为此操作的依据。该拒绝仅说明当前令牌未被识别，不证明宿主完成了迁移或撤销；用户确认的是丢弃此本地凭据。预览后再次核对宿主身份、profile和凭据未变化，不写文件或删除条目。

预览摘要包含操作、synthetic标志、实例/客户端、确切Windows测试目标、前后状态、重新批准提示和remoteAuthorizationChanged=false。planId绑定规范化连接/profile、命名空间和当前凭据；输出既不含原始令牌，也不单独输出令牌摘要。apply必须提供planId，重新执行全部检查再比对；端口/profile/凭据变化使计划失效。确认没有持久权限含义，不代替重新配对。

apply先将本地profile保存为invalid，成功后才删除该确切凭据，并读回确认缺失；不会更改connection或宿主授权。保存抛错返回REPAIR_COMMIT_UNCERTAIN且本次不删凭据：若实际未提交，recover仍保留原凭据；若已提交，recover可按invalid状态继续清理。删除或读回失败返回CLIENT_CLEANUP_REQUIRED，invalid状态保留，供recover重试。既有recover清理也已增加缺失读回检查，不能仅凭remove返回就报清理完成。

本地invalid且凭据确认缺失后，reset仅归档该profile，再经新的可信批准配对；不自动重配、激活或恢复旧授权。成功apply后再用同一计划返回REPAIR_NOT_NEEDED，应走reset；这与授权文件维护的alreadyApplied语义不同。操作只约束合作的CLI/profile租约，不提供OS凭据原子比较删除、同账户恶意写入防护或加密宿主身份认证。保存/删除故障使用注入回归，不等同真实断电验证。命令、原生凭据链路和Gecko未测边界见 [README](VALIDATION_RECORDS.md#被拒绝客户端的显式修复)。

## 已实现的宿主历史记录回收

合成Zotero设置的客户端连接组增加失效记录子区，只列invalid/revoked及每条记录的审查按钮；active/pending继续留在原客户端区。必须先暂停本次读取，才能预览并打开真实XUL确认窗口。窗口显示纯文本名称/客户端ID，说明先完整归档、不删除客户端凭据、仍保持暂停；默认和初始焦点均为取消。逐条明确选择，不自动批量回收，不把到期时间当作删除依据。

可信 `PairingAuthority.maintainHistory` 在原授权队列内执行，校验initialized、未关闭、已暂停、存储未故障及终态选择；不新增远程路由。`PairingStore.maintainHistory` 是可选可信存储能力，Node普通store不隐式获得它。宿主仍由Zotero自身profile锁排他运行，本插件的所有保存/回收通过同一队列，其他控件只能排在维护之后执行；没有额外旧锁抢占或外部写者承诺。维护不主动恢复读取，随后显式resume仍是独立操作。

`shared/host-maintenance.sys.mts` 使用共用prune-history计划器。每次读取固定profile内synthetic-pairing.json（最多128KiB、严格UTF-8/schema2），与队列当前快照比较，拒绝外部变化。预览摘要不含名称/tokenHash；planId绑定完整计划及源/目标字节。确认后重新计算，源文件仅空白变化也使旧计划失效。未知格式/旧schema1不能通过此入口转换，不猜测批准身份。

宿主适配器仅使用固定路径和校验后的planId，先将原始字节写入独有临时文件并flush，以noOverwrite移动发布为synthetic-pairing.archive-<planId>.json；已有归档必须字节摘要匹配，绝不覆盖。然后再次校验源文件，目标经同目录tmpPath写入/替换并读回校验。所用原生接口的create、flush、tmpPath及noOverwrite语义见 [Mozilla IOUtils文档](https://firefox-source-docs.mozilla.org/dom/ioutils_migration.html)。它与Node离线工具的硬链接发布方式不同，不要求Node进程进入Gecko profile。

只有确认返回的next通过严格校验、且等于当前快照删除所选终态记录的结果，才更新内存并清除这些ID的临时标记；来源、修订、其他客户端及绑定保持原值。回收后的正常授权保存基于新快照，不复活旧记录。预览读出差异/失败或执行出错时，存储标记faulted且继续暂停，禁止从缓存resume；须重新载入插件，以持久文件决定结果。若目标未提交，可重新预览并复用完全匹配的归档；若记录已消失，不自动恢复归档或重放。宿主接口没有离线CLI的alreadyApplied响应。

归档和目标不是同一文件事务；未知写入结果及断电仍有边界。在线历史回收现已在实际授权队列中验证归档发布后、目标替换后强杀：前者保持原档并在新确认后复用归档，后者重启读取已提交目标，不恢复被删记录。两组均只选择一个invalid，并核对其他active及绑定/来源/修订不变，实际读取与磁盘一致；停点在内存更新之前，普通插件没有测试控制。任意I/O中断、磁盘满/权限失败仍仅有注入范围，不等同断电或所有终态选择验收。schema1不能进入此历史回收页，改由下节恢复专用模式处理；损坏/未知格式仍拒绝。跨用户、第三方身份和真实Tracker/Library继续未接入。正常回收/CLI修复范围见 [README](VALIDATION_RECORDS.md#宿主设置中的历史记录回收)，两停点的命令和证据见 [原生中断](VALIDATION_RECORDS.md#在线历史回收原生中断)。

## 已实现的旧授权恢复专用模式

合成宿主在创建PairingAuthority和Socket监听器前，只读检查固定profile文件。仅当schema1完整且instanceId匹配当前synthetic配置时，注册独立recovery.xhtml设置页并直接结束读取服务的启动；网关没有授权，不注册读取/配对控制，不设置可用的读取开关。它仍在Zotero原有profile进程锁内，不让外部Node进入profile。损坏、外来、超限或未知未来格式继续保留并拒绝启动，不提供自动清空按钮。probe-ready只以ready=false/recovery=true标记此测试模式，不伪装服务已就绪。

`shared/legacy-recovery.sys.mts` 的LegacyRecovery只有view、maintain、close，不具备监听或授权能力。所有设置窗口共用一个控制器，busy拒绝并发，completed/faulted/closed拒绝继续执行。预览严格复用archive-legacy计划器，返回实例、移除条数、重新批准/全部关闭标志和计划哈希，不输出名称、原始凭据或tokenHash。原生XUL窗口显示实例、条数与全部关闭的结果，默认及初始焦点为取消，取消没有文件写入。

确认必须带原planId并重新读取验证；只空白变化也失效。归档发布、读回核验及目标替换复用宿主原生文件适配器，已有相同归档只能核验复用，冲突不可覆盖。目标严格为schema2，实例不变、修订加1、sources与clients均为空，绝不补来源绑定或继承旧active。故障令控制器faulted并要求重新加载检查持久结果，不删除/恢复档案，不自动回滚。未完成目标提交时，重载后可在同一精确计划下复用归档；目标已提交时，后续启动读取新的空授权状态。

成功确认后只显示完成状态，当前运行仍无Socket监听器/PairingAuthority，按钮禁用。必须显式重新加载测试插件，正常设置才恢复；此时所有来源仍关闭，没有客户端授权。之后来源启用、配对开窗和新批准分别执行。旧客户端凭据不由恢复页删除，可在重载后经既有CLI显式修复/reset，然后重新配对。卸载关闭控制器并等待在途工作；关闭标记已设后，归档阶段完成也不得继续发起目标替换。

正常文件保存仍只接受schema2，旧格式恢复不是普通查询的自动迁移，也不是任意损坏文件修复器。原生宿主现已实测在归档发布后、目标替换后被强制终止：前者保留旧文件并在新进程重新确认后复用精确归档；后者读取已提交的全关空授权状态，不恢复旧记录。停止后和重启后都核对文件哈希，随后仍需显式修复旧客户端并重新批准配对。未来格式、外来实例和损坏JSON也已实测原生启动拒绝且字节不变。

以上停点由隔离探针对原始控制器的文件适配器作包装，普通插件没有暂停/恢复控制或新增管理协议。停点位于已完成的原生I/O之后，证明的是这两个进程终止位置的恢复；不是随机写入中断、断电、OS崩溃或目录持久性保证。在线历史回收另有上节独立证据，不从旧格式测试推断；磁盘满/权限失败的原生场景、跨用户及正式升级包仍未验收。确切命令、文件与失败范围见 [README](VALIDATION_RECORDS.md#原生维护中断与异常格式验证)。

## 已实现的合成本地状态根

本地profile/离线维护CLI可带synthetic-state-root，必须指向预先存在、名称与严格schema1合成标记一致的规范目录，不能由Socket/MCP传入或远程创建。候选包要求显式根且不得位于包内；源码探针旧默认路径保留，不自动迁移。文件存储只接受验证产生的根对象、每次访问重核标记，仍使用原系统租约和原子存储；标记不构成防同账户攻击的认证。

显式根的合成Windows凭据命名空间由逻辑stateId及profileId派生，config和显式修复沿用该根；旧模式profile/connection仍1、授权快照仍2、桥接/提供者仍1/2，显式新模式版本见上表。这是客户端本地布局参数，不扩大来源/能力或新建远程管理工具。不同stateId隔离凭据，同一标记的复制不形成新身份；没有日常AppData或用户配置自动发现。目录、格式、命令与实际凭据/包只读验证见 [README](VALIDATION_RECORDS.md#合成状态目录与程序包分离)。

## Tracker 只读接入审查与生成数据契约探针

接入前的源码问题清单及当时“API为空/真实修订未接入”的观察保存在[整理前契约快照](DEVELOPMENT_HISTORY_20261102.md#整理前的-provider_contractmd)，不是当前缺陷清单。当前产品门面、原生修订和发布/卸载钩子已接入，见[Tracker契约4](../PROVIDER_CONTRACT.md#tracker只读契约4)；本节只维护仍保留的生成数据接口。

### 当前源码能提供什么

`shared/tracker-read-probe.sys.mts`包含显式生成数据读取引擎及严格记录投影，不自行打开profile、解析Tracker存储或读取Zotero对象。当前records契约3、生成注册适配器和Gateway已复用它；产品契约4也复用其中纯记录验证函数及修订类型。不能再说整个模块“只由测试导入”或“没有进入Gateway”。复用纯验证函数不授予生成读取引擎访问真实数据的权限。

Tracker侧保留`SyntheticTrackerReadFacade`以注入snapshot/monitoring/cache端口支持旧回归，真实产品使用单独source-owned运行时适配器。两者不能仅改synthetic标记互换。阶段证据见[源端生成门面](VALIDATION_RECORDS.md#tracker-侧生成数据读取门面)和[后续实际接入](VALIDATION_RECORDS.md#阶段3-tracker只读接入)。

### 读取身份与覆盖

生成记录以`ct-item:<libraryID>:<key>`稳定身份排序，OpenAlex作品身份另存；同论文不同条目保持独立记录及未读语义。knownCitations、unreadCitations和reportedTotal分别来自持久历史/未读子集/报告值，不互相替代，检查时间不作每边发现时间。未初始化保持uninitialized而非伪造零值。

记录包含监控、历史及缓存availability；未初始化为not-requested，其余缓存缺失/损坏/不可用/过期/不匹配分别投影。只有目标、seed、checkedAt全部匹配才返回current标题/DOI，不复制历史基线或联网补全。旧生成records路径不提供详情/关系工具，后续真实契约不继承该records-only批准。

### 可信注册与生命周期

`shared/tracker-registration-probe.sys.mts`的生成API使用tracker.fixture.api.v1及唯一tracker.fixture.records.read，兼容夹具版本固定0.20.1。`SyntheticTrackerRegistrationProbe`接可信注入inventory，先订阅后检查描述/API/实例/epoch，再核对当前关联；自报owner、显示名或全局属性存在不足以证明来源。

句柄单向dispose，卸载开始在首次await前撤回。旧通知、旧注销句柄和旧continuation不得影响新代次；发现截止、重入stop、等待后复核和授权回调保持有效。生成continuation由注册WeakMap绑定，复制/修改/跨代次拒绝，不能作为MCP网络游标。远程游标仍由中心另行绑定客户端/批准/修订/查询。

`shared/tracker-native-inventory.sys.mts`为生成API提供固定AddonManager记录、Services.obs通知与当前实例关联，发布字段为api.mcpSyntheticRead，主题为zotero-mcp-tracker-fixture-lifecycle。产品另用tracker-read-connector和api.trackerRead；相同owner不使两种API互通。AddonManager.disable返回不能替代异步bootstrap清理完成，测试必须观察精确生命周期。

原生身份和加载顺序的生成验证见[原生记录](VALIDATION_RECORDS.md#tracker-原生身份与生命周期生成验证)，不能替代实际产品存储/监控/日常库验收，也不构成恶意高权限插件沙箱。

### 独立records探针的可执行规格

`TrackerFixtureReader`只接受syntheticOnly=true端口。端口只含轻量stamp、有界rows和只读cache元数据；没有写入、联网、扫描库、建目录、迁移或启动服务。真实安全边界不能仅靠布尔声明成立，授权来自可信assertAuthorized回调而非query。

stamp含runtimeEpoch、stateRevision、monitoringRevision、cacheRevision，变化拒绝在途及续读。每页只复制摘要，拒绝重复/逆序、未知字段、错误计数或身份及超大结果；未初始化不调用cache。cache获得字节预算，端口必须自行执行读前保护，不能以投影后限字节代替I/O上界。

生成引擎默认每页1—50条、整次1秒、UTF-8结果4000字节；标题/DOI超限拒绝而非截断。取消/截止传播AbortSignal，晚到成功或失败均观察并丢弃，普通JS同步阻塞仍不可强制中断。Gateway组合时真实源任务结束前保留占位。

返回schema=tracker.fixture.records.v1、synthetic=true、records、revision及可选本地continuation；本地offset/after/revision对象不提供认证，不直接发布给模型。精确读/注册回归见[探针证据](VALIDATION_RECORDS.md#tracker-只读接入审查与生成数据探针)及[注册证据](VALIDATION_RECORDS.md#tracker-生成数据注册生命周期)。
