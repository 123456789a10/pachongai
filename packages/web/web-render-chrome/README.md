# @coridis/web-render-chrome

基于本机 Chrome 的渲染抓取后端，注册到 `ctx.web`，provider id 为 `chrome`。

## 与 `web-fetch-deepseek` 的分工

| | `web-fetch-deepseek` | `web-render-chrome` |
|---|---|---|
| 抓取位置 | DeepSeek 服务端 | 本机 Chrome |
| 拿到的内容 | 页面 Markdown | 渲染后的 DOM |
| JS 渲染页面 | 由服务端处理 | 有内容 |
| 内存开销 | 无本地开销 | 单实例 300~500 MB |
| 适用 | 公网静态页、正文抽取 | 懒加载、分页、标签页、折叠区 |

## 怎么启用

`ctx.web` 在有多个可用 provider 且未显式配置时会报 `WEB_PROVIDER_AMBIGUOUS`，
因此启用时必须同时指定：

```yaml
- id: web
  name: '@coridis/web'
  config:
    fetchProvider: 'chrome'    # 默认是 'deepseek-fetch-api'

- id: web-render-chrome
  name: '@coridis/web-render-chrome'
  config:
    virtualTimeBudgetMs: 12000
    userAgent: Mozilla/5.0 (compatible; coridis-bot/0.1)
```

`userAgent` 必须与 `robots.userAgent` 一致，否则 robots 判定与实际请求的 UA 不符。

## 交互模式（actions）与 `--dump-dom`

不带 `actions` 时走 `--dump-dom`：Chrome 渲染完把 DOM 打到 stdout，超时由
`--virtual-time-budget` 与 `--timeout` 控制。传了 `actions`（见 `WebFetchAction`）
时改用 CDP：以 `--remote-debugging-port=0` 启动临时 profile 的 Chrome，连上
WebSocket 后 `Page.navigate`，轮询 `readyState === 'complete'`，依次执行
`click` / `scroll` / `wait`，再导出 `{ href, html }`。

CDP 模式下**不能**带 `--virtual-time-budget` 与 `--timeout`，它们只服务于
`--dump-dom`；在 CDP 模式下出现会让新建的 page target 立即失效（报
`Session with given id not found`）。超时改由 `timeoutMs` / `pageTimeoutMs` 控制。

## 本人账号的站点会话

`siteCookiesEnv`（默认 `CORIDIS_SITE_COOKIES`）指向 `.env` 里的 JSON 对象，
键为域名后缀、值为 `Cookie` 头，与 `web-fetch-http` 共用同一份配置。
URL 命中域名时，渲染前经 CDP `Network.setCookies` 注入 Cookie 再 `Page.navigate`，
因此即使不带 `actions` 也会走 CDP 路径（`--dump-dom` 没有注入 Cookie 的入口）；
未命中域名或未配置时一切照旧走 `--dump-dom`。Cookie 只注入到命中域名对应的那一次
渲染，临时 profile 在渲染结束后删除，不在磁盘上留存登录态。

## 边界

- **不做反爬对抗**：不使用代理、不伪造浏览器指纹、不处理验证码。
- 遇到人机校验页时原样返回，由上游判定失败，不要在这里重试。
- 默认**串行**执行：Chrome 单实例内存开销大，并发会直接压垮小内存机器。
- `--dump-dom` 不暴露 HTTP 状态码，返回值固定为 `200`，`contentType` 标记为
  `text/html; rendered`。需要真实状态码时用返回 Markdown 的 Fetch API 后端。

## 按请求切换

`ctx.web.fetch()` 支持在请求里指定后端，同一个进程可以混用：

```ts
await ctx.web.fetch({ url, provider: 'chrome' })  // 本机渲染
await ctx.web.fetch({ url })                      // 走全局配置（DeepSeek Fetch）
```

`web_fetch` 工具同样暴露 `provider` 参数，模型可按页面类型自行选择：
公网正文用默认后端，只有 JS 渲染页才需要 chrome。
