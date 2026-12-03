# @coridis/tool-web-search

面向模型的 `web_search` 工具：按历史表现编排多个后端，合并去重并归因失败。

- 角色：Consumer
- 注入：`tools`、`web`；`fs` 可选，用于持久化后端经验
- 日志：`tool-web-search:search`

## 结构

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 插件入口：注册 `web_search` 工具，加载/保存后端经验 |
| `src/config.ts` | 配置 schema 与 `createSearchConfig` 解析 |
| `src/types.ts` | 后端、失败与结果类型 |
| `src/ranking.ts` | 结果质量分、后端统计与排序 |
| `src/memory.ts` | 从 `.dsh` 读回、排队写盘 |
| `src/parallel.ts` | 首轮并发询问前 N 个后端、达标即停、不足时升级的编排 |
| `src/backends/` | 把 `ctx.web` 搜索 provider 收窄为后端 |
| `src/utils/` | 检索词校验、结果合并与输出格式化 |

## 行为

1. 校验 `queries`：非空、每条非空白、不超过 `maxQueries`，按首次出现去重；
2. 选择后端：`backends` 留空时使用全部可用 provider，否则按配置顺序取用；
3. 首轮把每个检索词并发发给排序最前的 `minBackends` 个后端（默认 2）；
4. 质量分低于 `qualityThreshold` 的检索词，第二轮并发发给其余后端；
5. 每次后端尝试都记入经验：成功记质量分，失败记一次失败；
6. 结果按检索词分组合并，组内各后端轮流取一条，URL 去重后截断到 `maxResults`；
7. 全部组合失败时报错，否则失败信息随输出返回，不结束 turn。

轮流取是为了让每个后端都有机会进入前几条：若按后端顺序整段拼接，排在最前的后端
返回满额时，其余后端的结果会被整体截掉。

质量分 \(q\) 由三项加权：条数（最多 3 条计满，权重 0.6）、标题与摘要完整度
（0.25）、来源主机多样性（0.15）。

## 后端经验

每个后端维护：

| 字段 | 含义 |
|---|---|
| `quality` | 成功检索质量分的指数移动平均 |
| `calls` / `failures` | 尝试次数与失败次数 |
| `totalMs` | 累计耗时，便于人工检查 |
| `lastAt` | 最后一次尝试时间 |

排序分为 \(\text{quality} \times \text{成功率}\)。质量高但经常失败的后端不会
因为少数成功长期占据首位；从未尝试过的后端取先验分 0.5，冷启动时同分，
按配置顺序决胜。

每 `exploreEvery` 次检索把最久未用的后端提到首位。没有探索时，一个早期
成功的后端可能永远不再被验证，新增或恢复的后端也排不到前面。

经验默认写入 `.dsh/memory/search-backends.json`，下次启动时读回。文件只含
后端 id 与聚合统计，不含检索词、结果内容、错误文本或凭据，可以随项目迁移。
没有 `ctx.fs` 时工具仍可检索，只是经验不跨进程。

```json
{
  "version": 1,
  "updatedAt": 1764134400000,
  "backends": {
    "serper-search-api": {
      "quality": 0.86,
      "calls": 12,
      "failures": 1,
      "totalMs": 8400,
      "lastAt": 1764134400000
    }
  }
}
```

## 配置

| 字段 | 默认值 | 说明 |
|---|---|---|
| `backends` | `[]` | 参与的 provider id；留空表示全部可用后端，顺序即冷启动优先级 |
| `maxResults` | 10 | 合并后的结果上限 |
| `maxQueries` | 10 | 一次调用接受的检索词上限 |
| `timeoutMs` | 30000 | 单次工具调用超时 |
| `quality` | true | 是否按检索质量调整后端优先级；关闭后全部后端并发 |
| `minBackends` | 2 | 每次检索至少并发询问几个后端；1 表示只问排在最前的那个 |
| `qualityThreshold` | 0.7 | 首轮低于该质量分时升级到其余后端 |
| `memoryPath` | `.dsh/memory/search-backends.json` | 后端经验文件；留空关闭持久化 |
| `persist` | true | 关闭后只在当前进程内累积 |
| `exploreEvery` | 10 | 每隔多少次检索探索最久未用的后端；0 关闭 |

## 测试

```bash
./.local/bin/node --import tsx --test \
  tests/tool-web-search.spec.ts \
  tests/web-search-ranking.spec.ts \
  tests/web-search-memory.spec.ts
```
