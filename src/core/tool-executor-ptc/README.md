# tool-executor-ptc（未纳入简化副本）

官方 `packages/core/tool-executor-ptc` 在提交 `fcc0ad4` 下有 13 个源文件，实现程序化工具
调用（PTC）：模型写 TypeScript 或 Python 程序，通过生成的 SDK 调用工具，运行在沙箱中。

简化副本不收录其源码：这是 core 中防御性与复杂度最高的一块，爬虫 agent 用逐工具调用即可
完成采集。需要时按 `src/core/<模块>/<文件>.ts` 的展开规则从上游补回。
