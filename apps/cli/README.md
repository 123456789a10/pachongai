# @coridis/cli

coridis 的唯一启动入口。

## 职责

1. 解析命令行：`chat` / `prompt`、`--profile`、`--patch`、`--dump-config`、`--help`。
2. 叠加装配行：内置行解析器读取 `cordis.yml` 与 patch 文件，同 `id` 覆盖、新 `id` 追加。
3. 逐行 `await ctx.plugin()` 启动插件树，把终端输入送入 `ctx.agentLoop`。
4. 渲染终端界面：紧凑横幅、带边框的回复、输入区上下横线、工具实时轨迹、
   `/model` 模型清单、`/history` 历史对话与 `/trace` 工具明细。

## 运行时

- `.env` 在启动时加载：当前目录 → 仓库根，已存在的环境变量优先。
- 交互模式支持拖入文件、`@` 路径补全；`Ctrl+C` 先取消当前 turn，再按一次退出。
- `prompt` 模式跑完一次即退出，供脚本使用。
- 装配里的 bundle 层（`packages/bundle/base/cordis.patch.yml`）当前不存在，读取时跳过。

构建与启动见仓库根 [README](../../README.md)。
