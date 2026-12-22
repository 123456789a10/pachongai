# 多搜索后端与单后端智能选择

`web_search` 可以同时接入多个搜索后端。每种语言的第一次检索会把所有后端各问一次
（暖机），之后按历史表现选出一个后端；每个检索词在稳定后只发一次请求，只有失败
或空结果才换下一个。本文说明三个后端的接口映射、质量与相关性分的定义、经验如何
持久化与更新，以及配置与验证方式。

状态：已实现（2026-11-26）。接缝与工具形态的设计见
[Web 搜索插件设计](./web-search-design.md)。

## 1. 三个后端

| 包 | provider id | 接口 | 鉴权 | 凭据 |
|---|---|---|---|---|
| [`web-search`](../packages/web/web-search/) | `deepseek-search-api` | `POST https://api.deepseek.com/v1/tools/search` | `Authorization: Bearer` | `DEEPSEEK_API_KEY` |
| [`web-search-serper`](../packages/web/web-search-serper/) | `serper-search-api` | `POST https://google.serper.dev/search` | `X-API-KEY` | `SERPER_API_KEY` |
| [`web-search-tavily`](../packages/web/web-search-tavily/) | `tavily-search-api` | `POST https://api.tavily.com/search` | `Authorization: Bearer` | `TAVILY_API_KEY` |

三者都实现同一份 `WebSearchProvider` 契约（`id`、`available()`、`search()`），
由 `ctx.web` 注册。`available()` 只检查 Key 是否存在，不发网络请求；没有 Key 时
provider 仍保持注册，但不进入 `web_search` 的后端列表。因此 `.env` 里只填
`DEEPSEEK_API_KEY` 也能正常工作，另外两行留空即可。

整体结构：

```text
模型（LLM）
  │  web_search({ queries })
  ▼
tool-web-search（Consumer）
  │  校验 queries · 质量打分 · 维护后端优先级
  │  ctx.web.searchProviders()
  ▼
ctx.web（Definition：注册与发现）
  ├── deepseek-search-api  ◀── DEEPSEEK_API_KEY
  │        └── POST api.deepseek.com/v1/tools/search
  ├── serper-search-api    ◀── SERPER_API_KEY
  │        └── POST google.serper.dev/search
  └── tavily-search-api    ◀── TAVILY_API_KEY
           └── POST api.tavily.com/search
```

`tool-web-search` 不 import 任何具体 provider，只认 `ctx.web` 暴露的契约与列表；
新增后端时上图只多一行，工具代码不变。

接入方式统一为「provider 插件 → `ctx.web` 注册 → 工具当作后端使用」：每个后端是
一个独立包，只实现契约里的 `id`、`available()`、`search()`，不 import 工具，也不
知道其他后端存在；`web_search` 只读 `ctx.web.searchProviders()`，把每个可用
provider 收窄成 `SearchBackend` 后交给质量排序器。抓取侧走同一套接缝：
`web-fetch-http`、`web-fetch-deepseek`、`web-render-chrome` 与
`web-fetch-firecrawl` 实现 `WebFetchProvider` 并注册到 `ctx.web`，由
`web.fetchProvider` 选定默认后端。两者的差别只在使用策略——
搜索按查询语言选出单个后端并积累经验，抓取每次只用一个后端。

默认后端是 `http`：自己发请求、自己按响应头与 `<meta>` 解码，零成本、无配额。
服务端渲染的站点根本碰不到计费后端，这是最有效的省钱手段。拿不到 JS 渲染内容时
由工具升级到 `firecrawl`（一次调用换掉一次必然失败的重抓）或 `chrome`（本机渲染，
不要钱但慢且对验证页无效，排在最后）。

抓取结果在 `ctx.web.fetch()` 里做进程内 LRU 缓存（`fetchCacheSize`，默认 64），
键为「后端 + 格式 + URL」。选择器试错会反复重抓同一页，远端后端按次计费，
这层缓存消掉的是纯重复开销；只缓存成功结果，不落盘。Firecrawl 另外自带三道闸：
`.pdf` 地址直接拒绝（PDF 按页计费，一本年鉴能耗掉整月配额），`maxCalls` 限制
单进程累计计费次数（默认 100，月额度约 1000 点），收到 402 后记住额度耗尽并退出
后端选择。PDF 本身由 `web-fetch-http` 用 `unpdf` 抽取文字层，不经过 Firecrawl。

