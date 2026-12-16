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

## 作为升级后端

`web.yml` 的默认抓取后端是零成本的 `http`。Firecrawl 是首选的升级目标，排在
本机 `chrome` 之前：

- 直连失败时，`web_fetch` 先换到 Firecrawl；
- 直连只拿到空壳（长链接稀少且正文偏少）或验证页时，按 `firecrawl` → `chrome` 重抓；
- `format=outline` 要 HTML 时，同样按 `http` → `firecrawl` → `chrome` 的顺序询问。

排在 `chrome` 前面是实测的结果：UNESCO 世界遗产中心页面 Chrome 等 15.1 秒只拿到
「请稍候…」Cloudflare 验证页，Firecrawl 1.5 秒拿回 16,488 字正文。它按次计费、
有配额上限，因此只在直连拿不到正文时才用；未配 Key 或额度耗尽（402）时退出选择，
由 `chrome` 顶上。

## 计费保护

Firecrawl 按次计费，额度按账号计，一次失控的翻页或选择器试错就能耗掉整月配额。
因此 provider 自带三道闸：

- **PDF 地址直接拒绝**：PDF 按页计费，一本几百页的年鉴一次就能吃掉整月额度。
  命中 `.pdf`（含查询串里的）时抛错，不发起计费请求；
- **`maxCalls` 单进程上限**：累计发起次数达到上限后 `available()` 转为 false，
  工具自动改用其他后端。默认 0（不限），`web.yml` 设为 100——月额度约 1000 点，
  100 次最多吃掉一成；
- **402 后退出**：额度耗尽不会自愈，收到 402 时记住并让 `available()` 转 false，
  后续调用在选择阶段就被跳过，不再打接口。

同一 URL 的重复抓取由接缝层的 LRU 缓存挡掉（见 `@coridis/web` 的 `fetchCacheSize`）。

## 配置

| 字段 | 默认值 | 说明 |
|---|---|---|
| `apiKeyEnv` | `FIRECRAWL_API_KEY` | 读取 Key 的环境变量 |
| `baseUrlEnv` | `FIRECRAWL_BASE_URL` | 读取 base URL 的环境变量；自建实例或本机 [firecrawl-runner](../firecrawl-runner/README.md) 指向自己的地址 |
| `timeoutMs` | 60000 | 单次请求超时 |
| `maxCalls` | 0 | 单进程计费抓取上限；0 不限，`web.yml` 设为 100 |

`available()` 只检查 Key 是否存在与调用次数，不发网络请求。没有 Key 时 provider 仍注册，
但不参与选择——单后端配置不会因此变成「多个可用后端」的歧义。
