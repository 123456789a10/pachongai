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

## 已知限制

`ctx.web.fetch()` 的 provider 是**全局选择**，不能按请求切换。也就是同一个进程里
要么全部走渲染，要么全部走静态抓取。按请求切换需要给 `WebFetchRequest` 增加
`render` 字段，属于 `web` 接缝的接口变更，留待设计评审决定。
