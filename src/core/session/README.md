# session 参考源码

来源：[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/core/session/src`，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04）。许可证：MIT，见 [../LICENSE](../LICENSE)。

保留追加式事件日志、消息投影、请求头折叠与工具历史；已删除会话 fork 与序列区间编码。当前共 8 个文件、约 3,100 行。

## 模块职责

| 文件 | 行数 | 职责 |
|---|---|---|
| `types.ts` | 569 | 会话、事件、请求头、surface 与插件记录的类型词汇 |
| `index.ts` | 1,320 | `Session` 追加日志、消息投影、`SessionStore` 生命周期与校验 |
| `surface.ts` | 712 | 消息 surface：追加、替换、压缩与派生历史 |
| `repair.ts` | 209 | 崩溃遗留 turn 的关闭与工具调用恢复 |
| `known-event-types.ts` | 91 | 已知事件类型与消息投影事件集合 |
| `tool-history.ts` | 75 | 请求所需的工具定义历史投影 |
| `request-header.ts` | 69 | `request/header` 的规范化、折叠与相等比较 |
| `preparation.ts` | 49 | 未发布会话的所有权与释放 |

## 内部依赖

箭头指向被依赖方。实线是运行时导入或导出，虚线是 `import type`。

```mermaid
flowchart TD
    types["types.ts<br/>类型词汇"]
    known["known-event-types.ts<br/>已知事件集合"]
    surface["surface.ts<br/>消息 surface"]
    header["request-header.ts<br/>请求头折叠"]
    history["tool-history.ts<br/>工具历史"]
    repair["repair.ts<br/>崩溃修复"]
    prep["preparation.ts<br/>未发布会话"]
    index["index.ts<br/>Session 与 SessionStore"]

    index --> types
    index --> known
    index --> surface
    index --> header
    index --> history
    index --> repair
    index --> prep

    surface --> types
    surface --> known
    repair --> types
    history -.-> types
    header -.-> types
    prep -.-> index
```

说明：

- `types.ts` 是类型根，不依赖内部模块。
- `surface.ts` 是消息派生的核心，同时依赖类型与已知事件集合。
- `index.ts` 聚合所有内部模块，并持有 `Session` 与 `SessionStore`。
- `preparation.ts` 只以类型引用 `Session`，与 `index.ts` 构成类型级环，运行时只有 `index → preparation` 一个方向。

## 对外依赖

| 包 | 导入符号 | 形式 | 使用模块 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Context`、`Service` | 运行时 + 类型 | `index.ts` |
| `@deepseek-ai/dsh-brand` | `brandString`、`brandNumber`、`Branded`、`BrandedNumber` | 运行时 + 类型 | `index.ts`、`repair.ts`、`types.ts` |
| `@deepseek-ai/dsh-util-values` | `assertNever`、`deepFreeze`、`snapshotJsonValue` | 运行时 | `index.ts`、`repair.ts`、`tool-history.ts` |
| `@deepseek-ai/dsh-util-values` | `JsonValue` | 仅类型 | `types.ts` |
| `@deepseek-ai/dsh-llm` | `callConfigEquals` | 运行时 | `request-header.ts` |
| `@deepseek-ai/dsh-llm` | `Message`、`ToolHistory`、`AssistantMessage`、`ToolResultMessage`、`LlmCallConfig`、`ToolSchema` 等 | 仅类型 | `index.ts`、`types.ts`、`surface.ts`、`repair.ts`、`request-header.ts`、`tool-history.ts` |
| `@deepseek-ai/dsh-typert-protocol` | `TypertLookup`、`TypertResource` | 仅类型 | `index.ts`、`types.ts` |
| `@deepseek-ai/dsh-scope` | `scopeOf`、`scopeTarget`、`Scoped` | 运行时 + 类型 | `index.ts` |
| `node:path` | `isAbsolute` | 运行时 | `index.ts` |

## 防御性与冗余评估

已删除的内容：

| 内容 | 删除理由 |
|---|---|
| `fork.ts` 与 `SessionStore.fork` / `_forkBoundary` / `_resolveForkSource` | 会话分叉，爬虫核心不需要从已有日志派生新会话 |
| `seq-ranges.ts` | 为压缩与 fork 编码序列区间，没有调用方 |
| `adoptSessionEvent` / `snapshotSessionEvent` | 外部事件接管辅助函数，当前代码与参考模块都未使用 |

保留但当前爬虫核心不依赖的内容：

| 内容 | 保留原因 |
|---|---|
| `surface.ts` 与 `known-event-types.ts` | 是 `deriveMessages()` 的实现基础；移除需要重写 `Session.append` 与消息派生 |
| `repair.ts` | 崩溃恢复与工具调用恢复；`agent-loop` 参考实现直接依赖 |
| `request-header.ts` | `agent-loop` 通过 `session.requestHeader()` 复用请求配置 |
| `tool-history.ts` | `agent-loop` 通过 `session.toolHistory()` 组装工具声明 |
| `preparation.ts` | `agent-loop` 的创建与恢复事务依赖 `SessionPreparation` |
| `index.ts` 中的校验与 plugin record | 事件、消息形状与请求头的防御性校验，以及插件记录扩展点 |

如果继续压缩到最简爬虫核心，建议的顺序是：先用简单的 `event.type` 分支替换 `surface.ts`，再删除 plugin record 与请求头校验，最后移除 `preparation.ts`、`repair.ts`、`tool-history.ts`。这些改动会同时影响 `agent-loop` 参考实现，适合和 agent-loop 的精简一起做。
