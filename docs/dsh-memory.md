# `.dsh` 经验记忆

`.dsh` 存放可以跨会话、跨进程复用的经验；`.coridis` 存放本次运行产生的会话与
执行状态，两者用途不同：

| 目录 | 内容 | 是否可迁移 |
|---|---|---|
| `.coridis/` | 会话日志、运行期临时状态 | 通常随机器走，不迁移 |
| `.dsh/` | 工具经验、搜索后端表现 | 可以复制到另一台机器或另一个工作目录 |

当前布局：

```text
.dsh/
├── memory/
│   ├── tool-experience.json       # 通用工具经验（tool-experience 插件）
│   ├── search-backends.json       # 搜索后端表现（tool-web-search 插件）
│   └── fetch-hosts.json           # 直连走不通的主机（tool-web 插件，12 小时过期）
└── history/
    └── turns.json                 # 最近 7 天对话历史（启动器 /history）
```

`history/turns.json` 与经验文件的用途不同：它保存 `/history` 菜单要展开的那些轮次
（用户输入、回答、工具轨迹），按 7 天窗口滚动保留；经验文件只保存聚合统计。
两者都在 `.gitignore` 里，需要迁移时手动复制 `.dsh/` 即可。

## 1. 设计原则

1. **只存聚合值**：工具名、后端 id、调用次数、失败次数、耗时、质量分。
   不存检索词、网页内容、工具参数值或错误原文，避免凭据与隐私随文件扩散。
2. **相对路径**：文件路径相对启动目录，换机器后不需要改配置。
3. **稳定标识**：后端用 `ctx.web` 注册的 provider id，工具用工具名；这些标识
   不依赖本机绝对路径。
4. **版本化**：每个文件带 `version`。读取到未知版本时只读不写，避免旧代码覆盖
   新格式。
5. **损坏可恢复**：解析失败时从空经验开始，记忆只影响建议，不阻断工具调用。
6. **原子替换**：通过 `ctx.fs.writeText` 写临时文件再重命名，避免留下半截 JSON。
7. **串行写入**：同一进程内的写入排队执行，避免并发调用用旧快照覆盖新快照。

## 2. 为什么是快照而不是追加日志

当前两类经验都是「每个对象一条聚合记录」，数据量很小，因此直接写版本化快照：

- 写入次数少，不需要为追加日志维护索引与压缩；
- `ctx.fs` 的契约是原子写整个文件，快照不需要扩展文件系统接缝；
- 读取时一次解析即可恢复，冷启动没有回放成本。

如果以后需要审计每次检索，或经验规模增长到需要增量写入，可以在 `version: 2`
中改为「追加 JSONL + 可重建索引」，读取方按版本迁移；当前格式不预留空字段。

## 3. 各文件

### 3.1 `tool-experience.json`

由 `@coridis/tool-experience` 维护，按工具名聚合：

```json
{
  "version": 1,
  "tools": {
    "web_search": {
      "calls": 8,
      "failures": 2,
      "totalMs": 12600,
      "argKeys": { "queries": { "calls": 8, "failures": 2 } },
      "errors": { "HTTP 401": { "count": 2, "sample": "HTTP 401" } }
    }
  }
}
```

失败文本在写入前脱敏并截断；`argKeys` 只记键名。

旧版文件位于 `.coridis/experience/tools.json`。新文件不存在时，插件会读入旧文件
并立即写到新路径，完成一次性迁移；旧文件保留不动，确认无误后可手动删除。

### 3.2 `search-backends.json`

由 `@coridis/tool-web-search` 维护，按后端 id 聚合：

```json
{
  "version": 1,
  "updatedAt": 1764134400000,
  "backends": {
    "deepseek-search-api": {
      "quality": 0.78,
      "calls": 20,
      "failures": 2,
      "totalMs": 15800,
      "lastAt": 1764134400000
    }
  }
}
```

`quality` 是成功检索质量分的指数移动平均；排序分还乘上成功率，因此失败也会
影响下一次选择。`lastAt` 用于每 `exploreEvery` 次检索探索最久未用的后端。

### 3.3 `fetch-hosts.json`

由 `@coridis/tool-web` 维护，记录直连（`http`）失败过的主机与失败时刻：

```json
{
  "version": 1,
  "hosts": {
    "en.wikipedia.org": { "failedAt": 1764134400000 }
  }
}
```

下一题（独立进程）抓同一主机时直接走升级候选（`firecrawl` → `chrome`），不再先等满
直连超时。记录 12 小时后过期，过期后重新试一次直连，避免把一次性故障固化下来。
只保存主机名与时间，不保存 URL 或页面内容；`memoryPath` 留空或 `persist: false`
时只在当前进程内记住。

## 4. 检查与重置

经验文件是普通 JSON，可以直接查看：

```bash
cat .dsh/memory/search-backends.json
```

需要回到冷启动时删除对应文件即可：

```bash
rm .dsh/memory/search-backends.json
```

删除后不会影响会话日志；下一次检索会从配置顺序开始重新积累。不要在两个进程
同时写入同一个经验文件：当前实现只保证单进程内串行写入，跨进程并发属于未定义
行为。

## 5. 与其他机制的分工

| 机制 | 位置 | 影响 |
|---|---|---|
| `tool-experience` | `.dsh/memory/tool-experience.json` | 模型看到的提示词与失败补充 |
| `tool-web-search` 排序器 | `.dsh/memory/search-backends.json` | 下一次向哪个搜索后端请求 |
| `tool-web` 直连记忆 | `.dsh/memory/fetch-hosts.json` | 哪些主机直接走升级候选 |
| 会话日志 | `.coridis/sessions/` | 模型可见内容的唯一事实源 |

记忆不进入会话日志，也不改变「模型可见 ⇔ 已记录」的约束：搜索后端的选择发生在
工具内部，经验只影响请求路由；工具经验则通过系统提示词与工具结果显式进入模型
上下文。
