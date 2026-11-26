# @coridis/tool-web-search

面向模型的 `web_search` 工具：按检索质量编排多个后端，合并去重并归因失败。

- 角色：Consumer
- 注入：`tools`、`web`
- 日志：`tool-web-search:search`

## 结构

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 插件入口：注册 `web_search` 工具 |
| `src/config.ts` | 配置 schema 与 `createSearchConfig` 解析 |
| `src/types.ts` | 后端、失败与结果类型 |
| `src/ranking.ts` | 结果质量分与按指数移动平均维护的后端优先级 |
| `src/parallel.ts` | 首轮优先、达标即停、不足时升级的编排 |
| `src/backends/` | 把 `ctx.web` 搜索 provider 收窄为后端 |
| `src/utils/` | 检索词校验、结果合并与输出格式化 |

## 行为

1. 校验 `queries`：非空、每条非空白、不超过 `maxQueries`，按首次出现去重；
2. 选择后端：`backends` 留空时使用全部可用 provider，否则按配置顺序取用；
3. 首轮只把每个检索词发给优先级最高的后端；
4. 质量分低于 `qualityThreshold` 的检索词，第二轮并发发给其余后端；
5. 每次成功检索把质量分并入该后端的指数移动平均，影响后续调用的优先级；
6. 结果按检索词顺序、再按后端优先级合并，URL 去重后截断到 `maxResults`；
7. 全部组合失败时报错，否则失败信息随输出返回，不结束 turn。

质量分 \(q\) 由三项加权：条数（最多 3 条计满，权重 0.6）、标题与摘要完整度
（0.25）、来源主机多样性（0.15）。冷启动时所有后端为 0，按配置顺序决胜。
排序器只在内存中，不写入会话日志。

## 配置

| 字段 | 默认值 | 说明 |
|---|---|---|
| `backends` | `[]` | 参与的 provider id；留空表示全部可用后端，顺序即冷启动优先级 |
| `maxResults` | 10 | 合并后的结果上限 |
| `maxQueries` | 10 | 一次调用接受的检索词上限 |
| `timeoutMs` | 30000 | 单次工具调用超时 |
| `quality` | true | 是否按检索质量调整后端优先级；关闭后全部后端并发 |
| `qualityThreshold` | 0.7 | 首轮低于该质量分时升级到其余后端 |

## 测试

```bash
./.local/bin/node --import tsx --test tests/tool-web-search.spec.ts tests/web-search-ranking.spec.ts
```
