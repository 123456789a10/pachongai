# tool-executor-ptc 参考源码

来源：[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/core/tool-executor-ptc/src`，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04）。许可证：MIT，见 [../LICENSE](../LICENSE)。

PTC（programmatic tool calling）执行器：模型不再逐个调用工具，而是写一段 TypeScript 或
Python 程序，通过生成的 SDK 调用工具。当前共 13 个文件。

## 模块职责

| 文件 | 职责 |
|---|---|
| `index.ts` | 插件入口与 `PtcToolExecutor`：注册 `run_code` 工具、生成 SDK、转发调用 |
| `ptc.ts` | 程序运行时：沙箱、调用绑定、结果回填与取消 |
| `ptc-calls.ts` | 单次程序执行的会话记录与错误处理 |
| `ts-types.ts` | TypeScript SDK 的类型渲染 |
| `py-types.ts` | Python SDK 的类型渲染 |
| `config.ts` | 执行器配置 schema |
| `errors.ts` | 执行失败、调用上限与重置错误 |
| `runtime-types.ts` | 运行时与日志类型 |
| `types.ts` | 对外类型词汇 |
| `client.ts` | 客户端类型入口 |

## 对外依赖

| 包 | 用途 |
|---|---|
| `@deepseek-ai/cordis` | 上下文、作用域符号与插件生命周期 |
| `@deepseek-ai/schemastery` | 配置 schema |
| `@deepseek-ai/dsh-agent` | `Agent` 类型 |
| `@deepseek-ai/dsh-brand` | 品牌化字符串 id |
| `@deepseek-ai/dsh-llm` | 消息、工具 schema、`HarnessError` |
| `@deepseek-ai/dsh-ptc-runtime` | 程序运行时契约 |
| `@deepseek-ai/dsh-sandbox` | 沙箱策略、升级审批 |
| `@deepseek-ai/dsh-scope` | 作用域载体 |
| `@deepseek-ai/dsh-session` | 会话 id |
| `@deepseek-ai/dsh-tools` | 工具定义、schema 投影、执行流水线 |
| `@deepseek-ai/dsh-util-values` | `deepFreeze`、JSON 快照 |
| `@deepseek-ai/dsh-user-approval`、`dsh-working-directory`、`dsh-sandbox-policy` | 仅类型增强 |

## 防御性与冗余评估

这是 `packages/core` 中防御性与复杂度最高的一块：沙箱、审批、调用上限、两种语言的 SDK
渲染、程序级取消与错误分类。爬虫 agent 用普通的逐工具调用即可完成采集，不需要让模型写程序
调用工具。因此本模块对当前项目完全冗余，可以整模块删除。
