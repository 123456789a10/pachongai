# @coridis/web

搜索与抓取能力接缝（`ctx.web`）：provider 注册、选择与统一错误策略。

- 角色：Service Definition
- 契约：`WebSearchProvider`、`WebFetchProvider`

## 选择规则

1. 调用方指定 `provider` 时用它，否则用配置里的 `searchProvider` / `fetchProvider`；
2. 配置的后端不存在或 `available()` 为 false 时直接报错，不静默回退；
3. 未配置时，唯一可用的后端胜出；
4. 未配置且有多个可用时返回 `WEB_PROVIDER_AMBIGUOUS`，要求显式选择。

搜索还有失败切换：

5. 首选后端抛错时，按注册顺序尝试其余可用后端；`searchFallback: false` 可关闭；
6. 调用方取消时不切换，避免延续一个已放弃的请求；
7. 全部候选失败时抛 `AggregateError`，消息列出参与尝试的后端 id。

因此可以同时注册多个同类后端，由部署配置决定默认值；切换后端不需要改工具或内核。

抓取没有内置切换：`fetch()` 只打一个后端。需要按失败换后端的是消费者，
`fetchProviders()` 与 `defaultFetchProvider()` 让它们能在不重复判断配置的前提下
自行编排候选，`web_fetch` 就是这样在默认后端抛错时改用下一个可用后端的。

## 抓取结果缓存

`fetch()` 对同一 `(后端, 格式, URL, actions)` 的结果做进程内 LRU 缓存（`fetchCacheSize`，
默认 64，0 关闭）。选择器试错时模型会反复重抓同一页，远端后端按次计费，
缓存掉的是纯重复开销。实测同一轮任务里约三分之一的抓取是重复 URL。

只缓存成功结果：抛错时不留条目，下次照常重试。键里带后端 id 与 `actions`，切换后端
或改交互动作都不会拿到另一份产物。

## 抓取请求的可选字段

- `actions`：要在页面里执行的交互动作序列（`click` / `scroll` / `wait`），目前只有
  `web-render-chrome` 的 CDP 路径实现；请求带 `actions` 时 `chrome` 后端不用
  `--dump-dom`，而是按动作逐步执行后导出 DOM，并在结果的 `finalUrl` 给出真实落点。
- 图片地址：能拿到原始字节的后端（`http`）把图片放进 `result.image`
  （`mediaType` 与 base64 `data`），`text` 留空；是否读取图上的文字由消费方
  （`web_fetch` 调模型）决定，接缝不做 OCR。

## 搜索契约

```ts
export interface WebSearchRequest {
  readonly query: string
  readonly maxResults?: number
  readonly originalQuestion?: string
  readonly localization?: string
  readonly includeContent?: boolean
  readonly provider?: string
}

export interface WebSearchSource {
  readonly url: string
  readonly title?: string
  readonly snippet?: string
  readonly summary?: string
  readonly content?: string
  readonly publishedAt?: string
}

export interface WebSearchResult {
  readonly content?: string
  readonly sources: readonly WebSearchSource[]
  readonly truncated: boolean
}
```

`maxResults` 由接缝统一执行：provider 可以按自己的 API 提前截断，漏掉时接缝会补上并置
`truncated = true`。

## 新增一个搜索后端

1. 新建 `packages/web/web-search-<vendor>/`；
2. `inject = ['web']`，实现 `WebSearchProvider`（`id`、`available()`、`search()`）；
3. 在 `apply` 里 `ctx.effect(() => ctx.web.registerSearchProvider(provider))`；
4. 在 `cordis.yml` 增加一行；同时可用多个后端时给 `web` 配 `searchProvider`；
5. 在 `tests/` 增加 provider 单测。

现有实现：[web-search](../web-search/README.md)（DeepSeek）、
[web-search-serper](../web-search-serper/README.md)、
[web-search-tavily](../web-search-tavily/README.md)。

## 多后端编排

`search()` 的失败切换只服务单次默认检索。需要自行编排多个后端的消费者可以读
`searchProviders()`，按注册顺序拿到全部 provider，再决定何时、向谁请求；
`@coridis/tool-web-search` 就以此实现「质量不足才升级到其余后端」。

## 约定

- 注册即效应：所有贡献都通过 `ctx.effect()` / `ctx.on()` 安装，插件卸载时自动回退。
- 依赖通过 `inject` 声明，加载顺序由服务可用性决定，不做手工 boot 排序。
- 能力接缝必须是 Service Definition / Service Provider / Consumer 三角齐全，不单独存在。
