# @coridis/web-fetch-http

HTTP 直连抓取后端，注册到 `ctx.web`，provider id 为 `http`。

- 角色：Provider
- 注入：`web`
- 日志：`web-fetch-http:register`

## 为什么是默认后端

自己发请求、自己解码，不经过任何远端服务：**零成本、无配额**，实测中文政府站与
新闻站 73～733 ms。对比之下，远端渲染后端按次计费，且额度按账号计。

代价是拿不到依赖 JS 渲染的内容。这类页面由 `web_fetch` / `crawl_pages` 自动升级
到 `chrome`（本机渲染，不要钱）或 `firecrawl`（远端渲染，按次计费）。

## 字符集

中文站点有相当一部分仍是 GB18030/GBK，按 UTF-8 硬解会得到满屏乱码，而乱码一旦
进入模型上下文就无法挽回。解码优先级：

1. 响应头 `Content-Type` 的 `charset`；
2. 文档前 4 KB 里 `<meta charset>` 或 `<meta http-equiv>` 的声明；
3. 都没有时按 UTF-8。

`gb2312` 与 `gbk` 统一按超集 `gb18030` 解码，避免生僻字被替换成问号。

## 响应过滤

- **gzip 站点地图**：按 gzip 魔数 `0x1f 0x8b` 识别并用 `node:zlib` 解压，解压失败
  时退回原字节按文本处理，供 `discover_urls` 读取 `.xml.gz` 站点地图；
- **PDF 抽文字层**：按 Content-Type 或文件头 `%PDF-` 识别 PDF，用 `unpdf`（pdf.js）
  抽取文字层作为正文返回；没有文字层的扫描件明确报错，不把一页空白当正文；
- **图片**：PNG / JPEG / GIF / WebP 四种模型可读格式按魔数识别，字节以 base64 放进
  `image` 字段（`text` 留空），是否读图由 `web_fetch` 调模型决定；其余二进制文件
  （压缩包等，前 512 字节出现 NUL）直接抛错，不把二进制塞进上下文；
- **`application/octet-stream` 仍可能是 HTML**：政府站点与老式 CMS 常这样标注，
  因此这类内容按字节判断而不是只看类型；
- **体积上限**：默认 8 MB，超过即中止，不把内存交给异常响应。

## 配置

| 字段 | 默认值 | 说明 |
|---|---|---|
| `timeoutMs` | 12000 | 单次请求超时；跑分实测成功耗时 p99 约 8 秒，失败站点要尽快让升级候选接手 |
| `maxBytesMb` | 8 | 响应体上限 |
| `userAgent` | `coridis-bot/0.1` | 部分站点按 UA 分流移动版或拒绝默认 UA；`web.yml` 里配置为 `Mozilla/5.0 (compatible; coridis-bot/0.1)`，避免抖音等按爬虫拦成空响应。请求同时带同源 `Referer`：新浪图床对这类浏览器样式 UA 且无 `Referer` 的请求回 403，带上同源地址即恢复 200 |
| `acceptLanguage` | `zh-CN,zh;q=0.9,en;q=0.8` | 只做中文的站点会据此返回中文页面而不是 404 |
| `siteCookiesEnv` | `CORIDIS_SITE_COOKIES` | 读取本人账号站点会话 Cookie 的环境变量名 |

`available()` 恒为 true：它不依赖凭据，也不消耗配额。

## 本人账号的站点会话

需要登录才能查看的页面（例如本人在抖音、微博上的公开主页）可在 `.env` 中配置
`CORIDIS_SITE_COOKIES`：一个 JSON 对象，键是域名后缀，值是原样的 `Cookie` 头。

```text
CORIDIS_SITE_COOKIES={"douyin.com":"sessionid=...; ttwid=..."}
```

- **按域名匹配**：只对命中的主机携带，`www.douyin.com` 命中 `douyin.com`，
  `evil-douyin.com` 不命中；重定向到其他主机时自动去掉，不把凭据发给第三方。
- **只走 HTTPS**（本地回环地址为便于测试放行）：明文 HTTP 不发送 Cookie。
- **配置非法时一个都不带**：解析失败宁可退化为未登录，也不把 Cookie 发给猜出来的主机。
- 该变量是凭据，只放 `.env`，不写进源码、配置、提交或记忆文件。

## 不做什么

不做 JS 执行、不做反爬对抗、不做 OCR。拿不到就让上层升级到渲染后端，停得明确；
图片文字的识别由消费方调用模型完成，本后端只负责取回原始字节。
