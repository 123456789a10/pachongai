# @coridis/tool-web-search

面向模型的 `web_search` 工具：多后端并行检索、按 URL 合并去重、失败归因。

- 角色：Consumer
- 注入：`tools`、`web`
- 日志：`tool-web-search:search`

## 结构

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 插件入口：注册 `web_search` 工具 |
| `src/config.ts` | 配置 schema 与 `createSearchConfig` 解析 |
| `src/types.ts` | 后端、失败与结果类型 |
| `src/parallel.ts` | 检索词 × 后端的并行编排 |
| `src/backends/` | 把 `ctx.web` 搜索 provider 收窄为后端 |
| `src/utils/` | 检索词校验、结果合并与输出格式化 |

## 行为

1. 校验 `queries`：非空、每条非空白、不超过 `maxQueries`，按首次出现去重；
2. 选择后端：`backends` 留空时使用全部可用 provider，否则按配置顺序取用；
3. 每个检索词并行发往每个后端，单个组合失败只记入失败列表；
4. 结果按 URL 合并去重，截断到 `maxResults`；
5. 全部组合失败时报错，否则失败信息随输出返回，不结束 turn。

## 配置

| 字段 | 默认值 | 说明 |
|---|---|---|
| `backends` | `[]` | 参与检索的 provider id；留空表示全部可用后端 |
| `maxResults` | 10 | 合并后的结果上限 |
| `maxQueries` | 10 | 一次调用接受的检索词上限 |
| `timeoutMs` | 30000 | 单次工具调用超时 |
