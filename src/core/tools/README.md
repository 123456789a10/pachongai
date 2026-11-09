# tools 参考源码

来源：[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/core/tools/src`，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04），共 9 个文件、3,710 行。许可证：MIT，见 [../LICENSE](../LICENSE)。

工具定义、参数 schema、注册表、执行管线与批处理。模型只通过 `ToolSchema` 看到工具；执行器负责把调用分派给插件拥有的实现。

## 模块职责

| 文件 | 行数 | 职责 |
|---|---|---|
| `index.ts` | 412 | `ToolsService` 注册表、工具激活、限制与作用域 |
| `pipeline.ts` | 771 | 执行管线：调度、guard、审批与结果归一化 |
| `json-schema.ts` | 656 | JSON Schema 子集校验器与 schema 类型 |
| `schema.ts` | 646 | TypeScript schema DSL、参数推导与 `defineTool` |
| `contracts.ts` | 391 | 工具定义、执行结果、guard/restriction 与错误类型 |
| `presentation.ts` | 389 | 工具调用的展示视图（通用、终端、diff） |
| `batch.ts` | 285 | 批量准备与并行调用 |
| `executor.ts` | 102 | 执行器接口与批量输入/结果 |
| `events.ts` | 58 | `tools/*` 事件类型增强 |

## 内部依赖

箭头指向被依赖方。

```mermaid
flowchart TD
    presentation["presentation.ts<br/>展示视图"]
    jsonSchema["json-schema.ts<br/>JSON Schema"]
    contracts["contracts.ts<br/>工具契约"]
    executor["executor.ts<br/>执行器接口"]
    schema["schema.ts<br/>schema DSL"]
    events["events.ts<br/>事件"]
    batch["batch.ts<br/>批量执行"]
    pipeline["pipeline.ts<br/>执行管线"]
    index["index.ts<br/>ToolsService"]

    contracts --> jsonSchema
    contracts --> presentation
    executor --> contracts
    schema --> contracts
    schema --> jsonSchema
    schema --> presentation
    events --> contracts
    events --> index
    batch --> contracts
    batch --> executor
    batch --> pipeline
    pipeline --> batch
    pipeline --> contracts
    pipeline --> index
    pipeline --> jsonSchema
    index --> contracts
    index --> executor
    index --> jsonSchema
    index --> presentation
    index --> schema
```

`pipeline.ts` 与 `batch.ts` 互相引用；`index.ts` 是唯一服务入口，其余模块围绕契约与 schema 展开。

## 对外依赖

| 包 | 主要符号 | 形式 | 使用模块 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Context`、`Service` | 运行时 + 类型 | `index.ts`、`pipeline.ts` |
| `@deepseek-ai/dsh-llm` | `HarnessError`、`createToolResultMessage`、`ToolCallBlock`、`ToolSchema`、`ContentBlock` | 运行时 + 类型 | `batch.ts`、`contracts.ts`、`executor.ts`、`index.ts`、`json-schema.ts`、`pipeline.ts`、`presentation.ts`、`schema.ts` |
| `@deepseek-ai/dsh-agent` | `Agent`、`ModelSelection` | 仅类型 | `contracts.ts`、`executor.ts` |
| `@deepseek-ai/dsh-session` | `SessionSeq`、`UserMessage` | 仅类型 | `batch.ts`、`contracts.ts`、`executor.ts`、`pipeline.ts` |
| `@deepseek-ai/dsh-scope` | `scopeOf`、`scopeChainOf`、`scopeTarget`、`Scoped`、`ScopeKey`、`ScopeLayer` | 运行时 + 类型 | `contracts.ts`、`events.ts`、`index.ts`、`pipeline.ts` |
| `@deepseek-ai/dsh-system-prompt` | `PromptSection`、`ToolProviderResult` | 仅类型 | `executor.ts` |
| `@deepseek-ai/dsh-util-values` | `assertNever`、`deepFreeze`、`snapshotJsonValue`、`isJsonValue`、`JsonValue` | 运行时 + 类型 | `batch.ts`、`contracts.ts`、`json-schema.ts`、`pipeline.ts`、`schema.ts` |
| `@deepseek-ai/dsh-user-approval` | 模块增强 | 仅类型 | `pipeline.ts` |
| `@deepseek-ai/schemastery` | `z` | 运行时 | `index.ts` |

## 防御性与冗余评估

| 内容 | 判断 |
|---|---|
| `presentation.ts` | 可整文件删除。它只为 UI 提供工具调用视图；删除后需要把 `contracts.ts`、`schema.ts`、`index.ts` 中的展示类型与投影去掉。 |
| `pipeline.ts` + `batch.ts` | 可替换。它们处理调度、并发、guard、审批与部分结果；最简爬虫工具可以直接串行执行一次调用。 |
| `json-schema.ts` + `schema.ts` | 可替换或删除。完整 JSON Schema 校验与 TypeScript DSL 是主要防御性来源；如果工具参数由代码可信生成，可以只保留简单校验或直接透传。 |
| `contracts.ts` | 核心但偏重。包含 guard、restriction、执行令牌与多种错误；最小实现可只保留 `ToolDefinition`、`ToolResult` 与两个错误。 |
| `index.ts` | 保留。注册、激活与作用域是工具接缝本身。 |
| `executor.ts`、`events.ts` | 保留。体量小，是执行器与事件的契约。 |

结论：tools 不能整模块删除，工具执行是爬虫必需能力。按最小实现，保留 `contracts`、`index`、`executor`、`events`，删除 `presentation`，用简单循环替换 `pipeline` 与 `batch`，把 `schema` 与 `json-schema` 收敛为轻量参数校验，可从 3,710 行压到 300 行左右。