## 2. 请求与响应映射

### 2.1 DeepSeek Search API

完整字段表见 [Web 搜索插件设计第 7 节](./web-search-design.md#7-deepseek-search-api-provider-实现要点)，
这里只列与编排相关的部分：`query` 原样透传，`maxResults` 映射为 `count`
（钳制 1～50），结果取 `results[]` 的 `title`、`url`、`snippet`、`summary`、`date`。

### 2.2 Serper.dev

请求体：

| 契约/配置 | API 字段 | 说明 |
|---|---|---|
| `query` | `q` | 原样透传，支持 Google 搜索语法 |
| `maxResults` | `num` | 与配置取较小值，钳制 1～100 |
| 配置 `gl` | `gl` | 国家/地区代码，未设置时不发送 |
| 配置 `hl` | `hl` | 界面语言，未设置时不发送 |

响应只取 `organic[]`：`title`、`link`、`snippet` 分别映射到 `title`、`url`、
`snippet`。答案框、知识图谱与相关搜索不进入契约——它们结构不统一，硬塞进
`sources` 会让下游误以为都是网页。

### 2.3 Tavily

请求体：

| 契约/配置 | API 字段 | 说明 |
|---|---|---|
| `query` | `query` | 原样透传 |
| `maxResults` | `max_results` | 与配置取较小值，钳制 1～20 |
| 配置 `searchDepth` | `search_depth` | `basic` / `advanced` / `fast` / `ultra-fast` |
| 配置 `topic` | `topic` | `general` / `news` / `finance`，未设置时不发送 |
| `includeContent` | `include_raw_content` | 仅当为 true 时发送 |

响应取 `results[]`：`title`、`url`、`content` 映射到 `title`、`url`、`snippet`；
`includeContent` 为 true 时 `raw_content` 映射到 `content`；顶层 `answer` 映射到
结果级 `content`。`score` 不进入契约，排序由 provider 自己负责。

### 2.4 错误

两个新后端都把非 2xx 归一为 `WebError`（`WEB_PROVIDER_ERROR`），错误消息保留
HTTP 状态与服务端原文；408、429 与 5xx 额外标注「可稍后重试」，但不自动重试。
Serper 的错误体读 `error.message` / `message`，Tavily 依次读 `detail`、
`detail.error`、`error`、`message`。响应不是 JSON 对象时返回
`WEB_PROVIDER_INVALID_RESPONSE`。

## 3. 质量分与相关性

结构质量分衡量「结果完整不完整」。设一次检索返回 \(n\) 条来源，其中标题齐全的
比例为 \(t\)，有摘要（`summary` 或 `snippet`）的比例为 \(s\)，不同主机数为
\(h\)，定义

$$
q = 0.6 \cdot \frac{\min(n, 3)}{3} + 0.25 \cdot \frac{t + s}{2} + 0.15 \cdot \frac{h}{n}.
$$

三项的含义：

1. **够不够用**（0.6）：少于 3 条按比例折算，超过 3 条不再加分。检索结果通常
   前几条就够回答，继续堆条数只会挤占上下文。
2. **信息是否完整**（0.25）：标题和摘要各占一半。只有链接的结果要再抓一次页面，
   对模型没有直接价值。
3. **来源是否集中**（0.15）：全部来自同一主机时得分最低。全是同一站点的结果，
   多半是站内搜索或镜像，交叉验证的价值有限。

几个典型取值：

| 情形 | \(q\) |
|---|---|
| 3 条，不同主机，标题摘要齐全 | 1.00 |
| 2 条，不同主机，标题摘要齐全 | 0.80 |
| 3 条，同一主机，只有标题 | 0.775 |
| 3 条，同一主机，标题摘要齐全 | 0.90 |
| 2 条，同一主机，只有标题 | 0.60 |
| 空结果 | 0 |

结构质量分的缺陷是**区分度不足**：三个后端对同一个查询通常都返回 3 条以上、
标题摘要齐全、来源分散的结果，\(q\) 落在 0.91～1.00 之间，无法回答「谁更懂这个
查询」。实测 131 次检索里 Tavily 的结构质量分始终最高，于是其余后端几乎排不到
前面。

相关性分补上这一点。把查询切成匹配单元：英文取长度不少于 2 的词，中文取相邻
两个字的二元组（中文没有空格，二元组足以判断结果是否谈到了主题）。取前 5 条
结果，若某条的标题与摘要（含 `snippet`、`summary`）覆盖了至少一半的匹配单元，
记为一次命中，命中比例即相关性

$$
r = \frac{\text{命中的前 5 条数}}{5}.
$$

实测区分度很强。查询「中新网」时，Tavily 的结果 \(r = 1.00\)，DeepSeek 的
\(0.20\)，Serper 的 \(0.00\)。

最终记入经验的分数各取一半：

$$
q_{\text{exp}} = 0.5\,q + 0.5\,r.
$$

只看结构会忽略「是否切题」，只看相关性会忽略「压根没返回几条」，两者都要。

## 4. 后端经验与单后端选择

排序器为每个后端维护一组聚合统计：

| 字段 | 含义 |
|---|---|
| `quality` | 成功检索质量分的指数移动平均 \(\bar q\) |
| `calls` / `failures` | 尝试次数与失败次数 |
| `totalMs` | 累计耗时，供人工检查 |
| `lastAt` | 最后一次尝试时间，用于探索 |

只有成功检索会更新 \(\bar q\)：

$$
\bar q_{k+1} = (1-\alpha)\,\bar q_k + \alpha\,q_{k+1}, \qquad \alpha = 0.5.
$$

失败不改变 \(\bar q\)，但会降低成功率。设尝试 \(n\) 次、失败 \(f\) 次，排序分为

$$
s = \bar q \cdot \frac{n-f}{n}.
$$

质量高但经常失败的后端不会因为少数成功长期占据首位；全部失败的后端 \(s=0\)，
会沉到从未尝试过的后端后面。从未尝试过的后端取先验分 \(s=0.5\)，冷启动时全部
同分，按 `backends` 配置顺序决胜，所以部署方仍能表达「默认先问谁」。

中文与英文查询分开积累（文件里的 `byKind`）：同一个后端对两类查询的表现可能完全
相反，混在一起平均会互相抵消，结果两类查询都选不到对的。某个语言样本不足时回退
到整体统计。

排序时该语言下**还没有样本的后端会一并询问**：这是一次性的暖机，把每个后端在
该语言下的表现补齐，之后收敛为只问排在最前的那个。否则第一个成功的后端会一直
排第一，其余后端永远拿不到样本，经验也就无从分化。暖机在多个检索词之间共享，
同一个后端不会因为一次传了多个检索词而被重复并发。

代价是每种语言的头一次检索会多发 \(k-1\) 次请求（\(k\) 为可用后端数），此后不再
发散。

一次 `web_search` 调用的流程：

```text
web_search({ queries })
        │
        ▼
过滤 available() 的后端（没有可用后端 → 报错）
        │
        ▼
每个检索词判断语言（zh / en），按该语言的排序分排序
        │
        ├─ 该语言还有后端没被采样过（暖机期）
        │        └─▶ 未采样的后端一并并发询问，一次补齐经验
        │
        └─ 已有经验 ─▶ 只请求排在最前的那个后端
        │
        ▼
没拿到结果的检索词按排序依次换下一个，直到拿到结果或用完后端
        │
        ▼
记录每次尝试（成功/失败、q_exp、耗时）→ 更新统计
        │
        ▼
合并：按检索词顺序拼接、URL 去重 → 截断 → 输出
        │
        ▼
排队写入 .dsh/memory/search-backends.json
```

**每次检索只发一次请求**是稳定后的常态：每个后端按次计费，一次调用里并发询问三个
后端等于把额度烧掉三倍。唯一的例外是每种语言的暖机——该语言下还有后端没被采样过
时，这一次把它们一并问齐，之后不再发散。质量分与相关性分只用来积累经验、决定
「下次问谁」，不触发额外请求。只有失败或返回空结果才换下一个，这是为了避免一次
网络错误让整个检索落空，不是常规路径。

举例：三个后端 `a`、`b`、`c`，配置顺序即冷启动顺序。

```text
初始：三者都未尝试

第 1 次调用（中文查询）
  暖机期：A、B、C 并发，一次补齐三个后端在中文下的表现
          A 返回空结果、B 返回 3 条切题结果、C 返回 2 条
  更新    A: 中文 q̄=0    s=0
          B: 中文 q̄=1.00 s=1.00
          C: 中文 q̄=0.80 s=0.80
  输出    合并 B、C 的来源

第 2 次调用（中文查询）
  暖机结束，按排序只问 B
  更新    B: 中文 q̄=1.00 s=1.00

第 3 次调用（英文查询）
  英文尚无样本，再次暖机，三个后端并发
```

第 1 次调用里 `A` 的空结果没有被「浪费」：它把 `A` 的中文排序分压到 0，此后中文
查询不会再先问它。实测三个真实后端：第 1 轮中英文各 3 次请求，第 2 轮起中文固定
DeepSeek、英文固定 Serper，每次 1 次请求。

### 4.1 失败也参与选择

早期实现只记录成功质量分，一个曾经成功的后端即使此后一直超时，平均分也不会
下降。现在失败按成功率计入排序分：例如 `A` 先成功一次 \(q=1\)，再失败一次，
则 \(\bar q=1\)、成功率 \(=1/2\)、\(s=0.5\)，会排在一次成功且 \(q=0.8\) 的
后端之后。

失败只影响路由，不改变工具输出格式：某次检索某个后端失败，仍会随结果返回
「以下后端未返回结果」，由模型决定是否重试或换检索词。

### 4.2 探索

如果永远只问当前第一名，一个早期成功的后端可能再也不会被验证，新增或恢复的
后端也排不到前面。排序器每 `exploreEvery` 次检索（默认 10）把 `lastAt` 最小
的后端提到首位，让它获得一次采样机会；下一次仍按最新统计排序。

探索是确定性的，不使用随机数：同一个经验文件、同样的调用次序会得到同样的选择，
便于测试与排查。`exploreEvery: 0` 关闭探索，退化为纯利用。

### 4.3 持久化

经验默认写入 `.dsh/memory/search-backends.json`：

```json
{
  "version": 1,
  "updatedAt": 1764134400000,
  "backends": {
    "serper-search-api": {
      "quality": 0.86,
      "calls": 12,
      "failures": 1,
      "totalMs": 8400,
      "lastAt": 1764134400000
    }
  },
  "byKind": {
    "serper-search-api": {
      "zh": { "quality": 0.92, "calls": 9, "failures": 0 },
      "en": { "quality": 0.68, "calls": 3, "failures": 1 }
    }
  }
}
```

- 只保存后端 id 与聚合统计，不保存检索词、结果内容、错误文本或凭据；
- 启动时读回，每次检索后排队写盘；队列串行执行，避免并发检索用旧快照覆盖新快照；
- 文件损坏时从冷启动开始，不阻断搜索；未知 `version` 只读不写，避免旧代码覆盖
  新格式；
- 旧文件没有 `byKind`（升级前的格式）时，这次检索会正常暖机一次，之后写回带
  `byKind` 的版本，不会每次都暖机；
- `ctx.fs` 不可用时仍可检索，只是经验不跨进程；`persist: false` 或留空
  `memoryPath` 可以显式关闭。

`.dsh` 与 `.coridis` 的分工、迁移与手动重置见
[`.dsh` 经验记忆](./dsh-memory.md)。排序经验不影响模型可见内容，因此不需要写入
会话日志。

## 5. 配置与装配

Web 相关的配置集中在仓库根目录的 `web.yml`，含接缝、搜索与抓取后端以及两个工具，
`cordis.yml` 不再出现 Web 行：

```yaml
# web.yml
- id: web
  name: '@coridis/web'
  config:
    fetchProvider: 'deepseek-fetch-api'
    searchProvider: 'deepseek-search-api'

# ---- 搜索后端 ----
- id: web-search
  name: '@coridis/web-search'
  config:
    apiKeyEnv: DEEPSEEK_API_KEY
    baseUrlEnv: DEEPSEEK_BASE_URL
    maxResults: 10
    timeoutMs: 30000

- id: web-search-serper
  name: '@coridis/web-search-serper'
  config:
    apiKeyEnv: SERPER_API_KEY
    maxResults: 10
    timeoutMs: 30000

- id: web-search-tavily
  name: '@coridis/web-search-tavily'
  config:
    apiKeyEnv: TAVILY_API_KEY
    maxResults: 10
    timeoutMs: 30000
    searchDepth: basic

# ---- 抓取后端 ----
- id: web-fetch-http
  name: '@coridis/web-fetch-http'
  config:
    userAgent: Mozilla/5.0 (compatible; coridis-bot/0.1)
    acceptLanguage: zh-CN,zh;q=0.9,en;q=0.8
    timeoutMs: 12000
    maxBytesMb: 8

- id: web-fetch-deepseek
  name: '@coridis/web-fetch-deepseek'
  config:
    apiKeyEnv: DEEPSEEK_API_KEY
    baseUrlEnv: DEEPSEEK_BASE_URL
    timeoutMs: 30000

- id: web-fetch-firecrawl
  name: '@coridis/web-fetch-firecrawl'
  config:
    apiKeyEnv: FIRECRAWL_API_KEY
    baseUrlEnv: FIRECRAWL_BASE_URL
    timeoutMs: 60000
    # 单进程计费抓取上限；达到后退出后端选择，工具自动改用其他后端
    maxCalls: 100

- id: web-render-chrome
  name: '@coridis/web-render-chrome'
  config:
    userAgent: Mozilla/5.0 (compatible; coridis-bot/0.1)

# 可选：兼容 Firecrawl /v2/scrape 的本机服务，把 FIRECRAWL_BASE_URL 指向它即零计费。
# 默认不启用（每个进程都会监听端口，且能力与 chrome 后端重叠），按需打开：
# - id: firecrawl-runner
#   name: '@coridis/firecrawl-runner'
#   config:
#     host: '127.0.0.1'
#     port: 8787

# ---- 工具 ----
- id: tool-web-search
  name: '@coridis/tool-web-search'
  config:
    maxResults: 10
    maxQueries: 10
    timeoutMs: 30000
    quality: true
    memoryPath: .dsh/memory/search-backends.json
    persist: true
    exploreEvery: 10

- id: tool-web
  name: '@coridis/tool-web'
  config:
    fetch: true
    respectRobots: true
    timeoutMs: 30000
    fetchMaxOutputChars: 30000
    recognizeImages: true
```

增删后端的规则：

1. **新增**：安装并构建新的 provider 包，在 `web.yml` 对应分区追加一个 `- id:` 块；
2. **删除**：删掉对应块，或临时写 `disabled: true`；
3. **调整优先级**：移动搜索块的位置——未设置 `backends` 时，行序就是冷启动优先级；
4. **改凭据变量名**：只改 `apiKeyEnv`，Key 本身仍放在 `.env`。

启动器按 `cordis.yml` → `web.yml` → preset → `--patch` 的顺序叠加，因此 preset
或补丁层也可以用同 `id` 覆盖 `web.yml` 的配置；`web.yml` 缺失时表示不加载任何
Web 能力，包括搜索与抓取。

`tool-web-search` 的配置：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `backends` | `[]` | 参与的 provider id；留空表示全部可用后端，数组顺序即冷启动优先级 |
| `maxResults` | 10 | 合并后的结果上限 |
| `maxQueries` | 10 | 一次调用接受的检索词上限 |
| `timeoutMs` | 30000 | 单次工具调用超时（含换后端的尝试） |
| `quality` | true | 是否按历史表现选择后端；关闭后全部后端并发 |
| `memoryPath` | `.dsh/memory/search-backends.json` | 后端经验文件；留空关闭持久化 |
| `persist` | true | 关闭后只在当前进程内累积 |
| `exploreEvery` | 10 | 每隔多少次检索探索最久未用的后端；0 关闭 |

搜索 provider 的配置见各自包的 README：

- [web-search](../packages/web/web-search/README.md)
- [web-search-serper](../packages/web/web-search-serper/README.md)
- [web-search-tavily](../packages/web/web-search-tavily/README.md)

环境变量（只影响搜索与抓取）：

```bash
DEEPSEEK_API_KEY=...
DEEPSEEK_BASE_URL=https://api.deepseek.com
SERPER_API_KEY=      # 可选
TAVILY_API_KEY=      # 可选
FIRECRAWL_API_KEY=   # 可选；指向本机 runner 时填任意非空值
FIRECRAWL_BASE_URL=http://127.0.0.1:8787  # 可选；缺省为 https://api.firecrawl.dev
```

本机 [firecrawl-runner](../packages/web/firecrawl-runner/README.md) 用本机 Chrome 渲染并
返回与 Firecrawl 同形的 `{ success, data: { markdown | html } }`，把 `FIRECRAWL_BASE_URL`
指向它即可零计费复用 `web-fetch-firecrawl` 后端；能力与 `chrome` 后端重叠，不带云端
Firecrawl 的 Cloudflare 对抗出口。默认只监听 `127.0.0.1`。

对话模型走 `llm-anthropic` 的 `ANTHROPIC_RELAY_API_KEY` /
`ANTHROPIC_RELAY_BASE_URL`，与这里的 `DEEPSEEK_*` 互不影响；切换对话端点不会
改变搜索与抓取的目标地址。

`web` 的 `searchProvider` 只决定 `ctx.web.search()` 的默认后端，与 `web_search`
的多后端编排无关；`web_search` 直接读 `ctx.web.searchProviders()`，自己决定向谁请求。

## 6. 取舍与边界

1. **暖机后一次检索只发一次请求**：这是为了控制配额消耗。代价是暖机结束后单次只
   看到一个后端的结果集；若该后端漏掉某些来源，本次检索就看不到。持续性偏差由
   经验在后续调用中纠正，而不是在同一次调用里用钱换覆盖率。
2. **关闭质量优先**：`quality: false` 时并发询问全部后端，行为与旧版多后端并行
   一致。适合不在乎请求数、或需要单次覆盖多个来源的场景。
3. **只有一个后端时**：没有可切换的对象，排序器不产生额外请求；经验仍会记录，
   供后续新增后端时直接使用。
4. **换后端是有限次的**：最多按排序把可用后端依次试一遍，不会因为一直拿不到结果
   而无限重试；全部失败才报错。
5. **失败与空结果都触发换后端**：某个检索词在首个后端上抛错或返回空列表时，换到
   下一个，避免一次网络错误或一次空响应让整个检索落空。空结果不计为失败（不拉低
   成功率），但会让该后端在同类查询里的排序分降低。
6. **不做客户端重试与限速**：实验场景并发低；需要时用装饰器 provider 实现，
   不写进具体后端。
7. **结果合并顺序**：按检索词在入参中的顺序拼接；`quality: false` 的并发路径下，
   组内各后端轮流取一条，避免排在最前的后端返回满额后把其余后端整体截掉。
8. **经验文件可能过时**：后端可用性、配额和网络状况会变化，EWMA 与探索只能
   逐步适应。需要立即重置时删除 `.dsh/memory/search-backends.json`。
9. **单进程写入**：同一进程内的保存已串行化；不要让两个进程同时写同一个经验
   文件，跨进程并发不在当前保证范围内。

## 7. 测试与验证

| 文件 | 覆盖 |
|---|---|
| `tests/web-search-serper.spec.ts` | 请求体、鉴权头、`organic` 映射、截断、错误归一 |
| `tests/web-search-tavily.spec.ts` | 请求体、`include_raw_content`、`results`/`answer` 映射、错误归一 |
| `tests/tool-web-search.spec.ts` | 暖机期问齐全部后端、暖机后只问一个、失败换下一个、空结果换下一个、跨调用调整首个后端、重启后恢复经验、关闭质量优先、合并去重、失败归因、全失败报错 |
| `tests/web-search-relevance.spec.ts` | 查询语言判定、匹配单元切分、相关性只取前 5 条 |
| `tests/web-search-ranking.spec.ts` | 质量分公式、同主机与缺摘要的影响、失败惩罚、探索周期、中英文经验分离、快照恢复 |
| `tests/web-search-memory.spec.ts` | `.dsh` 写入与恢复、损坏回退、未知版本只读 |
| `tests/web-search-provider.spec.ts` | DeepSeek provider 的请求与响应映射 |
| `tests/web-search-multi.spec.ts` | `ctx.web` 多后端：歧义、配置优先、请求级覆盖、失败切换 |

运行方式：

```bash
./.local/bin/node --import tsx --test \
  tests/tool-web-search.spec.ts \
  tests/web-search-relevance.spec.ts \
  tests/web-search-ranking.spec.ts \
  tests/web-search-memory.spec.ts
```

真实凭据联调状态（2026-11-26）：DeepSeek 后端已用真实 Key 跑通 `web_search`；
Serper 与 Tavily 的映射由假 `fetch` 单测覆盖，尚未用真实 Key 联调。三个后端都
配置好之后，连续检索同一类查询，观察 `.dsh/memory/search-backends.json` 里
`byKind.zh` / `byKind.en` 的排序变化，即可确认「按语言选出更合适的后端」。
