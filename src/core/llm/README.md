# llm 参考源码

来源：[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/llm/llm/src`，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04），共 13 个文件。许可证：MIT，见 [../LICENSE](../LICENSE)。

本模块定义 provider 中立的模型消息与流式词汇，并提供 `ctx.llm` 适配器注册表。具体 provider（如 `llm-deepseek`）实现 `LlmAdapter`，不在本目录内。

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
| `assistant-stream.ts` | 一次流式尝试的无损紧凑记录与读取 |
| `attribution.ts` | provider 请求的 `User-Agent` 身份 |
| `index.ts` | `LlmRuntime` 服务、适配器注册表与流式调用 API |

## 内部依赖

箭头指向被依赖方。实线是运行时导入或导出，虚线是 `import type`，编译后不产生模块加载。`types.ts` 与 `message.ts` 互为类型引用，形成类型级环，不影响运行时。

```mermaid
flowchart TD
    brand["brand.ts<br/>品牌 ID"]
    error["error.ts<br/>错误基类"]
    apiKey["api-key.ts<br/>API key 校验"]
    attr["attribution.ts<br/>User-Agent"]
    types["types.ts<br/>中性消息与流式词汇"]
    message["message.ts<br/>消息构造"]
    callConfig["call-config.ts<br/>调用配置"]
    content["content.ts<br/>内容块辅助"]
    assembler["assembler.ts<br/>chunk 组装"]
    stream["assistant-stream.ts<br/>流式记录"]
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
    stream --> assembler
    stream -.-> brand
    stream -.-> types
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
    index --> stream
    index --> assembler
    index --> attr
```

分层结论：

- `brand.ts`、`error.ts`、`api-key.ts`、`attribution.ts` 是叶子模块，不依赖其他内部文件。
- `types.ts` 与 `message.ts` 构成类型层的双根，其余类型模块围绕它们展开。
- `assembler.ts` 在 `message.ts` 之上实现 chunk 组装；`assistant-stream.ts` 再包装一层流式记录。
- `index.ts` 是唯一的聚合点，持有 `LlmRuntime` 服务并重新导出其余模块的公开符号。

## 对外依赖

### npm 与 workspace 包

| 包 | 导入符号 | 形式 | 使用模块 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Context` | 导入为值，仅作类型使用 | `index.ts` |
| `@deepseek-ai/dsh-typert-protocol` | `Remote`、`RemoteError`、`TypertRemoteService` | 运行时 + 类型 | `index.ts` |
| `@deepseek-ai/dsh-util-values` | `assertNever`、`deepFreeze`、`snapshotJsonValue` | 运行时 | `assembler.ts`、`assistant-stream.ts`、`content.ts`、`index.ts`、`message.ts` |
| `@deepseek-ai/dsh-brand` | `brandString`、`Branded` | 运行时 + 类型 | `assembler.ts`、`brand.ts`、`message.ts`、`types.ts` |
| `@deepseek-ai/dsh-attachment` | `FileAttachmentRef`、`ImageAttachmentRef`、`ImageRequestTarget`、`AttachmentStore`、`ImageMediaType`、`RequestImageAttachment` | 仅类型 | `content.ts`、`index.ts`、`types.ts` |
| `@deepseek-ai/dsh-package-manifest` | `LocalizedText` | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-util-crypto` | `randomUUID` | 运行时 | `message.ts` |
| `@deepseek-ai/schemastery` | `z` | 运行时 | `retry-policy.ts` |
| `@deepseek-ai/dsh-timeout` | `MAX_TIMER_DELAY_MS` | 运行时 | `retry-policy.ts` |

### Node 内建

| 模块 | 导入符号 | 使用模块 |
|---|---|---|
| `node:module` | `createRequire` | `attribution.ts` |

运行时真正会加载的外部模块是 `@deepseek-ai/dsh-typert-protocol`、`@deepseek-ai/dsh-util-values`、`@deepseek-ai/dsh-brand`、`@deepseek-ai/dsh-util-crypto`、`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-timeout`、`node:module`，以及 `index.ts` 中的 Cordis；其余全是类型导入。
