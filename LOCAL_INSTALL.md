# 本地安装与连接

这是 Windows 本地未签名开发交付，版本 0.0.0，不是公开发行。不要覆盖上游同名包或安装目录。运行环境为 Zotero 10.0.7、Node.js 24.19–24.x、Windows .NET Framework 4.x；仅本机 stdio，其他系统、远程开发、容器、云端客户端未验证。源码项目采用AGPL-3.0-or-later，第三方继续适用各自原许可。系统审查后的新包包含项目LICENSE/NOTICE、第三方声明及许可原文，ZIP的audit/source提供对应源码与构建输入；旧包以原清单为准。签名和公开发行另行处理。

## 安装

1. 仅安装或更新Zotero端插件时使用XPI即可。首次连接AI客户端还需要外部MCP桥接程序：将本地交付目录（包含`bridge`）长期保留；若收到可选完整ZIP，则先解压到独立目录。运行时不下载依赖、不编译凭据助手，不需要全局 npm 安装。
2. 在 Zotero 插件管理器使用“从文件安装”选择`.scaffold/build/`中的 `zotero_mcp_server_yyyyMMddHHmm.xpi`（本地年月日时分，24小时制补零）。若收到完整离线包则选择解压目录中的同名XPI。插件 ID 为 `zotero-mcp-server@wangshang-one`，不会替代 Citation Tracker。需要 Tracker 来源时，另外安装本地 Citation Tracker XPI。旧交付中的`zotero-mcp-server-local.xpi`仍是同一插件。
3. 打开 Zotero MCP Server 设置。服务及来源初始关闭；启用服务，选择各来源的访问级别。Library 默认仅个人库、无笔记或附件正文；群组及内容须明确选择。首次连接建议只读。
4. 设置页显示实例 UUID 与固定回环地址。默认端口 23129；开启前探测已有监听，不发送应用数据或凭据，冲突不自动换端口。Windows Gecko允许地址复用，探测与绑定之间不构成原子OS租约；不要同时启动两个使用同端口的profile。通过 Zotero 高级配置编辑器将 `extensions.zotero-mcp-server-wangshang-one.port` 设为未占用的 1024–65535 整数并重新加载插件；客户端需使用新端口和新连接 profile。

## 通信方式与运行位置

当前链路为“客户端应用 → stdio桥接子进程 → 127.0.0.1回环Socket → Zotero配套插件”。应用中的本地MCP客户端、桥接程序与Zotero须在同一台Windows电脑上；Zotero、服务及获准来源须在读取时可用。只安装XPI提供的是Zotero端，还需由客户端启动bridge中的程序。

MCP标准支持网络传输，但本项目没有实现远程MCP服务，不能直接填写另一台电脑IP使用。若客户端自行保存了获准数据，可在自己的项目中继续离线分析；这取决于客户端实现，本项目不提供分析项目存储。开发自研科研客户端的讨论见[集成方向](doc/SCIENTIFIC_APP_INTEGRATION_PLAN.md)。

## 配对

在设置页打开添加连接窗口，然后在 PowerShell 中运行（替换路径、实例 UUID 与端口）：

```powershell
$node = 'C:\独立Node目录\node.exe'
$cli = 'D:\独立安装目录\bridge\dist\src\live-cli.js'
$state = Join-Path $env:LOCALAPPDATA 'ZoteroMCPServer-wangshang-one'
$profile = [guid]::NewGuid().ToString('N')
& $node $cli pair --profile $profile --state-root $state --instance '设置页的实例UUID' --port 23129 --name 'VS Code / GitHub Copilot'
```

核对终端和 Zotero 中的短码，在 Zotero 原生确认窗口核对来源及范围后允许。原始凭据由程序写入 Windows Credential Manager；不要复制到聊天、参数或客户端 JSON。名称仅用于辨认，不是请求方身份认证。保存或激活中断时使用同一 profile 的 `recover`，不要盲目再次配对。

```powershell
& $node $cli doctor --profile $profile --state-root $state
& $node $cli config --profile $profile --state-root $state
```

