# @coridis/web-fetch-firecrawl

Firecrawl 抓取后端，注册到 `ctx.web`，provider id 为 `firecrawl`。

- 角色：Provider
- 注入：`web`
- 日志：`web-fetch-firecrawl:register`

## 行为

- `POST {base}/v2/scrape`，鉴权 `Authorization: Bearer <key>`；
- 请求体按 `format` 分两种：
  - 正文（默认）：`{ url, formats: ['markdown'], onlyMainContent: true }`，去掉导航与页脚；
  - HTML（结构骨架用）：`{ url, formats: ['html'], onlyMainContent: false }`，保留整页标签，
    否则列表容器与分页这些正文区之外的节点会一起丢掉；
- 响应取 `data.markdown` 或 `data.html`，映射为 `text`，状态固定为 200；
- 408、429、5xx 在错误信息里标注「可稍后重试」；402（余额不足）等其余 4xx 不标注。

## 作为第二后端

`web.yml` 里默认抓取后端已改为 Firecrawl（DeepSeek Fetch 对中文站点基本只回骨架）。
配了 Key 之后它参与后端选择：

- 默认后端整体失败时，`web_fetch` 自动换到下一个可用后端；
- 静态抓取只拿到骨架（正文短于 `thinTextChars`）时，按 `firecrawl` → `chrome` 的顺序重抓；
- `format=outline` 要 HTML 时，同样按 `firecrawl` → `chrome` 的顺序询问。

远端渲染比本机 Chrome 慢（默认超时 60s），但不受本机网络与浏览器状态影响。

## 计费保护

Firecrawl 按次计费，额度按账号计，一次失控的翻页或选择器试错就能耗掉整月配额。
因此 provider 自带两道闸：

- **PDF 地址直接拒绝**：PDF 按页计费，一本几百页的年鉴一次就能吃掉整月额度。
  命中 `.pdf`（含查询串里的）时抛错，不发起计费请求；
- **`maxCalls` 单进程上限**：累计发起次数达到上限后 `available()` 转为 false，
  工具自动改用其他后端。默认 0（不限），部署时按账号额度设置。

同一 URL 的重复抓取由接缝层的 LRU 缓存挡掉（见 `@coridis/web` 的 `fetchCacheSize`）。

## 配置

| 字段 | 默认值 | 说明 |
|---|---|---|
| `apiKeyEnv` | `FIRECRAWL_API_KEY` | 读取 Key 的环境变量 |
| `baseUrlEnv` | `FIRECRAWL_BASE_URL` | 读取 base URL 的环境变量；自建实例指向自己的地址 |
| `timeoutMs` | 60000 | 单次请求超时 |
| `maxCalls` | 0 | 单进程计费抓取上限；0 不限，达到后退出后端选择 |

`available()` 只检查 Key 是否存在与调用次数，不发网络请求。没有 Key 时 provider 仍注册，
但不参与选择——单后端配置不会因此变成「多个可用后端」的歧义。
