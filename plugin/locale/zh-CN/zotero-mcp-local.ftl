zmp-service-title = 服务状态
zmp-loaded = 配套插件：已载入
zmp-service-enabled =
    .label = 启用 MCP 服务
zmp-service-note = 此设置会保存。关闭服务会停止本机接口并保留已有授权；新测试配置默认关闭。
zmp-not-listening = 本机接口：已停止
zmp-reading =
    .label = 允许本次会话读取
zmp-pause-note = 暂停会保留已保存的授权，已启用的接口仍在监听。重新载入测试插件后，仅在服务已启用时恢复读取。
zmp-sources-title = 数据来源
zmp-tracker-label =
    .value = Citation Tracker：
zmp-library-label =
    .value = Zotero 文献库：
zmp-off =
    .label = 关闭
zmp-read =
    .label = 只读
zmp-sources-note = 数据源默认关闭。更改设置不会扩大已有客户端的权限。
zmp-connections-title = 客户端连接
zmp-open =
    .label = 开始配对（2 分钟）
zmp-close =
    .label = 关闭配对
zmp-review =
    .label = 审查配对请求…
zmp-pair-closed = 配对窗口已关闭。
zmp-pair-open = 等待配置助手发起配对。
zmp-pair-waiting = 有请求等待你审查。
zmp-pair-approved = 已批准，等待客户端安全保存凭据。
zmp-pair-pending = 等待客户端激活已保存的凭据。
zmp-disclosure = 客户端可能将返回的数据发送给其 AI 服务。撤销授权无法收回已返回的数据。
zmp-replace-note = 凭据丢失或疑似泄露时，请先撤销旧连接，再通过配置助手重新配对。仅删除客户端配置不会撤销授权。
zmp-empty = 暂无已授权或待激活的客户端。
zmp-client-active = 已授权 · { $id }
zmp-client-pending = 尚未激活 · { $id }
zmp-client-no-scopes = 先前授权的来源目前均已关闭。
zmp-revoke =
    .label = 撤销
zmp-saved = 已更新。
zmp-error = 无法完成操作，请检查服务状态后重试。
zmp-expired = 请求已过期或授权范围已变化，请关闭后重新配对。
zmp-confirm-title =
    .title = 审查 Zotero MCP 配对
zmp-revoke-title =
    .title = 撤销 Zotero MCP 连接
zmp-confirm-note = 请与配置助手核对下方代码，只批准这里列出的冻结来源。客户端名称本身不能证明身份。
zmp-revoke-note = 此操作会阻止该客户端继续读取，并取消正在进行的读取；不会删除已返回的数据。
zmp-client-name = 客户端：
zmp-code = 核对码：
zmp-frozen-sources = 冻结的只读范围：
zmp-approve =
    .label = 批准此请求
zmp-cancel =
    .label = 取消
zmp-history-title = 失效连接记录
zmp-history-note = 暂停读取后，可逐条审查并回收失效连接记录。正在使用的连接不会列在这里。
zmp-history-empty = 暂无可回收的记录。
zmp-history-review =
    .label = 回收记录…
zmp-source-status-ready = 来源可用。读取还需要该客户端已批准的来源绑定。
zmp-source-status-unavailable = 来源不可用。已有授权保留，当前无法读取此来源的记录。
zmp-source-status-corrupt = 来源状态损坏。已拒绝读取，请检查来源后再试。
zmp-source-status-recovery-required = 来源需要恢复。已拒绝读取，请先恢复来源。
zmp-source-status-error = 无法确认来源状态。不能据此认定可读取。
zmp-source-status-unknown = 来源状态未知，尚未确认可用性。
zmp-source-status-service-off = 服务已关闭。即使已有授权，客户端也无法读取。
zmp-source-status-off = 来源访问已关闭。已有客户端授权不会开启读取。
zmp-source-status-paused = 读取已暂停。来源权限与客户端授权保留。
zmp-state-unknown = 当前状态未知。
zmp-view-error = 无法获取当前设置状态。控件已锁定并隐藏先前状态；若持续出现，请重新加载测试插件。
zmp-source-status-interface-ready = 只读接口已注册；记录状态仅在授权读取时校验。
zmp-tracker-read-service-enabled =
    .label = 启用 MCP 服务
zmp-tracker-read-reading =
    .label = 本次会话允许读取
zmp-tracker-read-listening = 本地接口：正在等待已认证请求
zmp-tracker-read-client-scopes = 允许的来源：{ $sources }
zmp-tracker-read-history-unavailable = 此模式尚未接入历史归档；已撤销和无效连接仍不可用。
zmp-tracker-read-service-error = 无法确认服务配置或本地接口。接口已停止；请重新加载 MCP 插件，核对保存的设置后再试。
zmp-tracker-read-store-error = 无法保存设置。读取已暂停；请重新加载 MCP 插件后再试。
zmp-tracker-read-label =
    .value = Citation Tracker：
zmp-source-tracker-read = Citation Tracker：记录、详情和已保存的引用关系（只读）
zmp-library-read-note = 本地只读来源。访问需要开启服务、开启来源并独立批准客户端。
zmp-library-read-label =
    .value = Zotero 文献库：
zmp-library-read-sources-note = 来源默认关闭。修改不会扩大已有客户端授权。Library 可独立于 Citation Tracker 运行。
zmp-source-library-read = Zotero 文献库：获准库及内容（只读）
zmp-library-scope-note = 文献库范围：初始选中个人库；群组库须逐个选择，新增群组不会自动加入。
zmp-library-notes =
    .label = 包含笔记与批注
zmp-library-text =
    .label = 包含本地附件文本
zmp-library-content-note = 包含元数据和附件列表。笔记、批注和附件文本默认关闭；不自动下载缺失文件。扩大访问范围需要重新批准客户端。
zmp-library-client-scope = 已批准来源：{ $sources }。Library 授权：{ $libraries }。笔记/批注：{ $notes ->
    [1] 允许
   *[other] 关闭
    }；附件文本：{ $text ->
    [1] 允许
   *[other] 关闭
    }。当前来源限制同时生效。
zmp-library-confirm-scope = 文献库：{ $libraries }。笔记与批注：{ $notes ->
    [1] 允许
   *[other] 关闭
    }；附件文本：{ $text ->
    [1] 允许
   *[other] 关闭
    }。

zmp-note-pending = 等待审核的笔记变更
zmp-client-write =
    .label = 允许写入笔记
zmp-client-write-stale = 写入范围已更改。请关闭再开启笔记写入以使用当前范围。
zmp-client-write-unavailable = 当前服务或文献库设置不允许写入笔记。
zmp-client-write-limit = 笔记写入授权已达到上限。撤销旧的写入连接可释放一个名额。
zmp-client-never-used = 本次会话尚未使用
zmp-client-last-used = 最近使用：{ $time }
zmp-local-access-note = 访问需要开启服务、开启来源并独立批准客户端。每次笔记变更还须在 Zotero 中确认。
zmp-local-service-note = 此设置会保存。关闭服务会停止本地接口并保留已有授权；新 profile 初始关闭。
zmp-note-instructions = 选择请求以查看完整文本和版本。每个客户端的笔记写入权限可在对应行中设置。
zmp-note-confirm-title =
    .title = 审核笔记变更
zmp-note-confirm-warning = 核对客户端、目标、完整修改前后正文及版本。确认仅允许该变更在两分钟内执行。结果不明时不能重试，请人工检查 Zotero；不提供自动撤销。
zmp-state-changed = 请求已过期、变化或不再获准，请重新准备预览。
