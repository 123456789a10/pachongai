# agent-tool-presentation 参考源码

来源：[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/core/agent-tool-presentation/src`，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04）。许可证：MIT，见 [../LICENSE](../LICENSE)。

单文件 54 行。按 `mode: native | ptc` 为挂载作用域选择工具执行器；上游已标记为 deprecated，
推荐直接挂载 `tool-executor-native` 或 `tool-executor-ptc`。

## 模块职责

| 文件 | 职责 |
|---|---|
| `index.ts` | 兼容插件：读取 `mode`，通过 `ctx.plugin()` 挂载对应执行器 |

## 内部依赖

```mermaid
flowchart LR
    presentation["agent-tool-presentation"]
    native["tool-executor-native"]
    ptc["tool-executor-ptc"]
    presentation --> native
    presentation --> ptc
```

## 对外依赖

| 包 | 导入符号 | 形式 |
|---|---|---|
| `@deepseek-ai/cordis` | `Context` | 仅类型 |
| `@deepseek-ai/schemastery` | `z` | 运行时 |
| `@deepseek-ai/dsh-tool-executor-native` | 模块 | 运行时 |
| `@deepseek-ai/dsh-tool-executor-ptc` | 模块 | 运行时 |

## 防御性与冗余评估

上游已把它标为 deprecated，它只是执行器选择的一层兼容包装。当前项目没有独立执行器，
`tools` 包已经直接执行工具调用，因此本模块可以整模块删除，不损失能力。
