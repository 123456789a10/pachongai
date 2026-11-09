# @coridis/tool-html

面向模型的 `html_extract` 工具（消费 `ctx.html`）。

两种用法：

- 给 `item_selector`：按条目抽字段，输出「表头 + 制表符分隔行」，比 JSON 省 token
- 不给：退化为整页正文，返回标题 + 规整后的正文

`fields` 取值规则与 `@coridis/html` 一致：`@href` 取条目自身属性，其余为条目内选择器。
