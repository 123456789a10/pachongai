# tool-executor-native 参考源码

来源：[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/core/tool-executor-native/src`，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04）。许可证：MIT，见 [../LICENSE](../LICENSE)。

单文件 35 行。原生工具执行器：把当前可见工具直接投影成模型 schema，并按批执行。

## 模块职责

| 文件 | 职责 |
|---|---|
| `index.ts` | `NativeToolExecutor`：`describe()` 投影 schema，`execute()` 走 `@deepseek-ai/dsh-tools/pipeline`；插件入口调用 `ctx.tools.setExecutor()` |

## 对外依赖

| 包 | 导入符号 | 形式 |
|---|---|---|
| `@deepseek-ai/cordis` | `Context` | 仅类型 |
| `@deepseek-ai/dsh-tools` | `projectToolSchema`、`ToolExecutor` 及批处理类型 | 运行时 + 类型 |
| `@deepseek-ai/dsh-tools/pipeline` | `ToolExecutionPipeline`、`executeToolBatch` | 运行时 |

## 防御性与冗余评估

本项目的 [`@coridis/tools`](../../packages/core/tools) 已内置并发调度与钩子，没有拆出
`ToolExecutor` 接口，因此本模块对当前实现是冗余的。若以后要把「原生执行」与「PTC 执行」
做成可切换的 preset，再引入它；在最小实现中可整模块删除。
