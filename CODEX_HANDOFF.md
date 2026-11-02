# Zotero MCP Server 工作交接

本文件记录当前工程状态与下一步；架构、协议、安装和验证分别由[文档索引](doc/README.md)指定的文档维护。

## 当前检查点

阶段5「只读整体验收与本地交付」及阶段6有限笔记新增/编辑，已完成当前Windows本地开发范围。产品使用live-cli、真实配套XPI、Tracker/Library只读以及每次原生确认的有限笔记操作。当前不需要重做已记录通过的生成环境工作。阶段规格与仍未验收范围见[实施计划](IMPLEMENTATION_PLAN.md)。

已按[八轮计划](IMPLEMENTATION_PLAN.md#系统审查与修正)完成现有功能的首遍系统审查，修复产品启动竞态、读取授权保存缺少确认、设置清理中断和本地包缺少项目许可/对应源码四类问题；通信、Library、Tracker及笔记链路已核对并执行适用回归。基线为main/`c840c18`，开始执行时已有三份计划文档修改；17个文件已作为`00976ec`提交并推送私有main，没有版本或依赖变更。当前收尾文档单独同步，最新revision以Git为准。

已按用户授权创建[wangshang-one/zotero-mcp-server](https://github.com/wangshang-one/zotero-mcp-server)并推送初始源码提交`cabf3ec`，默认分支为main；本次修复推送后再次核对isPrivate=true及远端提交一致。项目采用AGPL-3.0-or-later，第三方依赖原文、版本摘要及功能借鉴声明见[第三方声明](THIRD_PARTY_NOTICES.md)。没有npm/XPI或GitHub Release发布，没有版本变更。相邻Tracker仓库的未提交文档及源码工作保留，本轮未提交它。

## 关键实现边界

- 产品读取使用bridge/provider4/5、authority schema5和客户端profile schema3；写入批准与结果在独立schema1 ledger中。旧合成CLI/冻结候选保持隔离，新来源或读写级别均不提升旧客户端批准。
- Library内置提供者通过受支持Zotero JS API读取；库授权绑定本地libraryID、库类型和稳定groupID。Tracker提供source-owned只读门面，中心核对固定AddonManager owner与当前API实例。
- 服务和来源默认关闭，原生设置管理配对/来源/撤销；模型不能确认自己的写入或修改授权。笔记未知结果不重试，取消不回滚已保存内容。
- Tracker源端曾在实际XPI启动中暴露bootstrap缺少AbortController的问题，已用其既有构造器适配器修正；现有实际产品证据只覆盖新存储及空快照，不代表填充缓存、历史迁移或后台监控已验收。

## 证据与交付

最终本地包、Tracker规定导出的XPI、实际输入哈希、双语原生/VS Code运行、容量、敏感诊断和精确资源清理由[阶段5/6验证](doc/VALIDATION_RECORDS.md#阶段5与6-本地交付及有限笔记写入)及最终证据索引（本机证据：`.artifacts/phase56-20261101/final-evidence.json`）维护。`.artifacts/`被Git忽略；这些是该机器上的证据，不随普通克隆提供。

本轮范围、缺陷复现、普通回归、Tracker源端回归和新包原生组合验证见[系统审查记录](doc/VALIDATION_RECORDS.md#系统审查执行2026-11-02)，本机证据位于 `.artifacts/system-review-20261102/`。新包为 `.artifacts/local-delivery-6cdcc71c6adc4bb69f61bedec49dd572`，manifest摘要 `a89cb34cdd4123b1c68ac9a6aca300afeda668bcea6c366fb455b5961ae07607`，已含项目/第三方声明与对应源码。旧阶段包保持原字节；新包的文档是打包时副本，收尾运行记录以后续源码文档为准。此前整理和私有提交的证据仍单独保留，不替代本轮检查。

## 下一步与未验收范围

1. 本轮MCP修复的私有源码提交/推送已完成，安装包和本机证据未上传。后续若准备正式发行，先确定发行身份与签名方案，再按实施计划补干净机器及升级/回滚验证；仓库继续私有，不把源码同步当作发行验收。
2. 原创许可、第三方声明和对应源码已进入新包；17个锁定依赖的清单与18份原文已复核，完整供应链审计及公开分发复核仍未完成。新包仅供本地开发验证。日常库/账号或真实文献库写入须另行明确安排。
3. 真实读屏朗读、Copilot人工流程的原始工具载荷/信任提示和部分权限操作、跨平台/跨用户、OS重启/真实断电、任意外部改写及长期容量仍按原证据标为未测，不替代或推翻已完成的本地生成环境范围。
4. Tracker日常产品/网络监控、填充生产缓存、历史迁移和真实双设备同步不在本次验收范围；不以生成数据安装通过声称生产就绪。其全局生命周期整理继续单独延后。

## 继续工作的约束

使用支持的Node24.x和`npm.cmd`，不改持久PATH或日常配置。开始改动前记录当前提交并保护现有修改，分别检查涉及的项目状态；源码与测试类型检查不能省略。原生探针只操作本次生成profile、确切进程和测试凭据；未明确安排时不启动旧人工入口、读取凭据或连接日常库。跨项目修改遵守Tracker自己的AGENTS、记录、版本及导出规则。本项目文档职责与维护流程见[索引](doc/README.md#维护与记录规则)。
