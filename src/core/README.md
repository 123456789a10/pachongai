# core 参考源码

本目录扁平复制了 [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的核心模块源码，作为接口与 Cordis 调用方式的参考。

- 上游提交：`fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04）
- 来源路径：`packages/core/<module>/src/*.ts`
- 许可证：MIT，见 [LICENSE](LICENSE)

| 目录 | 上游包 | 文件数 |
|---|---|---|
| `agent/` | `@deepseek-ai/dsh-agent` | 8 |
| `agent-loop/` | `@deepseek-ai/dsh-agent-loop` | 6 |
| `scope/` | `@deepseek-ai/dsh-scope` | 2 |
| `session/` | `@deepseek-ai/dsh-session` | 10 |
| `system-prompt/` | `@deepseek-ai/dsh-system-prompt` | 1 |
| `tools/` | `@deepseek-ai/dsh-tools` | 9 |

复制保持原样：文件内容与上游一致，仅去掉 `src/` 一层目录。导入仍指向上游包名（`@deepseek-ai/dsh-*`）和 `.ts` 扩展名，尚未接入本项目的构建与依赖，改动前需先完成适配。
