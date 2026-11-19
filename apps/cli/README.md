# @coridis/cli

coridis 的唯一启动入口。

## 职责

1. 解析命令行：`chat` / `prompt`、`--profile`、`--preset`、`--patch`、`--dump-config`、`--help`。
2. 叠加装配行：bundle → preset → profile → patch，同 `id` 覆盖、新 `id` 追加。
   preset 来自 `packages/bundle/base/presets/<preset>.patch.yml`，默认 `standard`。
3. 逐行 `await ctx.plugin()` 启动插件树，把终端输入送入 `ctx.agentLoop`。
4. 渲染终端界面：启动横幅、输入提示符、`/model` 模型清单与附件提示。

## 运行时

- `.env` 在启动时加载：当前目录 → 仓库根，已存在的环境变量优先。
- 交互模式支持拖入文件、`@` 路径补全；`Ctrl+C` 先取消当前 turn，再按一次退出。
- `prompt` 模式跑完一次即退出，供脚本使用。
- 装配里的 bundle 层（`packages/bundle/base/cordis.patch.yml`）当前不存在，读取时跳过。

构建与启动见仓库根 [README](../../README.md)。
