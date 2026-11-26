# providers

模型适配器：`ctx.llm` 的 provider 实现。每个子目录是一个可以独立启用的模型后端。

| 目录 | provider 名 | 默认地址 | 凭据变量 |
|---|---|---|---|
| `llm-anthropic` | `anthropic` | `https://api.anthropic.com` | `ANTHROPIC_API_KEY` |
| `llm-deepseek` | `deepseek` | `https://api.deepseek.com` | `DEEPSEEK_API_KEY` |
| `llm-doubao` | `doubao` | `https://ark.cn-beijing.volces.com/api/v3` | `ARK_API_KEY` |

`llm-anthropic` 实现 Anthropic Messages API（`POST /v1/messages`），与 OpenAI 兼容
适配器不共用协议基类；它默认启用并指向中转，`llm-deepseek` 保留为可选的官方
DeepSeek 对话后端，默认装配不加载。

## 为什么和 `packages/llm/` 分开

- `packages/llm/llm` 是**接缝**，只声明 `LlmAdapter` 契约，不含任何厂商信息
- `packages/llm/llm-openai-compatible` 是**协议基类**，两个 provider 共用同一套 SSE 实现
- `providers/` 下才是**具体厂商**：地址、凭据、默认模型

这样分层的好处：换模型只动 `providers/`，接缝与协议实现不受影响。

## 新增一个模型（以某厂 X 为例）

前提：该厂实现 OpenAI 兼容的 `/chat/completions` SSE 协议。

1. 复制 `llm-deepseek` 目录，改名为 `llm-x`
2. 改 `package.json` 的 `name` 与 `description`
3. 改 `src/index.ts` 里四个值：`provider`、`apiKeyEnv`、`defaultBaseUrl`、`defaultModel`
4. 在 `cordis.yml` 加一行：

```yaml
- id: llm-x
  name: '@coridis/llm-x'
  config:
    apiKeyEnv: X_API_KEY
```

5. 补依赖声明：根 `package.json` 的 `devDependencies` 与 `apps/cli/package.json` 的 `dependencies`

如果该厂协议**不兼容** OpenAI（比如报文结构不同、鉴权要签名），那就不要复用
`llm-openai-compatible`，而在自己的包里实现 `LlmAdapter` 接口。Anthropic 兼容
服务可以复制 `llm-anthropic`，它已经处理了系统提示、`tool_use` 与流式事件。

## 启用哪一个

`ctx.llm` 按 `llm.config.defaultProvider` 选择；未配置时取唯一可用的 provider。
`available()` 取决于凭据是否配置——`ARK_API_KEY` 没配时，豆包适配器会注册但不可用。
