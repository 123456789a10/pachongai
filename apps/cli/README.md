# @coridis/cli

coridis 的唯一启动入口。计划职责：

1. 解析 `--profile`、`--patch`、`--dump-config`。
2. 用 `@deepseek-ai/cordis-plugin-loader` 读取并叠加 `cordis.yml` / bundle patch。
3. 启动插件树，把终端输入送入 `ctx.agents`。

当前为骨架，`main()` 尚未实现。
