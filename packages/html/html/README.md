# @coridis/html

HTML 解析能力接缝（`ctx.html`）。

- **Definition**：本包，只声明 `HtmlParser` 与相关类型，无实现。
- **Provider**：`@coridis/html-cheerio`（静态解析）、未来的 `html-browser`（渲染后解析）。
- **Consumer**：`@coridis/tool-html`（面向模型的 `html_extract`）。

字段取值规则：`fields` 的值以 `@` 开头表示取条目自身的属性（如 `@href`），
否则在条目内部按选择器取第一个匹配的文本。
