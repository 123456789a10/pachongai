# @coridis/robots

`robots.txt` 的获取、缓存与判定（`ctx.robots`）。

## 为什么是单包，而不是三件套

能力接缝的三件套（Definition / Provider / Consumer）适用于**可替换的能力后端**，
例如解析 HTML、调用模型、读写文件。`robots` 不是这种能力：它只有一种正确实现，
判定规则由 RFC 9309 规定，不存在「换一个 robots 后端」的场景。

因此本包直接提供 `ctx.robots` 服务，形态与 `ctx.tools.restrict()` 这类策略更接近。
将来若需要换缓存后端（例如把 robots 缓存放进存储插件），再把解析与缓存拆开。

## 判定规则

- **取哪个分组**：`User-agent` 与自身 UA 做不区分大小写的子串匹配，**最长匹配优先**，`*` 兜底。
- **是否允许**：模式支持 `*` 与结尾 `$`；**最长匹配的规则获胜**，长度相同则 `Allow` 优先。
- **拿不到 robots.txt**：4xx（429 除外）视为无限制；5xx 或网络错误按 RFC 视为不可用，
  默认**拒绝**（`onError: 'deny'`），可配置为 `allow`。
- 空 `Disallow:` 表示不限制任何路径。
