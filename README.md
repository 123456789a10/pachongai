# coridis

参考 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的架构风格，用
[Cordis](https://github.com/cordiverse/cordis) 组装的最小 agent harness。

产品目标：面向大数据学习场景的智能网络爬取 Agent。完整的产品定位、场景、合规边界与验收标准见
[产品需求文档](docs/product-requirements.md)。

目标不是复刻产品，而是保留它最关键的几条骨架：

- **一切皆插件**：模型适配器、工具、会话日志、agent loop、文件系统与 Web 访问都可替换。
- **能力接缝三角**：每个能力由 Service Definition、Service Provider、Consumer 三部分组成。
- **注册即效应**：所有贡献通过 `ctx.effect()` / `ctx.on()` 安装，插件卸载时自动回退。
- **模型可见 ⇔ 已记录**：模型请求必须能从追加式会话日志重建。
- **组合而非补丁核心**：通过 `cordis.yml`、`web.yml` 的行与 patch 层扩展，没有需要修改的特权内核。

> **当前状态**：核心内核、网页采集链路与交互界面已落地。33 个插件、8 个工具，
> 覆盖抓取（静态 / 渲染 / 交互动作）、robots 合规、站点地图发现、结构化抽取、分页采集、需求解析、工具经验与 CSV 导出。

## 用法

```bash
dsh                       # 交互式聊天
dsh prompt "抓中新网滚动新闻，整理成 CSV"   # 单次执行，打印结果后退出
dsh prompt                # 缺内容时提示用法，退出码 2
dsh --dump-config         # 打印合并后的插件装配
dsh --help                # 用法
```

没有全局安装时用 `pnpm dsh ...`；`scripts/dsh` 是启动器，用 tsx 直接跑源码。根
`tsconfig.json` 的 `paths` 把 `@coridis/*` 指到各包的 `src/index.ts`，启动器用
`--tsconfig` 显式指向这份配置，因此在任意目录启动、以及运行 `tests/`，读的都是源码
——改完 `src` 无需先 `pnpm build`。`lib/` 只在发布与消费方按包名导入时使用，是
gitignore 的构建产物；`scripts/dsh` 不会再退回到它。

凭据只从环境变量读取。`.env` 会被自动加载（当前目录 → 仓库根，已存在的环境变量优先）：

```bash
# 对话模型：中转的 Anthropic 兼容接口
echo 'ANTHROPIC_RELAY_API_KEY=sk-xxx' >> .env
echo 'ANTHROPIC_RELAY_BASE_URL=http://127.0.0.1:3100' >> .env

# 仅 web_search / web_fetch 使用 DeepSeek 官方接口
echo 'DEEPSEEK_API_KEY=sk-xxx' >> .env
```

对话模型默认走 `llm-anthropic`，默认模型 `deepseek-v4.1-flash`，`baseUrlEnv` 可指向任意
Anthropic 兼容端点；搜索与抓取不读取 `ANTHROPIC_RELAY_*`，仍使用 `DEEPSEEK_*`。

`ANTHROPIC_RELAY_BASE_URL` 建议填 SSH 隧道地址 `http://127.0.0.1:3100`，而不是中转机的
Tailscale 地址。经 Tailscale 时若两端都拿不到直连，流量走 DERP 中继：单程 1.5–1.9 秒、
上传 20–30 KB/s，抓几次网页之后请求体涨到几百 KB，一轮要跑几分钟还容易断。走隧道实测
300 KB 从 79.7 秒降到 8.2 秒。隧道由中转机一侧发起，示例：

```bash
ssh -R 3100:127.0.0.1:3100 <本机地址>   # 在中转机上执行，把它的 3100 反代到本机
```

隧道不通时（`curl http://127.0.0.1:3100/` 无响应）再退回 Tailscale 地址。

`web_search` 还可选用 Serper 与 Tavily：填写 `SERPER_API_KEY` / `TAVILY_API_KEY`
后对应后端才参与检索，未填写的保持注册但不参与。

交互模式下的快捷操作：

| 操作 | 说明 |
|---|---|
| `/model` | 打开模型菜单，方向键选择，Enter 切换 |
| `/history` | 打开历史菜单，方向键选择，Enter 展开 |
| `Shift+Tab` | 在输入区上方展开最近一轮工具轨迹 |
| `/help` | 命令说明 |
| 输入 `/` | 输入框内实时列出命中的命令，方向键选择，Enter 采用 |
| 拖入文件 | 终端会把路径粘进来，程序识别为附件 |
| `@` + Tab | 路径补全 |
| `Ctrl+C` | 取消当前任务，再按一次退出 |

回答按轻量 Markdown 渲染：标题、强调、列表与代码会去掉原始标记；表格过宽时
自动转为逐行卡片。横幅、工具轨迹与回复共用一列版心，最多 160 列；输入区上下
横线铺满终端宽度，提交后保留输入框，回复从框下方开始。`/model` 与 `/history`
用方向键选择、Esc 取消；缩放终端后新输出会按新列数重排。

## 目录

```text
.
├── cordis.yml                    # 默认装配（base profile）
├── web.yml                       # Web 接缝、搜索/抓取后端与工具：增删后端只改这里
├── scripts/dsh                   # 启动器（tsx 直跑源码）
├── apps/
│   └── cli/                      # @coridis/cli：唯一启动入口
└── packages/
    ├── core/
    │   ├── session/              # ctx.sessions：追加式事件日志
    │   ├── system-prompt/        # ctx.systemPrompt：提示词 + 工具 schema 组装
    │   ├── tools/                # ctx.tools：注册表、执行管线、tools/* 事件
    │   ├── agent/                # ctx.agents：Agent 接口、注册表与状态
    │   └── agent-loop/           # ctx.agentLoop：默认 turn/step 驱动
    ├── llm/
    │   ├── llm/                  # ctx.llm：适配器接缝与流式词汇
    │   └── llm-openai-compatible/# OpenAI 兼容协议的 SSE 实现（基类）
    ├── providers/
    │   ├── llm-anthropic/        # Anthropic Messages 适配器（默认对话后端，可指向中转）
    │   ├── llm-deepseek/         # DeepSeek 适配器（可选，默认装配不启用）
    │   └── llm-doubao/           # 豆包（火山方舟）适配器
    ├── fs/
    │   ├── fs/                   # ctx.fs：文件系统接缝
    │   ├── fs-local/             # 宿主机后端
    │   ├── tool-fs/              # read 工具
    │   └── tool-export/          # export_rows 工具（CSV / JSON）
    ├── html/
    │   ├── html/                 # ctx.html：HTML 解析接缝
    │   ├── html-cheerio/         # cheerio 后端
    │   └── tool-html/            # html_extract 工具
    ├── web/
    │   ├── web/                  # ctx.web：搜索 / 抓取接缝
    │   ├── web-fetch-deepseek/   # DeepSeek Fetch API（返回 Markdown）
    │   ├── web-render-chrome/    # 无头 Chrome 渲染抓取
    │   ├── firecrawl-runner/     # 兼容 Firecrawl /v2/scrape 的本机服务（按需启用）
    │   ├── web-search/           # DeepSeek Search API
    │   ├── web-search-serper/    # Serper.dev（Google）搜索后端
    │   ├── web-search-tavily/    # Tavily 搜索后端
    │   ├── robots/               # ctx.robots：RFC 9309 判定
    │   ├── tool-web/             # web_fetch
    │   └── tool-web-search/      # web_search：按质量编排多后端
    ├── crawl/
    │   ├── tool-paginate/        # crawl_pages：分页串联与汇总
    │   ├── tool-sitemap/         # discover_urls：从站点地图发现公开地址
    │   └── crawl-planner/        # plan_crawl：需求解析与采集计划
    ├── memory/
    │   └── tool-experience/      # 工具经验：统计调用并注入提示词
    └── obs/
        └── event-bridge/         # 观测桥：从 llm/stream 与 tools/* 推导界面事件
```

## 包职责

| 包 | 角色 | ctx 键 | 职责 |
|---|---|---|---|
| `@coridis/session` | Definition | `sessions` | 不可变事件日志、模型历史投影 |
| `@coridis/system-prompt` | Definition | `systemPrompt` | 有序提示词段、工具 schema 组装 |
| `@coridis/tools` | Definition | `tools` | `defineTool`、注册表、执行管线与 `tools/*` 钩子 |
| `@coridis/agent` | Definition | `agents` | Agent 接口（含 `setModel`）、注册表、`agent/*` 事件 |
| `@coridis/agent-loop` | Driver | `agentLoop` | 认领输入 → 请求 → 工具 → 落 turn/step 事件 |
| `@coridis/obs-event-bridge` | Observer | 注入 `tools` | 从 `llm/stream` 与工具钩子推导界面事件，不改内核 |
| `@coridis/tool-experience` | Consumer | 注入 `tools`、`systemPrompt`、`fs` | 按工具沉淀调用经验（`.dsh`），注入提示词并在重复失败时补充提示 |
| `@coridis/llm` | Definition | `llm` | 适配器注册、`isAvailable`、`llm/stream` 瀑布 |
| `@coridis/llm-openai-compatible` | Base | — | SSE 流式协议实现，供 provider 复用 |
| `@coridis/llm-anthropic` | Provider | 注入 `llm` | Anthropic Messages API；默认对话后端，可指向中转 |
| `@coridis/llm-deepseek` | Provider | 注入 `llm` | DeepSeek OpenAI 兼容适配器；默认装配不启用 |
| `@coridis/llm-doubao` | Provider | 注入 `llm` | 豆包（火山方舟）适配器 |
| `@coridis/fs` | Definition | `fs` | 路径身份、有界读取、原子写入契约 |
| `@coridis/fs-local` | Provider | 提供 `fs` | 宿主机文件系统实现 |
| `@coridis/tool-fs` | Consumer | 注入 `tools`、`fs` | `read` 工具 |
| `@coridis/tool-export` | Consumer | 注入 `tools`、`fs` | `export_rows` 工具 |
| `@coridis/html` | Definition | `html` | HTML 解析接缝 |
| `@coridis/html-cheerio` | Provider | 注入 `html` | cheerio 后端 |
| `@coridis/tool-html` | Consumer | 注入 `tools`、`html` | `html_extract` 工具 |
| `@coridis/web` | Definition | `web` | 搜索 / 抓取 provider 注册与选择 |
| `@coridis/web-fetch-deepseek` | Provider | 注入 `web` | DeepSeek Fetch API，返回页面 Markdown |
| `@coridis/web-render-chrome` | Provider | 注入 `web` | 无头 Chrome 渲染抓取；带 `actions` 时用 CDP 执行点击 / 滚动 / 等待 |
| `@coridis/firecrawl-runner` | Service | 无 | 本机兼容 Firecrawl `/v2/scrape` 的 HTTP 服务，用本机 Chrome 渲染 |
| `@coridis/web-search` | Provider | 注入 `web` | DeepSeek Search API |
| `@coridis/web-search-serper` | Provider | 注入 `web` | Serper.dev Google 搜索 |
| `@coridis/web-search-tavily` | Provider | 注入 `web` | Tavily 搜索 |
| `@coridis/robots` | Service | `robots` | RFC 9309 获取、缓存与判定，解析 `Sitemap:` 声明 |
| `@coridis/tool-web` | Consumer | 注入 `tools`、`web`、`robots` | `web_fetch`（含 `actions` 交互渲染） |
| `@coridis/tool-web-search` | Consumer | 注入 `tools`、`web`；可选 `fs` | `web_search`：按经验为中英文查询各选单个后端、合并去重、失败归因，经验存 `.dsh` |
| `@coridis/tool-paginate` | Consumer | 注入 `tools`、`web`、`html`、`robots` | `crawl_pages` |
| `@coridis/tool-sitemap` | Consumer | 注入 `tools`、`web`、`robots` | `discover_urls`：读取站点地图并按 robots 过滤公开地址 |
| `@coridis/crawl-planner` | Consumer | 注入 `tools` | `plan_crawl` |

依赖规则：**Consumer 只依赖 Definition，永远不 import 具体 Provider。** 替换 provider
不需要改动任何工具代码。搜索后端的选择与接入方案见 [Web 搜索插件设计](docs/web-search-design.md)，
三后端映射与单后端智能选择见 [多搜索后端与单后端智能选择](docs/web-search-backends.md)。

## 装配

`cordis.yml` 与 `web.yml` 是启动器读取的默认组合，共 33 个插件。同 id 整行替换，
新 id 追加；Web 接缝、搜索/抓取后端与对应工具都集中在 `web.yml`，增删后端只改那一处：

```bash
pnpm install && pnpm build
dsh --dump-config          # 查看合并结果
dsh --patch my.patch.yml   # 叠加覆盖层，可重复
```

需要 Node.js >= 22 与 pnpm。

## 事件

界面与外部观察者只依赖这些事件，不需要读内部实现：

| 事件 | 触发时机 |
|---|---|
| `agent/status` | Agent 状态变化（idle / running / failed） |
| `llm/delta` | 模型每吐出一片文本（观测桥从 `llm/stream` 转发） |
| `obs/tool-start` · `obs/tool-end` | 单次工具调用前后，`end` 带耗时（观测桥从工具钩子推导） |
| `task/progress` | 长任务播报进度（分页采集每页一次） |
| `tools/pre-execute` · `tools/execute` · `tools/post-execute` | 工具管线的拦截与包裹点 |
| `llm/stream` | 包裹一次模型调用 |

内核只发持久事件与管线钩子；界面需要的流式与工具流水由 `@coridis/obs-event-bridge`
在旁边推导，不往内核加分支。

## 测试

454 个用例，按文件运行：

```bash
node --import tsx --test tests/turn.spec.ts        # 内核
node --import tsx --test tests/paginate.spec.ts    # 分页采集
node --import tsx --test tests/planner.spec.ts     # 需求解析
node --import tsx --test tests/robots.spec.ts      # 合规判定
node --import tsx --test tests/tool-sitemap.spec.ts  # 站点地图发现
```

真实搜索/抓取联调需要 `.env` 里的 `DEEPSEEK_API_KEY`；默认对话联调需要
`ANTHROPIC_RELAY_*`：

```bash
node --env-file=.env --import tsx --test tests/live.spec.ts
```

## 产品需求

见 [docs/product-requirements.md](docs/product-requirements.md)。当前已完成需求解析、采集计划、
robots 合规、静态与渲染抓取、分页串联、来源追溯与导出；未完成任务队列、断点续跑、
数据清洗与报表。

## 其他文档

- [架构说明](docs/architecture.md)
- [工具经验插件设计](docs/tool-experience.md)
- [`.dsh` 经验记忆](docs/dsh-memory.md)
- [终端输出规范](docs/cli-output.md)
- [Cordis 教程](docs/cordis-tutorial.md)
