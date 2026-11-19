# @coridis/web-deepseek-api

DeepSeek Search API 后端，注册到 `ctx.web`。

- 角色：Provider，provider id 为 `deepseek-search-api`
- 接口：`POST https://api.deepseek.com/v1/tools/search`
- 凭据：从 `DEEPSEEK_API_KEY` 读取；base URL 可用 `DEEPSEEK_BASE_URL` 覆盖

## 请求映射

| 契约字段 | API 字段 | 说明 |
|---|---|---|
| `query` | `query` | 原样透传，支持 `site:`、`lang:`、`after:` 等搜索语法 |
| `maxResults` | `count` | 与配置取较小值，钳制到 1～50 |
| `originalQuestion` | `ori_question` | 折叠空白后截到 128 字符 |
| `localization` | `localization` | 未设置时不发送 |
| `includeContent` | `need_content` | 默认 false |

## 响应映射

`title`、`url`、`snippet`、`summary`、`content`、`date` 分别映射到
`title`、`url`、`snippet`、`summary`、`content`、`publishedAt`；
`rerank_score`、`site_name`、`site_icon`、`authority` 不进入契约。

## 错误

非 2xx 响应归一为 `WebError`，错误码 `WEB_PROVIDER_ERROR`；408、429 与 5xx
在消息中标注可重试，但不自动重试。响应结构不合法时返回 `WEB_PROVIDER_INVALID_RESPONSE`。

## 配置

| 字段 | 默认值 |
|---|---|
| `apiKeyEnv` | `DEEPSEEK_API_KEY` |
| `baseUrlEnv` | `DEEPSEEK_BASE_URL` |
| `maxResults` | 10 |
| `timeoutMs` | 30000 |
| `needContent` | false |
| `localization` | 未设置 |

## 文件

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 插件入口：读取环境变量、装配 provider |
| `src/provider.ts` | 请求字段与响应结果的映射 |
| `src/transport.ts` | HTTP 请求、超时与错误归一 |
