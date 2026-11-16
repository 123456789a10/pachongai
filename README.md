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
- **组合而非补丁核心**：通过 `cordis.yml` 的行与 patch 层扩展，没有需要修改的特权内核。

> **当前状态：核心架构与首期工具已落地。** 会话、工具、LLM、文件系统与 Web 搜索/抓取已实现，
> 产品能力按 [产品需求文档](docs/product-requirements.md) 分阶段完善。

## 用法

```bash
dsh                                              # 交互式聊天
dsh prompt "抓中新网滚动新闻，按栏目/标题/链接/时间整理成 CSV"   # 单次执行，打印结果后退出
dsh prompt                                       # 缺内容时提示用法，退出码 2
dsh --dump-config                                # 打印合并后的插件装配
dsh --help                                       # 用法
```

首次使用先准备凭据（只从环境变量读取，不写进仓库）：

```bash
echo 'DEEPSEEK_API_KEY=sk-xxx' >> .env
```

交互模式里可以直接把文件**拖进终端**：终端会粘贴它的路径，程序认出来就当作附件。
也可以打 `@` 后按 Tab 补全路径。含空格的路径要带引号，否则会被拆成两段。

没有全局安装时，`pnpm dsh ...` 等价；`scripts/dsh` 是启动器，用 tsx 直接跑源码，
改完代码不必重新构建。

## 目录

```text
.
├── cordis.yml                    # 默认装配（base profile）
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── apps/
│   └── cli/                      # @coridis/cli：唯一启动入口（骨架）
└── packages/
    ├── core/
    │   ├── session/              # ctx.sessions：追加式事件日志
    │   ├── system-prompt/        # ctx.systemPrompt：提示词 + 工具 schema 组装
    │   ├── tools/                # ctx.tools：工具注册表与执行管线
    │   ├── tool-executor-native/ # 原生工具执行器
    │   ├── agent/                # ctx.agents：Agent 注册表与 agent/* 事件
    │   └── agent-loop/           # ctx.agentLoop：默认 turn/step 驱动
    ├── llm/
    │   ├── llm/                  # ctx.llm：适配器接缝与流式词汇
    │   └── llm-deepseek/         # DeepSeek 适配器
    ├── fs/
    │   ├── fs/                   # ctx.fs：文件系统接缝（抽象契约）
    │   ├── fs-local/             # 宿主机后端
    │   └── tool-fs/              # read 工具
    ├── web/
    │   ├── web/                  # ctx.web：搜索/抓取接缝
    │   ├── web-fetch-http/       # 匿名 HTTP(S) 抓取后端
    │   ├── web-search-deepseek/  # DeepSeek 搜索后端
    │   └── tool-web/             # web_search / web_fetch 工具
    └── bundle/
        └── base/                 # @coridis/bundle-base：可叠加的装配层
```

## 包职责

| 包 | 角色 | 使用的 ctx 键 | 职责 |
|---|---|---|---|
| `@coridis/session` | Definition | `ctx.sessions` | 不可变事件日志、模型历史投影 |
| `@coridis/system-prompt` | Definition | `ctx.systemPrompt` | 有序提示词段、工具 schema 组装 |
| `@coridis/tools` | Definition | `ctx.tools` | `defineTool`、注册表、执行管线 |
| `@coridis/tool-executor-native` | Executor | 注入 `tools` | 把可见工具直接暴露给模型 |
| `@coridis/agent` | Definition | `ctx.agents` | Agent 接口、活动注册表、`agent/*` 事件 |
| `@coridis/agent-loop` | Driver | `ctx.agentLoop` | 认领输入 → 请求 → 工具 → 落事件 |
| `@coridis/llm` | Definition | `ctx.llm` | 适配器注册、流式调用、`llm/stream` 瀑布 |
| `@coridis/llm-deepseek` | Provider | 注入 `llm` | DeepSeek 模型适配器 |
| `@coridis/fs` | Definition | `ctx.fs` | 路径身份、有界读取、原子写入契约 |
| `@coridis/fs-local` | Provider | 提供 `fs` | 宿主机文件系统实现 |
| `@coridis/tool-fs` | Consumer | 注入 `tools`、`fs` | `read` 工具 |
| `@coridis/web` | Definition | `ctx.web` | 搜索/抓取 provider 注册与选择 |
| `@coridis/web-fetch-http` | Provider | 注入 `web` | 匿名 HTTP(S) 抓取 |
| `@coridis/web-search-deepseek` | Provider | 注入 `web` | DeepSeek 搜索 |
| `@coridis/tool-web` | Consumer | 注入 `tools`、`web` | `web_search`、`web_fetch` |
| `@coridis/bundle-base` | Bundle | — | 以 patch 形式分发基础装配行 |

依赖规则：**Consumer 只依赖 Definition，永远不 import 具体 Provider。** 这样替换
provider 不会改动任何工具代码。

## 装配

根目录 `cordis.yml` 是启动器读取的默认组合。`packages/bundle/base/cordis.patch.yml`
保存同一组行的 bundle 形态；等 profile 组合器落地后，它成为唯一来源，根配置只负责
叠加 profile 与用户 patch。

```sh
pnpm install
pnpm build
pnpm dev          # 骨架阶段会抛出“尚未实现”
```

需要 `Node.js >= 22.19` 与 pnpm。凭据从 `.env` / 环境变量读取：

```sh
cp .env.example .env
# 填入 DEEPSEEK_API_KEY
```

## 实现顺序

1. **启动器**：挂载 Loader，读取 `cordis.yml`，暴露 `--dump-config`。
2. **会话**：进程内事件日志 + `deriveMessages()`，先不做持久化。
3. **工具**：`defineTool`、注册表、`tool-executor-native`、三条 `tools/*` 事件。
4. **模型**：`ctx.llm` 适配器选择 + DeepSeek 流式适配器 + 重试。
5. **Agent**：`ctx.agents` 注册表 + `agent-loop` 的 turn/step 状态机。
6. **文件**：`ctx.fs` 契约、`fs-local`、`read` 工具。
7. **Web**：`ctx.web` 契约、HTTP 抓取、搜索 provider、两个模型工具。
8. **验证**：无 key 的录制回放测试 + 一个真实 API 冒烟测试。

更细的设计约束见 [docs/architecture.md](docs/architecture.md)。

## 测试

按文件运行，不默认执行全量测试。

```sh
# 离线用例：不需要 API key
./.local/bin/node --import tsx --test tests/turn.spec.ts
./.local/bin/node --import tsx --test tests/cordis-llm-web.spec.ts

# 真实 DeepSeek 联调：从 .env 读取凭据
./.local/bin/node --env-file=.env --import tsx --test tests/live.spec.ts
./.local/bin/node --env-file=.env --import tsx --test tests/cordis-llm-web.spec.ts
```

`tests/cordis-llm-web.spec.ts` 同时覆盖两条路径：离线时用假搜索 provider 和假模型适配器验证 Cordis 装配；配置 `DEEPSEEK_API_KEY` 后追加真实搜索与模型请求。

## 产品需求

- [产品需求文档](docs/product-requirements.md)（草稿，持续补充）

## 教程

- [Cordis 实战教程：构建持续爬取的开发型 Agent](docs/cordis-tutorial.md)（Markdown，案例驱动，含可运行示例）
