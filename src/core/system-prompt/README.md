# system-prompt 参考源码

来源：[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/core/system-prompt/src`，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04），共 1 个文件、698 行。许可证：MIT，见 [../LICENSE](../LICENSE)。

按顺序组装 system prompt：静态 section、动态 context、工具 schema、变量插值，并提供 `system-prompt/assemble` 瀑布供插件改写展示结果。

## 模块职责

| 内容 | 职责 |
|---|---|
| `PromptSection` / `PromptContext` | 有序提示词段与动态上下文 |
| `ToolProvider` / `ToolProviderResult` | 工具 schema 的提供与排序 |
| `SystemPrompt` 服务 | 注册 section、context、变量与工具提供者 |
| `renderPrompt` / `renderContextSections` | 把组装结果渲染为文本 |
| `assemble()` | 执行 `system-prompt/assemble` 瀑布并返回最终 assembly |

## 内部依赖

单文件模块，没有内部导入。外部依赖见下表。

## 对外依赖

| 包 | 导入符号 | 形式 |
|---|---|---|
| `@deepseek-ai/cordis` | `Context`、`Service` | 运行时 + 类型 |
| `@deepseek-ai/dsh-scope` | `AnonymousEntries`、`NamedEntries`、`ScopedLayers`、`scopeTarget`、`Scoped`、`ScopeKey`、`ScopeLayer` | 运行时 + 类型 |
| `@deepseek-ai/dsh-llm` | `ContextSnapshotSection`、`ToolSchema` | 仅类型 |
| `@deepseek-ai/schemastery` | `z` | 运行时 |

## 防御性与冗余评估

- **顺序与保留名校验**：section/context 的 order 必须唯一，工具顺序里 `<unlisted-tools>` 是保留名，重复或未知名称会抛错。对当前爬虫核心，这些校验只有在允许插件自由注册时才需要。
- **变量插值**：`{{var}}` 解析器处理未闭合、未知变量与转义，属于防御性解析；最简提示词可以直接拼接字符串。
- **scoped layers**：section、context、工具提供者都按 scope 分层；没有 scoped 插件时完全是额外开销。
- **运行时上下文快照**：`renderContextSections` 与 `context` 注册服务动态上下文，爬虫核心可以只保留一次性的系统提示词。
- **可删除性**：不能整文件删除。`agent-loop` 依赖 `renderPrompt`、`joinContextSections`、`renderContextSections`；删除等于重写提示词组装。若最小化，保留 `section`、`tools`、`renderPrompt`，删除变量、scope 分层与上下文快照，可把 698 行压到 100 行左右。