`doctor` 只检查连接和授权，不读取论文。将 `config` 输出的 `servers` 条目合并到 VS Code 工作区 `.vscode/mcp.json`，保留已有服务器。只有 `serve` 模式向 stdout 写 MCP 帧；其他 CLI 命令输出状态或配置 JSON，错误用固定码写 stderr。客户端配置只含可执行路径、profile 和非秘密状态目录。需要 JSON 格式不同的客户端请手动转换；不要把本机接口公开到网络。

终端变量只在当前 PowerShell 会话保留；后续使用同一个 profile 和原状态根，不要重新随机生成ID来恢复旧连接。`recover` 只处理该连接的配对状态，不是任意旧格式迁移或损坏文件修复器。更换连接时先在宿主撤销，运行 `forget` 核验清理，再用新 profile 配对；不要将旧合成 CLI 的 repair/reset/upgrade 命令用于此产品入口。

## 有限笔记写入

Library 读写仅支持新增一条子笔记或编辑一条现有笔记；输入是最多 2500 UTF-8 字节的纯文本。元数据编辑、批量、合并、删除、附件替换、联网刷新均不开放。先启用笔记读取，再将 Library 设为读写，并创建、核对和批准一个新连接。既有只读连接不会升级；关闭写入会清除所有写入许可，再开启仍需新批准连接。

模型先调用 `library_prepare_note`，在 Zotero 设置的“等待审核的笔记变更”选择请求，查看完整正文、目标、客户端及版本；原生窗口默认取消。只有在此确认后才能调用 `library_execute_note`，两分钟过期。参数或对象变化必须重新预览；模型说“已获同意”没有作用。

`library_note_result` 查询同一操作的持久结果。committed 表示保存已返回；unknown 表示可能已写入，必须人工核对，不能重试此操作或自动另建操作代替。重复执行同一 ID 不再次写入。重启会使未执行确认过期；执行中断变为 unknown。不承诺文件记录与 Zotero 跨事务原子性、通用撤销或取消后的回滚。操作记录在 Zotero profile 的独立插件目录，包含必要的笔记预览；不会把操作标记写进条目、标签或其他元数据。

工程上限为256个保留操作及1MiB记录文件，完整请求另限4KiB（转义后的正文也计入）；没有自动历史淘汰或清空UI。达到上限时拒绝新写入；保留证据后停用插件再人工管理，不以删除记录替代未知操作核对。

## 暂停、撤销与卸载

- 暂停只停止当前会话读取；持久服务开关关闭会停止监听，均保留既有批准。重新启用不会扩权。
- 在 Zotero 设置撤销连接会阻止后续请求；移除客户端 JSON 本身不会撤销 Zotero 授权。
- 撤销后运行 `forget --profile ... --state-root ...` 删除该 profile 精确凭据并归档本地记录；Zotero 不在线也可清理本地凭据，但该命令不替代宿主撤销。不要清理整个 Windows 凭据库。
- 完整卸载：先撤销各连接、停止客户端并移除配置，逐个 forget，再卸载配套插件。插件不会自动删除授权/预览证据；需要时在备份后删除 profile 下 `zotero-mcp-server-wangshang-one` 的插件状态目录及所选客户端状态目录。不要删除 Zotero 文献库或 `zotero.sqlite`。

升级不读取合成测试状态或上游配置。未知、旧式或损坏记录会拒绝，保留文件并要求人工核对；不自动重置授权。凭据、完整笔记、库内容及异常文本不进入诊断输出。实例 UUID 是绑定标识，不提供抵御同一 OS 账户恶意程序的加密宿主认证。

## 验证边界

生成测试库的准确安装、运行版本、计数、性能数据和已知限制由源码仓库 `doc/VALIDATION_RECORDS.md` 的阶段5/6记录维护。日常文献库、真实账号与双设备同步未参与自动验收；不能把生成数据验证记作这些场景通过。PDF 指定物理页仅对已检查的 10.0.7 启用。10000项库目录是保护阈值，宿主仍先分配原生ID数组；不保证任意规模库的内存上界。

本指南在源码中更新后，既有ZIP内的 `LOCAL-INSTALL.md` 仍是打包时副本，不改写旧交付摘要。新包需重新记录manifest/XPI/ZIP摘要及其适用验证。
