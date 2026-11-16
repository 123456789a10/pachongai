# @coridis/llm-doubao

火山方舟（豆包）模型适配器，provider 名为 `doubao`。

## 配置

```yaml
- id: llm-doubao
  name: '@coridis/llm-doubao'
  config:
    apiKeyEnv: ARK_API_KEY
    baseUrlEnv: ARK_BASE_URL
    defaultModel: doubao-seed-2-1-pro-260915
```

| 环境变量 | 说明 |
|---|---|
| `ARK_API_KEY` | 方舟 API Key，`Bearer` 鉴权 |
| `ARK_BASE_URL` | 可选，默认 `https://ark.cn-beijing.volces.com/api/v3` |

## 模型 id 的坑

方舟的 `model` 支持两种写法：

- **模型 ID**：`doubao-seed-2-1-pro-260915`，带日期后缀，**会随版本迭代失效**
- **接入点 ID**：`ep-2024xxxx-xxxxx`，在控制台自建推理接入点后获得

上线前请以火山引擎控制台的「模型列表」为准，别把示例里的 id 当成长期有效的。

## 切换 provider

```ts
await ctx.agentLoop.submit(sessionId, '你好')   // 用 agent-loop 的 defaultModel
```

或在 `cordis.yml` 里把 `agent-loop.config.defaultModel` 改成豆包的模型 id，
并在 `llm.config.defaultProvider` 指定 `doubao`。
