# @coridis/web-search-tavily

Tavily 搜索后端，注册到 `ctx.web`。

- 角色：Provider，provider id 为 `tavily-search-api`
- 接口：`POST https://api.tavily.com/search`
- 凭据：从 `TAVILY_API_KEY` 读取

## 请求映射

| 契约字段 | API 字段 | 说明 |
|---|---|---|
| `query` | `query` | 原样透传 |
| `maxResults` | `max_results` | 与配置取较小值，钳制到 1～20 |
| 配置 `searchDepth` | `search_depth` | `basic` / `advanced` / `fast` / `ultra-fast` |
| 配置 `topic` | `topic` | `general` / `news` / `finance`，未设置时不发送 |
| `includeContent` | `include_raw_content` | 仅当为 true 时发送 |

## 响应映射

`results[]` 的 `title`、`url`、`content` 映射到 `title`、`url`、`snippet`；
`includeContent` 为 true 时 `raw_content` 映射到 `content`；顶层 `answer` 映射到结果级
`content`。`score` 不进入契约。

## 错误

非 2xx 响应归一为 `WebError`，错误码 `WEB_PROVIDER_ERROR`；错误体依次读取
`detail`、`detail.error`、`error`、`message`。408、429 与 5xx 在消息中标注可重试，
但不自动重试。

## 配置

| 字段 | 默认值 |
|---|---|
| `apiKeyEnv` | `TAVILY_API_KEY` |
| `baseUrl` | `https://api.tavily.com` |
| `maxResults` | 10 |
| `timeoutMs` | 30000 |
| `searchDepth` | `basic` |
| `topic` | 未设置 |

没有 Key 时 provider 仍注册，但 `available()` 为 false，不参与 `web_search` 的后端列表。

## 文件

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 插件入口：读取环境变量、装配 provider |
| `src/provider.ts` | 请求字段与响应结果的映射 |
| `src/transport.ts` | HTTP 请求、超时与错误归一 |
