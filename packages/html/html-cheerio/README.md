# @coridis/html-cheerio

基于 cheerio 的 `ctx.html` 实现。

- 纯静态解析：不请求网络、不执行脚本。
- `query()` 按 `itemSelector` 取条目，按 `fields` 逐行抽取。取值规则三种：`@href` 取条目自身属性；`a@href` 取条目内 `a` 的属性；其余为条目内选择器，取文本。
- `text()` 先移除 `script/style/noscript/svg/iframe/canvas/template`，再折叠空白。

渲染后才有内容的站点需要另写 `html-browser` provider，工具层无需改动。
