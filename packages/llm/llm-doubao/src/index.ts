/**
 * 豆包（火山方舟）模型适配器，注册到 `ctx.llm`。
 *
 * 方舟的数据面接口与 OpenAI 兼容（`/api/v3/chat/completions`），因此协议实现复用
 * `@coridis/llm-openai-compatible`。与 DeepSeek 的差异只有三处：base URL、
 * 凭据变量名（`ARK_API_KEY`）与默认模型 id。
 *
 * 注意：方舟的 `model` 既可以是模型 ID（如 `doubao-seed-2-1-pro-260915`），
 * 也可以是自建推理接入点的 Endpoint ID（`ep-...`）。模型 ID 带日期后缀，
 * 会随版本迭代更新，上线前请以控制台的「模型列表」为准。
 *
 * @module @coridis/llm-doubao
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { OpenAiCompatibleAdapter } from '@coridis/llm-openai-compatible'

export const name = 'llm-doubao'

export const inject = ['llm']

export interface Config {
  /** 读取 API key 的环境变量名。 */
  apiKeyEnv?: string
  /** 读取 base URL 的环境变量名。 */
  baseUrlEnv?: string
  /** 默认模型 id 或 Endpoint ID。 */
  defaultModel?: string
  /** 单次请求的输出上限。 */
  maxTokens?: number
}

export const Config: z<Config> = z.object({
  apiKeyEnv: z.string().default('ARK_API_KEY'),
  baseUrlEnv: z.string().default('ARK_BASE_URL'),
  defaultModel: z.string().default('doubao-seed-2-1-pro-260915'),
  maxTokens: z.number().step(1).min(1).default(8192),
})

export function apply(ctx: Context, config: Config): void {
  const adapter = new OpenAiCompatibleAdapter({
    provider: 'doubao',
    apiKeyEnv: config.apiKeyEnv ?? 'ARK_API_KEY',
    baseUrlEnv: config.baseUrlEnv ?? 'ARK_BASE_URL',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: config.defaultModel ?? 'doubao-seed-2-1-pro-260915',
    maxTokens: config.maxTokens ?? 8192,
  })
  ctx.effect(() => ctx.llm.registerAdapter(adapter), 'llm-doubao:register')
}
