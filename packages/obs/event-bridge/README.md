# @coridis/obs-event-bridge

把「界面需要的事件」从既有钩子里推导出来，**不改内核**。

## 为什么需要它

`packages/core` 保持与参考实现一致的形态：`tools` 只发 `tools/change` 与三个工具钩子，
`agent-loop` 只落会话事件。但界面要显示「正在出字」和「这一步调了什么工具」。

那些信息其实都在既有扩展点上：

| 需要的信息 | 从哪来 |
|---|---|
| 逐字输出 | `llm/stream` 瀑布的外层，边透传边转发 |
| 工具开始 / 结束 / 耗时 | `tools/pre-execute` 与 `tools/post-execute` 成对记录 |

所以做成一个观测插件，内核一行不改。

## 产出的事件

| 事件 | 载荷 |
|---|---|
| `llm/delta` | 文本片段 |
| `obs/tool-start` | `ToolCall` |
| `obs/tool-end` | `ToolCall`、`ToolResult`、耗时毫秒 |

## 边界

- 只观察，不改变数据流：`tapText` 原样透传每个 chunk
- 带辅助标记的请求（`markAuxiliary`，如 `web_fetch` 的识图调用）不发 `llm/delta`，
  避免把内部调用的文字当成主线回复；它的用量照常计入 `obs/llm-usage`
- 不缓存内容，不在内存里留副本
- 工具自身的异常由注册表归一为 `isError` 结果，`obs/tool-end` 照常发出；
  只有管线钩子中断导致 `post-execute` 未触发时，才会少一条 end
