# @coridis/tool-paginate

面向模型的 `crawl_pages` 工具，消费 `ctx.web`、`ctx.html`、`ctx.robots`。

对应 PRD 的 FR-022（分页串联）、FR-013（URL 去重）、FR-054（来源可追溯）。

## 两种分页模式

| 模式 | 适用 | 写法 |
|---|---|---|
| `url`（默认） | 页码在 URL 里，如 `?page=3` | `url: 'https://x/list?page={page}'` |
| `next` | 靠「下一页」链接翻页 | `page: { mode: 'next', next_selector: 'a.next' }` |

## 内建的约束

- **每页请求前都过 robots**，被拒绝立刻停并说明命中的规则
- **URL 去重**：去锚点后比较，同一页不会被重复抓两次
- **页间间隔**取 `delay_ms` 与 robots 的 `Crawl-delay` 中较大者
- **每行自动补** `_source_url` 与 `_fetched_at`，报表可直接追溯
- 命中条目为 0、找不到下一页、达到 `max_pages` / `max_rows` 时都会停并说明原因

## 不做什么

不做站点发现、不做反爬对抗、不处理验证码。拿不到就停——停得明确，比硬闯更重要。
