# @coridis/web-search-serper

Serper.dev（Google）搜索后端，注册到 `ctx.web`。

- 角色：Provider，provider id 为 `serper-search-api`
- 接口：`POST https://google.serper.dev/search`
- 凭据：从 `SERPER_API_KEY` 读取

## 请求映射

| 契约字段 | API 字段 | 说明 |
|---|---|---|
| `query` | `q` | 原样透传，支持 Google 搜索语法 |
| `maxResults` | `num` | 与配置取较小值，钳制到 1～100 |
| 配置 `gl` | `gl` | 国家/地区代码，未设置时不发送 |
| 配置 `hl` | `hl` | 界面语言，未设置时不发送 |

## 响应映射

`organic[]` 的 `title`、`link`、`snippet` 分别映射到 `title`、`url`、`snippet`；
答案框、知识图谱与相关搜索不进入契约。

## 错误

非 2xx 响应归一为 `WebError`，错误码 `WEB_PROVIDER_ERROR`；408、429 与 5xx
在消息中标注可重试，但不自动重试。响应结构不合法时返回 `WEB_PROVIDER_INVALID_RESPONSE`。

## 配置

| 字段 | 默认值 |
|---|---|
| `apiKeyEnv` | `SERPER_API_KEY` |
| `baseUrl` | `https://google.serper.dev` |
| `maxResults` | 10 |
| `timeoutMs` | 30000 |
| `gl` / `hl` | 未设置 |

没有 Key 时 provider 仍注册，但 `available()` 为 false，不参与 `web_search` 的后端列表。

## 文件

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 插件入口：读取环境变量、装配 provider |
| `src/provider.ts` | 请求字段与响应结果的映射 |
| `src/transport.ts` | HTTP 请求、超时与错误归一 |
