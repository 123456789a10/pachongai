# @coridis/tool-web-search

面向模型的 `web_search` 工具：调用前按历史表现选出单个后端，合并去重并归因失败。

- 角色：Consumer
- 注入：`tools`、`web`；`fs` 可选，用于持久化后端经验
- 日志：`tool-web-search:search`

## 结构

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 插件入口：注册 `web_search` 工具，加载/保存后端经验 |
| `src/config.ts` | 配置 schema 与 `createSearchConfig` 解析 |
| `src/types.ts` | 后端、失败与结果类型 |
| `src/relevance.ts` | 查询语言判定、匹配单元切分、相关性分 |
| `src/ranking.ts` | 结果质量分、按语言的后端统计与排序 |
| `src/memory.ts` | 从 `.dsh` 读回、排队写盘 |
| `src/parallel.ts` | 暖机期问齐未采样后端，之后每个检索词只问一个，失败才换下一个 |
| `src/backends/` | 把 `ctx.web` 搜索 provider 收窄为后端 |
| `src/utils/` | 检索词校验、结果合并与输出格式化 |

## 行为

1. 校验 `queries`：非空、每条非空白、不超过 `maxQueries`，按首次出现去重；
2. 选择后端：`backends` 留空时使用全部可用 provider，否则按配置顺序取用；
3. 每个检索词判断语言（中/英），按该语言的历史排序分排序；
4. 该语言还有后端没被采样过时，未采样的后端一并并发询问（暖机，每种语言一次）；
5. 暖机完成后只请求排在最前的那一个后端；
6. 失败或返回空结果时，按排序换下一个，直到拿到结果或用完后端；
7. 每次后端尝试都记入经验：成功记质量与相关性，失败记一次失败；
8. 结果按检索词顺序合并，URL 去重后截断到 `maxResults`；
9. 全部组合失败时报错，否则失败信息随输出返回，不结束 turn。

**本轮检索词去重**：已经真正搜过的词，本轮再次出现时不发请求，只回一句「结果见
上文」。回执整段进入后续每一步的请求，重复检索既花时间也花上下文，结果却完全相同；
实测一轮里模型会为了「再确认一下」换近义词反复搜十几次，把步数顶到上限。新一轮
（`agent/status` 回到 `running`）开始时清空记录，追问里同一句话仍可重搜。

稳定后每个检索词只发一次请求：后端按次计费。经验用来决定「下次问谁」，不触发
额外请求。唯一的多发是每种语言的首次暖机，之后不再发散。

结构质量分 \(q\) 由三项加权：条数（最多 3 条计满，权重 0.6）、标题与摘要完整度
（0.25）、来源主机多样性（0.15）。它对三个后端几乎都是满分，无法区分「谁更懂这个
查询」，因此再算一个相关性分 \(r\)：查询切成英文词与中文二元组，前 5 条结果里
覆盖至少一半匹配单元的记为命中，命中比例即 \(r\)。记入经验的是
\(0.5q + 0.5r\)。

## 后端经验

每个后端维护：

| 字段 | 含义 |
|---|---|
| `quality` | 成功检索综合分的指数移动平均 |
| `calls` / `failures` | 尝试次数与失败次数 |
| `totalMs` | 累计耗时，便于人工检查 |
| `lastAt` | 最后一次尝试时间 |

排序分为 \(\text{quality} \times \text{成功率}\)。质量高但经常失败的后端不会
因为少数成功长期占据首位；从未尝试过的后端取先验分 0.5，冷启动时同分，
按配置顺序决胜。

中英文经验分开积累（`byKind`）：同一个后端对两类查询的表现可能完全相反，混在
一起平均会互相抵消。某个语言样本不足时回退到整体统计。该语言还有后端没被采样过
时，这些后端会在下一次检索中一并并发询问，补齐经验后收敛为单后端。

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
  },
  "byKind": {
    "serper-search-api": {
      "zh": { "quality": 0.92, "calls": 9, "failures": 0 },
      "en": { "quality": 0.68, "calls": 3, "failures": 1 }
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
| `quality` | true | 是否按历史表现选择后端；关闭后全部后端并发 |
| `memoryPath` | `.dsh/memory/search-backends.json` | 后端经验文件；留空关闭持久化 |
| `persist` | true | 关闭后只在当前进程内累积 |
| `exploreEvery` | 10 | 每隔多少次检索探索最久未用的后端；0 关闭 |

## 测试

```bash
./.local/bin/node --import tsx --test \
  tests/tool-web-search.spec.ts \
  tests/web-search-relevance.spec.ts \
  tests/web-search-ranking.spec.ts \
  tests/web-search-memory.spec.ts
```
