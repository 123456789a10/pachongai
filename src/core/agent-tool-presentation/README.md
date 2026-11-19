# agent-tool-presentation（未纳入简化副本）

官方 `packages/core/agent-tool-presentation` 在提交 `fcc0ad4` 下只有 `src/index.ts`，
按 `mode: native | ptc` 选择工具执行器；上游已将其标记为 deprecated。

简化副本不收录其源码：项目没有独立的执行器选择，`tools` 包已经直接执行工具调用。
需要时按 `src/core/<模块>/<文件>.ts` 的展开规则从上游补回。
