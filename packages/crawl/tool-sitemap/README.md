# @coridis/tool-sitemap

面向模型的 `discover_urls` 工具：从站点的 robots.txt 声明与站点地图中发现公开地址。

- 角色：Consumer
- 注入：`tools`、`web`、`robots`
- 日志：`tool-sitemap:discover`

## 做什么

- 读取 `ctx.robots.sitemaps()` 拿到的 `Sitemap:` 声明；没有声明时回退 `<origin>/sitemap.xml`；
- `sitemapindex` 展开子地图（受 `maxSitemaps` 约束），`urlset` 抽 `<loc>`，
  支持 CDATA 与 XML 实体，`.xml.gz` 由 `web-fetch-http` 解压；
- 逐条过 `ctx.robots.check()`，默认过滤禁止抓取的路径，并在回执里说明过滤数量；
- 支持 `path_prefix`、`contains`、`max_urls` 收窄，另有 `timeBudgetMs` 总预算；
- 回执注明来源、读取失败或被 robots 拒绝的站点地图；无结果时给出改用
  `web_search` 找公开栏目页 / 详情页的建议。

显式传入站点地图地址时先做 robots 判定，被拒绝即抛错，不改试同站其他地图。

## 不做什么

只读取站点主动公开的地址清单；不做全网扫描、站内爬行或反爬对抗。

## 配置

| 字段 | 默认值 | 说明 |
|---|---|---|
| `maxSitemaps` | 10 | 单次调用最多读取的站点地图数量（含子地图） |
| `maxUrls` | 200 | 返回地址上限 |
| `timeBudgetMs` | 30000 | 单次调用的总时间预算 |
| `respectRobots` | true | 是否逐条做 robots 判定并过滤禁止项 |
