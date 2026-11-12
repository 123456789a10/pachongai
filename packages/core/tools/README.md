# @coridis/tools

模型可见工具注册表与受控执行管线（ctx.tools），提供 defineTool，并把 schema 汇入提示词。

- 角色：Service Definition
- 状态：**骨架**，尚无具体实现。

## 约定

- 注册即效应：所有贡献都通过 `ctx.effect()` / `ctx.on()` 安装，插件卸载时自动回退。
- 依赖通过 `inject` 声明，加载顺序由服务可用性决定，不做手工 boot 排序。
- 能力接缝必须是 Service Definition / Service Provider / Consumer 三角齐全，不单独存在。

## 尚未接线

`restrict()`（按 allow/deny 收窄当前作用域的工具可见性）已实现并有 `allowed()` 判定，
但**当前没有任何调用方**。它对应 PRD FR-015「多任务隔离与资源配额」，
计划在 M2 引入任务队列时接线。在那之前请不要把它当死代码删除。
