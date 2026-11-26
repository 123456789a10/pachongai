# @coridis/tool-web

面向模型的 `web_fetch` 工具；`web_search` 已拆到 [`@coridis/tool-web-search`](../tool-web-search/)。

- 角色：Consumer
- 注入：`tools`、`web`、`robots`
- 日志：`tool-web:fetch`

## 约定

- 注册即效应：所有贡献都通过 `ctx.effect()` / `ctx.on()` 安装，插件卸载时自动回退。
- 依赖通过 `inject` 声明，加载顺序由服务可用性决定，不做手工 boot 排序。
- 抓取前判定 robots.txt，不允许时不发起请求。
