# @coridis/web-render-chrome

基于本机 Chrome 的渲染抓取后端，注册到 `ctx.web`，provider id 为 `chrome`。

## 与 `web-fetch-http` 的分工

| | `web-fetch-http` | `web-render-chrome` |
|---|---|---|
| 拿到的内容 | 服务端返回的 HTML | 渲染后的 DOM |
| JS 渲染页面 | 空壳 | 有内容 |
| 内存开销 | 几十 MB | 单实例 300~500 MB |
| 适用 | 静态页、接口 | 懒加载、分页、标签页、折叠区 |

## 怎么启用

`ctx.web` 在有多个可用 provider 且未显式配置时会报 `WEB_PROVIDER_AMBIGUOUS`，
因此启用时必须同时指定：

```yaml
- id: web
  name: '@coridis/web'
  config:
    fetchProvider: 'chrome'    # 默认是 'http'

- id: web-render-chrome
  name: '@coridis/web-render-chrome'
  config:
    virtualTimeBudgetMs: 12000
    userAgent: coridis-bot/0.1
```

`userAgent` 必须与 `robots.userAgent` 一致，否则 robots 判定与实际请求的 UA 不符。

## 边界

- **不做反爬对抗**：不使用代理、不伪造浏览器指纹、不处理验证码。
- 遇到人机校验页时原样返回，由上游判定失败，不要在这里重试。
- 默认**串行**执行：Chrome 单实例内存开销大，并发会直接压垮小内存机器。
- `--dump-dom` 不暴露 HTTP 状态码，返回值固定为 `200`，`contentType` 标记为
  `text/html; rendered`。需要真实状态码时用 `web-fetch-http`。

## 按请求切换

`ctx.web.fetch()` 支持在请求里指定后端，同一个进程可以混用：

```ts
await ctx.web.fetch({ url, provider: 'chrome' })  // 渲染
await ctx.web.fetch({ url })                      // 走全局配置（http）
```

`web_fetch` 工具同样暴露 `provider` 参数，模型可按页面类型自行选择：
静态页用 http（几百毫秒），JS 渲染页用 chrome（数秒）。
