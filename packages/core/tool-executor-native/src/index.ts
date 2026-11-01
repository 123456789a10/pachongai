/**
 * 原生工具执行器：把每个可见工具直接暴露给模型。
 *
 * 与 PTC 执行器的区别：原生模式没有 `run_code` 中间层，模型逐条发起工具调用；
 * 两种执行器共用 `ctx.tools` 的注册表与执行管线。
 *
 * @module @coridis/tool-executor-native
 */

import type { Context } from '@deepseek-ai/cordis'

export const name = 'tool-executor-native'

export const inject = ['tools']

/** 原生执行器的描述信息，供诊断与 `--dump-config` 使用。 */
export function describe(): { id: string; mode: 'native'; description: string } {
  return {
    id: name,
    mode: 'native',
    description: '每个可见工具以独立函数声明暴露给模型，逐条调用。',
  }
}

/**
 * 向当前 `ctx.tools` 作用域注册原生执行器。
 *
 * 原生模式的执行体就是 `ToolDefinition.execute`：`ctx.tools.execute()` 直接调用它，
 * 不需要额外的中间层。本插件只校验 `ctx.tools` 可用，并把执行器标记写入日志。
 */
export function apply(ctx: Context): void {
  const info = describe()
  ctx.effect(() => () => {
    void info
  }, 'tool-executor-native:mark')
  ctx.logger?.(name)?.debug?.('native tool executor active')
}
