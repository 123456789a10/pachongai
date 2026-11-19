# agent-default-model 参考源码

来源：[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 `packages/core/agent-default-model/src`，上游提交 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04）。许可证：MIT，见 [../LICENSE](../LICENSE)。

单文件 97 行。为没有会话级模型选择的 Agent 提供部署默认模型（`ctx.agentDefaultModel`）。

## 模块职责

| 文件 | 职责 |
|---|---|
| `index.ts` | `AgentDefaultModelConfig` 服务：读取 `provider` / `model` / `reasoningEffort`，并在存在配置编辑器时持久化选择 |

## 对外依赖

| 包 | 导入符号 | 形式 |
|---|---|---|
| `@deepseek-ai/cordis` | `Context`、`Service`、`Volatile` | 运行时 + 类型 |
| `@deepseek-ai/schemastery` | `z` | 运行时 |
| `@deepseek-ai/dsh-agent` | `ModelSelection` | 仅类型 |
| `@deepseek-ai/dsh-llm` | `ReasoningEffortId` | 运行时 |
| `@deepseek-ai/dsh-settings` | 模块增强 | 仅类型 |
| `@deepseek-ai/dsh-config-editor` | 模块增强 | 仅类型 |

## 防御性与冗余评估

当前项目的默认模型由 `agent-loop` 的 `defaultModel` 配置直接提供，没有设置界面，也不会持久化
部署选择。因此本模块对爬虫核心不是必需的，可以整模块删除；只有在需要「用户可改的默认模型」
时才需要它。它与 [agent-loop](../agent-loop/README.md) 的 `defaultModel` 职责重叠。
