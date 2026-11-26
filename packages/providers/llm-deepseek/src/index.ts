/**
 * DeepSeek 模型适配器，注册到 `ctx.llm`。
 *
 * 协议实现复用 `@coridis/llm-openai-compatible`；本包只声明凭据变量与默认值。
 * 凭据只从环境变量读取，缺少时不注册可用适配器之外的行为——`available()` 为 false。
 *
 * @module @coridis/llm-deepseek
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { OpenAiCompatibleAdapter } from '@coridis/llm-openai-compatible'

export const name = 'llm-deepseek'

export const inject = ['llm']

export interface Config {
  /** 读取 API key 的环境变量名。 */
  apiKeyEnv?: string
  /** 读取 base URL 的环境变量名。 */
  baseUrlEnv?: string
  /** 默认模型 id。 */
  defaultModel?: string
  /** 单次请求的输出上限。 */
  maxTokens?: number
}

export const Config: z<Config> = z.object({
  apiKeyEnv: z.string().default('DEEPSEEK_API_KEY'),
  baseUrlEnv: z.string().default('DEEPSEEK_BASE_URL'),
  defaultModel: z.string().default('deepseek-flash'),
  maxTokens: z.number().step(1).min(1).default(8192),
})

export function apply(ctx: Context, config: Config): void {
  const adapter = new OpenAiCompatibleAdapter({
    provider: 'deepseek',
    apiKeyEnv: config.apiKeyEnv ?? 'DEEPSEEK_API_KEY',
    baseUrlEnv: config.baseUrlEnv ?? 'DEEPSEEK_BASE_URL',
    defaultBaseUrl: 'https://api.deepseek.com',
    defaultModel: config.defaultModel ?? 'deepseek-flash',
    maxTokens: config.maxTokens ?? 8192,
  })
  ctx.effect(() => ctx.llm.registerAdapter(adapter), 'llm-deepseek:register')
}
