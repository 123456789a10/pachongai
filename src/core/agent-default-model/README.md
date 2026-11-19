# agent-default-model（未纳入简化副本）

官方 `packages/core/agent-default-model` 在提交 `fcc0ad4` 下只有 `src/index.ts`，提供
`ctx.agentDefaultModel`：为没有会话级模型选择的 Agent 提供部署默认值。

简化副本不收录其源码：项目由 `agent-loop` 的 `defaultModel` 配置承担同一职责，再放一份
参考实现只会重复。需要时按 `src/core/<模块>/<文件>.ts` 的展开规则从上游补回。
