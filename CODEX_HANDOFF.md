# Zotero MCP Server 工作交接

本文件记录当前工程状态与下一步；架构、协议、安装和验证分别由[文档索引](doc/README.md)指定的文档维护。

## 当前检查点

阶段5「只读整体验收与本地交付」及阶段6有限笔记新增/编辑，已完成当前Windows本地开发范围。产品使用live-cli、真实配套XPI、Tracker/Library只读以及每次原生确认的有限笔记操作。当前不需要重做已记录通过的生成环境工作。阶段规格与仍未验收范围见[实施计划](IMPLEMENTATION_PLAN.md)。

本轮完成全部项目文档审查和整理：将运行证据集中到[验证记录](doc/VALIDATION_RECORDS.md)，旧合成及独立试验语义移到[旧协议参考](doc/LEGACY_PROTOCOLS.md)，现行设计/契约与交接不再列旧阶段待办。整理前原文保存在[冻结快照](doc/DEVELOPMENT_HISTORY_20261102.md)，2026-10-26历史设计和上游静态审查仍保留。

已按用户授权创建[wangshang-one/zotero-mcp-server](https://github.com/wangshang-one/zotero-mcp-server)并推送初始源码提交`cabf3ec`，默认分支为main，远程已核对为私有。项目采用AGPL-3.0-or-later，第三方依赖原文、版本摘要及功能借鉴声明见[第三方声明](THIRD_PARTY_NOTICES.md)。后续文档提交仅记录交付检查点，最新revision以Git为准；没有npm/XPI或GitHub Release发布，没有版本变更。相邻Tracker仓库的未提交文档及源码工作保留，本轮未提交它。

## 关键实现边界

- 产品读取使用bridge/provider4/5、authority schema5和客户端profile schema3；写入批准与结果在独立schema1 ledger中。旧合成CLI/冻结候选保持隔离，新来源或读写级别均不提升旧客户端批准。
- Library内置提供者通过受支持Zotero JS API读取；库授权绑定本地libraryID、库类型和稳定groupID。Tracker提供source-owned只读门面，中心核对固定AddonManager owner与当前API实例。
- 服务和来源默认关闭，原生设置管理配对/来源/撤销；模型不能确认自己的写入或修改授权。笔记未知结果不重试，取消不回滚已保存内容。
- Tracker源端曾在实际XPI启动中暴露bootstrap缺少AbortController的问题，已用其既有构造器适配器修正；现有实际产品证据只覆盖新存储及空快照，不代表填充缓存、历史迁移或后台监控已验收。

## 证据与交付

最终本地包、Tracker规定导出的XPI、实际输入哈希、双语原生/VS Code运行、容量、敏感诊断和精确资源清理由[阶段5/6验证](doc/VALIDATION_RECORDS.md#阶段5与6-本地交付及有限笔记写入)及最终证据索引（本机证据：`.artifacts/phase56-20261101/final-evidence.json`）维护。`.artifacts/`被Git忽略；这些是该机器上的证据，不随普通克隆提供。

上一轮纯文档整理见[文档整理记录](doc/VALIDATION_RECORDS.md#文档整理验证2026-11-02)。本轮初始源码提交准备重新运行类型检查、构建和普通回归，具体范围及失败记录见[GitHub提交准备](doc/VALIDATION_RECORDS.md#github初始源码提交准备2026-11-02)。既有原生运行仍是继承证据，既有本地包保持原字节；源码中的新许可和安装指南没有改写打包副本，公开二进制前须补复制项目LICENSE/NOTICE并重新记录摘要。

## 下一步与未验收范围

1. 本轮私有源码提交/推送已完成，远程main与初始源码HEAD核对一致；不发布二进制资产。后续按用户需求另行安排Tracker相邻工作树提交或其他开发，可按[安装指南](LOCAL_INSTALL.md)自行安装原本地交付；日常库/账号或文献库写入须另行明确安排。
2. 原创许可与第三方声明已纳入源码；公开二进制仍需新许可复制与完整供应链复核、固定发行身份、助手签名、干净机器及安装/跨版本升级策略。本轮不更新旧安装包。
3. 真实读屏朗读、Copilot人工流程的原始工具载荷/信任提示和部分权限操作、跨平台/跨用户、OS重启/真实断电、任意外部改写及长期容量仍按原证据标为未测，不替代或推翻已完成的本地生成环境范围。
4. Tracker日常产品/网络监控、填充生产缓存、历史迁移和真实双设备同步不在本次验收范围；不以生成数据安装通过声称生产就绪。其全局生命周期整理继续单独延后。

## 继续工作的约束

使用支持的Node24.x和`npm.cmd`，不改持久PATH或日常配置。开始改动前保护无HEAD仓库的现有文件，分别检查两项目状态；源码与测试类型检查不能省略。原生探针只操作本次生成profile、确切进程和测试凭据；未明确安排时不启动旧人工入口、读取凭据或连接日常库。跨项目修改遵守Tracker自己的AGENTS、记录、版本及导出规则。本项目文档职责与维护流程见[索引](doc/README.md#维护与记录规则)。
