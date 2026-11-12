# @coridis/crawl-planner

需求解析与采集计划，对应 PRD 的 FR-001 ~ FR-004。

## 为什么是确定性解析，而不是让模型自由发挥

PRD 要求「需求解析完整率 ≥ 80%」，这需要**可复现、可回归测试**的解析器。让模型每次
自由发挥，同一句话两次结果不同，就永远测不出完整率。

所以本包用规则把文本拆成草案，**不依赖模型**；「哪个站点、哪个选择器」属于现场判断，
由调用方提供，本包只做校验。

## 核心原则：不确定的不猜

解析不出来的一律进 `missing`，例如 `fields`、`output-format`、`limits`、`target-hosts`。
`missing` 非空时，`buildPlan` 会直接拒绝出计划——对应 FR-002「未确认的项不得进入执行阶段」。

## 产出形态

```text
stage: draft    只有草案，提示还缺什么
stage: plan     信息齐全，给出 plan（含 allowedHosts 与 limits）
stage: blocked  信息齐了但不合规，给出 issues
```

`plan.confirmed` 初始为 `false`——计划必须由人确认后才允许执行（FR-003）。

## 上限的硬夹

`maxRecords` / `maxPages` / `timeBudgetMs` 除了取草案与调用方给的值，还会被配置里的
`hardMaxRecords` / `hardMaxPages` / `defaultTimeBudgetMs` 夹住，防止计划本身写得离谱。
