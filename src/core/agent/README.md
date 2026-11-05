# agent 最小核心

从 [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/core/agent/src` 裁剪而来，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04）。许可证：MIT，见 [../LICENSE](../LICENSE)。

保留驱动一个爬虫 turn 所需的最小契约：身份、生命周期、输入投递、取消与三个生命周期事件。完整上游副本可通过 Git 历史或标签 `reference/upstream-core-903fcde` 取回。

## 模块职责

| 文件 | 职责 |
|---|---|
| `types.ts` | `Agent` 身份与会话句柄 |
| `runtime-types.ts` | `AgentOptions`、`AgentStatus`、Agent 能力增强与 `agent/*` 事件 |
| `index.ts` | 聚合导出 |

## 内部依赖

箭头指向被依赖方。实线为运行时导入，虚线为 `import type`。

```mermaid
flowchart TD
    types["types.ts<br/>Agent 身份"]
    runtime["runtime-types.ts<br/>运行时契约与事件"]
    index["index.ts<br/>聚合导出"]

    runtime -.-> types
    index --> runtime
    index --> types
```

`types.ts` 是根；`runtime-types.ts` 通过模块增强补上 `session`、`status`、`options`、`send`、`inject`、`cancel`；`index.ts` 只做导出。

## 对外依赖

| 包 | 导入符号 | 形式 | 使用模块 |
|---|---|---|---|
| `@deepseek-ai/cordis` | `Events`（模块增强） | 仅类型 | `runtime-types.ts` |

除此之外没有运行时依赖。Agent 的驱动、工具调用与持久化分别由 `agent-loop`、`tools`、`session` 承担。

## 相对上游删除的内容

- `consumed-work.ts`：子代理工作量核算；
- `projection.ts`、`model-selection.ts`：会话投影与模型热切换；
- `dispatch.ts`：scoped 事件载体；
- `archive-admission.ts`：Workspace 归档准入；
- 上游 `runtime-types.ts` 中的 inbox 增删改/splice、`whenIdle`、`runMaintenance`、`followup`、`steer`、`preStep`、请求重试与流式发布事件。
