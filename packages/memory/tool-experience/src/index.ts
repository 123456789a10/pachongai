/**
 * 通用工具经验插件：观察每次工具调用，把结果沉淀成统计与教训，并在下一次
 * 模型请求前注入提示词。重复失败时，还会把一条短提示附在工具结果后面。
 *
 * 接入点全部来自现有内核：
 * - `tools/execute` 瀑布：观察调用与结果，必要时补充结果
 * - `ctx.systemPrompt.section()`：让经验在下一步自动可见
 *
 * 不修改 `@coridis/tools`，也不要求任何具体工具配合。
 *
 * @module @coridis/tool-experience
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@coridis/fs'
import type {} from '@coridis/system-prompt'
import type {} from '@coridis/tools'
import { Config, createSettings } from './config.js'
import { failureHint, record, renderExperience } from './experience.js'
import { ExperienceStore } from './store.js'

export const name = 'tool-experience'

export const inject = ['tools', 'systemPrompt', 'fs']

export { Config }
export type { Config as ToolExperienceConfig }

export async function apply(ctx: Context, config: Config): Promise<void> {
  const settings = createSettings(config)
  const store = new ExperienceStore(
    ctx.fs,
    settings.storagePath,
    settings.legacyPath,
    settings.persist,
  )
  await store.whenReady()

  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'tool-experience',
        order: 100,
        get text() {
          if (!settings.prompt) return ''
          return renderExperience(store.data, settings, (tool) => ctx.tools.get(tool) !== undefined)
        },
      }),
    'tool-experience:prompt',
  )

  ctx.effect(
    () =>
      ctx.on('tools/execute', async (call, next) => {
        const startedAt = Date.now()
        const result = await next()
        // 提示要在本次记录之前取：它只引用历史统计，不把本次失败算进去
        const hint = settings.failureHint ? failureHint(store.data, call.name, result.content) : undefined
        record(store.data, call.name, call.arguments, result, Date.now() - startedAt)
        store.save()
        if (!hint || !result.isError) return result
        return { ...result, content: `${result.content}\n\n[工具经验] ${hint}` }
      }),
    'tool-experience:record',
  )
}
