# @coridis/html-cheerio

基于 cheerio 的 `ctx.html` 实现。

- 纯静态解析：不请求网络、不执行脚本。
- `query()` 按 `itemSelector` 取条目，按 `fields` 逐行抽取。取值规则四种：`@href` 取条目自身属性；`@tagName` 取条目标签名；`a@href` 取条目内 `a` 的属性；其余为条目内选择器，取文本。`attr:href` 视作 `@href` 的别名，`a@text` 视作 `a`（取文本）。
- 选择器无法解析时抛错，错误里列出支持的四种写法：模型常把 `div|span`、`attr:href` 这类猜法当成 CSS，直接透传底层异常会浪费好几轮调用去试。
- `text()` 先移除 `script/style/noscript/svg/iframe/canvas/template` 与站点框架节点
  （`header/footer/nav/aside` 及对应的 `role`），再折叠空白；整页内容都落在框架节点里时
  退回未剥离的正文，不返回空。
- `text()` 同时抽取 `<script type="application/ld+json">` 结构化数据，`@graph` 展开成
  顶层条目，坏 JSON 跳过，超过 2000 字符截断并标注；没有时 `structured` 字段省略。
- `text()` 同时收集正文区图片（`images`，按出现顺序去重）：懒加载页面优先取
  `data-src` / `data-original` / `data-lazy-src`，其次 `src`，`data:` 内联图跳过；
  每项为 `{ src, caption? }`，`src` 原样保留（可能是相对地址），`caption` 优先取
  所在 `figure` 的 `figcaption`，其次 `alt`；没有图片时省略该字段。
- `outline()` 返回结构骨架：只列带 class / id 的节点，无名的容器层层穿透，同类兄弟
  超过 3 个时只列一条并标 `× n`。带数字的 id（`post-173573`）不显示——那是逐条递增的
  主键，写进选择器反而匹配不到。注释节点里的 HTML 片段不算文本，不混进骨架。

渲染后才有内容的站点需要另写 `html-browser` provider，工具层无需改动。
