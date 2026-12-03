# 多搜索后端与质量优先编排

`web_search` 可以同时接入多个搜索后端，并按历史成功/失败与检索质量决定下一次先问谁。
本文说明三个后端的接口映射、质量分的定义、经验如何持久化与更新，以及配置与验证方式。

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
`web-fetch-deepseek` 与 `web-render-chrome` 实现 `WebFetchProvider` 并注册到
`ctx.web`，由 `web.fetchProvider` 选定默认后端。两者的差别只在使用策略——
搜索有质量优先与升级，抓取每次只用一个后端。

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

## 3. 质量分

设一次检索返回 \(n\) 条来源，其中标题齐全的比例为 \(t\)，有摘要（`summary` 或
`snippet`）的比例为 \(s\)，不同主机数为 \(h\)，质量分定义为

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

默认阈值 `qualityThreshold = 0.7` 的直觉含义是：**至少 3 条，或 2 条但信息完整、
来源分散**。空结果与单条结果必然低于阈值，会触发升级。

## 4. 后端经验与升级流程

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

一次 `web_search` 调用的流程：

```text
web_search({ queries })
        │
        ▼
过滤 available() 的后端（没有可用后端 → 报错）
        │
        ▼
按历史排序分排序（同分按配置顺序）
        │
        ▼
┌ 第一轮：每个检索词并发询问前 minBackends 个后端
│
├─ 达标（q ≥ 0.7）──────────────▶ 该检索词结束
│
└─ 不达标或请求失败
        │
        ▼
┌ 第二轮：其余后端并发，只处理需要升级的检索词
│
▼
记录每次尝试（成功/失败、质量分、耗时）→ 更新统计
        │
        ▼
合并：按检索词分组，组内各后端轮流取一条；URL 去重 → 截断 → 输出
        │
        ▼
排队写入 .dsh/memory/search-backends.json
```

第二轮只对没达标的检索词发起，达标的检索词不会重复请求；这两轮共享同一个
`timeoutMs` 预算。调用被取消时整次结果不记入经验：半途而废的请求不代表后端表现。

第一轮的并发数由 `minBackends` 决定（默认 2）。取 1 时退化为「只问排在最前的
那个，达标即停」；多个可用后端时取 2 以上，某一次检索才不会只看到一个来源。
实测单后端检索「中新网 2026 战争片」返回的是盗版影视站与 B 站视频，并发三个后端后
同一批结果里出现了中新网与百度百科。

举例：三个后端 `a`、`b`、`c`，配置顺序即初始顺序。

```text
初始配置顺序：A → B → C，三者都未尝试，s = 0.5

第 1 次调用
  第一轮  A、B 并发
          A 返回 2 条同主机、只有标题          q = 0.60  < 0.7
          B 返回 429                          失败
  第二轮  只问 C（A 不达标、B 失败，都需要升级）
          C 返回 3 条不同主机、标题摘要齐全     q = 1.00
  更新    A: n=1 f=0 q̄=0.60  s=0.60
          B: n=1 f=1 q̄=0     s=0
          C: n=1 f=0 q̄=1.00  s=1.00

第 2 次调用
  排序    C → A → B
  第一轮  C、A 并发
          C 达标，q = 1.00 ≥ 0.7             停止，不再请求 B
  更新    C: n=2 f=0 q̄=1.00  s=1.00
          A: n=2 f=0 q̄=0.60  s=0.60
```

第 1 次调用里 `A` 的 0.60 并没有被「浪费」：它成了 `A` 的历史质量分，`B` 的
高质量也让后者在下次排到最前。若后续某次 `B` 质量下滑，EWMA 会逐步把它让回。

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
  }
}
```

- 只保存后端 id 与聚合统计，不保存检索词、结果内容、错误文本或凭据；
- 启动时读回，每次检索后排队写盘；队列串行执行，避免并发检索用旧快照覆盖新快照；
- 文件损坏时从冷启动开始，不阻断搜索；未知 `version` 只读不写，避免旧代码覆盖
  新格式；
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
- id: web-fetch-deepseek
  name: '@coridis/web-fetch-deepseek'
  config:
    apiKeyEnv: DEEPSEEK_API_KEY
    baseUrlEnv: DEEPSEEK_BASE_URL
    timeoutMs: 30000

- id: web-render-chrome
  name: '@coridis/web-render-chrome'
  config:
    userAgent: coridis-bot/0.1

# ---- 工具 ----
- id: tool-web-search
  name: '@coridis/tool-web-search'
  config:
    maxResults: 10
    maxQueries: 10
    timeoutMs: 30000
    quality: true
    qualityThreshold: 0.7
    memoryPath: .dsh/memory/search-backends.json
    persist: true
    exploreEvery: 10

- id: tool-web
  name: '@coridis/tool-web'
  config:
    fetch: true
    respectRobots: true
    timeoutMs: 30000
    fetchMaxOutputChars: 200000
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
| `timeoutMs` | 30000 | 单次工具调用超时（两轮共享） |
| `quality` | true | 是否按检索质量调整优先级；关闭后全部后端并发 |
| `minBackends` | 2 | 每次检索至少并发询问几个后端；1 表示只问排在最前的那个 |
| `qualityThreshold` | 0.7 | 首轮低于该质量分时升级到其余后端 |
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
```

