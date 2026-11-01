# @coridis/llm

消息/流式响应词汇与模型适配器接缝（ctx.llm），支持注册与选择 provider。

- 角色：Service Definition
- 状态：**骨架**，尚无具体实现。

## 约定

- 注册即效应：所有贡献都通过 `ctx.effect()` / `ctx.on()` 安装，插件卸载时自动回退。
- 依赖通过 `inject` 声明，加载顺序由服务可用性决定，不做手工 boot 排序。
- 能力接缝必须是 Service Definition / Service Provider / Consumer 三角齐全，不单独存在。
