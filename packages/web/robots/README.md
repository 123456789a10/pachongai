# @coridis/robots

`robots.txt` 的获取、缓存与判定（`ctx.robots`）。

## 为什么是单包，而不是三件套

能力接缝的三件套（Definition / Provider / Consumer）适用于**可替换的能力后端**，
例如解析 HTML、调用模型、读写文件。`robots` 不是这种能力：它只有一种正确实现，
判定规则由 RFC 9309 规定，不存在「换一个 robots 后端」的场景。

因此本包直接提供 `ctx.robots` 服务，形态与 `ctx.tools.restrict()` 这类策略更接近。
将来若需要换缓存后端（例如把 robots 缓存放进存储插件），再把解析与缓存拆开。

## 判定规则

- **取哪个分组**：`User-agent` 与自身 UA 做不区分大小写的子串匹配，**最长匹配优先**，`*` 兜底；
  同一 UA 出现多个分组时按 RFC 9309 合并规则，而不是只取第一组。
- **是否允许**：模式支持 `*` 与结尾 `$`；**最长匹配的规则获胜**，长度相同则 `Allow` 优先。
- **拿不到 robots.txt**：4xx（429 除外）视为无限制；5xx 或网络错误按 RFC 视为不可用，
  默认**拒绝**（`onError: 'deny'`），可配置为 `allow`。
- **本机读取失败时远端代读**：本机网络到不了站点（例如本机连不上 youtube.com）或
  返回 5xx / 429 时，若 `ctx.web` 注册了可用的 `firecrawl` 后端，就用它读取同一份
  `<origin>/robots.txt`，拿到文本仍按同一套规则判定；只有注释或 `Sitemap:` 声明的
  合法空 robots 视为全站允许，空文本、HTML 页面或 `Error 4xx` / `Page Not Found`
  错误页不算 robots.txt（按代读失败处理），远端也失败时才判为不可用。
- **调用方取消不缓存**：请求被取消时直接返回不可用结果，不写入 30 秒不可用缓存；
  远端代读期间被取消同样处理。
- 空 `Disallow:` 表示不限制任何路径。

## 站点地图声明

`parseSitemaps(text)` 提取 robots.txt 中任意位置的 `Sitemap:` 指令（与 `User-agent`
分组无关），去重并忽略注释行。`ctx.robots.sitemaps(url, signal?)` 读取并缓存某站点
robots.txt 的 `Sitemap:` 列表，返回 `{ sitemaps, robotsUrl, cached }`；相对地址按
站点 origin 解析。`discover_urls`（`@coridis/tool-sitemap`）据此读取站点地图。
