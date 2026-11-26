# @coridis/llm-anthropic

Anthropic Messages API 适配器，注册到 `ctx.llm`。凭据只从环境变量读取。

- 角色：Provider
- provider id：`anthropic`
- 默认地址：`https://api.anthropic.com`
- 默认凭据变量：`ANTHROPIC_API_KEY`

## 为什么单独实现

`llm-openai-compatible` 走 `POST /chat/completions`，工具调用是 `tool_calls` 字段；
Anthropic 走 `POST /v1/messages`，系统提示在顶层，工具调用与结果都是内容块。
两者报文结构不同，不能复用同一套 SSE 解析。

适配器负责：

1. 把 `system` 消息提取到请求体顶层；
2. 把 `toolCalls` 投影为 `tool_use` 块，把 `tool` 消息投影为 `tool_result` 块；
3. 把 `{ type: 'function', function: { name, description, parameters } }` 工具声明
   转成 `{ name, description, input_schema }`；
4. 解析 `content_block_delta` 的文本与 `input_json_delta`，在块结束时产出
   `tool-call`；
5. 把 `stop_reason` 映射为 `finish`：`tool_use` → `tool-calls`，`max_tokens` →
   `length`。

## 配置

| 字段 | 默认值 | 说明 |
|---|---|---|
| `apiKeyEnv` | `ANTHROPIC_API_KEY` | 读取 Key 的环境变量 |
| `baseUrlEnv` | `ANTHROPIC_BASE_URL` | 读取 base URL 的环境变量；可写到 `/v1` |
| `defaultModel` | `claude-sonnet-5-5` | 未指定模型时的 id |
| `maxTokens` | 8192 | 单次请求的输出上限 |
| `version` | `2023-06-01` | `anthropic-version` 请求头 |

`available()` 只检查 Key 是否存在，不发网络请求。

## 使用中转

中转通常同时提供 Anthropic 与 OpenAI 兼容接口。由于 OpenAI 兼容层可能丢弃
`tools`，对话模型应走 Anthropic 接口：

```yaml
- id: llm-anthropic
  name: '@coridis/llm-anthropic'
  config:
    apiKeyEnv: ANTHROPIC_RELAY_API_KEY
    baseUrlEnv: ANTHROPIC_RELAY_BASE_URL
    defaultModel: deepseek-v4.1-flash
```

`.env`：

```bash
ANTHROPIC_RELAY_API_KEY=...
ANTHROPIC_RELAY_BASE_URL=http://127.0.0.1:3000
```

搜索与抓取仍使用 `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL`，与本适配器互不影响。
