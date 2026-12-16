# @coridis/firecrawl-runner

兼容 Firecrawl `POST /v2/scrape` 的本机 HTTP 服务，用本机无头 Chrome 渲染页面。

Firecrawl 后端（`@coridis/web-fetch-firecrawl`）只负责把 URL 交给
`{base}/v2/scrape`；真正打开页面、执行 JS 的是这个 runner，而不是 Firecrawl 云端。
把 `FIRECRAWL_BASE_URL` 指向本服务，就能零计费地复用既有 Firecrawl 后端。

## 启动

```bash
# 独立进程，默认监听 127.0.0.1:8787
FIRECRAWL_RUNNER_PORT=8787 ./.local/bin/node --import tsx packages/web/firecrawl-runner/src/bin.ts

# 或在插件装配里挂载（随宿主进程启停）
- id: firecrawl-runner
  name: '@coridis/firecrawl-runner'
  config:
    port: 8787
```

然后把环境变量指向它：

```bash
FIRECRAWL_BASE_URL=http://127.0.0.1:8787
FIRECRAWL_API_KEY=local     # 后端要求非空，本地服务不校验
```

## 接口

- 请求：`POST /v2/scrape`，体为 `{ url, formats: ['markdown' | 'html'], onlyMainContent? }`；
- 响应：`{ success: true, data: { markdown?, html? } }`，与 Firecrawl 云端同形；
- 默认只监听回环地址（`127.0.0.1`），避免把本机渲染能力暴露到外网；
- 请求体上限 256 KB，非 `http:`/`https:` 地址与无 `url` 的请求返回 400，渲染失败返回 500。

## Markdown 转换

渲染后的 DOM 用 cheerio 转 Markdown：标题、段落、链接、图片、强调、列表、引用、
代码块与表格。`script`/`style`/`svg` 等噪声节点直接移除；`onlyMainContent` 为 true
（默认）时再移除 `header`/`footer`/`nav`/`aside` 与对应 `role` 的站点框架节点。
转换不执行页面脚本，也不改写链接。

## 边界

与 `web-render-chrome` 一致：只做渲染，不做反爬对抗（不处理验证码、不伪造指纹）；
默认串行执行，Chrome 单实例内存开销大。`--dump-dom` 不带状态码，所以响应固定成功 200，
需要真实状态码时仍应让直连后端先试。
