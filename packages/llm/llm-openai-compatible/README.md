# @coridis/llm-openai-compatible

OpenAI 兼容协议的流式适配器基类。DeepSeek 与火山方舟（豆包）都实现
`POST {baseUrl}/chat/completions` 的 SSE 协议，差异只有三处：

| 差异 | DeepSeek | 豆包（方舟） |
|---|---|---|
| base URL | `https://api.deepseek.com` | `https://ark.cn-beijing.volces.com/api/v3` |
| 凭据变量 | `DEEPSEEK_API_KEY` | `ARK_API_KEY` |
| 默认模型 | `deepseek-flash` | `doubao-seed-2-1-pro-260915` |

因此把协议实现放在这里，provider 包只声明这三个值。

## 为什么不做成一个 provider

不同 provider 的**默认模型与凭据变量不同**，如果合成一个包，配置里就必须出现
`provider: 'deepseek' | 'doubao'` 这种分支；而 `ctx.llm` 的注册键本来就是 provider 名，
拆开后每个 provider 包都能独立启用、独立配置，与项目其它接缝的形态一致。

## 不做的事

- 不读 `.env`：凭据只从 `process.env` 读，落盘由使用者自己负责
- 不重试：重试属于策略层，应由 `llm/stream` 瀑布上的插件实现
