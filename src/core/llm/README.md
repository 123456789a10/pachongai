# llm 最小核心

从 [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/llm/llm/src` 裁剪而来，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04）。许可证：MIT，见 [../LICENSE](../LICENSE)。

保留一次模型调用所需的最小词汇与接缝：文本消息、工具调用、用量、结束原因、流式帧、适配器注册表与 `llm/stream` 瀑布。完整上游副本可通过 Git 历史或标签 `reference/upstream-core-903fcde` 取回。

## 模块职责

| 文件 | 职责 |
|---|---|
| `types.ts` | provider 中立的角色、消息、工具声明与流式帧 |
| `index.ts` | `LlmAdapter` 契约、`LlmRuntime` 适配器注册表与流式调用 |

## 内部依赖

箭头指向被依赖方。实线为运行时导入或导出。

```mermaid
flowchart TD
    types["types.ts<br/>消息与流式词汇"]
    index["index.ts<br/>适配器接缝与运行时"]

    index --> types
```

`types.ts` 不依赖内部模块；`index.ts` 在词汇之上实现适配器注册与 waterfall 调用。

## 对外依赖

| 包 | 导入符号 | 形式 | 使用模块 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Service`、`Context` | 运行时 + 类型 | `index.ts` |

`AbortSignal` 与 `AsyncIterable` 来自运行时内置类型，不需要额外依赖。具体 provider 传输（如 DeepSeek 的 SSE 与请求序列化）由独立插件实现。

## 相对上游删除的内容

- `assistant-stream.ts`：无损流式记录与 replay；
- `assembler.ts`：chunk 增量组装；最小实现由 agent-loop 直接累积文本与工具调用；
- `content.ts`：图片、文件附件与 tool update 投影；
- `message.ts`：消息构造器、随机 id、深冻结与来源元数据；
- `error.ts`、`adapter-failure.ts`：错误码体系与失败归一化；
- `api-key.ts`、`attribution.ts`：API key 校验与 User-Agent 身份；
- `call-config.ts`、`retry-policy.ts`：调用配置冻结与重试策略；
- `brand.ts`：名义类型 id，最小实现直接使用 `string`；
- 上游 `index.ts` 中的模型发现、可配置 provider、图片定价、`prepareCall` 一次性校验、原子注册替换与 Typert Remote。
