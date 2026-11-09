# scope 参考源码

来源：[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/core/scope/src`，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04），共 2 个文件、471 行。许可证：MIT，见 [../LICENSE](../LICENSE)。

提供 scoped context：用一个不透明的 key 标记一组注册，并按 key 继承关系过滤事件与分层注册表。它是 agent、session、system-prompt、tools 中 scoped 语义的前置模块。

## 模块职责

| 文件 | 行数 | 职责 |
|---|---|---|
| `index.ts` | 204 | scope key、父子链、`createScope`、`scopeOf`、`scopeTarget` 与 carrier 判定 |
| `store.ts` | 267 | 分层注册表：`NamedEntries`、`AnonymousEntries`、`ScopedLayers` |

## 内部依赖

两个文件互相引用，形成模块内环：

```mermaid
flowchart LR
    index["index.ts<br/>scope 与 carrier"]
    store["store.ts<br/>分层注册表"]

    index --> store
    store --> index
```

## 对外依赖

| 包 | 导入符号 | 形式 | 使用模块 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Context`、`Fiber`、`CordisContext` | 运行时 + 类型 | `index.ts`、`store.ts` |

## 防御性与冗余评估

- **identity 比较与 WeakMap 父子链**：`ScopeKey` 用对象身份而不是字符串标识，父链存放在 `WeakMap`，避免 key 泄漏。属于结构性设计，不是可轻易去掉的校验。
- **carrier 与分层视图**：`Scoped<T>` 只是事件路由的载体，注册表按层级合并父 scope 的条目。对当前爬虫核心，这套机制没有调用方。
- **可删除性**：`scope` 是整个模块可删除的。项目自有 `packages/` 没有使用 scoped 上下文；删除后，`agent`、`session`、`system-prompt`、`tools` 的参考副本会失去 scoped 语义，应一起简化。
- **建议**：如果实验三只保留单层、无插件热插拔的 agent，直接删除整个目录；如果要保留上游的插件隔离模型，则保留，因为它无法用几行代码替代。
