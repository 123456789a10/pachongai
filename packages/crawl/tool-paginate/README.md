# @coridis/tool-paginate

面向模型的 `crawl_pages` 工具，消费 `ctx.web`、`ctx.html`、`ctx.robots`。

对应 PRD 的 FR-022（分页串联）、FR-013（URL 去重）、FR-054（来源可追溯）。

## 两种分页模式

| 模式 | 适用 | 写法 |
|---|---|---|
| `url`（默认） | 页码在 URL 里，如 `?page=3` | `url: 'https://x/list?page={page}'` |
| `next` | 靠「下一页」链接翻页 | `page: { mode: 'next', next_selector: 'a.next' }` |

## 内建的约束

- **每页请求前都过 robots**，被拒绝立刻停并说明命中的规则与 robots.txt 地址
- **URL 去重**：去锚点后比较，同一页不会被重复抓两次
- **页间间隔**取 `delay_ms` 与 robots 的 `Crawl-delay` 中较大者
- **每行自动补** `_source_url`、`_fetched_at` 与 `_robots`（本次请求的 robots 判定结果），
  报表可直接追溯，也能证明这一页是在站点允许的前提下抓的
- 命中条目为 0、找不到下一页、达到 `max_pages` / `max_rows` 时都会停并说明原因

## robots 拒绝时

判定按 RFC 9309 严格执行，被 `Disallow` 命中的路径**不发请求、也不绕过**。
提示里会写明命中的规则与 robots.txt 地址，并指出同一站点上 robots 允许的分类页、
详情页与站点地图中的公开地址——换这些地址继续采集，而不是反复重试被禁路径。

## 不做什么

不做站点发现、不做反爬对抗、不处理验证码。拿不到就停——停得明确，比硬闯更重要。
