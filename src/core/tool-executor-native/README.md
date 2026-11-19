# tool-executor-native（未纳入简化副本）

官方 `packages/core/tool-executor-native` 在提交 `fcc0ad4` 下只有 `src/index.ts`，
实现 `NativeToolExecutor`：把可见工具投影成模型 schema，并按批执行。

简化副本不收录其源码：项目的 `@coridis/tools` 已内置并发调度与执行钩子，没有拆出
`ToolExecutor` 接口。需要时按 `src/core/<模块>/<文件>.ts` 的展开规则从上游补回。
