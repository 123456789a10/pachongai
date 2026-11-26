# @coridis/web-fetch-deepseek

DeepSeek Fetch API 后端，注册到 `ctx.web`，provider id 为 `deepseek-fetch-api`。

- 角色：Provider
- 注入：`web`
- 日志：`web-fetch-deepseek:register`

## 行为

- `POST {base}/v1/tools/fetch`，请求体 `{ url }`，鉴权 `Authorization: Bearer <key>`；
- 响应取 `content`（页面 Markdown），映射为 `text`，状态固定为 200；
- 接口不返回目标站状态码与最终 URL，无可用内容时直接报错，因此成功即视为取到页面；
- 服务端抓取，无法访问内网与本机地址。

## 配置

| 字段 | 默认值 | 说明 |
|---|---|---|
| `apiKeyEnv` | `DEEPSEEK_API_KEY` | 读取 Key 的环境变量 |
| `baseUrlEnv` | `DEEPSEEK_BASE_URL` | 读取 base URL 的环境变量 |
| `timeoutMs` | 30000 | 单次请求超时 |

`available()` 只检查 Key 是否存在，不发网络请求。
