# llm 参考源码

来源：[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/llm/llm/src`，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04），共 11 个文件。许可证：MIT，见 [../core/LICENSE](../core/LICENSE)。`llm` 在官方仓库属于 `packages/llm`，不在 `packages/core`，因此本副本与 `src/core` 平级。

本模块定义 provider 中立的模型消息与流式词汇，并提供 `ctx.llm` 适配器注册表。具体 provider（如 `llm-deepseek`）实现 `LlmAdapter`，不在本目录内。已删除 `attribution.ts`（请求 User-Agent）与 `assistant-stream.ts`（流式 replay 记录），二者与爬虫核心无关。

## 模块职责

| 文件 | 职责 |
|---|---|
| `types.ts` | provider 中立的模型消息、内容块与流式词汇 |
| `message.ts` | 消息值类型、身份与不可变构造 |
| `brand.ts` | tool call 与 request id 的品牌类型 |
| `error.ts` | `HarnessError` 基类与稳定错误码 |
| `adapter-failure.ts` | 适配器边界抛错的归一化 |
| `api-key.ts` | provider API key 形状校验 |
| `call-config.ts` | 会话级调用配置、冻结与比较 |
| `retry-policy.ts` | provider 级重试策略配置与解析 |
| `content.ts` | content block 结构辅助与附件投影 |
| `assembler.ts` | 流式 chunk 到 assistant message 的增量组装 |
| `index.ts` | `LlmRuntime` 服务、适配器注册表与流式调用 API |

## 内部依赖

箭头指向被依赖方。实线是运行时导入或导出，虚线是 `import type`，编译后不产生模块加载。`types.ts` 与 `message.ts` 互为类型引用，形成类型级环，不影响运行时。

```mermaid
flowchart TD
    brand["brand.ts<br/>品牌 ID"]
    error["error.ts<br/>错误基类"]
    apiKey["api-key.ts<br/>API key 校验"]
    types["types.ts<br/>中性消息与流式词汇"]
    message["message.ts<br/>消息构造"]
    callConfig["call-config.ts<br/>调用配置"]
    content["content.ts<br/>内容块辅助"]
    assembler["assembler.ts<br/>chunk 组装"]
    failure["adapter-failure.ts<br/>失败归一化"]
    retry["retry-policy.ts<br/>重试策略"]
    index["index.ts<br/>LlmRuntime 与聚合导出"]

    types -.-> brand
    types -.-> message
    message -.-> brand
    message -.-> types
    callConfig -.-> types
    callConfig -.-> brand
    content -.-> types
    content -.-> message
    content -.-> brand
    assembler --> message
    assembler -.-> brand
    assembler -.-> types
    failure --> error
    failure -.-> types
    retry --> error

    index --> types
    index --> message
    index --> retry
    index --> brand
    index --> callConfig
    index --> error
    index --> failure
    index --> apiKey
    index --> content
    index --> assembler
```

分层结论：

- `brand.ts`、`error.ts`、`api-key.ts` 是叶子模块，不依赖其他内部文件。
- `types.ts` 与 `message.ts` 构成类型层的双根，其余类型模块围绕它们展开。
- `assembler.ts` 在 `message.ts` 之上实现 chunk 组装。
- `index.ts` 是唯一的聚合点，持有 `LlmRuntime` 服务并重新导出其余模块的公开符号。

## 对外依赖

### npm 与 workspace 包

| 包 | 导入符号 | 形式 | 使用模块 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Context` | 导入为值，仅作类型使用 | `index.ts` |
| `@deepseek-ai/dsh-typert-protocol` | `Remote`、`RemoteError`、`TypertRemoteService` | 运行时 + 类型 | `index.ts` |
| `@deepseek-ai/dsh-util-values` | `assertNever`、`deepFreeze`、`snapshotJsonValue` | 运行时 | `assembler.ts`、`content.ts`、`index.ts`、`message.ts` |
| `@deepseek-ai/dsh-brand` | `brandString`、`Branded` | 运行时 + 类型 | `assembler.ts`、`brand.ts`、`message.ts`、`types.ts` |
| `@deepseek-ai/dsh-attachment` | `FileAttachmentRef`、`ImageAttachmentRef`、`ImageRequestTarget`、`AttachmentStore`、`ImageMediaType`、`RequestImageAttachment` | 仅类型 | `content.ts`、`index.ts`、`types.ts` |
| `@deepseek-ai/dsh-package-manifest` | `LocalizedText` | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-util-crypto` | `randomUUID` | 运行时 | `message.ts` |
| `@deepseek-ai/schemastery` | `z` | 运行时 | `retry-policy.ts` |
| `@deepseek-ai/dsh-timeout` | `MAX_TIMER_DELAY_MS` | 运行时 | `retry-policy.ts` |

运行时真正会加载的外部模块是 `@deepseek-ai/dsh-typert-protocol`、`@deepseek-ai/dsh-util-values`、`@deepseek-ai/dsh-brand`、`@deepseek-ai/dsh-util-crypto`、`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-timeout`，以及 `index.ts` 中的 Cordis；其余全是类型导入。

## 防御性与冗余评估

| 内容 | 判断 |
|---|---|
| `content.ts` | 可整文件删除。处理图片、文件附件与 offload 投影；爬虫的文本摘要与工具调用不需要多模态。删除后需同步移除 `index.ts` 与 `types.ts` 中的附件引用。 |
| `api-key.ts` | 可整文件删除。只做 key 字符集与空白校验；最简实现直接把环境变量传给 provider。 |
| `brand.ts` | 可整文件删除。`MessageId`、`ToolCallId`、`ProviderRequestId` 等名义类型提供编译期区分；最小实现用 `string` 即可，但改动面较大。 |
| `adapter-failure.ts` | 可整文件删除。把任意抛出值归一化为 `LlmFailure`；简单实现只处理 `Error`。 |
| `call-config.ts` | 可整文件删除。调用配置冻结、相等比较与 agent-loop 请求标记；最少实现可直接传对象。 |
| `retry-policy.ts` | 可删除，但会失去重试。当前实验三不重试；真实爬虫需要网络容错时再加回。 |
| `error.ts` | 只保留一个错误类即可。`HarnessError` 与厂商错误码分类属于防御性扩展。 |
| `assembler.ts` | 保留。把流式 chunk 组装成 assistant message 是模型调用的必要环节。 |
| `message.ts`、`types.ts`、`index.ts` | 保留并裁剪。消息词汇、适配器接缝与服务入口是 llm 核心。 |

结论：llm 不能整模块删除，它是模型调用的接缝。若最小化，保留 `types`、`message`、`assembler`、`error`、`index`，删除 `content`、`api-key`、`brand`、`adapter-failure`、`call-config`、`retry-policy`，可从 3,540 行压到约 1,500 行。
