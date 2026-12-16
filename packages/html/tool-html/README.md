# @coridis/tool-html

面向模型的 `html_extract` 工具（消费 `ctx.html`）。

两种用法：

- 给 `item_selector`：按条目抽字段，输出「表头 + 制表符分隔行」，比 JSON 省 token
- 不给：退化为整页正文，返回标题 + 规整后的正文；页面有 JSON-LD 时正文后附 `[结构化数据 JSON-LD]` 段

`fields` 取值规则与 `@coridis/html` 一致：`a@href` 取条目内节点的属性，`.title` 取条目内文本，`@href` 取条目自身属性，`@tagName` 取条目标签名。
