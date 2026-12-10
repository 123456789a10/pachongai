# @coridis/tool-web

面向模型的 `web_fetch` 工具；`web_search` 已拆到 [`@coridis/tool-web-search`](../tool-web-search/)。

- 角色：Consumer
- 注入：`tools`、`web`、`robots`
- 日志：`tool-web:fetch`

## 约定

- 注册即效应：所有贡献都通过 `ctx.effect()` / `ctx.on()` 安装，插件卸载时自动回退。
- 依赖通过 `inject` 声明，加载顺序由服务可用性决定，不做手工 boot 排序。
- 抓取前判定 robots.txt，不允许时不发起请求。

## 后端切换

一次 `web_fetch` 可能换两次后端，结果开头会注明发生了什么：

| 情形 | 触发条件 | 输出首行 |
|---|---|---|
| 默认后端整体失败 | `ctx.web.fetch` 抛错（如 DeepSeek Fetch 404） | `默认后端抓取失败，已改用 firecrawl 重抓` |
| 静态内容偏少 | 正文不足 `thinTextChars` 且渲染后端可用 | `静态抓取内容过少，已改用 firecrawl 重抓` |

重抓按 `firecrawl` → `chrome` 的顺序试，取第一个能给出更完整正文的后端。Firecrawl
在远端渲染，实测比本机 Chrome 快 5～10 倍（0.8～1 秒对 5～10 秒），清洗后的列表也更完整；
Chrome 留作兜底——Firecrawl 未配置凭据、余额不足或被站点拒绝时仍能拿到页面。

调用方显式传 `provider` 时两者都不发生。没有可换的后端时如实抛出原错误。

同一 URL 的重复抓取由 `ctx.web.fetch()` 的进程内 LRU 缓存挡掉（`fetchCacheSize`）：
模型改一次选择器就重抓同一页，远端后端按次计费，这部分开销全部省下。Firecrawl
还会拒绝 `.pdf` 地址（按页计费）并在累计调用达到 `maxCalls` 后退出后端选择。

## 输出上限

正文超过 `fetchMaxOutputChars`（默认 30000 字符）时截断并附 `[已截断]`。回执会整段
进入后续每一步的请求，上限按「一篇文章」而不是「一页 HTML」取；确实要读全文时，
用更窄的抓取范围（详情页、正文选择器）分次取，而不是把上限调大。

## 抓取片段还是结构骨架

默认 `format=text` 交回清洗后的正文。要按 CSS 选择器抽取（典型场景是给 `crawl_pages`
挑条目选择器）时用 `format=outline`，交回带 class / id 的节点骨架，同类兄弟折叠成
「× n」，`ul` 这类匿名集合容器以路径前缀带出。骨架要从标签里画，所以 outline 直接用
渲染后端要 HTML，不去抓一遍注定用不上的 Markdown 正文；连 HTML 都拿不到时才报错，
不假装成功。

`crawl_pages` 选择器不匹配时本来就会在回执里带骨架，所以批量抽取不必先用本工具探路。

## 拦截页与空页

Chrome 只做渲染、不做反爬对抗，验证页与登录墙会带着 `status: 200` 回来。`web_fetch`
在正文**开头 400 字**内匹配 `BLOCKED` 特征词，命中即返回「抓取被站点拦截」并给出合规
替代路径；正文为空（SPA 未挂载）则提示换 `provider=chrome` 重试。两者都不把页面内容
当正文交回模型。