对话模型走 `llm-anthropic` 的 `ANTHROPIC_RELAY_API_KEY` /
`ANTHROPIC_RELAY_BASE_URL`，与这里的 `DEEPSEEK_*` 互不影响；切换对话端点不会
改变搜索与抓取的目标地址。

`web` 的 `searchProvider` 只决定 `ctx.web.search()` 的默认后端，与 `web_search`
的多后端编排无关；`web_search` 直接读 `ctx.web.searchProviders()`，自己决定向谁请求。

## 6. 取舍与边界

1. **关闭质量优先**：`quality: false` 时第一轮就并发询问全部后端，行为与旧版
   多后端并行一致。适合结果质量已稳定、或更在意延迟而非请求数的场景。
2. **只有一个后端时**：没有可升级的对象，排序器不产生额外请求；质量分仍会记录，
   供后续新增后端时直接使用。`minBackends` 大于可用后端数时按实际数量取。`minBackends: 1`
   恢复「只问排在最前的那个」的行为，适合想严格省请求次数的场景。
3. **升级是有限次的**：最多两轮，不会因为一直不达标而无限重试。第二轮之后仍不
   达标就直接返回已有结果。
4. **失败也是升级信号**：首轮某个检索词在后端上抛错时，无论阈值多低都会升级到
   其余后端，避免一次网络错误让整个检索落空。
5. **不做客户端重试与限速**：实验场景并发低；需要时用装饰器 provider 实现，
   不写进具体后端。
6. **结果合并顺序**：先按检索词分组，组内各后端轮流取一条。单纯按后端优先级
   拼接时，排在最前的后端返回满额就会把其余后端整体截掉，并发询问形同虚设；
   轮流取既保证了每个后端的机会，也让同一检索词下的结果按后端优先级交替出现。
7. **经验文件可能过时**：后端可用性、配额和网络状况会变化，EWMA 与探索只能
   逐步适应。需要立即重置时删除 `.dsh/memory/search-backends.json`。
8. **单进程写入**：同一进程内的保存已串行化；不要让两个进程同时写同一个经验
   文件，跨进程并发不在当前保证范围内。

## 7. 测试与验证

| 文件 | 覆盖 |
|---|---|
| `tests/web-search-serper.spec.ts` | 请求体、鉴权头、`organic` 映射、截断、错误归一 |
| `tests/web-search-tavily.spec.ts` | 请求体、`include_raw_content`、`results`/`answer` 映射、错误归一 |
| `tests/tool-web-search.spec.ts` | 并发询问前 N 个后端、`minBackends: 1` 的退化、质量不足升级、跨调用优先级调整、重启后恢复经验、关闭质量优先、合并去重、失败归因、全失败报错 |
| `tests/web-search-ranking.spec.ts` | 质量分公式、同主机与缺摘要的影响、失败惩罚、探索周期、快照恢复 |
| `tests/web-search-memory.spec.ts` | `.dsh` 写入与恢复、损坏回退、未知版本只读 |
| `tests/web-search-provider.spec.ts` | DeepSeek provider 的请求与响应映射 |
| `tests/web-search-multi.spec.ts` | `ctx.web` 多后端：歧义、配置优先、请求级覆盖、失败切换 |

运行方式：

```bash
./.local/bin/node --import tsx --test \
  tests/tool-web-search.spec.ts \
  tests/web-search-ranking.spec.ts \
  tests/web-search-memory.spec.ts
```

真实凭据联调状态（2026-11-26）：DeepSeek 后端已用真实 Key 跑通 `web_search`；
Serper 与 Tavily 的映射由假 `fetch` 单测覆盖，尚未用真实 Key 联调。填入
`SERPER_API_KEY`、`TAVILY_API_KEY` 后可再跑一次三后端检索，观察升级与优先级变化。
