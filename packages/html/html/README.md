# @coridis/html

HTML 解析能力接缝（`ctx.html`）。

- **Definition**：本包，只声明 `HtmlParser` 与相关类型，无实现。
- **Provider**：`@coridis/html-cheerio`（静态解析）、未来的 `html-browser`（渲染后解析）。
- **Consumer**：`@coridis/tool-html`（面向模型的 `html_extract`）。

字段取值规则：`fields` 的值可写成 `a@href`（条目内节点的属性）、`.title`（条目内文本）、
`@href`（条目自身属性）或 `@tagName`（条目标签名）。

三个方法各有分工：`text()` 出正文，`query()` 按选择器出结构化行，`outline()`
出紧凑的结构骨架（供模型挑选择器）。`outline()` 是新增契约，没有它的 provider 编译期
就会报错，不会出现「工具以为能画骨架、后端其实没实现」的情况。
